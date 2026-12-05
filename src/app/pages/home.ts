import { ChangeDetectionStrategy, Component, computed, inject, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api } from '../core/api';
import { Events } from '../core/events';
import { fmtCountdown, fmtDayLong, fmtTime, fmtWhen } from '../core/format';
import { haptic } from '../core/haptics';
import { LeaderProposal, SPORT_LABEL } from '../core/models';
import { Session } from '../core/session';
import { errorMessage } from '../core/supabase';
import { Toasts } from '../core/toast';
import { EventRowView } from '../event/event-row';
import { Avatar } from '../ui/avatar';
import { Icon } from '../ui/icon';

/** Home: il prossimo evento con la risposta a portata di dito, le cose da fare e gli altri eventi in arrivo. */
@Component({
  selector: 'app-home',
  imports: [RouterLink, EventRowView, Avatar, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="page">
      <header class="page-head">
        <h1>Ciao, {{ session.name(session.uid()) }}</h1>
        <a routerLink="/profilo" aria-label="Profilo">@if (session.uid(); as id) { <app-avatar [userId]="id" [size]="40" /> }</a>
      </header>

      @if (todo().length) {
        <section class="section">
          <div class="section-head"><h2>Da fare</h2></div>
          <div class="rows">
            @for (t of todo(); track t.key) {
              <a class="row" [routerLink]="t.link">
                <span class="tile" [class]="'tile ' + t.tone">
                  @if (t.key === 'yellow') { <i class="yellow-card big" aria-hidden="true"></i> } @else { <app-icon [name]="t.icon" /> }
                </span>
                <span class="grow"><span class="name">{{ t.title }}</span><span class="sub">{{ t.sub }}</span></span>
                <app-icon name="chevron" [size]="18" class="muted" />
              </a>
            }
          </div>
        </section>
      }

      <section class="section">
        <div class="section-head"><h2>Prossimo evento</h2></div>
        @if (events.list() === null && !events.error()) {
          <div class="skel" style="height: 260px; border-radius: var(--r-2xl)"></div>
        } @else if (events.next(); as e) {
          <article class="next card flush" [class.sport-beach]="e.sport === 'beach'" [class.sport-indoor]="e.sport === 'indoor'">
            <a class="art" [class.indoor]="e.sport === 'indoor'" [routerLink]="['/evento', e.id]">
              <span class="kind"><app-icon [name]="e.sport === 'beach' ? 'wave' : 'court'" [size]="14" />{{ label[e.sport] }}</span>
              <b class="title">{{ e.title || label[e.sport] }}</b>
              <span class="when">{{ day(e.starts_at) }} · {{ time(e.starts_at) }}</span>
              @if (e.venue_name) { <span class="where"><app-icon name="pin" [size]="14" />{{ e.venue_name }}</span> }
            </a>
            <div class="body">
              <div class="stats">
                <div class="stat"><span class="label">Iscritti</span><span class="value">{{ e.booked }}</span></div>
                <div class="stat"><span class="label">Formato</span><span class="value">{{ e.players_per_team }} vs {{ e.players_per_team }}</span></div>
              </div>
              @if (e.my_status === 'in') {
                <p class="state"><span class="badge positive">Ci sei</span>
                  <span>Sei il {{ e.my_position }}º · {{ (e.my_position ?? 0) <= e.players_per_team * 2 ? 'in campo' : 'extra' }}</span></p>
                <a class="btn block" [routerLink]="['/evento', e.id]">Apri l'evento</a>
              } @else if (closed(e.bookings_close_at)) {
                <p class="state muted">Iscrizioni chiuse.</p>
                <a class="btn block" [routerLink]="['/evento', e.id]">Apri l'evento</a>
              } @else if (session.yellowCard()) {
                <p class="state"><i class="yellow-card" aria-hidden="true"></i>Salda la quota dei campi per iscriverti.</p>
                <a class="btn primary block" routerLink="/conti">Vai ai Conti</a>
              } @else if (session.punishment()) {
                <p class="state muted">Sei in punizione: puoi guardare, ma non iscriverti.</p>
              } @else {
                <p class="state muted">Iscrizioni aperte ancora {{ left(e.bookings_close_at) }}.</p>
                <div class="two">
                  <button class="btn primary" [disabled]="busy()" (click)="book(e.id, true)"><app-icon name="check" [size]="18" />Ci sono</button>
                  @if (e.my_status !== 'out') { <button class="btn" [disabled]="busy()" (click)="book(e.id, false)">Non ci sono</button> }
                  @else { <a class="btn" [routerLink]="['/evento', e.id]">Dettagli</a> }
                </div>
              }
            </div>
          </article>
        } @else {
          <div class="empty">
            <span class="tile"><app-icon name="ball" /></span>
            <b>Nessun evento in programma</b>
            @if (session.isLeader()) {
              <p>Crea il prossimo: tutti ricevono un avviso.</p>
              <a class="btn primary" routerLink="/eventi" [queryParams]="{ nuovo: 1 }"><app-icon name="plus" [size]="18" />Crea un evento</a>
            } @else { <p>Quando un Leader ne crea uno, ti arriva un avviso.</p> }
          </div>
        }
      </section>

      @if (others().length) {
        <section class="section">
          <div class="section-head"><h2>Poi</h2><a class="meta" routerLink="/eventi">Tutti</a></div>
          <div class="rows">@for (e of others(); track e.id) { <app-event-row [event]="e" /> }</div>
        </section>
      }
      @if (events.past()[0]; as last) {
        <section class="section">
          <div class="section-head"><h2>Ultimo evento</h2></div>
          <div class="rows"><app-event-row [event]="last" /></div>
        </section>
      }
    </main>
  `,
  styles: `
    .page-head a { display: inline-flex; border-radius: 999px; text-decoration: none; }
    .tile.warning { background: var(--warning-soft); color: var(--warning); }
    .tile.negative { background: var(--negative-soft); color: var(--negative); }
    .yellow-card.big { width: 16px; height: 22px; transform: rotate(-8deg); }
    .next { overflow: hidden; }
    /* stesso disegno del riquadro dell'evento: testo sul cielo, mare e sabbia come fascia in fondo */
    .art { display: flex; flex-direction: column; gap: 2px; padding: 16px 16px 44px; min-height: 176px; justify-content: flex-end; color: var(--sport-ink); text-decoration: none;
      background:
        radial-gradient(circle at 88% 30%, oklch(0.97 0.06 95 / 90%) 0 18px, transparent 19px),
        linear-gradient(180deg, var(--sport-sky) 0 calc(100% - 30px), var(--sport-sea) calc(100% - 30px) calc(100% - 22px), var(--sport-sand) calc(100% - 22px)); }
    .art.indoor { background:
        linear-gradient(180deg, transparent 0 calc(100% - 20px), var(--court-line) calc(100% - 20px) calc(100% - 17px), transparent calc(100% - 17px)),
        repeating-linear-gradient(90deg, oklch(1 0 0 / 0%) 0 40px, oklch(0 0 0 / 7%) 40px 42px),
        linear-gradient(180deg, var(--sport-sky), var(--sport-sand)); }
    .kind { align-self: flex-start; display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; font-size: 0.75rem; font-weight: 600;
      background: oklch(1 0 0 / 60%); margin-bottom: auto; }
    .title { font-size: 1.375rem; font-weight: 700; letter-spacing: -0.02em; line-height: 1.2; }
    .when { font-weight: 600; text-transform: capitalize; }
    .where { display: inline-flex; align-items: center; gap: 4px; font-size: 0.875rem; font-weight: 500; }
    .body { padding: 16px; display: flex; flex-direction: column; gap: 12px; }
    .body .stat { box-shadow: none; background: var(--muted); padding: 10px 14px; }
    .body .stat .value { font-size: 1.125rem; }
    .state { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 0.9375rem; }
    .two { display: flex; gap: 8px; }
    .two .btn { flex: 1; }
    a.meta { color: var(--primary); text-decoration: none; font-weight: 500; }
  `,
})
export class HomePage implements OnInit {
  protected readonly session = inject(Session);
  protected readonly events = inject(Events);
  private readonly api = inject(Api);
  private readonly toasts = inject(Toasts);
  protected readonly label = SPORT_LABEL;
  protected readonly busy = signal(false);
  private readonly proposals = signal<LeaderProposal[]>([]);

  protected readonly others = computed(() => this.events.upcoming().filter((e) => e.id !== this.events.next()?.id).slice(0, 3));

  protected readonly todo = computed(() => {
    const l: { key: string; icon: string; tone: string; title: string; sub: string; link: string }[] = [];
    const p = this.session.punishment();
    if (p) l.push({ key: 'red', icon: 'card', tone: 'negative', title: 'Sei in punizione',
      sub: (p.ends_at ? `Fino a ${fmtWhen(p.ends_at)}` : 'Fino a nuovo ordine') + (p.reason ? ` · ${p.reason}` : ''), link: '/profilo' });
    if (this.session.yellowCard()) l.push({ key: 'yellow', icon: 'card', tone: 'warning', title: 'Cartellino giallo',
      sub: 'Quota dei campi da saldare: finché non paghi non puoi iscriverti', link: '/conti' });
    if (this.session.isLeader()) {
      const pend = this.session.members().filter((m) => m.pending).length;
      if (pend) l.push({ key: 'pending', icon: 'users', tone: '', title: `${pend} richiest${pend === 1 ? 'a' : 'e'} di ingresso`, sub: 'Da approvare in Gestione', link: '/gestione' });
    }
    const mine = this.proposals().filter((x) => !x.approvals.includes(this.session.uid() ?? '')).length;
    if (mine) l.push({ key: 'prop', icon: 'shield', tone: '', title: `${mine} decision${mine === 1 ? 'e' : 'i'} sui Leader`, sub: 'Serve il tuo sì o il tuo no', link: '/gestione' });
    return l;
  });

  ngOnInit(): void {
    void this.events.load();
    if (this.session.isTrueLeader()) void this.api.openProposals().then((p) => this.proposals.set(p)).catch(() => undefined);
  }

  protected day = fmtDayLong;
  protected time = fmtTime;
  protected closed(iso: string): boolean { return Date.now() >= Date.parse(iso); }
  protected left(iso: string): string { return fmtCountdown(iso).replace(/^tra /, 'per '); }

  protected async book(id: string, inn: boolean): Promise<void> {
    this.busy.set(true);
    try {
      const r = await this.api.book(id, inn);
      haptic();
      this.toasts.show(inn ? (r.extra ? `Ci sei: sei il ${r.position}º, per ora extra.` : `Ci sei: sei il ${r.position}º, in campo.`) : 'Segnato: non ci sei.', inn ? 'ok' : 'info');
      await this.events.load();
    } catch (e) {
      this.toasts.error(errorMessage(e));
      if ((e as { code?: string }).code === 'VBT02') void this.session.refresh();
    } finally {
      this.busy.set(false);
    }
  }
}
