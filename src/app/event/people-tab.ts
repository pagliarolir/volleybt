import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, signal, viewChild } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Api } from '../core/api';
import { Confirm } from '../core/confirm';
import { eur, parseEuro } from '../core/format';
import { COLOR } from '../core/models';
import { Session } from '../core/session';
import { errorMessage } from '../core/supabase';
import { Toasts } from '../core/toast';
import { Avatar } from '../ui/avatar';
import { Icon } from '../ui/icon';
import { InfoTip } from '../ui/info-tip';
import { Sheet } from '../ui/sheet';
import { EventStore } from './event-store';

/** Scheda Iscritti: in campo ed extra nell'ordine di arrivo, chi non c'è, e la spesa dei campi. */
@Component({
  selector: 'app-people-tab',
  imports: [NgTemplateOutlet, FormsModule, RouterLink, Avatar, Icon, InfoTip, Sheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="section">
      <div class="section-head">
        <h2>In campo
          <app-info-tip [lines]="['Conta l\\'ordine di iscrizione: i primi ' + store.minPlayers() + ' fanno due squadre complete.', 'Chi arriva dopo è extra: gioca lo stesso, nelle squadre che fanno i Leader o da jolly.']" /></h2>
        <span class="meta tnum">{{ store.onCourt().length }}/{{ store.minPlayers() }}</span>
      </div>
      @if (store.onCourt().length) {
        <ul class="rows">
          @for (b of store.onCourt(); track b.user_id; let i = $index) {
            <li><ng-container *ngTemplateOutlet="row; context: { id: b.user_id, pos: i + 1 }" /></li>
          }
        </ul>
      } @else {
        <div class="empty">
          <span class="tile"><app-icon name="users" /></span>
          <b>Ancora nessuno</b>
          <p>Il primo che si iscrive apre le danze.</p>
        </div>
      }
    </section>

    @if (store.extras().length) {
      <section class="section">
        <div class="section-head"><h2>Extra</h2><span class="meta tnum">{{ store.extras().length }}</span></div>
        <ul class="rows">
          @for (b of store.extras(); track b.user_id; let i = $index) {
            <li><ng-container *ngTemplateOutlet="row; context: { id: b.user_id, pos: store.minPlayers() + i + 1 }" /></li>
          }
        </ul>
      </section>
    }

    @if (session.isLeader() && !store.cancelled()) {
      <button class="btn soft block" (click)="openAdd()"><app-icon name="plus" [size]="18" />Aggiungi un giocatore</button>
    }

    @if (store.out().length) {
      <section class="section">
        <div class="section-head"><h2>Non ci sono</h2><span class="meta tnum">{{ store.out().length }}</span></div>
        <p class="names muted">
          @for (b of store.out(); track b.user_id; let last = $last) {
            {{ session.name(b.user_id) }}@if (b.withdrew_late) { <span class="late"> (ritirato dopo la chiusura)</span> }@if (!last) {, }
          }
        </p>
      </section>
    }

    @if (store.booked().length) {
      <section class="section">
        <div class="section-head"><h2>Campi
          <app-info-tip [lines]="['Chi ha pagato i campi li divide qui: ognuno trova la sua quota in Conti.', 'Va saldata entro le 12 del giorno dopo l\\'evento, altrimenti arriva il cartellino giallo e non ci si può iscrivere.']" /></h2></div>
        <div class="card fee">
          @if (store.data()?.field_expense; as f) {
            <span class="tile"><app-icon name="euro" /></span>
            <div class="grow">
              <b>{{ eur(f.amount_cents) }} pagati da {{ session.name(f.payer_id) }}</b>
              @if (f.my_share) { <span class="sub">La tua quota: {{ eur(f.my_share) }}</span> }
            </div>
            <a class="btn sm" routerLink="/conti">Conti</a>
          } @else {
            <span class="tile"><app-icon name="euro" /></span>
            <div class="grow"><b>Campi da dividere</b><span class="sub">Chi li ha pagati li divide tra gli iscritti.</span></div>
            @if (!session.punishment()) { <button class="btn sm primary" (click)="openFee()">Dividi</button> }
          }
        </div>
      </section>
    }

    <ng-template #row let-id="id" let-pos="pos">
      <div class="row">
        <span class="pos tnum">{{ pos }}</span>
        <app-avatar [userId]="id" [size]="40" />
        <div class="grow">
          <span class="name">{{ session.name(id) }}@if (id === session.uid()) { <span class="muted"> (tu)</span> }</span>
          @if (store.teamOf().get(id); as t) {
            <span class="sub"><i class="swatch" [style.background]="hex(t.color)"></i> {{ t.name }}</span>
          } @else if (store.teams().length) {
            <span class="sub">Jolly</span>
          } @else if (member(id)?.guest) {
            <span class="sub">Senza account</span>
          }
        </div>
        @if (session.isLeaderId(id)) { <span class="badge primary" title="Leader"><app-icon name="shield" [size]="14" />Leader</span> }
        @if (session.isLeader() && !store.cancelled()) {
          <button class="icon-btn" (click)="openRow(id)" [attr.aria-label]="'Azioni per ' + session.name(id)"><app-icon name="more" /></button>
        }
      </div>
    </ng-template>

    <!-- azioni del Leader su un iscritto -->
    <dialog #rowDlg class="sheet" aria-labelledby="row-t">
      @if (rowFor(); as id) {
        <div class="sheet-head"><h2 id="row-t">{{ session.name(id) }}</h2>
          <button class="icon-btn" (click)="rowDlg.close()" aria-label="Chiudi"><app-icon name="x" /></button></div>
        <div class="sheet-body">
          <p class="muted small">{{ rowIndex() + 1 }}º nell'ordine di iscrizione.</p>
          <div class="list">
            <button class="btn block" [disabled]="busy() || rowIndex() === 0" (click)="move(id, -1)"><app-icon name="arrow-up" [size]="18" />Sposta su</button>
            <button class="btn block" [disabled]="busy() || rowIndex() >= store.booked().length - 1" (click)="move(id, 1)"><app-icon name="arrow-down" [size]="18" />Sposta giù</button>
            <button class="btn block" [disabled]="busy() || rowIndex() === 0" (click)="move(id, 'top')">Metti in cima</button>
            <button class="btn block danger" [disabled]="busy()" (click)="remove(id)"><app-icon name="trash" [size]="18" />Togli dall'evento</button>
          </div>
        </div>
      }
    </dialog>

    <!-- aggiungi un giocatore -->
    <dialog #addDlg class="sheet" aria-labelledby="add-t">
      <div class="sheet-head"><h2 id="add-t">Aggiungi all'evento</h2>
        <button class="icon-btn" (click)="addDlg.close()" aria-label="Chiudi"><app-icon name="x" /></button></div>
      <div class="sheet-body">
        <input class="input" type="search" placeholder="Cerca" [ngModel]="query()" (ngModelChange)="query.set($event)" aria-label="Cerca un giocatore" />
        <ul class="rows">
          @for (m of candidates(); track m.id) {
            <li><button class="row" [disabled]="busy()" (click)="add(m.id)">
              <app-avatar [userId]="m.id" [size]="36" />
              <span class="grow"><span class="name">{{ session.name(m.id) }}</span>@if (m.guest) { <span class="sub">Senza account</span> }</span>
              <app-icon name="plus" [size]="18" />
            </button></li>
          } @empty { <li class="row muted">Nessuno da aggiungere.</li> }
        </ul>
        <form class="form" (ngSubmit)="addGuest()">
          <p class="small muted">Non è nell'app? Crealo: potrai mandargli un invito dalla Gestione.</p>
          <div class="grid2">
            <label class="field"><span>Nome</span><input name="gf" required maxlength="40" [(ngModel)]="guestFirst" /></label>
            <label class="field"><span>Soprannome</span><input name="gn" maxlength="30" [(ngModel)]="guestNick" /></label>
          </div>
          <button class="btn block" type="submit" [disabled]="busy() || !guestFirst.trim()">Crea e iscrivi</button>
        </form>
      </div>
    </dialog>

    <!-- dividi i campi -->
    <dialog #feeDlg class="sheet" aria-labelledby="fee-t">
      <div class="sheet-head"><h2 id="fee-t">Dividi i campi</h2>
        <button class="icon-btn" (click)="feeDlg.close()" aria-label="Chiudi"><app-icon name="x" /></button></div>
      <form class="sheet-body" (ngSubmit)="saveFee()">
        <div class="grid2">
          <label class="field"><span>Totale</span><input name="amt" inputmode="decimal" placeholder="0,00 €" required [ngModel]="feeAmount()" (ngModelChange)="feeAmount.set($event)" /></label>
          <label class="field"><span>Pagati da</span>
            <select name="payer" [(ngModel)]="feePayer">
              @for (b of store.booked(); track b.user_id) { <option [value]="b.user_id">{{ session.name(b.user_id) }}</option> }
            </select></label>
        </div>
        <div class="field">
          <span>Tra chi dividere <small class="muted">({{ feeUsers().size }}{{ feeEach() ? ', ' + eur(feeEach()!) + ' a testa' : '' }})</small></span>
          <ul class="rows">
            @for (b of store.booked(); track b.user_id) {
              <li><label class="row check">
                <input type="checkbox" [checked]="feeUsers().has(b.user_id)" (change)="toggleFee(b.user_id)" />
                <span class="grow">{{ session.name(b.user_id) }}</span>
              </label></li>
            }
          </ul>
        </div>
        @if (feeErr()) { <p class="err" role="alert">{{ feeErr() }}</p> }
        <button class="btn primary block" type="submit" [disabled]="busy()">Aggiungi ai Conti</button>
      </form>
    </dialog>
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: 24px; }
    .pos { width: 22px; text-align: right; font-size: 0.8125rem; color: var(--muted-fg); font-weight: 600; flex: none; }
    .sub { display: flex; align-items: center; gap: 6px; }
    .names { padding: 0 4px; font-size: 0.875rem; }
    .late { font-size: 0.8125rem; }
    .fee { display: flex; align-items: center; gap: 12px; }
    .fee .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; }
    .fee .sub { font-size: 0.8125rem; color: var(--muted-fg); }
    .list { display: flex; flex-direction: column; gap: 8px; }
    .row.check { min-height: 48px; }
    .rows { max-height: 46dvh; overflow: auto; }
  `,
})
export class PeopleTab {
  protected readonly store = inject(EventStore);
  protected readonly session = inject(Session);
  private readonly api = inject(Api);
  private readonly toasts = inject(Toasts);
  private readonly confirm = inject(Confirm);
  private readonly rowDlg = viewChild.required<ElementRef<HTMLDialogElement>>('rowDlg');
  private readonly addDlg = viewChild.required<ElementRef<HTMLDialogElement>>('addDlg');
  private readonly feeDlg = viewChild.required<ElementRef<HTMLDialogElement>>('feeDlg');

  protected readonly eur = eur;
  protected readonly busy = signal(false);
  protected readonly rowFor = signal<string | null>(null);
  protected readonly rowIndex = computed(() => this.store.booked().findIndex((b) => b.user_id === this.rowFor()));
  protected readonly query = signal('');
  protected guestFirst = '';
  protected guestNick = '';
  protected readonly feeAmount = signal('');
  protected feePayer = '';
  protected readonly feeUsers = signal(new Set<string>());
  protected readonly feeErr = signal<string | null>(null);
  protected readonly feeEach = computed(() => {
    const c = parseEuro(this.feeAmount());
    const n = this.feeUsers().size;
    return c && n ? Math.ceil(c / n) : null;
  });

  protected readonly candidates = computed(() => {
    const inn = new Set(this.store.booked().map((b) => b.user_id));
    const q = this.query().trim().toLocaleLowerCase('it');
    return this.session.activeMembers()
      .filter((m) => !inn.has(m.id))
      .filter((m) => !q || `${m.first_name} ${m.last_name ?? ''} ${m.nickname ?? ''}`.toLocaleLowerCase('it').includes(q));
  });

  protected member(id: string) { return this.session.memberMap().get(id); }
  protected hex(c: string) { return COLOR.get(c as never)?.hex ?? '#888'; }

  protected openRow(id: string): void {
    this.rowFor.set(id);
    this.rowDlg().nativeElement.showModal();
  }

  protected openAdd(): void {
    this.query.set('');
    this.addDlg().nativeElement.showModal();
  }

  protected openFee(): void {
    this.feeAmount.set('');
    this.feePayer = this.store.booked().some((b) => b.user_id === this.session.uid()) ? this.session.uid()! : this.store.booked()[0]?.user_id ?? '';
    this.feeUsers.set(new Set(this.store.booked().map((b) => b.user_id)));
    this.feeErr.set(null);
    this.feeDlg().nativeElement.showModal();
  }

  protected toggleFee(id: string): void {
    const s = new Set(this.feeUsers());
    if (s.has(id)) s.delete(id); else s.add(id);
    this.feeUsers.set(s);
  }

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

  protected async move(id: string, dir: -1 | 1 | 'top'): Promise<void> {
    const ids = this.store.booked().map((b) => b.user_id);
    const i = ids.indexOf(id);
    let after: string | null;
    if (dir === 'top') after = null;
    else if (dir === -1) after = i >= 2 ? ids[i - 2] : null;
    else after = ids[i + 1] ?? null;
    if (dir === 1 && !after) return;
    await this.run(() => this.api.moveBooking(this.store.id()!, id, after));
  }

  protected async remove(id: string): Promise<void> {
    if (!(await this.confirm.ask({ title: `Togliere ${this.session.name(id)} dall'evento?`, ok: 'Togli', danger: true }))) return;
    if (await this.run(() => this.api.leaderBook(this.store.id()!, id, false), 'Tolto dall\'evento')) this.rowDlg().nativeElement.close();
  }

  protected async add(id: string): Promise<void> {
    if (await this.run(() => this.api.leaderBook(this.store.id()!, id, true), `${this.session.name(id)} è iscritto`)) this.addDlg().nativeElement.close();
  }

  protected async addGuest(): Promise<void> {
    const first = this.guestFirst.trim();
    if (!first) return;
    const ok = await this.run(async () => {
      const id = await this.api.createGuest(first, null, this.guestNick.trim() || null);
      await this.session.refresh();
      await this.api.leaderBook(this.store.id()!, id, true);
    }, `${first} è iscritto`);
    if (ok) { this.guestFirst = ''; this.guestNick = ''; this.addDlg().nativeElement.close(); }
  }

  protected async saveFee(): Promise<void> {
    const cents = parseEuro(this.feeAmount());
    if (!cents) { this.feeErr.set('Scrivi il totale, ad esempio 40 o 42,50.'); return; }
    this.feeErr.set(null);
    const ok = await this.run(() => this.api.payAddExpense('Campi', cents, this.feePayer, [...this.feeUsers()], this.store.id()), 'Campi aggiunti ai Conti');
    if (ok) this.feeDlg().nativeElement.close();
  }
}
