import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, effect, inject, input, signal, viewChild } from '@angular/core';
import { motionNow, motionOk, loadMotion } from '../core/motion';
import { Icon } from './icon';

/**
 * Viste una accanto all'altra (come i grafici di Finanze): si passa dall'una all'altra scorrendo di lato
 * o con le due frecce tonde. Gli elementi proiettati sono le viste, tutte larghe quanto il carosello.
 *
 * - Scorrimento nativo con scroll-snap: è il browser a fermarsi all'inizio di una vista.
 * - Le frecce scorrono con GSAP (0,4 s), di colpo con «riduci movimento».
 * - Le viste nascoste sono `inert`: tastiera e lettori di schermo restano su quella visibile.
 *   Cambiano a scorrimento finito, così durante il gesto non cambia nulla della disposizione.
 * - data-lenis-prevent: lo scorrimento di lato è suo, Lenis non lo intercetta.
 */
@Component({
  selector: 'app-carousel',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'region', 'aria-roledescription': 'carosello', '[attr.aria-label]': 'label()' },
  template: `
    <div class="head">
      <div class="where">
        <span class="name">{{ names()[live()] }}</span>
        <span class="dots" aria-hidden="true">
          @for (n of names(); track $index) { <i [class.on]="$index === live()"></i> }
        </span>
        <span class="sr-only" aria-live="polite">{{ names()[index()] }}, {{ index() + 1 }} di {{ names().length }}</span>
      </div>
      <div class="arrows">
        <ng-content select="[carousel-actions]" />
        <button type="button" class="round-btn" (click)="go(index() - 1)" [disabled]="index() === 0" aria-label="Precedente">
          <app-icon name="chevron-left" [size]="20" />
        </button>
        <button type="button" class="round-btn" (click)="go(index() + 1)" [disabled]="index() >= names().length - 1" aria-label="Successiva">
          <app-icon name="chevron" [size]="20" />
        </button>
      </div>
    </div>
    <div #track class="carousel-track" data-lenis-prevent data-no-sheet-drag>
      <ng-content />
    </div>
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
    .head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .where { display: flex; align-items: center; gap: 12px; min-width: 0; }
    .name { font-weight: 600; font-size: 0.9375rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .arrows { display: flex; align-items: center; gap: 8px; flex: none; }
  `,
})
export class Carousel {
  readonly label = input.required<string>();
  /** nome di ogni vista, nello stesso ordine degli elementi proiettati */
  readonly names = input.required<string[]>();
  /** vista da mostrare all'inizio (o quando cambia da fuori) */
  readonly start = input(0);

  /** vista su cui lo scorrimento si è fermato: decide `inert` e frecce */
  protected readonly index = signal(0);
  /** vista più vicina mentre si scorre: solo per nome e pallini */
  protected readonly live = signal(0);
  private readonly track = viewChild.required<ElementRef<HTMLElement>>('track');
  private touching = false;
  private tween: { kill(): void; isActive(): boolean } | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    const destroy = inject(DestroyRef);
    afterNextRender(() => {
      const el = this.track().nativeElement;
      const onScroll = () => {
        if (this.tween?.isActive()) return;
        this.live.set(this.nearest());
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.settle(), 150);
      };
      const onStart = () => { this.touching = true; };
      const onEnd = () => { this.touching = false; clearTimeout(this.timer); this.timer = setTimeout(() => this.settle(), 150); };
      el.addEventListener('scroll', onScroll, { passive: true });
      el.addEventListener('scrollend', () => this.settle());
      el.addEventListener('touchstart', onStart, { passive: true });
      el.addEventListener('touchend', onEnd, { passive: true });
      el.addEventListener('touchcancel', onEnd, { passive: true });
      // rotazione del telefono: resta sulla stessa vista
      let width = el.clientWidth;
      const ro = new ResizeObserver(() => {
        if (el.clientWidth === width) return;
        width = el.clientWidth;
        if (!this.touching && !this.tween?.isActive()) el.scrollLeft = this.index() * width;
      });
      ro.observe(el);
      destroy.onDestroy(() => { ro.disconnect(); clearTimeout(this.timer); this.tween?.kill(); });
      this.jump(this.start());
    });
    // viste aggiunte o tolte, o vista iniziale cambiata da fuori
    effect(() => {
      const n = this.names().length;
      const s = this.start();
      queueMicrotask(() => {
        if (!this.trackOk()) return;
        if (s !== this.index() || this.index() > n - 1) this.jump(Math.min(s, Math.max(0, n - 1)));
        else this.markInert();
      });
    });
  }

  private trackOk(): boolean {
    try { return !!this.track().nativeElement; } catch { return false; }
  }

  private nearest(): number {
    const el = this.track().nativeElement;
    return Math.max(0, Math.min(this.names().length - 1, Math.round(el.scrollLeft / Math.max(1, el.clientWidth))));
  }

  private settle(): void {
    clearTimeout(this.timer);
    if (this.touching || this.tween?.isActive()) return;
    const i = this.nearest();
    this.index.set(i);
    this.live.set(i);
    this.markInert();
  }

  private markInert(): void {
    const kids = this.track().nativeElement.children;
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i] as HTMLElement;
      k.setAttribute('role', 'group');
      k.setAttribute('aria-roledescription', 'vista');
      k.inert = i !== this.index();
    }
  }

  private jump(i: number): void {
    const el = this.track().nativeElement;
    this.index.set(i);
    this.live.set(i);
    el.scrollLeft = i * el.clientWidth;
    this.markInert();
  }

  go(target: number): void {
    const el = this.track().nativeElement;
    const i = Math.max(0, Math.min(this.names().length - 1, target));
    clearTimeout(this.timer);
    this.index.set(i);
    this.live.set(i);
    this.markInert();
    const left = i * el.clientWidth;
    this.tween?.kill();
    if (!motionOk()) { el.scrollLeft = left; return; }
    const run = (gsap: NonNullable<ReturnType<typeof motionNow>>['gsap']) => {
      // lo snap combatterebbe con l'animazione: spento finché scorre, poi torna
      el.style.scrollSnapType = 'none';
      this.tween = gsap.to(el, { scrollLeft: left, duration: 0.4, ease: 'power3.out', onComplete: () => { el.style.scrollSnapType = ''; } });
    };
    const m = motionNow();
    if (m) run(m.gsap);
    else void loadMotion().then((x) => run(x.gsap));
  }
}
