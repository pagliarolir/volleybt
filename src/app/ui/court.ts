import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { Session } from '../core/session';
import { Avatar } from './avatar';

/**
 * Posti in una metà campo, senza ruoli: solo disposti a vista. y = 0 è la rete.
 * Due file come nella pallavolo: davanti (vicino alla rete) e dietro.
 */
export const SLOTS: Record<number, [number, number][]> = {
  2: [[0.3, 0.5], [0.7, 0.5]],
  3: [[0.5, 0.3], [0.24, 0.72], [0.76, 0.72]],
  4: [[0.3, 0.3], [0.7, 0.3], [0.3, 0.74], [0.7, 0.74]],
  5: [[0.18, 0.28], [0.5, 0.28], [0.82, 0.28], [0.32, 0.74], [0.68, 0.74]],
  6: [[0.18, 0.28], [0.5, 0.28], [0.82, 0.28], [0.18, 0.74], [0.5, 0.74], [0.82, 0.74]],
};

export function slotsFor(n: number): [number, number][] {
  return SLOTS[Math.max(2, Math.min(6, n))];
}

/**
 * Metà campo di una squadra: sabbia (beach) o parquet (pallavolo), con i giocatori ai loro posti.
 * I colori vengono dalla sezione dell'evento (.sport-beach / .sport-indoor in styles.scss).
 * `flip`: la rete in basso (la squadra di sopra in un campo intero).
 */
@Component({
  selector: 'app-court-half',
  imports: [Avatar],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.flip]': 'flip()', '[class.indoor]': 'indoor()', '[style.--team]': 'color()', '[style.--team-ink]': 'ink()' },
  template: `
    <div class="court" role="group" [attr.aria-label]="label()">
      @if (indoor()) { <i class="attack" aria-hidden="true"></i> }
      @for (s of spots(); track $index) {
        <button type="button" class="spot" [class.filled]="!!s.id" [class.sel]="!!s.id && s.id === selected()"
                [style.left.%]="s.x * 100" [style.top.%]="(flip() ? 1 - s.y : s.y) * 100"
                [disabled]="!editable() && !s.id" (click)="tap.emit($index)"
                [attr.aria-label]="s.id ? session.name(s.id) : 'Posto libero'" [attr.aria-pressed]="editable() && !!s.id ? s.id === selected() : null">
          @if (s.id) {
            <span class="ring"><app-avatar [userId]="s.id" [size]="photo()" /></span>
            <span class="name">{{ session.name(s.id) }}</span>
          } @else {
            <span class="disc" aria-hidden="true">{{ editable() ? '+' : '' }}</span>
          }
        </button>
      }
    </div>
  `,
  styles: `
    :host { display: block; padding: 12px; background: var(--court-edge); }
    :host(.flip) { padding-bottom: 0; }
    :host(:not(.flip)) { padding-top: 0; }
    .court { position: relative; aspect-ratio: 1 / 1; max-height: 340px; margin: 0 auto; background: var(--court);
      box-shadow: inset 0 0 0 2px var(--court-line); }
    :host(:not(.flip)) .court { box-shadow: inset 2px 0 0 var(--court-line), inset -2px 0 0 var(--court-line), inset 0 -2px 0 var(--court-line); }
    :host(.flip) .court { box-shadow: inset 2px 0 0 var(--court-line), inset -2px 0 0 var(--court-line), inset 0 2px 0 var(--court-line); }
    /* linea dei 3 metri (solo pallavolo) */
    .attack { position: absolute; left: 0; right: 0; top: 33.3%; height: 2px; background: var(--court-line); opacity: 0.8; }
    :host(.flip) .attack { top: auto; bottom: 33.3%; }
    .spot { position: absolute; transform: translate(-50%, -50%); display: flex; flex-direction: column; align-items: center; gap: 4px;
      width: 76px; padding: 0; border: 0; background: none; color: var(--sport-ink); cursor: pointer; }
    .spot:disabled { cursor: default; }
    .ring { display: grid; place-items: center; border-radius: 999px; padding: 3px; background: var(--team); box-shadow: 0 2px 6px oklch(0 0 0 / 25%); }
    .spot.sel .ring { outline: 3px solid var(--fg); outline-offset: 2px; }
    .name { max-width: 100%; padding: 1px 8px; border-radius: 999px; background: var(--team); color: var(--team-ink);
      font-size: 0.75rem; font-weight: 600; line-height: 1.4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .disc { width: 44px; height: 44px; border-radius: 999px; display: grid; place-items: center; font-size: 1.25rem; font-weight: 500;
      border: 2px dashed color-mix(in oklab, var(--sport-ink) 45%, transparent); color: var(--sport-ink); }
  `,
})
export class CourtHalf {
  protected readonly session = inject(Session);
  /** giocatori in ordine; null = posto libero. La lunghezza è il numero di posti. */
  readonly players = input.required<(string | null)[]>();
  readonly color = input('#888');
  readonly ink = input('#fff');
  readonly label = input('Metà campo');
  readonly flip = input(false);
  readonly indoor = input(false);
  readonly editable = input(false);
  readonly selected = input<string | null>(null);
  readonly tap = output<number>();

  protected readonly photo = computed(() => (this.players().length > 4 ? 40 : 46));
  protected readonly spots = computed(() => {
    const p = this.players();
    return slotsFor(p.length).map(([x, y], i) => ({ x, y, id: p[i] ?? null }));
  });
}
