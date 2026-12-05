import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { fmtDayNum, fmtMonthShort, fmtTime, fmtWeekday } from '../core/format';
import { EventRow, SPORT_LABEL } from '../core/models';
import { Icon } from '../ui/icon';

/** Riga di un evento negli elenchi: giorno, tipo, ora e posto, iscritti e la mia risposta. */
@Component({
  selector: 'app-event-row',
  imports: [RouterLink, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let e = event();
    <a class="row" [routerLink]="['/evento', e.id]" [class.sport-beach]="e.sport === 'beach'" [class.sport-indoor]="e.sport === 'indoor'">
      <span class="date" aria-hidden="true"><b class="tnum">{{ dayNum() }}</b><small>{{ month() }}</small></span>
      <span class="grow">
        <span class="name">{{ e.title || label[e.sport] }}</span>
        <span class="sub"><app-icon [name]="e.sport === 'beach' ? 'wave' : 'court'" [size]="14" />{{ weekday() }} {{ time() }}@if (e.venue_name) { · {{ e.venue_name }} }</span>
      </span>
      @if (e.status === 'cancelled') {
        <span class="badge negative">Annullato</span>
      } @else if (e.my_status === 'in') {
        <span class="badge positive">Ci sei</span>
      } @else {
        <span class="count tnum" [attr.aria-label]="e.booked + ' iscritti'"><app-icon name="users" [size]="16" />{{ e.booked }}</span>
      }
    </a>
  `,
  styles: `
    :host { display: block; }
    .date { width: 44px; height: 48px; flex: none; border-radius: var(--r-l); background: var(--primary-soft); color: var(--primary);
      display: flex; flex-direction: column; align-items: center; justify-content: center; line-height: 1; }
    .date b { font-size: 1.125rem; font-weight: 700; }
    .date small { font-size: 0.6875rem; font-weight: 600; text-transform: uppercase; margin-top: 2px; }
    .sub { display: flex; align-items: center; gap: 4px; }
    .sub app-icon { color: var(--primary); }
    .count { display: inline-flex; align-items: center; gap: 4px; font-size: 0.875rem; color: var(--muted-fg); font-weight: 500; }
  `,
})
export class EventRowView {
  readonly event = input.required<EventRow>();
  protected readonly label = SPORT_LABEL;
  protected readonly dayNum = computed(() => fmtDayNum(this.event().starts_at));
  protected readonly month = computed(() => fmtMonthShort(this.event().starts_at));
  protected readonly weekday = computed(() => fmtWeekday(this.event().starts_at).slice(0, 3));
  protected readonly time = computed(() => fmtTime(this.event().starts_at));
}
