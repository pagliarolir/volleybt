import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { COLOR, TeamColor } from '../core/models';
import { Icon } from '../ui/icon';
import { InfoTip } from '../ui/info-tip';
import { EventStore } from './event-store';

/** Scheda Classifica dell'evento: punti FIPAV, poi quoziente set e quoziente punti. */
@Component({
  selector: 'app-standings-tab',
  imports: [Icon, InfoTip],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (played()) {
      <section class="section">
        <div class="section-head"><h2>Classifica
          <app-info-tip [lines]="info()" /></h2>
          <span class="meta tnum">{{ played() }}/{{ store.games().length }} giocate</span></div>
        <div class="card flush">
          <table>
            <thead>
              <tr>
                <th class="pos" scope="col"><span class="sr-only">Posizione</span></th>
                <th class="team" scope="col">Squadra</th>
                <th scope="col" title="Giocate">G</th>
                <th scope="col" title="Vinte">V</th>
                @if (draws()) { <th scope="col" title="Pari">N</th> }
                <th scope="col" title="Perse">P</th>
                @if (multi()) { <th scope="col" title="Set vinti e persi">Set</th> }
                <th scope="col" title="Punti fatti e subiti" class="wide">+/−</th>
                <th scope="col" title="Punti in classifica" class="pts">Pt</th>
              </tr>
            </thead>
            <tbody>
              @for (s of store.standings(); track s.team_id) {
                <tr [class.lead]="s.rank === 1 && s.played > 0">
                  <td class="pos tnum">{{ s.rank }}</td>
                  <td class="team"><span class="tn"><i class="swatch" [style.background]="hex(s.color)"></i><span>{{ s.name }}</span></span></td>
                  <td class="tnum">{{ s.played }}</td>
                  <td class="tnum">{{ s.won }}</td>
                  @if (draws()) { <td class="tnum">{{ s.drawn }}</td> }
                  <td class="tnum">{{ s.lost }}</td>
                  @if (multi()) { <td class="tnum">{{ s.sets_won }}-{{ s.sets_lost }}</td> }
                  <td class="tnum wide">{{ s.points_won - s.points_lost > 0 ? '+' : '' }}{{ s.points_won - s.points_lost }}</td>
                  <td class="tnum pts">{{ s.points }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      </section>
    } @else {
      <div class="empty">
        <span class="tile"><app-icon name="trophy" /></span>
        <b>Nessun risultato</b>
        <p>La classifica si riempie man mano che i Leader segnano i risultati.</p>
      </div>
    }
  `,
  styles: `
    table { width: 100%; border-collapse: collapse; font-size: 0.875rem; }
    th { font-size: 0.75rem; font-weight: 600; color: var(--muted-fg); text-align: center; padding: 10px 4px; border-bottom: 1px solid var(--border); }
    td { text-align: center; padding: 12px 4px; border-bottom: 1px solid var(--border); }
    tr:last-child td { border-bottom: 0; }
    .pos { width: 32px; padding-left: 12px; color: var(--muted-fg); font-weight: 600; }
    th.team, td.team { text-align: left; }
    td.team { font-weight: 500; }
    .tn { display: flex; align-items: center; gap: 8px; }
    .tn span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 30vw; }
    .pts { font-weight: 700; padding-right: 12px; }
    tr.lead td { background: color-mix(in oklab, var(--primary-soft) 60%, transparent); }
    @media (max-width: 380px) { .wide { display: none; } }
  `,
})
export class StandingsTab {
  protected readonly store = inject(EventStore);
  protected readonly played = computed(() => this.store.games().filter((g) => g.a_points).length);
  protected readonly multi = computed(() => (this.store.event()?.sets_count ?? 1) > 1);
  protected readonly draws = computed(() => (this.store.event()?.sets_count ?? 1) % 2 === 0);
  protected readonly info = computed(() => {
    const n = this.store.event()?.sets_count ?? 1;
    const l = ['3 punti a chi vince, 0 a chi perde.'];
    if (n > 1 && n % 2) l.push(`Al ${n}º set: 2 punti a chi vince e 1 a chi perde.`);
    if (n % 2 === 0) l.push('Set pari: 1 punto a testa.');
    l.push('A pari punti: quoziente set, poi quoziente punti.');
    return l;
  });

  protected hex(c: string): string { return COLOR.get(c as TeamColor)?.hex ?? '#888'; }
}
