/**
 * Animazioni con GSAP (scelta del proprietario, vedi CLAUDE.md).
 * GSAP non sta nel pacchetto iniziale: si scarica dopo l'avvio, quando l'app è libera (app.ts),
 * e comunque alla prima animazione. Le animazioni non partono mai al primo disegno e con «riduci movimento»
 * non partono affatto: chi chiama controlla `motionOk()` prima.
 */
import type { gsap as Gsap } from 'gsap';
import type { Flip as GsapFlip } from 'gsap/Flip';

export interface Motion {
  gsap: typeof Gsap;
  Flip: typeof GsapFlip;
}

/** la curva unica dell'app (--ease in styles.scss: cubic-bezier(0.22, 1, 0.36, 1)) */
export const EASE = 'vbt';
/** uscita veloce (prima metà del giro degli strumenti) */
export const EASE_IN = 'vbt-in';

let loading: Promise<Motion> | null = null;
let ready: Motion | null = null;

export function motionOk(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: no-preference)').matches;
}

/** scarica GSAP (una volta sola) */
export function loadMotion(): Promise<Motion> {
  loading ??= Promise.all([import('gsap'), import('gsap/Flip'), import('gsap/CustomEase')]).then(([g, f, c]) => {
    g.gsap.registerPlugin(f.Flip, c.CustomEase);
    c.CustomEase.create(EASE, '0.22,1,0.36,1');
    c.CustomEase.create(EASE_IN, '0.4,0,1,1');
    g.gsap.defaults({ ease: EASE, duration: 0.32 });
    ready = { gsap: g.gsap, Flip: f.Flip };
    return ready;
  });
  return loading;
}

/** GSAP se è già pronto, altrimenti null (e intanto lo scarica): per le misure che vanno prese subito, come in Flip */
export function motionNow(): Motion | null {
  if (!ready) void loadMotion();
  return ready;
}
