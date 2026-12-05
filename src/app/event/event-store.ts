import { computed, inject, Injectable, signal } from '@angular/core';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { Api } from '../core/api';
import { Cache } from '../core/cache';
import { onForeground } from '../core/foreground';
import { Booking, COLOR, EventBundle, Game, Team } from '../core/models';
import { Session } from '../core/session';
import { Supabase } from '../core/supabase';
import { errorMessage } from '../core/supabase';

/**
 * Evento aperto: tutti i dati in una chiamata (event_bundle), mostrati subito dalla memoria e aggiornati
 * in sottofondo. Con Realtime ogni cambiamento di iscrizioni, squadre, calendario e risultati arriva da solo.
 */
@Injectable({ providedIn: 'root' })
export class EventStore {
  private readonly api = inject(Api);
  private readonly sb = inject(Supabase).client;
  private readonly cache = inject(Cache);
  private readonly session = inject(Session);

  readonly id = signal<string | null>(null);
  readonly data = signal<EventBundle | null>(null);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  /** ora corrente, aggiornata ogni minuto: chiusura delle iscrizioni e inizio cambiano da soli */
  readonly now = signal(Date.now());
  private channel: RealtimeChannel | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  readonly event = computed(() => this.data()?.event ?? null);
  readonly teams = computed(() => this.data()?.teams ?? []);
  readonly games = computed(() => this.data()?.games ?? []);
  readonly standings = computed(() => this.data()?.standings ?? []);
  readonly teamMap = computed(() => new Map(this.teams().map((t) => [t.id, t])));

  /** iscritti, in ordine di arrivo */
  readonly booked = computed<Booking[]>(() =>
    (this.data()?.bookings ?? []).filter((b) => b.status === 'in').sort((a, b) => a.sort_key.localeCompare(b.sort_key)));
  readonly out = computed(() => (this.data()?.bookings ?? []).filter((b) => b.status === 'out'));
  readonly minPlayers = computed(() => this.event()?.min_players ?? 6);
  /** i primi due squadre complete sono «in campo», gli altri «extra» */
  readonly onCourt = computed(() => this.booked().slice(0, this.minPlayers()));
  readonly extras = computed(() => this.booked().slice(this.minPlayers()));

  /** squadra di ogni giocatore */
  readonly teamOf = computed(() => {
    const m = new Map<string, Team>();
    const tm = this.teamMap();
    for (const p of this.data()?.team_players ?? []) { const t = tm.get(p.team_id); if (t) m.set(p.user_id, t); }
    return m;
  });
  /** giocatori di ogni squadra, nell'ordine del Leader */
  readonly playersOf = computed(() => {
    const m = new Map<string, { user_id: string; x: number; y: number }[]>();
    for (const p of [...(this.data()?.team_players ?? [])].sort((a, b) => a.sort - b.sort)) {
      const l = m.get(p.team_id) ?? [];
      l.push({ user_id: p.user_id, x: p.x, y: p.y });
      m.set(p.team_id, l);
    }
    return m;
  });
  /** iscritti senza squadra (con squadre fatte): giocano da jolly */
  readonly jollies = computed(() => this.teams().length ? this.booked().filter((b) => !this.teamOf().has(b.user_id)).map((b) => b.user_id) : []);
  /** jolly di ogni partita */
  readonly gameJollies = computed(() => {
    const m = new Map<string, { user_id: string; team_id: string }[]>();
    for (const j of this.data()?.jollies ?? []) { const l = m.get(j.game_id) ?? []; l.push(j); m.set(j.game_id, l); }
    return m;
  });
  readonly rounds = computed(() => {
    const m = new Map<number, Game[]>();
    for (const g of this.games()) { const l = m.get(g.round) ?? []; l.push(g); m.set(g.round, l); }
    return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([round, games]) => ({ round, games: games.sort((a, b) => a.court - b.court) }));
  });

  readonly me = computed(() => {
    const uid = this.session.uid();
    return (this.data()?.bookings ?? []).find((b) => b.user_id === uid) ?? null;
  });
  readonly myPosition = computed(() => {
    const uid = this.session.uid();
    const i = this.booked().findIndex((b) => b.user_id === uid);
    return i < 0 ? null : i + 1;
  });
  readonly closed = computed(() => { const e = this.event(); return !!e && this.now() >= Date.parse(e.bookings_close_at); });
  readonly started = computed(() => { const e = this.event(); return !!e && this.now() >= Date.parse(e.starts_at); });
  readonly ended = computed(() => { const e = this.event(); return !!e && this.now() >= Date.parse(e.ends_at); });
  readonly cancelled = computed(() => this.event()?.status === 'cancelled');

  constructor() {
    setInterval(() => this.now.set(Date.now()), 60_000);
    onForeground(() => { this.now.set(Date.now()); if (this.id()) void this.reload(); }, 10_000);
  }

  teamName(id: string | null | undefined): string {
    return (id && this.teamMap().get(id)?.name) || 'Squadra';
  }

  teamHex(id: string | null | undefined): string {
    const t = id ? this.teamMap().get(id) : null;
    return t ? COLOR.get(t.color)?.hex ?? '#888' : '#888';
  }

  open(id: string): void {
    if (this.id() === id) { void this.reload(); return; }
    this.close();
    this.id.set(id);
    this.error.set(null);
    this.data.set(this.cache.get<EventBundle>(`event:${id}`) ?? null);
    void this.reload();
    this.channel = this.sb.channel(`evento-${id}`);
    for (const table of ['bookings', 'teams', 'team_players', 'games', 'events']) {
      this.channel.on('postgres_changes', { event: '*', schema: 'public', table, filter: table === 'events' ? `id=eq.${id}` : `event_id=eq.${id}` },
        () => this.soon());
    }
    // i jolly non hanno event_id: si ricarica per ogni cambiamento (pochi, solo dai Leader)
    this.channel.on('postgres_changes', { event: '*', schema: 'public', table: 'game_jollies' }, () => this.soon());
    this.channel.subscribe();
  }

  close(): void {
    clearTimeout(this.timer);
    void this.channel?.unsubscribe();
    this.channel = null;
    this.id.set(null);
  }

  /** più cambiamenti di fila (es. salvataggio delle squadre): una ricarica sola */
  private soon(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.reload(), 250);
  }

  async reload(): Promise<void> {
    const id = this.id();
    if (!id) return;
    this.loading.set(true);
    try {
      const b = await this.api.event(id);
      if (this.id() !== id) return;
      if (!b) { this.error.set('Evento non trovato'); this.data.set(null); return; }
      this.data.set(b);
      this.error.set(null);
      this.cache.set(`event:${id}`, b, true);
    } catch (e) {
      if (this.id() === id && !this.data()) this.error.set(errorMessage(e));
    } finally {
      this.loading.set(false);
    }
  }
}
