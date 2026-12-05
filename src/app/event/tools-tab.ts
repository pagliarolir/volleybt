import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Api, EventInput } from '../core/api';
import { Confirm } from '../core/confirm';
import { fmtWhen } from '../core/format';
import { Session } from '../core/session';
import { errorMessage } from '../core/supabase';
import { Toasts } from '../core/toast';
import { Icon } from '../ui/icon';
import { EventForm } from './event-form';
import { EventStore } from './event-store';

/** Strumenti del Leader: modifica dell'evento, annuncio di squadre e calendario, annullamento ed eliminazione. */
@Component({
  selector: 'app-tools-tab',
  imports: [EventForm, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!session.isLeader()) {
      <div class="empty"><span class="tile"><app-icon name="lock" /></span><b>Solo per i Leader</b></div>
    } @else if (store.event(); as e) {
      <section class="section">
        <div class="section-head"><h2>Annuncio</h2></div>
        <div class="card row-card">
          <span class="tile"><app-icon name="megaphone" /></span>
          <div class="grow">
            <b>Squadre e calendario</b>
            <span class="sub">@if (e.plan_published_at) { Annunciati {{ when(e.plan_published_at) }} } @else { Non ancora annunciati }</span>
          </div>
          <button class="btn sm" [class.primary]="!e.plan_published_at" [disabled]="busy() || !store.teams().length || store.cancelled()" (click)="publish()">
            {{ e.plan_published_at ? 'Riannuncia' : 'Annuncia' }}</button>
        </div>
      </section>

      <section class="section">
        <div class="section-head"><h2>Evento</h2></div>
        <div class="card">
          <app-event-form [event]="e" cta="Salva le modifiche" [busy]="busy()" [err]="err()" (save)="save($event)" />
        </div>
      </section>

      <section class="section">
        <div class="section-head"><h2>Zona pericolosa</h2></div>
        <div class="actions">
          @if (store.cancelled()) {
            <button class="btn" [disabled]="busy()" (click)="restore()"><app-icon name="undo" [size]="18" />Ripristina l'evento</button>
          } @else {
            <button class="btn danger" [disabled]="busy()" (click)="cancel()"><app-icon name="x" [size]="18" />Annulla l'evento</button>
          }
          <button class="btn danger" [disabled]="busy()" (click)="remove()"><app-icon name="trash" [size]="18" />Elimina</button>
        </div>
      </section>
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: 24px; }
    .row-card { display: flex; align-items: center; gap: 12px; }
    .row-card .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; }
    .row-card .sub { font-size: 0.8125rem; color: var(--muted-fg); }
  `,
})
export class ToolsTab {
  protected readonly store = inject(EventStore);
  protected readonly session = inject(Session);
  private readonly api = inject(Api);
  private readonly toasts = inject(Toasts);
  private readonly confirm = inject(Confirm);
  private readonly router = inject(Router);
  protected readonly busy = signal(false);
  protected readonly err = signal<string | null>(null);
  protected readonly when = fmtWhen;

  private async run(fn: () => Promise<unknown>, ok?: string): Promise<boolean> {
    this.busy.set(true);
    try {
      await fn();
      if (ok) this.toasts.show(ok);
      await this.store.reload();
      return true;
    } catch (e) {
      this.toasts.error(errorMessage(e));
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  protected async save(p: EventInput): Promise<void> {
    const e = this.store.event();
    if (!e) return;
    if (p.players_per_team && p.players_per_team < e.players_per_team && this.store.teams().length &&
        !(await this.confirm.ask({ title: `Con ${p.players_per_team} per squadra, chi è oltre il numero diventa jolly. Continuare?`, ok: 'Salva' }))) return;
    this.busy.set(true);
    this.err.set(null);
    try {
      await this.api.updateEvent(e.id, p);
      await this.store.reload();
      this.toasts.show('Evento aggiornato: gli iscritti ricevono un avviso se è cambiato qualcosa di importante');
    } catch (x) {
      this.err.set(errorMessage(x));
    } finally {
      this.busy.set(false);
    }
  }

  protected async publish(): Promise<void> {
    await this.run(async () => {
      const n = await this.api.publishPlan(this.store.id()!);
      this.toasts.show(`Annunciati a ${n} giocator${n === 1 ? 'e' : 'i'}`);
    });
  }

  protected async cancel(): Promise<void> {
    if (!(await this.confirm.ask({ title: 'Annullare l\'evento? Gli iscritti ricevono un avviso.', ok: 'Annulla l\'evento', danger: true }))) return;
    await this.run(() => this.api.cancelEvent(this.store.id()!, null), 'Evento annullato');
  }

  protected async restore(): Promise<void> {
    await this.run(() => this.api.restoreEvent(this.store.id()!), 'Evento ripristinato');
  }

  protected async remove(): Promise<void> {
    if (!(await this.confirm.ask({ title: 'Eliminare l\'evento con iscrizioni, squadre e chat? Non si torna indietro.', ok: 'Elimina', danger: true }))) return;
    this.busy.set(true);
    try {
      await this.api.deleteEvent(this.store.id()!);
      this.toasts.show('Evento eliminato');
      void this.router.navigateByUrl('/eventi');
    } catch (e) {
      this.toasts.error(errorMessage(e));
    } finally {
      this.busy.set(false);
    }
  }
}
