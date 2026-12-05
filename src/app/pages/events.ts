import { ChangeDetectionStrategy, Component, ElementRef, inject, OnInit, signal, viewChild } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Api, EventInput } from '../core/api';
import { Events } from '../core/events';
import { Session } from '../core/session';
import { errorMessage } from '../core/supabase';
import { Toasts } from '../core/toast';
import { EventForm } from '../event/event-form';
import { EventRowView } from '../event/event-row';
import { Icon } from '../ui/icon';
import { Sheet } from '../ui/sheet';

/** Eventi: in arrivo e passati. I Leader ne creano di nuovi. */
@Component({
  selector: 'app-events',
  imports: [EventForm, EventRowView, Icon, Sheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="page">
      <header class="page-head">
        <h1>Eventi</h1>
        @if (session.isLeader()) {
          <button class="btn primary sm" (click)="openNew()"><app-icon name="plus" [size]="18" />Nuovo</button>
        }
      </header>

      @if (events.list(); as list) {
        <section class="section">
          <div class="section-head"><h2>In arrivo</h2></div>
          @if (events.upcoming().length) {
            <div class="rows">@for (e of events.upcoming(); track e.id) { <app-event-row [event]="e" /> }</div>
          } @else {
            <div class="empty">
              <span class="tile"><app-icon name="calendar" /></span>
              <b>Nessun evento in programma</b>
              <p>@if (session.isLeader()) { Creane uno: tutti ricevono un avviso. } @else { Quando un Leader ne crea uno, ti arriva un avviso. }</p>
            </div>
          }
        </section>
        @if (events.past().length) {
          <section class="section">
            <div class="section-head"><h2>Passati</h2><span class="meta tnum">{{ events.past().length }}</span></div>
            <div class="rows">@for (e of events.past(); track e.id) { <app-event-row [event]="e" /> }</div>
          </section>
        }
      } @else if (events.error()) {
        <div class="empty"><span class="tile"><app-icon name="alert" /></span><b>{{ events.error() }}</b>
          <button class="btn" (click)="events.load()">Riprova</button></div>
      } @else {
        <div class="skel" style="height: 20px; width: 30%"></div>
        <div class="skel" style="height: 216px; border-radius: var(--r-2xl)"></div>
      }
    </main>

    <dialog #newDlg class="sheet" aria-labelledby="new-t">
      <div class="sheet-head"><h2 id="new-t">Nuovo evento</h2>
        <button class="icon-btn" (click)="newDlg.close()" aria-label="Chiudi"><app-icon name="x" /></button></div>
      <div class="sheet-body">
        @if (formOpen()) { <app-event-form [busy]="busy()" [err]="err()" (save)="create($event)" /> }
      </div>
    </dialog>
  `,
})
export class EventsPage implements OnInit {
  protected readonly events = inject(Events);
  protected readonly session = inject(Session);
  private readonly api = inject(Api);
  private readonly toasts = inject(Toasts);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly newDlg = viewChild.required<ElementRef<HTMLDialogElement>>('newDlg');
  protected readonly busy = signal(false);
  protected readonly err = signal<string | null>(null);
  protected readonly formOpen = signal(false);

  ngOnInit(): void {
    void this.events.load();
    // dalla Home: «Crea un evento»
    if (this.route.snapshot.queryParamMap.has('nuovo') && this.session.isLeader()) queueMicrotask(() => this.openNew());
  }

  protected openNew(): void {
    this.err.set(null);
    this.formOpen.set(true);
    const d = this.newDlg().nativeElement;
    d.addEventListener('close', () => this.formOpen.set(false), { once: true });
    d.showModal();
  }

  protected async create(p: EventInput): Promise<void> {
    this.busy.set(true);
    this.err.set(null);
    try {
      const id = await this.api.createEvent(p);
      this.toasts.show('Evento creato: tutti ricevono un avviso');
      this.newDlg().nativeElement.close();
      void this.events.load();
      await this.router.navigate(['/evento', id]);
    } catch (e) {
      this.err.set(errorMessage(e));
    } finally {
      this.busy.set(false);
    }
  }
}
