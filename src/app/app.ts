import { afterNextRender, afterRenderEffect, ChangeDetectionStrategy, Component, computed, ElementRef, inject, viewChild, viewChildren } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { EASE, loadMotion, motionNow, motionOk } from './core/motion';
import { Network } from './core/network';
import { Session } from './core/session';
import { SmoothScroll } from './core/smooth-scroll';
import { Theme } from './core/theme';
import { Toasts } from './core/toast';
import { Unread } from './core/unread';
import { ConfirmView } from './ui/confirm';
import { Icon } from './ui/icon';
import { UpdateNotice } from './ui/update-notice';

interface Tab { path: string; label: string; icon: string; match: string[] }

const TABS: Tab[] = [
  { path: '/', label: 'Home', icon: 'home', match: [] },
  { path: '/eventi', label: 'Eventi', icon: 'calendar', match: ['/eventi', '/evento'] },
  { path: '/conti', label: 'Conti', icon: 'wallet', match: ['/conti'] },
  { path: '/avvisi', label: 'Avvisi', icon: 'bell', match: ['/avvisi'] },
  { path: '/profilo', label: 'Profilo', icon: 'user', match: ['/profilo', '/gestione'] },
];

/** pagine senza barra: chi non è ancora dentro */
const NO_TABS = ['/accesso', '/in-attesa', '/nuova-password', '/invito'];

/**
 * App shell: il documento non scorre mai, scorre solo `.app-scroller`; la barra in basso è l'ultimo elemento della colonna.
 * Niente transizioni tra le pagine: cambia la pagina e basta. L'unico movimento è la pillola della barra, che scivola
 * sulla voce toccata (GSAP), così si vede dove si è andati.
 */
@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, Icon, ConfirmView, UpdateNotice],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="app-scroller" #scroller>
      <router-outlet />
    </div>

    @if (showTabs()) {
      <nav class="tabbar" aria-label="Sezioni" #bar>
        <span class="pill" #pill aria-hidden="true"></span>
        @for (t of tabs; track t.path; let i = $index) {
          <a #item [routerLink]="t.path" [attr.aria-current]="active() === i ? 'page' : null" (click)="tapped(i)">
            <span class="ico"><app-icon [name]="t.icon" [size]="22" />
              @if (t.path === '/avvisi' && unread.count()) { <i class="dot" aria-hidden="true"></i> }
            </span>
            <span class="lbl">{{ t.label }}@if (t.path === '/avvisi' && unread.count()) { <span class="sr-only">({{ unread.count() }} da leggere)</span> }</span>
          </a>
        }
      </nav>
    }

    <div class="net" [class.no-tabs]="!showTabs()" role="status" aria-live="polite">
      @if (!network.online()) {
        <p class="net-bar off"><app-icon name="alert" [size]="18" /> Sei offline: quello che vedi potrebbe non essere aggiornato</p>
      } @else if (network.back()) {
        <p class="net-bar on"><app-icon name="check" [size]="18" /> Di nuovo online</p>
      }
    </div>

    <app-confirm />

    <div class="toasts" [class.no-tabs]="!showTabs()" [class.above-net]="!network.online() || network.back()" role="status" aria-live="polite">
      <app-update-notice />
      @for (t of toasts.items(); track t.id) {
        <button class="toast" [class.error]="t.tone === 'error'" [class.info]="t.tone === 'info'" (click)="toasts.dismiss(t.id)">
          @if (t.tone === 'ok') { <app-icon name="check" [size]="18" /> } @else if (t.tone === 'error') { <app-icon name="alert" [size]="18" /> }
          <span>{{ t.text }}</span>
        </button>
      }
    </div>
  `,
  styles: `
    /* colonna alta quanto l'area visibile (100dvh: nell'app installata su iPhone 100vh è più alto dello schermo) */
    :host { position: fixed; inset: 0 0 auto 0; height: 100%; height: 100dvh; max-height: 100%;
      display: flex; flex-direction: column; overflow: hidden; overflow: clip; }
    .app-scroller { position: relative; flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column;
      overflow-y: auto; overflow-x: hidden; overscroll-behavior-y: contain; -webkit-overflow-scrolling: touch; }

    .tabbar { flex: none; position: relative; z-index: 2; display: flex; height: var(--tabbar-total); padding: 0 6px var(--tabbar-pad);
      background: color-mix(in oklch, var(--card) 92%, transparent); backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px);
      box-shadow: 0 -1px 0 var(--border); }
    .tabbar a { position: relative; z-index: 1; flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: center; justify-content: flex-start;
      gap: 2px; padding-top: 7px; text-decoration: none; color: var(--muted-fg); font-size: 0.6875rem; font-weight: 500; }
    .tabbar a[aria-current='page'] { color: var(--primary); font-weight: 600; }
    .tabbar a:focus-visible { outline-offset: -2px; border-radius: var(--r-l); }
    .ico { position: relative; display: grid; place-items: center; width: 52px; height: 28px; }
    /* pillola dietro l'icona attiva: posizione e larghezza da --x e --w (vedi place()) */
    .pill { position: absolute; z-index: 0; top: 7px; left: 0; height: 28px; width: var(--w, 52px); border-radius: 999px;
      background: var(--primary-soft); transform: translateX(var(--x, -200px)); pointer-events: none; }
    .dot { position: absolute; top: 2px; right: 12px; width: 9px; height: 9px; border-radius: 50%; background: var(--negative);
      box-shadow: 0 0 0 2px var(--card); }
    .lbl { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

    .toasts { position: absolute; z-index: 60; left: 12px; right: 12px; bottom: calc(var(--tabbar-total) + 12px);
      display: flex; flex-direction: column; align-items: center; gap: 8px; pointer-events: none; }
    .toasts.no-tabs { bottom: calc(env(safe-area-inset-bottom, 0px) + 12px); }
    .toasts.above-net { bottom: calc(var(--tabbar-total) + 60px); }
    .toast { pointer-events: auto; appearance: none; border: 0; cursor: pointer; max-width: 520px; display: inline-flex; align-items: center; gap: 8px;
      padding: 11px 16px; border-radius: var(--r-xl); background: var(--fg); color: var(--bg); font-size: 0.875rem; font-weight: 500; line-height: 1.35;
      text-align: left; box-shadow: 0 10px 30px -8px oklch(0 0 0 / 35%); }
    .toast app-icon { flex: none; }
    .toast.error { background: var(--negative); color: oklch(0.99 0 0); }

    .net { position: absolute; z-index: 55; left: 0; right: 0; bottom: var(--tabbar-total); pointer-events: none; }
    .net.no-tabs { bottom: env(safe-area-inset-bottom, 0px); }
    .net-bar { display: flex; align-items: center; justify-content: center; gap: 8px; min-height: 36px; padding: 8px 16px;
      font-size: 0.8125rem; font-weight: 600; text-align: center; }
    .net-bar app-icon { flex: none; }
    .net-bar.off { background: var(--fg); color: var(--bg); }
    .net-bar.on { background: var(--positive); color: oklch(0.99 0 0); }
  `,
})
export class App {
  private readonly router = inject(Router);
  private readonly session = inject(Session);
  protected readonly toasts = inject(Toasts);
  protected readonly network = inject(Network);
  protected readonly unread = inject(Unread);
  private readonly smooth = inject(SmoothScroll);
  /** applica il tema scelto nel Profilo */
  private readonly theme = inject(Theme);

  protected readonly tabs = TABS;
  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  private readonly bar = viewChild<ElementRef<HTMLElement>>('bar');
  private readonly pill = viewChild<ElementRef<HTMLElement>>('pill');
  private readonly items = viewChildren<ElementRef<HTMLElement>>('item');

  private readonly url = toSignal(
    this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map((e) => (e as NavigationEnd).urlAfterRedirects.split(/[?#]/)[0])),
    { initialValue: '/' },
  );

  protected readonly showTabs = computed(() => {
    const u = this.url();
    const p = this.session.profile();
    return !!this.session.auth() && !!p?.active && !p.pending && !NO_TABS.some((x) => u.startsWith(x));
  });

  protected readonly active = computed(() => {
    const u = this.url();
    const i = TABS.findIndex((t) => t.match.some((m) => u === m || u.startsWith(m + '/')));
    return i < 0 ? (u === '/' ? 0 : -1) : i;
  });

  /** la pillola scivola solo dopo un tocco sulla barra; all'avvio, al ridimensionamento e con i link interni si sposta e basta */
  private slide = false;
  private placed = false;

  constructor() {
    afterNextRender(() => this.smooth.start());

    afterRenderEffect(() => {
      const i = this.active();
      const pill = this.pill()?.nativeElement;
      const items = this.items();
      if (!pill || !items.length) { this.placed = false; return; }
      this.place(pill, items[i]?.nativeElement ?? null);
    });

    afterNextRender(() => {
      const ro = new ResizeObserver(() => {
        const pill = this.pill()?.nativeElement;
        if (pill) { this.slide = false; this.place(pill, this.items()[this.active()]?.nativeElement ?? null); }
      });
      // la barra compare dopo l'accesso: si osserva tutto lo shell
      ro.observe(this.scroller()!.nativeElement);
    });

    // pagina nuova: si riparte dall'alto; tra le schede dello stesso evento si resta dove si è
    let last = '';
    this.router.events.pipe(filter((e) => e instanceof NavigationEnd)).subscribe((e) => {
      const path = (e as NavigationEnd).urlAfterRedirects.split(/[?#]/)[0];
      const sameEvent = last.startsWith('/evento/') && last.split('/')[2] === path.split('/')[2];
      if (last && path !== last && !sameEvent) this.scroller()?.nativeElement.scrollTo({ top: 0 });
      last = path;
    });

    // GSAP si scarica quando l'app è libera, non al primo disegno
    afterNextRender(() => {
      const idle = (globalThis as { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 1200));
      idle(() => { if (motionOk()) void loadMotion(); });
    });
  }

  protected tapped(i: number): void {
    if (i !== this.active()) this.slide = true;
  }

  private place(pill: HTMLElement, target: HTMLElement | null): void {
    const bar = this.bar()?.nativeElement;
    if (!bar || !target) { pill.style.opacity = '0'; return; }
    const ico = target.querySelector<HTMLElement>('.ico') ?? target;
    const x = ico.getBoundingClientRect().left - bar.getBoundingClientRect().left;
    const w = ico.offsetWidth;
    pill.style.opacity = '1';
    const m = motionNow();
    m?.gsap.killTweensOf(pill);
    if (this.slide && this.placed && m && motionOk()) {
      m.gsap.to(pill, { '--x': `${x}px`, '--w': `${w}px`, duration: 0.42, ease: EASE });
    } else {
      pill.style.setProperty('--x', `${x}px`);
      pill.style.setProperty('--w', `${w}px`);
    }
    this.slide = false;
    this.placed = true;
  }
}
