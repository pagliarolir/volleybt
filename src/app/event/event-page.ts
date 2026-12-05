import { afterRenderEffect, ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, OnDestroy, signal, untracked, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { Api } from '../core/api';
import { Confirm } from '../core/confirm';
import { fmtCountdown, fmtDayLong, fmtTime, fmtWhen, mapsUrl } from '../core/format';
import { haptic } from '../core/haptics';
import { EASE, loadMotion, motionOk } from '../core/motion';
import { SPORT_LABEL } from '../core/models';
import { Session } from '../core/session';
import { errorMessage } from '../core/supabase';
import { Toasts } from '../core/toast';
import { Icon } from '../ui/icon';
import { EventStore } from './event-store';

/**
 * Pagina dell'evento: in alto il riquadro con sfondo e colori del tipo (sabbia e mare per il beach,
 * parquet per la pallavolo), sotto le schede. Tutta la sezione prende i colori del tipo (.sport-beach / .sport-indoor).
 */
@Component({
  selector: 'app-event-page',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.sport-beach]': "sport() === 'beach'", '[class.sport-indoor]': "sport() === 'indoor'" },
  template: `
    <div class="page">
      @if (store.event(); as e) {
        <header class="hero" [class.indoor]="e.sport === 'indoor'">
          <div class="hero-top">
            <a class="icon-btn back" routerLink="/eventi" aria-label="Tutti gli eventi"><app-icon name="back" /></a>
            <span class="kind"><app-icon [name]="e.sport === 'beach' ? 'wave' : 'court'" [size]="16" />{{ label[e.sport] }}</span>
          </div>
          <h1>{{ e.title || label[e.sport] }}</h1>
          <p class="when">{{ day(e.starts_at) }} · {{ time(e.starts_at) }}</p>
          @if (e.venue_name || e.venue_address) {
            <a class="where" [href]="map()" target="_blank" rel="noopener">
              <app-icon name="pin" [size]="16" /><span>{{ e.venue_name || e.venue_address }}</span>
            </a>
          }
          <!-- in fondo, sulla sabbia (o sul parquet): formato e la propria iscrizione in una riga -->
          <div class="shore">
            <div class="chips">
              <span class="chip">{{ e.players_per_team }} vs {{ e.players_per_team }}</span>
              <span class="chip">{{ setsText() }}</span>
              <span class="chip tnum">{{ store.booked().length }} iscritt{{ store.booked().length === 1 ? 'o' : 'i' }}</span>
            </div>
            <div class="me" aria-live="polite">
              @if (store.cancelled()) {
                <span class="ico bad"><app-icon name="x" [size]="18" /></span>
                <span class="txt"><b>Annullato</b><small>Questo evento non si gioca</small></span>
              } @else if (store.started()) {
                <span class="ico"><app-icon [name]="store.ended() ? 'check' : 'ball'" [size]="18" /></span>
                <span class="txt"><b>{{ store.ended() ? 'Evento concluso' : 'Si sta giocando' }}</b>
                  @if (store.myPosition()) { <small>Eri iscritto</small> }</span>
              } @else if (store.myPosition(); as pos) {
                <span class="ico" [class.ok]="pos <= store.minPlayers()" [class.extra]="pos > store.minPlayers()">
                  <b class="tnum">{{ pos }}</b></span>
                <span class="txt"><b>{{ pos <= store.minPlayers() ? 'Ci sei, in campo' : 'Ci sei, extra' }}</b>
                  <small [title]="'Fino a ' + when(e.bookings_close_at)">{{ store.closed() ? 'Iscrizioni chiuse' : 'Iscrizioni aperte, chiudono ' + countdown(e.bookings_close_at) }}</small></span>
                <button class="btn sm" [disabled]="busy()" (click)="setIn(false)">{{ store.closed() ? 'Mi ritiro' : 'Non vengo' }}</button>
              } @else if (session.punishment()) {
                <span class="ico bad"><app-icon name="alert" [size]="18" /></span>
                <span class="txt"><b>Sei in punizione</b><small>Puoi guardare, ma non iscriverti</small></span>
              } @else if (store.closed()) {
                <span class="ico"><app-icon name="lock" [size]="18" /></span>
                <span class="txt"><b>Iscrizioni chiuse</b><small>Per entrare chiedi a un Leader</small></span>
              } @else if (session.yellowCard()) {
                <span class="ico warn"><i class="yellow-card" aria-hidden="true"></i></span>
                <span class="txt"><b>Cartellino giallo</b><small>Salda i campi per iscriverti</small></span>
                <a class="btn sm" routerLink="/conti">Conti</a>
              } @else {
                <span class="ico"><app-icon name="clock" [size]="18" /></span>
                <span class="txt"><b>{{ store.me()?.status === 'out' ? 'Hai detto di no' : 'Ci sei?' }}</b>
                  <small [title]="'Fino a ' + when(e.bookings_close_at)">Chiudono {{ countdown(e.bookings_close_at) }}</small></span>
                <span class="acts">
                  @if (store.me()?.status !== 'out') {
                    <button class="btn sm" [disabled]="busy()" (click)="setIn(false)" aria-label="Non ci sono">No</button>
                  }
                  <button class="btn sm primary" [disabled]="busy()" (click)="setIn(true)">Ci sono</button>
                </span>
              }
            </div>
          </div>
        </header>

        <nav class="tabs" #tabs aria-label="Sezioni dell'evento" data-lenis-prevent>
          <a routerLink="." [routerLinkActiveOptions]="{ exact: true }" routerLinkActive ariaCurrentWhenActive="page"><app-icon name="users" [size]="18" />Iscritti</a>
          <a routerLink="squadre" routerLinkActive ariaCurrentWhenActive="page"><app-icon name="shirt" [size]="18" />Squadre</a>
          <a routerLink="calendario" routerLinkActive ariaCurrentWhenActive="page"><app-icon name="calendar" [size]="18" />Calendario</a>
          <a routerLink="classifica" routerLinkActive ariaCurrentWhenActive="page"><app-icon name="trophy" [size]="18" />Classifica</a>
          <a routerLink="chat" routerLinkActive ariaCurrentWhenActive="page"><app-icon name="chat" [size]="18" />Chat</a>
          @if (session.isLeader()) {
            <a routerLink="strumenti" routerLinkActive ariaCurrentWhenActive="page"><app-icon name="tools" [size]="18" />Strumenti</a>
          }
        </nav>

        <router-outlet />
      } @else if (store.error()) {
        <div class="empty">
          <span class="tile"><app-icon name="alert" /></span>
          <b>{{ store.error() }}</b>
          <a class="btn" routerLink="/eventi">Tutti gli eventi</a>
        </div>
      } @else {
        <div class="skel" style="height: 228px; border-radius: var(--r-2xl)"></div>
        <div class="skel" style="height: 76px; border-radius: var(--r-2xl)"></div>
        <div class="skel" style="height: 40px; width: 80%"></div>
        <div class="skel" style="height: 280px; border-radius: var(--r-2xl)"></div>
      }
    </div>
  `,
  styles: `
    :host { display: block; }
    .hero { position: relative; overflow: hidden; border-radius: var(--r-2xl); padding: 8px 16px 0; color: var(--sport-ink);
      display: flex; flex-direction: column; gap: 4px; box-shadow: var(--card-shadow);
      /* cielo con il sole; mare e sabbia sono la fascia in fondo (.shore): il testo resta sul cielo */
      background: radial-gradient(circle at 90% 34%, oklch(0.97 0.06 95 / 90%) 0 18px, transparent 19px), var(--sport-sky); }
    /* parquet: listelli su tutto il riquadro, la linea del campo sopra la fascia in fondo */
    .hero.indoor { background:
        repeating-linear-gradient(90deg, oklch(1 0 0 / 0%) 0 46px, oklch(0 0 0 / 7%) 46px 48px),
        linear-gradient(180deg, var(--sport-sky), var(--sport-sand)); }
    .shore { display: flex; flex-direction: column; gap: 12px; margin: 16px -16px 0; padding: 12px 12px 12px;
      background: var(--sport-sand); border-top: 10px solid var(--sport-sea); }
    .hero.indoor .shore { background: transparent; border-top: 3px solid var(--court-line); }
    /* la propria iscrizione: icona, stato in una frase, un'azione */
    .me { display: flex; align-items: center; gap: 12px; min-height: 56px; padding: 8px 8px 8px 10px; border-radius: var(--r-xl);
      background: oklch(1 0 0 / 82%); color: oklch(0.24 0.03 250); }
    .me .ico { flex: none; width: 36px; height: 36px; border-radius: 999px; display: grid; place-items: center;
      background: oklch(0.93 0.015 250); color: oklch(0.4 0.03 250); }
    .me .ico b { font-size: 0.9375rem; font-weight: 700; }
    .me .ico.ok { background: oklch(0.9 0.08 155); color: oklch(0.36 0.1 155); }
    .me .ico.extra { background: oklch(0.92 0.07 85); color: oklch(0.42 0.1 70); }
    .me .ico.bad { background: oklch(0.92 0.05 27); color: oklch(0.48 0.18 27); }
    .me .ico.warn { background: oklch(0.94 0.06 95); }
    .me .txt { flex: 1; min-width: 0; display: flex; flex-direction: column; line-height: 1.25; }
    .me .txt b { font-weight: 600; font-size: 0.9375rem; }
    .me .txt small { font-size: 0.8125rem; color: oklch(0.45 0.02 250); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .me .btn { flex: none; background: oklch(1 0 0); color: oklch(0.24 0.03 250); box-shadow: 0 0 0 1px oklch(0.85 0.01 250); }
    .me .btn.primary { background: var(--primary); color: var(--primary-fg); box-shadow: none; }
    .me .acts { flex: none; display: flex; gap: 6px; }
    .hero-top { display: flex; align-items: center; justify-content: space-between; margin: 0 -8px 4px; }
    .back { color: var(--sport-ink); }
    .back:hover { background: oklch(1 0 0 / 30%); color: var(--sport-ink); }
    .kind { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; font-size: 0.75rem; font-weight: 600;
      background: oklch(1 0 0 / 55%); margin-right: 8px; }
    h1 { font-size: 1.625rem; line-height: 1.15; font-weight: 700; letter-spacing: -0.02em; }
    .when { font-weight: 600; text-transform: capitalize; }
    .where { display: inline-flex; align-items: center; gap: 4px; color: inherit; font-weight: 500; text-decoration: none; width: fit-content; }
    .where span { text-decoration: underline; text-underline-offset: 3px; text-decoration-thickness: 1px; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 4px; }
    .chip { padding: 3px 10px; border-radius: 999px; background: oklch(1 0 0 / 72%); color: oklch(0.25 0.03 240); font-size: 0.8125rem; font-weight: 600; }
  `,
})
export class EventPage implements OnDestroy {
  protected readonly store = inject(EventStore);
  protected readonly session = inject(Session);
  private readonly api = inject(Api);
  private readonly toasts = inject(Toasts);
  private readonly confirm = inject(Confirm);
  readonly id = input.required<string>();

  protected readonly label = SPORT_LABEL;
  protected readonly busy = signal(false);
  protected readonly sport = computed(() => this.store.event()?.sport ?? 'beach');
  protected readonly map = computed(() => {
    const e = this.store.event();
    return e ? e.venue_url || mapsUrl(e.venue_name, e.venue_address) : null;
  });
  protected readonly setsText = computed(() => {
    const e = this.store.event();
    if (!e) return '';
    if (e.sets_count === 1) return `1 set ai ${e.set_points}`;
    return `${e.sets_count % 2 ? 'Al meglio di ' : ''}${e.sets_count} set ai ${e.set_points}`;
  });

  private readonly tabs = viewChild<ElementRef<HTMLElement>>('tabs');
  private readonly url = toSignal(inject(Router).events.pipe(filter((e) => e instanceof NavigationEnd), map((e) => e.urlAfterRedirects)));
  /** la prima volta la scheda attiva si mette in vista e basta; poi scorre, così si vede dove si è andati */
  private tabsPlaced = false;

  constructor() {
    effect(() => {
      const id = this.id();
      untracked(() => this.store.open(id));
    });
    // con sei schede su un telefono la barra scorre: la scheda attiva resta sempre visibile.
    // routerLinkActive segna la scheda attiva in un microtask dopo il disegno: si misura al fotogramma dopo
    afterRenderEffect(() => {
      this.url();
      const nav = this.tabs()?.nativeElement;
      if (!nav) { this.tabsPlaced = false; return; }
      requestAnimationFrame(() => this.showActiveTab(nav));
    });
  }

  private showActiveTab(nav: HTMLElement): void {
    const a = nav.querySelector<HTMLElement>('a[aria-current="page"]');
    if (!a) return;
    const x = nav.scrollLeft + a.getBoundingClientRect().left - nav.getBoundingClientRect().left;
    const left = Math.max(0, Math.min(x - (nav.clientWidth - a.offsetWidth) / 2, nav.scrollWidth - nav.clientWidth));
    const placed = this.tabsPlaced;
    this.tabsPlaced = true;
    if (Math.abs(nav.scrollLeft - left) < 2) return;
    if (placed && motionOk()) void loadMotion().then(({ gsap }) => gsap.to(nav, { scrollLeft: left, duration: 0.35, ease: EASE, overwrite: true }));
    else nav.scrollLeft = left;
  }

  ngOnDestroy(): void {
    this.store.close();
  }

  protected day = fmtDayLong;
  protected time = fmtTime;
  protected when = fmtWhen;
  protected countdown = fmtCountdown;

  protected async setIn(inn: boolean): Promise<void> {
    const e = this.store.event();
    if (!e) return;
    if (!inn && this.store.closed() && this.store.myPosition()) {
      if (!(await this.confirm.ask({ title: 'Ritirarti? Le iscrizioni sono chiuse: per rientrare servirà un Leader.', ok: 'Mi ritiro', danger: true }))) return;
    }
    this.busy.set(true);
    try {
      const r = await this.api.book(e.id, inn);
      haptic();
      if (inn) this.toasts.show(r.extra ? `Ci sei: sei il ${r.position}º, per ora extra.` : `Ci sei: sei il ${r.position}º, in campo.`);
      else this.toasts.show('Segnato: non ci sei.', 'info');
      await this.store.reload();
    } catch (err) {
      this.toasts.error(errorMessage(err));
      if ((err as { code?: string }).code === 'VBT02') void this.session.refresh();
    } finally {
      this.busy.set(false);
    }
  }
}
