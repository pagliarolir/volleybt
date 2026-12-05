import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { EventInput } from '../core/api';
import { fromLocalInput, toLocalInput } from '../core/format';
import { Sport, VEvent } from '../core/models';
import { Session } from '../core/session';
import { InfoTip } from '../ui/info-tip';

/** Modulo dell'evento (creazione e modifica): tipo, quando, formato, set e campo. */
@Component({
  selector: 'app-event-form',
  imports: [FormsModule, InfoTip],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="form" (ngSubmit)="submit()">
      <div class="field">
        <span>Si gioca a</span>
        <div class="seg" role="group" aria-label="Tipo di evento">
          <button type="button" [attr.aria-pressed]="sport() === 'beach'" (click)="sport.set('beach')">Beach volley</button>
          <button type="button" [attr.aria-pressed]="sport() === 'indoor'" (click)="sport.set('indoor')">Pallavolo</button>
        </div>
      </div>
      <label class="field"><span>Titolo <small class="muted">(facoltativo)</small></span>
        <input name="title" maxlength="60" [(ngModel)]="title" placeholder="Es. Torneo di fine estate" /></label>
      <label class="field"><span>Giorno e ora</span>
        <input name="when" type="datetime-local" required [(ngModel)]="when" /></label>
      <label class="field"><span>Durata</span>
        <select name="dur" [(ngModel)]="duration">
          @for (d of durations; track d) { <option [ngValue]="d">{{ dur(d) }}</option> }
        </select></label>
      @if (closeText(); as c) { <p class="hint small muted">{{ c }}</p> }

      <div class="field">
        <span class="lbl">Giocatori per squadra
          <app-info-tip [lines]="['Servono almeno due squadre complete: chi si iscrive dopo è extra.', 'Le squadre le fate voi Leader dopo la chiusura delle iscrizioni, quante ne volete.']" /></span>
        <div class="seg" role="group" aria-label="Giocatori per squadra">
          @for (n of [2, 3, 4, 5, 6]; track n) {
            <button type="button" [attr.aria-pressed]="ppt() === n" (click)="ppt.set(n)">{{ n }} vs {{ n }}</button>
          }
        </div>
      </div>
      <div class="field">
        <span class="lbl">Set per partita
          <app-info-tip [lines]="['Con 3 o 5 set si gioca al meglio: vince chi arriva prima a 2 o 3.', 'Con 2 o 4 set si giocano tutti, e si può pareggiare.']" /></span>
        <div class="seg" role="group" aria-label="Set per partita">
          @for (n of [1, 2, 3, 4, 5]; track n) {
            <button type="button" [attr.aria-pressed]="sets() === n" (click)="sets.set(n)">{{ n }}</button>
          }
        </div>
      </div>
      <div class="field">
        <span>Punti per set</span>
        <div class="seg" role="group" aria-label="Punti per set">
          @for (n of [15, 21, 25]; track n) {
            <button type="button" [attr.aria-pressed]="points() === n" (click)="points.set(n)">{{ n }}</button>
          }
        </div>
      </div>
      <div class="field">
        <span class="lbl">Campi
          <app-info-tip [lines]="['Automatico: un campo, due con almeno 4 squadre.']" /></span>
        <div class="seg" role="group" aria-label="Campi">
          <button type="button" [attr.aria-pressed]="courts() === null" (click)="courts.set(null)">Automatico</button>
          <button type="button" [attr.aria-pressed]="courts() === 1" (click)="courts.set(1)">1 campo</button>
          <button type="button" [attr.aria-pressed]="courts() === 2" (click)="courts.set(2)">2 campi</button>
        </div>
      </div>

      <label class="field"><span>Dove</span>
        <input name="venue" maxlength="80" [(ngModel)]="venue" placeholder="Nome del posto" /></label>
      <label class="field"><span>Indirizzo</span>
        <input name="address" maxlength="160" [(ngModel)]="address" autocomplete="street-address" /></label>
      <label class="field"><span>Link alla mappa <small class="muted">(facoltativo)</small></span>
        <input name="url" maxlength="300" inputmode="url" [(ngModel)]="url" placeholder="https://" /></label>

      @if (err()) { <p class="err" role="alert">{{ err() }}</p> }
      <button class="btn primary block" type="submit" [disabled]="busy()">{{ cta() }}</button>
    </form>
  `,
  styles: `
    .lbl { display: flex; align-items: center; gap: 2px; font-size: 0.875rem; font-weight: 500; }
    .hint { margin-top: -8px; }
  `,
})
export class EventForm {
  private readonly session = inject(Session);
  /** evento da modificare; senza, un evento nuovo con i valori del gruppo */
  readonly event = input<VEvent | null>(null);
  readonly cta = input('Crea evento');
  readonly busy = input(false);
  readonly err = input<string | null>(null);
  readonly save = output<EventInput>();

  protected readonly durations = [60, 90, 120, 150, 180, 240, 300, 360];
  protected readonly sport = signal<Sport>('beach');
  protected readonly ppt = signal(3);
  protected readonly sets = signal(1);
  protected readonly points = signal(15);
  protected readonly courts = signal<1 | 2 | null>(null);
  protected title = '';
  protected when = '';
  protected duration = 120;
  protected venue = '';
  protected address = '';
  protected url = '';
  private readonly whenSig = signal('');

  protected readonly closeText = computed(() => {
    const h = this.session.settings()?.booking_close_hours ?? 48;
    return h ? `Le iscrizioni si chiudono ${h} ore prima dell'inizio.` : 'Le iscrizioni restano aperte fino all\'inizio.';
  });

  constructor() {
    effect(() => {
      const e = this.event();
      const s = this.session.settings();
      if (e) {
        this.sport.set(e.sport); this.ppt.set(e.players_per_team); this.sets.set(e.sets_count); this.points.set(e.set_points);
        this.courts.set(e.courts); this.title = e.title ?? ''; this.when = toLocalInput(e.starts_at); this.duration = e.duration_min;
        this.venue = e.venue_name ?? ''; this.address = e.venue_address ?? ''; this.url = e.venue_url ?? '';
      } else {
        this.sport.set(s?.default_sport ?? 'beach'); this.ppt.set(s?.default_players_per_team ?? 3);
        this.duration = s?.default_duration_min ?? 120;
        this.venue = s?.venue_name ?? ''; this.address = s?.venue_address ?? ''; this.url = s?.venue_url ?? '';
        if (!this.when) this.when = toLocalInput(nextSaturday());
      }
      if (!this.durations.includes(this.duration)) this.durations.push(this.duration);
      this.whenSig.set(this.when);
    });
  }

  protected dur(min: number): string {
    const h = Math.floor(min / 60), m = min % 60;
    return h ? `${h} or${h === 1 ? 'a' : 'e'}${m ? ` e ${m} min` : ''}` : `${m} min`;
  }

  protected submit(): void {
    if (!this.when) return;
    this.save.emit({
      sport: this.sport(), title: this.title.trim() || null, starts_at: fromLocalInput(this.when), duration_min: this.duration,
      players_per_team: this.ppt(), sets_count: this.sets(), set_points: this.points(), courts: this.courts(),
      venue_name: this.venue.trim() || null, venue_address: this.address.trim() || null, venue_url: this.url.trim() || null,
    });
  }
}

/** proposta per un evento nuovo: sabato prossimo alle 16 */
function nextSaturday(): string {
  const d = new Date();
  d.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7 || 7));
  d.setHours(16, 0, 0, 0);
  return d.toISOString();
}
