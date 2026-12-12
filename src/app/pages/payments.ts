import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, OnInit, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api } from '../core/api';
import { Confirm } from '../core/confirm';
import { eur, fmtDate, fmtWhen, parseEuro } from '../core/format';
import { PayMethod, PayMethods, PayOverview, PayPart, PayRelay, PayTransfer } from '../core/models';
import { Session } from '../core/session';
import { errorMessage } from '../core/supabase';
import { Toasts } from '../core/toast';
import { Avatar } from '../ui/avatar';
import { Icon } from '../ui/icon';
import { InfoTip } from '../ui/info-tip';
import { Sheet } from '../ui/sheet';

const METHOD_LABEL: Record<PayMethod, string> = { satispay: 'Satispay', paypal: 'PayPal', iban: 'bonifico', cash: 'contanti' };

/** Link PayPal.me con l'importo già scritto (senza valuta: così l'app di PayPal lo mostra). */
function paypalLink(user: string, cents: number): string {
  const amount = cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
  return `https://paypal.me/${encodeURIComponent(user)}/${amount}`;
}
/** +393331234567 → +39 333 123 4567 */
function phoneGroups(p: string): string {
  const m = /^(\+39)(\d{3})(\d{3})(\d+)$/.exec(p);
  return m ? `${m[1]} ${m[2]} ${m[3]} ${m[4]}` : p;
}

/** Conti alla Splitwise: chi deve a chi, spese, conferme, dati di pagamento (anche Satispay). */
@Component({
  selector: 'app-payments',
  imports: [FormsModule, Avatar, Icon, InfoTip, Sheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="page">
      <header class="page-head">
        <h1>Conti</h1>
        <button class="btn primary sm" (click)="openExpense()" [disabled]="!!session.punishment()"><app-icon name="plus" [size]="18" />Spesa</button>
      </header>

      @if (data(); as d) {
        @if (session.yellowCard()) {
          <div class="card alert">
            <i class="yellow-card big" aria-hidden="true"></i>
            <div class="grow"><b>Cartellino giallo</b>
              <span class="sub">La quota dei campi non è stata saldata entro le 12 del giorno dopo l'evento: finché non è confermata non puoi iscriverti.</span></div>
          </div>
        }

        <div class="stats">
          <div class="stat"><span class="label">Devi</span><span class="value" [class.negative]="owe() > 0">{{ eur(owe()) }}</span></div>
          <div class="stat"><span class="label">Ti devono</span><span class="value" [class.positive]="owed() > 0">{{ eur(owed()) }}</span></div>
        </div>

        @if (toConfirm().length) {
          <section class="section">
            <div class="section-head"><h2>Da confermare</h2></div>
            <ul class="rows">
              @for (s of toConfirm(); track s.id) {
                <li class="row">
                  <app-avatar [userId]="s.from_id" [size]="40" />
                  <div class="grow"><b>{{ session.name(s.from_id) }} dice di averti dato {{ eur(s.amount_cents) }}</b>
                    <span class="sub">Con {{ method(s.method) }} · {{ when(s.created_at) }}@if (s.to_id !== d.me) { · a {{ session.name(s.to_id) }} }</span></div>
                </li>
                <li class="row acts">
                  <button class="btn sm" [disabled]="busy()" (click)="decide(s.id, false)">Non li ho ricevuti</button>
                  <button class="btn sm primary" [disabled]="busy()" (click)="decide(s.id, true)">Confermo</button>
                </li>
              }
            </ul>
          </section>
        }

        <section class="section">
          <div class="section-head"><h2>Da pagare <app-info-tip [lines]="['Se devi a Marco e Marco deve a Luca, paghi direttamente Luca: i conti si uniscono solo così.', 'Se due persone si devono soldi a vicenda, si scalano e resta la differenza.']" /></h2></div>
          @if (myDebts().length) {
            <ul class="rows">
              @for (t of myDebts(); track t.to_id) {
                <li class="row">
                  <app-avatar [userId]="t.to_id" [size]="40" />
                  <div class="grow"><b>A {{ session.name(t.to_id) }}</b>
                    @if (waiting(t.to_id); as w) { <span class="sub">Hai segnato {{ eur(w) }}: aspetta la conferma</span> }
                    @else if (fieldDebt() && t.amount_cents) { <span class="sub">Con la quota dei campi</span> }
                    @if (merged(t)) {
                      <ul class="parts" [attr.aria-label]="'Da cosa vengono i ' + eur(t.amount_cents)">
                        @for (p of t.parts; track $index) { <li><b class="tnum">{{ eur(p.amount_cents) }}</b> {{ p.via.length ? 'che dovevi a ' + session.name(p.via[0]) : 'che gli dovevi' }}</li> }
                      </ul>
                    }</div>
                  <b class="amt tnum negative">{{ eur(t.amount_cents) }}</b>
                  <button class="btn sm primary" [disabled]="!!waiting(t.to_id)" (click)="openPay(t)">Salda</button>
                </li>
              }
            </ul>
          } @else {
            <p class="none muted">Non devi niente a nessuno.</p>
          }
        </section>

        <section class="section">
          <div class="section-head"><h2>Da ricevere</h2></div>
          @if (myCredits().length) {
            <ul class="rows">
              @for (t of myCredits(); track t.from_id) {
                <li class="row">
                  <app-avatar [userId]="t.from_id" [size]="40" />
                  <div class="grow"><b>Da {{ session.name(t.from_id) }}</b>
                    @if (hasCard(t.from_id)) { <span class="sub"><i class="yellow-card" aria-hidden="true"></i> Cartellino giallo</span> }
                    @if (merged(t)) {
                      <ul class="parts" [attr.aria-label]="'Da cosa vengono i ' + eur(t.amount_cents)">
                        @for (p of t.parts; track $index) { <li><b class="tnum">{{ eur(p.amount_cents) }}</b> {{ p.via.length ? 'che ti doveva ' + session.name(p.via[p.via.length - 1]) : 'che ti doveva' }}</li> }
                      </ul>
                    }</div>
                  <b class="amt tnum positive">{{ eur(t.amount_cents) }}</b>
                  <button class="icon-btn" (click)="openCredit(t)" [attr.aria-label]="'Azioni per ' + session.name(t.from_id)"><app-icon name="more" /></button>
                </li>
              }
            </ul>
          } @else {
            <p class="none muted">Nessuno ti deve soldi.</p>
          }
        </section>

        @if (relays().length) {
          <section class="section">
            <div class="section-head"><h2>Al posto tuo <app-info-tip [lines]="['Chi ti doveva dei soldi li dà direttamente a chi li dovevi tu.', 'Così tu non devi niente a nessuno per questi importi, e nessuno li deve a te.']" /></h2></div>
            <ul class="rows">
              @for (r of relays(); track $index) {
                <li class="row">
                  <app-avatar [userId]="r.from_id" [size]="40" />
                  <div class="grow"><b>{{ session.name(r.from_id) }} dà {{ eur(r.amount_cents) }} a {{ session.name(r.to_id) }}</b>
                    <span class="sub wrap">{{ session.name(r.prev) }} li doveva a te, tu a {{ session.name(r.next) }}</span></div>
                </li>
              }
            </ul>
          </section>
        }

        @if (d.boss && others().length) {
          <section class="section">
            <div class="section-head"><h2>Tra gli altri <app-info-tip [lines]="['Da Leader vedi tutti i debiti e puoi segnare un pagamento a nome di altri.']" /></h2></div>
            <ul class="rows">
              @for (t of others(); track t.from_id + t.to_id) {
                <li class="row">
                  <div class="grow"><b>{{ session.name(t.from_id) }} → {{ session.name(t.to_id) }}</b>
                    @if (hasCard(t.from_id)) { <span class="sub"><i class="yellow-card" aria-hidden="true"></i> Cartellino giallo</span> }
                    @if (t.pending_cents) { <span class="sub"><app-icon name="clock" [size]="14" /> {{ eur(t.pending_cents) }} da confermare</span> }
                    @if (merged(t)) {
                      <ul class="parts" [attr.aria-label]="'Da cosa vengono i ' + eur(t.amount_cents)">
                        @for (p of t.parts; track $index) { <li><b class="tnum">{{ eur(p.amount_cents) }}</b> {{ chainText(t, p) }}</li> }
                      </ul>
                    }</div>
                  <b class="amt tnum">{{ eur(t.amount_cents) }}</b>
                  <button class="btn sm" [disabled]="busy()" (click)="markOthers(t)">Pagato</button>
                </li>
              }
            </ul>
          </section>
        }

        @if (myPending().length) {
          <section class="section">
            <div class="section-head"><h2>In attesa di conferma</h2></div>
            <ul class="rows">
              @for (s of myPending(); track s.id) {
                <li class="row"><app-icon name="clock" class="muted" />
                  <div class="grow"><b>{{ eur(s.amount_cents) }} a {{ session.name(s.to_id) }}</b><span class="sub">Con {{ method(s.method) }} · {{ when(s.created_at) }}</span></div></li>
              }
            </ul>
          </section>
        }

        <section class="section">
          <div class="section-head"><h2>Spese</h2>
            @if (d.expenses.length) { <button class="btn ghost sm" (click)="clearExpenses()">Pulisci</button> }</div>
          @if (d.expenses.length) {
            <ul class="rows">
              @for (x of d.expenses; track x.id) {
                <li class="row">
                  <span class="tile"><app-icon [name]="x.event_id ? 'court' : 'euro'" [size]="20" /></span>
                  <div class="grow"><b>{{ x.title }}</b>
                    <span class="sub">{{ eur(x.amount_cents) }} pagati da {{ session.name(x.payer_id) }} · {{ date(x.created_at) }}@if (share(x); as s) { · tua quota {{ eur(s) }} }</span></div>
                  @if (canDelete(x)) {
                    <button class="icon-btn" (click)="deleteExpense(x.id, x.title)" aria-label="Togli la spesa"><app-icon name="trash" [size]="18" /></button>
                  }
                </li>
              }
            </ul>
          } @else {
            <p class="none muted">Nessuna spesa. I campi di un evento si dividono dalla pagina dell'evento.</p>
          }
        </section>

        <section class="section">
          <div class="section-head"><h2>I tuoi dati di pagamento
            <app-info-tip [lines]="['Li vede solo chi ti deve dei soldi, per pagarti.', 'Satispay: il numero di telefono collegato all\\'app.', 'PayPal: il nome del tuo link paypal.me.', 'L\\'IBAN si mostra intero solo a chi deve pagarti.']" /></h2></div>
          <form class="card form" (ngSubmit)="saveMethods()">
            <label class="field"><span>Satispay</span><input name="sp" inputmode="tel" autocomplete="tel" placeholder="333 123 4567" [(ngModel)]="m.satispay" /></label>
            <label class="field"><span>PayPal.me</span><input name="pp" autocapitalize="off" placeholder="nome" [(ngModel)]="m.paypal" /></label>
            <label class="field"><span>IBAN</span><input name="ib" autocapitalize="characters" [(ngModel)]="m.iban" /></label>
            <label class="field"><span>Intestatario</span><input name="ho" [(ngModel)]="m.holder" autocomplete="name" /></label>
            <button class="btn block" type="submit" [disabled]="busy()">Salva i dati</button>
          </form>
        </section>

        @if (d.history.length) {
          <section class="section">
            <div class="section-head"><h2>Storico</h2><button class="btn ghost sm" (click)="clearHistory()">Pulisci</button></div>
            <ul class="rows">
              @for (s of d.history; track s.id) {
                <li class="row">
                  <app-icon [name]="s.status === 'confirmed' ? 'check' : 'x'" [class]="s.status === 'confirmed' ? 'positive' : 'negative'" />
                  <div class="grow"><b>{{ session.name(s.from_id) }} → {{ session.name(s.to_id) }}</b>
                    <span class="sub">{{ method(s.method) }} · {{ date(s.decided_at || s.created_at) }}{{ s.status === 'rejected' ? ' · rifiutato' : '' }}</span></div>
                  <b class="amt tnum">{{ eur(s.amount_cents) }}</b>
                </li>
              }
            </ul>
          </section>
        }
      } @else if (err()) {
        <div class="empty"><span class="tile"><app-icon name="alert" /></span><b>{{ err() }}</b><button class="btn" (click)="load()">Riprova</button></div>
      } @else {
        <div class="stats"><div class="skel" style="height: 74px; border-radius: var(--r-2xl)"></div><div class="skel" style="height: 74px; border-radius: var(--r-2xl)"></div></div>
        <div class="skel" style="height: 20px; width: 30%"></div>
        <div class="skel" style="height: 120px; border-radius: var(--r-2xl)"></div>
      }
    </main>

    <!-- salda un debito -->
    <dialog #payDlg class="sheet" aria-labelledby="pay-t">
      @if (paying(); as p) {
        <div class="sheet-head"><h2 id="pay-t">Paga {{ session.name(p.to_id) }}</h2>
          <button class="icon-btn" (click)="payDlg.close()" aria-label="Chiudi"><app-icon name="x" /></button></div>
        <div class="sheet-body">
          <label class="field"><span>Importo</span><input class="tnum big" inputmode="decimal" [ngModel]="payAmount()" (ngModelChange)="payAmount.set($event)" /></label>
          @let mm = methodsOf(p.to_id);
          @if (mm?.satispay; as sp) {
            <div class="way">
              <span class="tile"><app-icon name="phone" [size]="20" /></span>
              <div class="grow"><b>Satispay</b><span class="sub tnum">{{ phone(sp) }}</span></div>
              <button class="btn sm primary" (click)="satispay(sp)">Salda</button>
            </div>
          }
          @if (mm?.paypal; as pp) {
            <div class="way">
              <span class="tile"><app-icon name="wallet" [size]="20" /></span>
              <div class="grow"><b>PayPal</b><span class="sub">paypal.me/{{ pp }}</span></div>
              <a class="btn sm" [href]="paypal(pp)" target="_blank" rel="noopener" (click)="chosen.set('paypal')">Apri</a>
            </div>
          }
          @if (mm?.iban) {
            <div class="way">
              <span class="tile"><app-icon name="bank" [size]="20" /></span>
              <div class="grow"><b>Bonifico</b><span class="sub tnum">{{ iban() || mm!.iban }}</span>@if (mm!.holder) { <span class="sub">{{ mm!.holder }}</span> }</div>
              <button class="btn sm" (click)="copyIban(p.to_id)">Copia</button>
            </div>
          }
          @if (!mm?.satispay && !mm?.paypal && !mm?.iban) {
            <p class="small muted">{{ session.name(p.to_id) }} non ha ancora messo i suoi dati di pagamento.</p>
            <button class="btn block" [disabled]="busy()" (click)="ask(p.to_id)">Chiediglieli</button>
          }
          <div class="field">
            <span>Come hai pagato?</span>
            <div class="seg" role="group" aria-label="Metodo">
              @for (k of methods; track k) {
                <button type="button" [attr.aria-pressed]="chosen() === k" (click)="chosen.set(k)">{{ label(k) }}</button>
              }
            </div>
          </div>
          @if (payErr()) { <p class="err" role="alert">{{ payErr() }}</p> }
          <button class="btn primary block" [disabled]="busy()" (click)="markPaid()">Ho pagato</button>
          <p class="small muted">{{ session.name(p.to_id) }} riceve un avviso e conferma.</p>
        </div>
      }
    </dialog>

    <!-- chi mi deve -->
    <dialog #creditDlg class="sheet" aria-labelledby="cr-t">
      @if (crediting(); as c) {
        <div class="sheet-head"><h2 id="cr-t">{{ session.name(c.from_id) }} ti deve {{ eur(c.amount_cents) }}</h2>
          <button class="icon-btn" (click)="creditDlg.close()" aria-label="Chiudi"><app-icon name="x" /></button></div>
        <div class="sheet-body">
          <button class="btn block" [disabled]="busy()" (click)="remind(c.from_id)"><app-icon name="bell" [size]="18" />Manda un promemoria</button>
          <div class="field"><span>Ti ha già pagato?</span>
            <div class="seg" role="group" aria-label="Metodo">
              @for (k of methods; track k) { <button type="button" [attr.aria-pressed]="chosen() === k" (click)="chosen.set(k)">{{ label(k) }}</button> }
            </div></div>
          <button class="btn primary block" [disabled]="busy()" (click)="markReceived(c)">Segna che ho ricevuto {{ eur(c.amount_cents) }}</button>
        </div>
      }
    </dialog>

    <!-- nuova spesa -->
    <dialog #expDlg class="sheet" aria-labelledby="exp-t">
      <div class="sheet-head"><h2 id="exp-t">Nuova spesa</h2>
        <button class="icon-btn" (click)="expDlg.close()" aria-label="Chiudi"><app-icon name="x" /></button></div>
      <form class="sheet-body" (ngSubmit)="addExpense()">
        <label class="field"><span>Per cosa</span><input name="t" maxlength="80" required [(ngModel)]="exp.title" placeholder="Es. Palloni nuovi" /></label>
        <div class="grid2">
          <label class="field"><span>Totale</span><input name="a" inputmode="decimal" required placeholder="0,00 €" [(ngModel)]="exp.amount" /></label>
          <label class="field"><span>Pagata da</span>
            <select name="p" [(ngModel)]="exp.payer">@for (m of session.activeMembers(); track m.id) { <option [value]="m.id">{{ session.name(m.id) }}</option> }</select></label>
        </div>
        <div class="field"><span>Tra chi dividere <small class="muted">({{ expUsers().size }})</small></span>
          <ul class="rows split">
            @for (m of session.activeMembers(); track m.id) {
              <li><label class="row check"><input type="checkbox" [checked]="expUsers().has(m.id)" (change)="toggleExp(m.id)" /><span class="grow">{{ session.name(m.id) }}</span></label></li>
            }
          </ul></div>
        @if (expErr()) { <p class="err" role="alert">{{ expErr() }}</p> }
        <button class="btn primary block" type="submit" [disabled]="busy()">Aggiungi</button>
      </form>
    </dialog>
  `,
  styles: `
    .alert { display: flex; align-items: flex-start; gap: 12px; background: var(--warning-soft); box-shadow: none; }
    .alert .grow { display: flex; flex-direction: column; gap: 2px; }
    .alert .sub { font-size: 0.875rem; }
    .yellow-card.big { width: 18px; height: 24px; transform: rotate(-8deg); margin: 2px 4px; }
    .row .grow b { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .row .sub { display: flex; align-items: center; gap: 6px; }
    .amt { font-weight: 600; white-space: nowrap; }
    .row .sub.wrap { display: block; white-space: normal; }
    /* da cosa viene un importo unito, sotto il nome */
    .parts { list-style: none; margin: 4px 0 0; padding-left: 8px; border-left: 2px solid var(--border); display: grid; gap: 4px; font-size: 0.8125rem; color: var(--muted-fg); }
    .parts b { color: var(--fg); font-weight: 500; }
    .acts { justify-content: flex-end; min-height: 0; padding-top: 0; }
    .none { padding: 0 4px; font-size: 0.875rem; }
    .way { display: flex; align-items: center; gap: 12px; padding: 12px; border-radius: var(--r-xl); background: var(--muted); }
    .way .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; }
    .way .sub { font-size: 0.8125rem; color: var(--muted-fg); overflow-wrap: anywhere; }
    .big { font-size: 1.5rem; font-weight: 600; }
    .split { max-height: 40dvh; overflow: auto; }
    .row.check { min-height: 48px; }
  `,
})
export class PaymentsPage implements OnInit {
  protected readonly session = inject(Session);
  private readonly api = inject(Api);
  private readonly toasts = inject(Toasts);
  private readonly confirm = inject(Confirm);
  private readonly payDlg = viewChild.required<ElementRef<HTMLDialogElement>>('payDlg');
  private readonly creditDlg = viewChild.required<ElementRef<HTMLDialogElement>>('creditDlg');
  private readonly expDlg = viewChild.required<ElementRef<HTMLDialogElement>>('expDlg');

  protected readonly eur = eur;
  protected readonly when = fmtWhen;
  protected readonly date = fmtDate;
  protected readonly phone = phoneGroups;
  protected readonly methods: PayMethod[] = ['satispay', 'paypal', 'iban', 'cash'];
  protected readonly data = signal<PayOverview | null>(null);
  protected readonly err = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected m = { satispay: '', paypal: '', iban: '', holder: '' };

  protected readonly paying = signal<PayTransfer | null>(null);
  protected readonly payAmount = signal('');
  protected readonly chosen = signal<PayMethod>('satispay');
  protected readonly iban = signal<string | null>(null);
  protected readonly payErr = signal<string | null>(null);
  protected readonly crediting = signal<PayTransfer | null>(null);
  protected exp = { title: '', amount: '', payer: '' };
  protected readonly expUsers = signal(new Set<string>());
  protected readonly expErr = signal<string | null>(null);

  protected readonly myDebts = computed(() => (this.data()?.transfers ?? []).filter((t) => t.from_id === this.data()!.me));
  protected readonly myCredits = computed(() => (this.data()?.transfers ?? []).filter((t) => t.to_id === this.data()!.me));
  protected readonly others = computed(() => (this.data()?.transfers ?? []).filter((t) => t.from_id !== this.data()!.me && t.to_id !== this.data()!.me));
  /** i debiti in cui sto in mezzo: qualcuno paga al posto mio chi doveva ricevere da me */
  protected readonly relays = computed<PayRelay[]>(() => {
    const d = this.data();
    const out: PayRelay[] = [];
    for (const t of d?.transfers ?? []) {
      for (const p of t.parts ?? []) {
        const chain = [t.from_id, ...p.via, t.to_id], i = chain.indexOf(d!.me);
        if (i > 0 && i < chain.length - 1) out.push({ from_id: t.from_id, to_id: t.to_id, amount_cents: p.amount_cents, prev: chain[i - 1], next: chain[i + 1] });
      }
    }
    return out;
  });
  /** importo unito: più pezzi, o un debito girato da chi stava in mezzo */
  protected merged(t: PayTransfer): boolean {
    const p = t.parts ?? [];
    return p.length > 1 || p.some((x) => x.via.length > 0);
  }
  /** «che Paolo doveva a Marco e Marco a Luca» */
  protected chainText(t: PayTransfer, p: PayPart): string {
    const c = [t.from_id, ...p.via, t.to_id].map((x) => this.session.name(x));
    const hops = c.slice(1).map((to, i) => (i === 0 ? `${c[0]} doveva a ${to}` : `${c[i]} a ${to}`));
    return 'che ' + (hops.length > 1 ? `${hops.slice(0, -1).join(', ')} e ${hops[hops.length - 1]}` : hops[0]);
  }
  protected readonly owe = computed(() => this.myDebts().reduce((s, t) => s + t.amount_cents, 0));
  protected readonly owed = computed(() => this.myCredits().reduce((s, t) => s + t.amount_cents, 0));
  protected readonly fieldDebt = computed(() => (this.data()?.field_debt_cents ?? 0) > 0);
  protected readonly toConfirm = computed(() => {
    const d = this.data();
    return (d?.pending ?? []).filter((s) => s.to_id === d!.me || (d!.boss && s.from_id !== d!.me));
  });
  protected readonly myPending = computed(() => (this.data()?.pending ?? []).filter((s) => s.from_id === this.data()!.me));

  ngOnInit(): void {
    void this.load();
  }

  async load(): Promise<void> {
    try {
      const d = await this.api.payOverview();
      this.data.set(d);
      this.err.set(null);
      const mine = d.methods.find((x) => x.user_id === d.me);
      this.m = { satispay: mine?.satispay ?? '', paypal: mine?.paypal ?? '', iban: mine?.iban ?? '', holder: mine?.holder ?? '' };
    } catch (e) {
      this.err.set(errorMessage(e));
    }
  }

  protected method(k: PayMethod): string { return METHOD_LABEL[k] ?? k; }
  protected label(k: PayMethod): string { return k === 'iban' ? 'Bonifico' : k === 'cash' ? 'Contanti' : METHOD_LABEL[k]; }
  protected methodsOf(id: string): PayMethods | undefined { return this.data()?.methods.find((x) => x.user_id === id); }
  protected waiting(to: string): number | null { return this.myPending().find((s) => s.to_id === to)?.amount_cents ?? null; }
  protected hasCard(id: string): boolean { return !!this.data()?.cards.some((c) => c.user_id === id); }
  protected paypal(user: string): string { return paypalLink(user, parseEuro(this.payAmount()) ?? this.paying()?.amount_cents ?? 0); }
  protected share(x: { payer_id: string; shares: { user_id: string; amount_cents: number }[] }): number | null {
    const me = this.data()?.me;
    if (!me || x.payer_id === me) return null;
    return x.shares.find((s) => s.user_id === me)?.amount_cents ?? null;
  }
  protected canDelete(x: { created_by: string | null }): boolean {
    return !this.session.punishment() && (x.created_by === this.data()?.me || !!this.data()?.boss);
  }

  private async run(fn: () => Promise<unknown>, ok?: string): Promise<boolean> {
    this.busy.set(true);
    try {
      await fn();
      if (ok) this.toasts.show(ok);
      await this.load();
      void this.session.refresh().catch(() => undefined);   // il giallo può essere sparito
      return true;
    } catch (e) {
      this.toasts.error(errorMessage(e));
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  protected openPay(t: PayTransfer): void {
    const mm = this.methodsOf(t.to_id);
    this.paying.set(t);
    this.payAmount.set((t.amount_cents / 100).toFixed(2).replace('.', ','));
    this.chosen.set(mm?.satispay ? 'satispay' : mm?.paypal ? 'paypal' : mm?.iban ? 'iban' : 'cash');
    this.iban.set(null);
    this.payErr.set(null);
    this.payDlg().nativeElement.showModal();
  }

  /** Satispay: copia numero e importo, poi apre l'app (sul telefono) */
  protected async satispay(number: string): Promise<void> {
    const cents = parseEuro(this.payAmount()) ?? this.paying()?.amount_cents ?? 0;
    this.chosen.set('satispay');
    const text = `${number} ${eur(cents)}`;
    try {
      await navigator.clipboard.writeText(text);
      this.toasts.show(`Copiato: ${phoneGroups(number)} · ${eur(cents)}`, 'info', 4500);
    } catch {
      this.toasts.show(`Numero ${phoneGroups(number)} · ${eur(cents)}`, 'info', 6000);
    }
    if (matchMedia('(pointer: coarse)').matches) setTimeout(() => { location.href = 'satispay://'; }, 300);
  }

  protected async copyIban(to: string): Promise<void> {
    try {
      const full = this.iban() ?? (await this.api.payRevealIban(to));
      if (!full) return;
      this.iban.set(full.replace(/(.{4})/g, '$1 ').trim());
      this.chosen.set('iban');
      await navigator.clipboard.writeText(full);
      this.toasts.show('IBAN copiato', 'info');
    } catch (e) {
      this.toasts.error(errorMessage(e));
    }
  }

  protected async ask(to: string): Promise<void> {
    await this.run(() => this.api.payAskMethods(to), `Chiesto a ${this.session.name(to)}`);
  }

  protected async markPaid(): Promise<void> {
    const t = this.paying();
    const cents = parseEuro(this.payAmount());
    if (!t) return;
    if (!cents) { this.payErr.set('Scrivi un importo valido.'); return; }
    if (await this.run(() => this.api.payMarkPaid(t.to_id, cents, this.chosen()), `Segnato: ${this.session.name(t.to_id)} deve confermare`)) {
      this.payDlg().nativeElement.close();
    }
  }

  protected openCredit(t: PayTransfer): void {
    this.crediting.set(t);
    this.chosen.set('cash');
    this.creditDlg().nativeElement.showModal();
  }

  protected async remind(from: string): Promise<void> {
    if (await this.run(() => this.api.payRemind(from), 'Promemoria mandato')) this.creditDlg().nativeElement.close();
  }

  protected async markReceived(t: PayTransfer): Promise<void> {
    if (await this.run(() => this.api.payMarkPaid(this.data()!.me, t.amount_cents, this.chosen(), t.from_id), 'Pagamento registrato')) {
      this.creditDlg().nativeElement.close();
    }
  }

  protected async markOthers(t: PayTransfer): Promise<void> {
    if (!(await this.confirm.ask({ title: `${this.session.name(t.from_id)} ha dato ${eur(t.amount_cents)} a ${this.session.name(t.to_id)}?`, ok: 'Sì, segna' }))) return;
    await this.run(() => this.api.payMarkPaid(t.to_id, t.amount_cents, 'cash', t.from_id), 'Pagamento registrato');
  }

  protected async decide(id: number, ok: boolean): Promise<void> {
    if (!ok && !(await this.confirm.ask({ title: 'Segnare che non li hai ricevuti?', ok: 'Non ricevuti', danger: true }))) return;
    await this.run(() => this.api.payDecide(id, ok), ok ? 'Confermato' : 'Segnato come non ricevuto');
  }

  protected async saveMethods(): Promise<void> {
    const v = (s: string) => s.trim() || null;
    await this.run(() => this.api.paySaveMethods(v(this.m.paypal), v(this.m.iban.replace(/\s/g, '')), v(this.m.holder), v(this.m.satispay)), 'Dati salvati');
  }

  protected openExpense(): void {
    this.exp = { title: '', amount: '', payer: this.session.uid() ?? '' };
    this.expUsers.set(new Set(this.session.uid() ? [this.session.uid()!] : []));
    this.expErr.set(null);
    this.expDlg().nativeElement.showModal();
  }

  protected toggleExp(id: string): void {
    const s = new Set(this.expUsers());
    if (s.has(id)) s.delete(id); else s.add(id);
    this.expUsers.set(s);
  }

  protected async addExpense(): Promise<void> {
    const cents = parseEuro(this.exp.amount);
    if (!this.exp.title.trim()) { this.expErr.set('Scrivi per cosa è la spesa.'); return; }
    if (!cents) { this.expErr.set('Scrivi il totale, ad esempio 12 o 12,50.'); return; }
    this.expErr.set(null);
    if (await this.run(() => this.api.payAddExpense(this.exp.title.trim(), cents, this.exp.payer, [...this.expUsers()]), 'Spesa aggiunta')) {
      this.expDlg().nativeElement.close();
    }
  }

  protected async deleteExpense(id: number, title: string): Promise<void> {
    if (!(await this.confirm.ask({ title: `Togliere la spesa «${title}»? I conti si ricalcolano.`, ok: 'Togli', danger: true }))) return;
    await this.run(() => this.api.payDeleteExpense(id), 'Spesa tolta');
  }

  protected async clearHistory(): Promise<void> {
    if (!(await this.confirm.ask({ title: 'Nascondere lo storico dei pagamenti? Solo per te.', ok: 'Pulisci' }))) return;
    await this.run(() => this.api.payClearHistory());
  }

  protected async clearExpenses(): Promise<void> {
    if (!(await this.confirm.ask({ title: 'Nascondere le spese passate? Solo per te: i conti non cambiano.', ok: 'Pulisci' }))) return;
    await this.run(() => this.api.payClearExpenses());
  }
}
