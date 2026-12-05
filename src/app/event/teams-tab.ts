import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, TeamInput } from '../core/api';
import { Confirm } from '../core/confirm';
import { COLOR, PlayerRatings, RATING_KEYS, TEAM_COLORS, TeamColor } from '../core/models';
import { Session } from '../core/session';
import { errorMessage } from '../core/supabase';
import { Toasts } from '../core/toast';
import { Avatar } from '../ui/avatar';
import { Carousel } from '../ui/carousel';
import { CourtHalf, slotsFor } from '../ui/court';
import { Icon } from '../ui/icon';
import { InfoTip } from '../ui/info-tip';
import { Sheet } from '../ui/sheet';
import { EventStore } from './event-store';

interface Draft { id?: string; name: string; color: TeamColor; players: (string | null)[] }

/** giocatori (con la posizione salvata) nei posti della metà campo: ognuno nel posto libero più vicino */
function toSlots(list: { user_id: string; x: number; y: number }[], n: number): (string | null)[] {
  const slots = slotsFor(n);
  const out: (string | null)[] = Array(n).fill(null);
  for (const p of list) {
    let best = -1, bd = Infinity;
    slots.forEach(([x, y], i) => {
      if (out[i]) return;
      const d = (x - p.x) ** 2 + (y - p.y) ** 2;
      if (d < bd) { bd = d; best = i; }
    });
    if (best >= 0) out[best] = p.user_id;
  }
  return out;
}

function ratingOf(r: PlayerRatings | undefined): number {
  if (!r) return 50;
  if (r.override != null) return r.override;
  const v = RATING_KEYS.map((k) => r[k.key]).filter((x): x is number => x != null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 50;
}

/** Scheda Squadre: le squadre in campo; i Leader le fanno (posti, nomi e colori). */
@Component({
  selector: 'app-teams-tab',
  imports: [FormsModule, Avatar, Carousel, CourtHalf, Icon, InfoTip, Sheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!draft()) {
      @if (store.teams().length) {
        <div class="status">
          @if (myTeam(); as t) {
            <span class="badge" [style.background]="hex(t.color)" [style.color]="ink(t.color)">Giochi nei {{ t.name }}</span>
          } @else if (iAmJolly()) {
            <span class="badge primary">Sei jolly</span>
          }
          @if (!store.event()?.plan_published_at) { <span class="badge warning">Non ancora annunciate</span> }
          <span class="grow"></span>
          @if (session.isLeader() && !store.cancelled()) {
            <button class="btn sm" (click)="startEdit()"><app-icon name="pencil" [size]="16" />Modifica</button>
          }
        </div>

        @if (store.teams().length === 2) {
          @let a = store.teams()[0]; @let b = store.teams()[1];
          <div class="card flush full">
            <div class="side-name" [style.--team]="hex(a.color)" [style.--team-ink]="ink(a.color)"><span>{{ a.name }}</span></div>
            <app-court-half [players]="viewSlots(a.id)" [color]="hex(a.color)" [ink]="ink(a.color)" [flip]="true" [indoor]="indoor()" [label]="'Metà campo dei ' + a.name" />
            <div class="net" aria-hidden="true"></div>
            <app-court-half [players]="viewSlots(b.id)" [color]="hex(b.color)" [ink]="ink(b.color)" [indoor]="indoor()" [label]="'Metà campo dei ' + b.name" />
            <div class="side-name" [style.--team]="hex(b.color)" [style.--team-ink]="ink(b.color)"><span>{{ b.name }}</span></div>
          </div>
        } @else {
          <app-carousel label="Squadre" [names]="teamNames()" [start]="myTeamIndex()">
            @for (t of store.teams(); track t.id) {
              <div class="view">
                <div class="card flush">
                  <div class="side-name" [style.--team]="hex(t.color)" [style.--team-ink]="ink(t.color)"><span>{{ t.name }}</span></div>
                  <div class="net" aria-hidden="true"></div>
                  <app-court-half [players]="viewSlots(t.id)" [color]="hex(t.color)" [ink]="ink(t.color)" [indoor]="indoor()" [label]="'Metà campo dei ' + t.name" />
                </div>
              </div>
            }
          </app-carousel>
        }

        @if (store.jollies().length) {
          <section class="section">
            <div class="section-head"><h2>Jolly
              <app-info-tip [lines]="['Iscritti senza squadra: entrano nelle singole partite dove serve.', 'Con chi giocano lo decide un Leader sul momento, nel Calendario.']" /></h2>
              <span class="meta tnum">{{ store.jollies().length }}</span></div>
            <div class="chips">
              @for (id of store.jollies(); track id) {
                <span class="pchip"><app-avatar [userId]="id" [size]="28" />{{ session.name(id) }}</span>
              }
            </div>
          </section>
        }
      } @else {
        <div class="empty">
          <span class="tile"><app-icon name="shirt" /></span>
          <b>Squadre non ancora fatte</b>
          <p>Le fanno i Leader dopo la chiusura delle iscrizioni: riceverai un avviso.</p>
          @if (session.isLeader() && !store.cancelled()) {
            <button class="btn primary" (click)="startEdit()"><app-icon name="plus" [size]="18" />Fai le squadre</button>
          }
        </div>
      }
    } @else {
      <!-- editor del Leader -->
      <div class="status">
        <b>{{ draft()!.length }} squadr{{ draft()!.length === 1 ? 'a' : 'e' }}</b>
        <span class="muted small">da {{ store.event()?.players_per_team }}</span>
        <span class="grow"></span>
        <button class="btn sm" [disabled]="busy()" (click)="propose()"><app-icon name="sparkle" [size]="16" />Riempi</button>
        <app-info-tip [lines]="['Riempi: fa tutte le squadre complete possibili e mette i giocatori nell\\'ordine di iscrizione.', 'Se hai dato i valori ai giocatori, le squadre si bilanciano.', 'Tocca un giocatore e poi un posto per spostarlo; tocca un posto vuoto per scegliere chi metterci.']" />
      </div>

      @if (draft()!.length) {
        <app-carousel label="Squadre da fare" [names]="draftNames()" [start]="editIndex()">
          @for (t of draft()!; track $index; let ti = $index) {
            <div class="view">
              <div class="card flush">
                <div class="edit-head">
                  <button type="button" class="color-btn" [style.background]="hex(t.color)" (click)="openColors(ti)" [attr.aria-label]="'Colore: ' + colorName(t.color)"></button>
                  <input class="input" [ngModel]="t.name" (ngModelChange)="rename(ti, $event)" maxlength="30" aria-label="Nome della squadra" />
                  <button type="button" class="icon-btn" (click)="removeTeam(ti)" aria-label="Togli la squadra"><app-icon name="trash" [size]="18" /></button>
                </div>
                <div class="net" aria-hidden="true"></div>
                <app-court-half [players]="t.players" [color]="hex(t.color)" [ink]="ink(t.color)" [indoor]="indoor()" [editable]="true"
                                [selected]="selected()" (tap)="tapSlot(ti, $event)" [label]="'Metà campo dei ' + t.name" />
              </div>
            </div>
          }
        </app-carousel>
      }
      <button class="btn soft block" (click)="addTeam()" [disabled]="draft()!.length >= colorsLeft()"><app-icon name="plus" [size]="18" />Aggiungi squadra</button>

      <section class="section">
        <div class="section-head"><h2>Senza squadra</h2><span class="meta tnum">{{ bench().length }}</span></div>
        @if (bench().length) {
          <div class="chips">
            @for (id of bench(); track id) {
              <button type="button" class="pchip" [attr.aria-pressed]="selected() === id" (click)="select(id)">
                <app-avatar [userId]="id" [size]="28" />{{ session.name(id) }}</button>
            }
          </div>
          <p class="small muted">Chi resta senza squadra gioca da jolly.</p>
        } @else { <p class="small muted">Tutti gli iscritti sono in una squadra.</p> }
        @if (selected() && placed(selected()!)) {
          <button class="btn sm ghost" (click)="unplace()">Togli {{ session.name(selected()!) }} dalla squadra</button>
        }
      </section>

      @if (err()) { <p class="err" role="alert">{{ err() }}</p> }
      <div class="actions sticky">
        <button class="btn" [disabled]="busy()" (click)="cancelEdit()">Annulla</button>
        <button class="btn primary" [disabled]="busy()" (click)="save()">Salva le squadre</button>
      </div>

      <dialog #pickDlg class="sheet" aria-labelledby="pick-t">
        <div class="sheet-head"><h2 id="pick-t">Chi mettere qui?</h2>
          <button class="icon-btn" (click)="pickDlg.close()" aria-label="Chiudi"><app-icon name="x" /></button></div>
        <div class="sheet-body">
          <ul class="rows">
            @for (id of bench(); track id) {
              <li><button class="row" (click)="pick(id); pickDlg.close()">
                <span class="pos tnum">{{ position(id) }}</span>
                <app-avatar [userId]="id" [size]="36" />
                <span class="grow"><span class="name">{{ session.name(id) }}</span>
                  <span class="sub">{{ position(id) <= store.minPlayers() ? 'In campo' : 'Extra' }}@if (ratings().size) { · valore {{ value(id) }} }</span></span>
              </button></li>
            } @empty { <li class="row muted">Tutti gli iscritti sono già in squadra.</li> }
          </ul>
        </div>
      </dialog>

      <dialog #colorDlg class="sheet" aria-labelledby="color-t">
        <div class="sheet-head"><h2 id="color-t">Colore della squadra</h2>
          <button class="icon-btn" (click)="colorDlg.close()" aria-label="Chiudi"><app-icon name="x" /></button></div>
        <div class="sheet-body">
          <div class="colors">
            @for (c of colors; track c.key) {
              <button type="button" class="color" [disabled]="usedBy(c.key) !== null && usedBy(c.key) !== colorFor()"
                      [attr.aria-pressed]="draft()?.[colorFor()]?.color === c.key" (click)="setColor(c.key); colorDlg.close()">
                <i [style.background]="c.hex"></i><span>{{ c.name }}</span>
              </button>
            }
          </div>
        </div>
      </dialog>
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: 16px; }
    .status { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-height: 36px; }
    .grow { flex: 1; }
    .full { display: flex; flex-direction: column; }
    .side-name { display: flex; justify-content: center; padding: 8px; background: var(--court-edge); }
    .side-name span { padding: 2px 12px; border-radius: 999px; background: var(--team); color: var(--team-ink); font-weight: 700; font-size: 0.875rem; }
    .net { height: 6px; margin: 0 6px; background: repeating-linear-gradient(90deg, var(--fg) 0 2px, transparent 2px 6px), var(--court-line);
      box-shadow: 0 0 0 1px oklch(0 0 0 / 20%); position: relative; z-index: 1; }
    .view { padding: 0 1px 4px; }
    .chips { display: flex; flex-wrap: wrap; gap: 8px; }
    .pchip { display: inline-flex; align-items: center; gap: 8px; min-height: 40px; padding: 4px 12px 4px 4px; border-radius: 999px; border: 0;
      background: var(--card); box-shadow: 0 0 0 1px var(--border); font-weight: 500; font-size: 0.875rem; cursor: pointer; color: var(--fg); }
    .pchip[aria-pressed='true'] { background: var(--primary-soft); box-shadow: 0 0 0 2px var(--primary); color: var(--primary); }
    span.pchip { cursor: default; }
    .edit-head { display: flex; align-items: center; gap: 8px; padding: 10px 8px 10px 12px; background: var(--card); }
    .edit-head .input { flex: 1; min-width: 0; font-weight: 600; }
    .color-btn { width: 36px; height: 36px; flex: none; border-radius: 999px; border: 0; cursor: pointer; box-shadow: inset 0 0 0 1px oklch(0 0 0 / 20%); }
    .colors { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
    .color { display: flex; align-items: center; gap: 8px; min-height: 48px; padding: 0 12px; border-radius: var(--r-l); border: 0; background: var(--muted);
      color: var(--fg); font-weight: 500; cursor: pointer; }
    .color i { width: 20px; height: 20px; border-radius: 999px; box-shadow: inset 0 0 0 1px oklch(0 0 0 / 20%); flex: none; }
    .color[aria-pressed='true'] { box-shadow: 0 0 0 2px var(--primary); }
    .color:disabled { opacity: 0.35; }
    .pos { width: 22px; text-align: right; font-size: 0.8125rem; color: var(--muted-fg); font-weight: 600; flex: none; }
    .sticky { position: sticky; bottom: 0; padding: 12px 0; background: linear-gradient(transparent, var(--bg) 30%); z-index: 3; }
  `,
})
export class TeamsTab {
  protected readonly store = inject(EventStore);
  protected readonly session = inject(Session);
  private readonly api = inject(Api);
  private readonly toasts = inject(Toasts);
  private readonly confirm = inject(Confirm);
  private readonly pickDlg = viewChild<ElementRef<HTMLDialogElement>>('pickDlg');
  private readonly colorDlg = viewChild<ElementRef<HTMLDialogElement>>('colorDlg');

  protected readonly colors = TEAM_COLORS;
  protected readonly draft = signal<Draft[] | null>(null);
  protected readonly selected = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly err = signal<string | null>(null);
  protected readonly editIndex = signal(0);
  protected readonly colorFor = signal(0);
  private readonly pickFor = signal<{ team: number; slot: number } | null>(null);
  protected readonly ratings = signal(new Map<string, PlayerRatings>());

  protected readonly indoor = computed(() => this.store.event()?.sport === 'indoor');
  protected readonly teamNames = computed(() => this.store.teams().map((t) => t.name));
  protected readonly draftNames = computed(() => (this.draft() ?? []).map((t) => t.name || 'Senza nome'));
  protected readonly myTeam = computed(() => this.store.teamOf().get(this.session.uid() ?? '') ?? null);
  protected readonly iAmJolly = computed(() => this.store.jollies().includes(this.session.uid() ?? ''));
  protected readonly myTeamIndex = computed(() => Math.max(0, this.store.teams().findIndex((t) => t.id === this.myTeam()?.id)));
  protected readonly colorsLeft = computed(() => TEAM_COLORS.length);
  protected readonly bench = computed(() => {
    const placed = new Set((this.draft() ?? []).flatMap((t) => t.players).filter(Boolean));
    return this.store.booked().map((b) => b.user_id).filter((id) => !placed.has(id));
  });

  protected hex(c: string): string { return COLOR.get(c as TeamColor)?.hex ?? '#888'; }
  protected ink(c: string): string { return COLOR.get(c as TeamColor)?.ink ?? '#fff'; }
  protected colorName(c: string): string { return COLOR.get(c as TeamColor)?.name ?? c; }
  protected position(id: string): number { return this.store.booked().findIndex((b) => b.user_id === id) + 1; }
  protected value(id: string): number { return Math.round(ratingOf(this.ratings().get(id))); }

  protected viewSlots(teamId: string): (string | null)[] {
    return toSlots(this.store.playersOf().get(teamId) ?? [], this.store.event()?.players_per_team ?? 3);
  }

  protected placed(id: string): boolean {
    return (this.draft() ?? []).some((t) => t.players.includes(id));
  }

  protected usedBy(c: TeamColor): number | null {
    const i = (this.draft() ?? []).findIndex((t) => t.color === c);
    return i < 0 ? null : i;
  }

  protected startEdit(): void {
    const n = this.store.event()?.players_per_team ?? 3;
    this.draft.set(this.store.teams().map((t) => ({ id: t.id, name: t.name, color: t.color, players: this.viewSlots(t.id).slice(0, n) })));
    if (!this.store.teams().length) { this.addTeam(); this.addTeam(); }
    this.selected.set(null);
    this.err.set(null);
    this.editIndex.set(0);
    if (!this.ratings().size) void this.api.ratings().then((r) => this.ratings.set(new Map(r.map((x) => [x.user_id, x])))).catch(() => undefined);
  }

  protected cancelEdit(): void {
    this.draft.set(null);
    this.selected.set(null);
  }

  private update(fn: (d: Draft[]) => void): void {
    const d = structuredClone(this.draft() ?? []);
    fn(d);
    this.draft.set(d);
  }

  protected addTeam(): void {
    const used = new Set((this.draft() ?? []).map((t) => t.color));
    const c = TEAM_COLORS.find((x) => !used.has(x.key));
    if (!c) return;
    const n = this.store.event()?.players_per_team ?? 3;
    this.update((d) => d.push({ name: c.name, color: c.key, players: Array(n).fill(null) }));
    this.editIndex.set((this.draft()?.length ?? 1) - 1);
  }

  protected async removeTeam(i: number): Promise<void> {
    const t = this.draft()![i];
    const played = t.id && this.store.games().some((g) => (g.team_a === t.id || g.team_b === t.id) && g.a_points);
    if (played && !(await this.confirm.ask({ title: `I ${t.name} hanno già dei risultati: togliendo la squadra si perdono. Continuare?`, ok: 'Togli', danger: true }))) return;
    this.update((d) => d.splice(i, 1));
    this.editIndex.set(Math.max(0, i - 1));
  }

  protected rename(i: number, name: string): void {
    this.update((d) => { d[i].name = name; });
  }

  protected openColors(i: number): void {
    this.colorFor.set(i);
    this.colorDlg()?.nativeElement.showModal();
  }

  protected setColor(c: TeamColor): void {
    const i = this.colorFor();
    this.update((d) => {
      // il nome predefinito segue il colore
      if (d[i].name === this.colorName(d[i].color)) d[i].name = this.colorName(c);
      d[i].color = c;
    });
  }

  protected select(id: string): void {
    this.selected.set(this.selected() === id ? null : id);
  }

  protected tapSlot(team: number, slot: number): void {
    const d = this.draft()!;
    const who = d[team].players[slot];
    const sel = this.selected();
    if (!sel) {
      if (who) this.selected.set(who);
      else { this.pickFor.set({ team, slot }); this.pickDlg()?.nativeElement.showModal(); }
      return;
    }
    if (sel === who) { this.selected.set(null); return; }
    this.place(sel, team, slot);
    this.selected.set(null);
  }

  /** mette `id` nel posto; chi c'era prende il posto lasciato (o torna senza squadra) */
  private place(id: string, team: number, slot: number): void {
    this.update((d) => {
      const prev = d.flatMap((t, ti) => t.players.map((p, si) => (p === id ? { ti, si } : null))).find(Boolean) ?? null;
      const occupant = d[team].players[slot];
      if (prev) d[prev.ti].players[prev.si] = occupant;
      d[team].players[slot] = id;
    });
  }

  protected pick(id: string): void {
    const p = this.pickFor();
    if (p) this.place(id, p.team, p.slot);
  }

  protected unplace(): void {
    const id = this.selected();
    if (!id) return;
    this.update((d) => { for (const t of d) t.players = t.players.map((p) => (p === id ? null : p)); });
    this.selected.set(null);
  }

  /** squadre complete possibili, riempite nell'ordine di iscrizione; con i valori dei giocatori, bilanciate */
  protected propose(): void {
    const n = this.store.event()?.players_per_team ?? 3;
    const total = this.store.booked().length;
    const want = Math.max(2, Math.floor(total / n));
    while ((this.draft()?.length ?? 0) < want && (this.draft()?.length ?? 0) < TEAM_COLORS.length) this.addTeam();
    const free = (this.draft() ?? []).reduce((s, t) => s + t.players.filter((p) => !p).length, 0);
    const chosen = this.bench().slice(0, free);
    const r = this.ratings();
    if (r.size) chosen.sort((a, b) => ratingOf(r.get(b)) - ratingOf(r.get(a)));
    this.update((d) => {
      // a serpentina (1-2-3-3-2-1…) sulle squadre che hanno ancora posti liberi
      const k = d.length;
      let ci = 0;
      for (let round = 0; round <= n && ci < chosen.length; round++) {
        const seq = [...Array(k).keys()];
        for (const ti of round % 2 ? seq.reverse() : seq) {
          if (ci >= chosen.length) break;
          const slot = d[ti].players.indexOf(null);
          if (slot >= 0) d[ti].players[slot] = chosen[ci++];
        }
      }
    });
    this.editIndex.set(0);
  }

  protected async save(): Promise<void> {
    const d = this.draft();
    if (!d) return;
    if (d.some((t) => !t.name.trim())) { this.err.set('Ogni squadra ha bisogno di un nome.'); return; }
    const n = this.store.event()?.players_per_team ?? 3;
    const slots = slotsFor(n);
    const teams: TeamInput[] = d.map((t) => ({
      id: t.id, name: t.name.trim(), color: t.color,
      players: t.players.map((p, i) => (p ? { user_id: p, x: slots[i][0], y: slots[i][1] } : null)).filter((p): p is NonNullable<typeof p> => !!p),
    }));
    this.busy.set(true);
    this.err.set(null);
    try {
      await this.api.saveTeams(this.store.id()!, teams);
      await this.store.reload();
      this.draft.set(null);
      this.selected.set(null);
      this.toasts.show(this.store.games().length || teams.length < 2 ? 'Squadre salvate' : 'Squadre salvate: ora puoi fare il calendario');
    } catch (e) {
      this.err.set(errorMessage(e));
    } finally {
      this.busy.set(false);
    }
  }
}
