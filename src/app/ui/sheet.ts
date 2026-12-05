import { DestroyRef, Directive, ElementRef, inject } from '@angular/core';
import { EASE, loadMotion, motionNow, motionOk } from '../core/motion';

/** sotto questa velocità (px/ms) e sotto un terzo dell'altezza, il foglio lasciato torna su */
const FLICK = 0.6;

/**
 * Comportamento comune dei fogli dal basso (`<dialog class="sheet">`):
 * - si apre salendo e si chiude scendendo (GSAP, ≤ 0,32 s; con «riduci movimento» compare e sparisce e basta);
 * - all'apertura il fuoco va sul foglio, non sulla X di chiusura;
 * - trascinamento in giù quando il contenuto è all'inizio: oltre un terzo dell'altezza o con un colpo veloce si chiude.
 * Elementi che usano il trascinamento per sé: `data-no-sheet-drag`.
 */
@Directive({ selector: 'dialog.sheet' })
export class Sheet {
  private readonly el: HTMLDialogElement = inject(ElementRef<HTMLDialogElement>).nativeElement;
  private closing = false;
  private start: { x: number; y: number; top: boolean } | null = null;
  private dragging = false;
  private dy = 0;
  private last = { y: 0, t: 0, v: 0 };

  constructor() {
    const el = this.el;
    el.tabIndex = -1;
    el.setAttribute('data-lenis-prevent', '');
    const nativeShow = HTMLDialogElement.prototype.showModal;
    el.showModal = () => {
      nativeShow.call(el);
      el.focus({ preventScroll: true });
      if (motionOk()) void loadMotion().then(({ gsap }) => gsap.fromTo(el, { yPercent: 100 }, { yPercent: 0, duration: 0.32, ease: EASE, clearProps: 'transform' }));
    };
    const nativeClose = HTMLDialogElement.prototype.close;
    el.close = (rv?: string) => this.animateClose(() => nativeClose.call(el, rv));

    const onCancel = (e: Event) => { e.preventDefault(); el.close(); };
    // tocco sul velo (fuori dal riquadro): chiude; sul margine interno no
    const onClick = (e: MouseEvent) => {
      if (e.target !== el) return;
      const b = el.getBoundingClientRect();
      if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) el.close();
    };
    const onStart = (e: TouchEvent) => this.touchStart(e);
    const onMove = (e: TouchEvent) => this.touchMove(e);
    const onEnd = () => this.touchEnd();
    el.addEventListener('cancel', onCancel);
    el.addEventListener('click', onClick);
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', onEnd);
    inject(DestroyRef).onDestroy(() => {
      el.removeEventListener('cancel', onCancel);
      el.removeEventListener('click', onClick);
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
    });
  }

  private animateClose(done: () => void): void {
    const el = this.el;
    if (!el.open || this.closing) return;
    const m = motionOk() ? motionNow() : null;
    if (!m) { this.reset(); done(); return; }
    this.closing = true;
    m.gsap.to(el, {
      y: el.offsetHeight, duration: 0.24, ease: EASE,
      onComplete: () => { this.closing = false; this.reset(); done(); },
    });
  }

  private reset(): void {
    const m = motionNow();
    if (m) m.gsap.set(this.el, { clearProps: 'transform' });
    this.el.style.transform = '';
    this.el.style.removeProperty('--sheet-fade');
    this.dragging = false;
    this.start = null;
    this.dy = 0;
  }

  private touchStart(e: TouchEvent): void {
    const t = e.target as Element | null;
    if (!this.el.open || this.closing || e.touches.length !== 1) return;
    if (t?.closest('input[type=range], [data-no-sheet-drag]')) return;
    const p = e.touches[0];
    this.start = { x: p.clientX, y: p.clientY, top: this.atTop(t) };
    this.last = { y: p.clientY, t: e.timeStamp, v: 0 };
  }

  private atTop(t: Element | null): boolean {
    for (let n = t; n && n !== this.el; n = n.parentElement) if (n.scrollTop > 0) return false;
    return this.el.scrollTop <= 0;
  }

  private touchMove(e: TouchEvent): void {
    const s = this.start;
    if (!s) return;
    const p = e.touches[0];
    const dx = p.clientX - s.x, dy = p.clientY - s.y;
    if (!this.dragging) {
      if (!s.top || dy < 0) { this.start = null; return; }
      if (Math.abs(dx) > Math.abs(dy)) { if (Math.abs(dx) > 6) this.start = null; return; }
      e.preventDefault();
      if (dy < 6) return;
      this.dragging = true;
    }
    e.preventDefault();
    this.dy = Math.max(0, dy - 6);
    const dt = e.timeStamp - this.last.t;
    if (dt > 0) this.last = { y: p.clientY, t: e.timeStamp, v: 0.7 * ((p.clientY - this.last.y) / dt) + 0.3 * this.last.v };
    this.el.style.transform = `translateY(${this.dy}px)`;
    this.el.style.setProperty('--sheet-fade', String(Math.max(0.2, 1 - this.dy / (this.el.offsetHeight || 1))));
  }

  private touchEnd(): void {
    const was = this.dragging;
    this.start = null;
    if (!was) return;
    this.dragging = false;
    if (this.dy > this.el.offsetHeight / 3 || this.last.v > FLICK) { this.el.close(); return; }
    // torna su
    this.el.style.removeProperty('--sheet-fade');
    const m = motionOk() ? motionNow() : null;
    if (m) m.gsap.to(this.el, { y: 0, duration: 0.28, ease: EASE, onComplete: () => { this.el.style.transform = ''; } });
    else this.el.style.transform = '';
    this.dy = 0;
  }
}
