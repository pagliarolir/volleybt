import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, OnInit, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api } from '../core/api';
import { Confirm } from '../core/confirm';
import { fmtDate, fmtWhen, fromLocalInput } from '../core/format';
import { ActivePunishment, LeaderProposal, Member, PlayerRatings, RATING_KEYS, Settings } from '../core/models';
import { Session } from '../core/session';
import { errorMessage } from '../core/supabase';
import { Toasts } from '../core/toast';
import { Avatar } from '../ui/avatar';
import { Icon } from '../ui/icon';
import { InfoTip } from '../ui/info-tip';
import { Sheet } from '../ui/sheet';

type Sheetname = 'member' | 'guest' | 'punish' | 'delegate' | 'appoint' | 'propose' | 'invite';

/** Gestione del gruppo per i Leader (e per chi ne ha i poteri). */
@Component({
  selector: 'app-admin',
  imports: [FormsModule, Avatar, Icon, InfoTip, Sheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="page">
      <header class="page-head"><h1>Gestione</h1></header>

      @if (pending().length) {
        <section class="section">
          <div class="section-head"><h2>Richieste di ingresso</h2><span class="meta tnum">{{ pending().length }}</span></div>
          <ul class="rows">
            @for (m of pending(); track m.id) {
              <li class="row">
                <app-avatar [userId]="m.id" [size]="40" />
                <div class="grow"><span class="name">{{ fullName(m) }}</span><span class="sub">Dal {{ date(m.created_at) }}</span></div>
                <button class="btn sm" [disabled]="busy()" (click)="reject(m)">No</button>
                <button class="btn sm primary" [disabled]="busy()" (click)="approve(m)">Entra</button>
              </li>
            }
          </ul>
        </section>
      }

      <!-- Leader -->
      <section class="section">
        <div class="section-head"><h2>Leader
          <app-info-tip [lines]="['Sono tre, tutti alla pari: possono fare tutto e dare i loro poteri a chi vogliono.', 'Il fondatore del gruppo nomina gli altri due.', 'Un Leader si punisce o si toglie solo se gli altri due sono d\\'accordo: uno propone, l\\'altro conferma.']" /></h2>
          <span class="meta tnum">{{ session.leaderIds().length }}/3</span></div>
        <ul class="rows">
          @for (id of session.leaderIds(); track id) {
            <li class="row">
              <app-avatar [userId]="id" [size]="40" />
              <div class="grow"><span class="name">{{ session.name(id) }}@if (id === session.uid()) { <span class="muted"> (tu)</span> }</span>
                @if (punishedIds().has(id)) { <span class="sub negative">In punizione</span> }</div>
              @if (session.isTrueLeader() && id !== session.uid()) {
                <button class="icon-btn" (click)="openPropose(id)" [attr.aria-label]="'Proposte su ' + session.name(id)"><app-icon name="more" /></button>
              }
            </li>
          }
        </ul>
        <div class="actions">
          @if (session.isTrueLeader() && session.leaderIds().length < 3) {
            <button class="btn soft" (click)="open('appoint')"><app-icon name="plus" [size]="18" />Nomina un Leader</button>
          }
          @if (session.isTrueLeader()) { <button class="btn ghost" [disabled]="busy()" (click)="resign()">Lascia il ruolo</button> }
        </div>
        @for (p of proposals(); track p.id) {
          <div class="card proposal">
            <b>{{ session.name(p.proposed_by) }} propone di {{ p.kind === 'punish' ? 'mettere in punizione' : 'togliere il ruolo a' }} {{ session.name(p.target_id) }}</b>
            <span class="sub">@if (p.kind === 'punish') { {{ p.until ? 'Fino a ' + when(p.until) : 'Fino a nuovo ordine' }} }@if (p.reason) { · {{ p.reason }} }</span>
            <div class="actions">
              @if (p.proposed_by === session.uid()) {
                <button class="btn sm" [disabled]="busy()" (click)="decide(p, false)">Ritira la proposta</button>
              } @else if (!p.approvals.includes(session.uid() ?? '')) {
                <button class="btn sm" [disabled]="busy()" (click)="decide(p, false)">Non sono d'accordo</button>
                <button class="btn sm primary" [disabled]="busy()" (click)="decide(p, true)">Sono d'accordo</button>
              } @else { <span class="muted small">Hai detto sì: manca l'altro Leader.</span> }
            </div>
          </div>
        }
      </section>

      <!-- deleghe -->
      @if (session.isTrueLeader() || session.me()?.delegations_received?.length) {
        <section class="section">
          <div class="section-head"><h2>Poteri
            <app-info-tip [lines]="['Ogni Leader può dare i suoi poteri a una persona, anche con una scadenza.', 'Chi li riceve fa tutto come un Leader, ma non può punire un Leader né ridarli ad altri.']" /></h2></div>
          <div class="rows">
            @if (session.isTrueLeader()) {
              @if (session.me()?.delegation_given; as g) {
                <div class="row">
                  <app-avatar [userId]="g.delegate_id" [size]="40" />
                  <div class="grow"><span class="name">Hai dato i poteri a {{ session.name(g.delegate_id) }}</span>
                    <span class="sub">{{ g.until ? 'Fino a ' + when(g.until) : 'Fino a quando li riprendi' }}</span></div>
                  <button class="btn sm" [disabled]="busy()" (click)="revokeDelegation()">Riprendili</button>
                </div>
              } @else {
                <button class="row" (click)="open('delegate')"><span class="tile"><app-icon name="shield" [size]="20" /></span>
                  <span class="grow"><span class="name">Dai i tuoi poteri</span><span class="sub">Per un periodo o fino a quando li riprendi</span></span>
                  <app-icon name="chevron" [size]="18" class="muted" /></button>
              }
            }
            @for (r of session.me()?.delegations_received ?? []; track r.leader_id) {
              <div class="row"><app-avatar [userId]="r.leader_id" [size]="40" />
                <div class="grow"><span class="name">Hai i poteri di {{ session.name(r.leader_id) }}</span>
                  <span class="sub">{{ r.until ? 'Fino a ' + when(r.until) : 'Fino a nuovo avviso' }}</span></div></div>
            }
          </div>
        </section>
      }

      @if (session.isLeader()) {
        <!-- punizioni -->
        <section class="section">
          <div class="section-head"><h2>Punizioni
            <app-info-tip [lines]="['Chi è in punizione guarda tutto ma non si iscrive e non scrive in chat.', 'I conti si possono saldare anche in punizione.', 'Il cartellino giallo dei conti è un\\'altra cosa: arriva da solo a chi non paga i campi.']" /></h2>
            <button class="btn sm soft" (click)="open('punish')">Punisci</button></div>
          @if (punishments().length) {
            <ul class="rows">
              @for (p of punishments(); track p.user_id) {
                <li class="row">
                  <app-avatar [userId]="p.user_id" [size]="40" />
                  <div class="grow"><span class="name">{{ session.name(p.user_id) }}</span>
                    <span class="sub">{{ p.ends_at ? 'Fino a ' + when(p.ends_at) : 'Fino a nuovo ordine' }}@if (p.reason) { · {{ p.reason }} }</span></div>
                  @if (p.user_id !== session.uid()) { <button class="btn sm" [disabled]="busy()" (click)="pardon(p.user_id)">Togli</button> }
                </li>
              }
            </ul>
          } @else { <p class="none muted">Nessuno in punizione.</p> }
        </section>

        <!-- giocatori senza account -->
        <section class="section">
          <div class="section-head"><h2>Senza account
            <app-info-tip [lines]="['Giocatori creati da un Leader: si iscrivono agli eventi e stanno nei conti.', 'Con il link di invito (vale 7 giorni, una volta) la persona collega il suo account e ritrova tutto.', 'Se ha già un account, i due profili si uniscono.']" /></h2>
            <button class="btn sm soft" (click)="newGuest()">Nuovo</button></div>
          @if (guests().length) {
            <ul class="rows">
              @for (m of guests(); track m.id) {
                <li><button class="row" (click)="openGuest(m)">
                  <app-avatar [userId]="m.id" [size]="40" />
                  <span class="grow"><span class="name">{{ session.name(m.id) }}</span>
                    <span class="sub">{{ m.invite_pending ? 'Invito mandato' : fullName(m) }}</span></span>
                  <app-icon name="chevron" [size]="18" class="muted" />
                </button></li>
              }
            </ul>
          } @else { <p class="none muted">Nessun giocatore senza account.</p> }
        </section>

        <!-- membri -->
        <section class="section">
          <div class="section-head"><h2>Membri</h2><span class="meta tnum">{{ members().length }}</span></div>
          <input class="input" type="search" placeholder="Cerca" [ngModel]="query()" (ngModelChange)="query.set($event)" aria-label="Cerca un membro" />
          <ul class="rows">
            @for (m of shownMembers(); track m.id) {
              <li><button class="row" (click)="openMember(m)">
                <app-avatar [userId]="m.id" [size]="40" />
                <span class="grow"><span class="name">{{ fullName(m) }}</span>
                  <span class="sub">@if (m.nickname) { {{ m.nickname }} · }@if (m.last_seen_at) { visto {{ date(m.last_seen_at) }} }</span></span>
                @if (session.isLeaderId(m.id)) { <span class="badge primary">Leader</span> }
                <app-icon name="chevron" [size]="18" class="muted" />
              </button></li>
            }
          </ul>
          @if (former().length) {
            <details class="fold">
              <summary>Ex membri ({{ former().length }})</summary>
              <ul class="rows">
                @for (m of former(); track m.id) {
                  <li class="row"><app-avatar [userId]="m.id" [size]="36" /><span class="grow name">{{ fullName(m) }}</span>
                    <button class="btn sm danger" [disabled]="busy()" (click)="deleteFormer(m)">Elimina</button></li>
                }
              </ul>
            </details>
          }
        </section>

        <!-- impostazioni -->
        <section class="section">
          <div class="section-head"><h2>Impostazioni</h2></div>
          <form class="card form" (ngSubmit)="saveSettings()">
            <label class="field"><span class="lbl">Codice invito
              <app-info-tip [lines]="['Chi si registra con il codice entra subito.', 'Senza codice resta in attesa finché un Leader non lo approva.', 'Vuoto: entrano tutti.']" /></span>
              <input name="code" maxlength="40" autocomplete="off" [(ngModel)]="s.invite_code" /></label>
            <div class="field"><span>Tipo di evento proposto</span>
              <div class="seg" role="group" aria-label="Tipo di evento proposto">
                <button type="button" [attr.aria-pressed]="s.default_sport === 'beach'" (click)="s.default_sport = 'beach'">Beach volley</button>
                <button type="button" [attr.aria-pressed]="s.default_sport === 'indoor'" (click)="s.default_sport = 'indoor'">Pallavolo</button>
              </div></div>
            <div class="grid2">
              <label class="field"><span>Giocatori per squadra</span>
                <select name="ppt" [(ngModel)]="s.default_players_per_team">@for (n of [2, 3, 4, 5, 6]; track n) { <option [ngValue]="n">{{ n }} vs {{ n }}</option> }</select></label>
              <label class="field"><span>Durata (minuti)</span><input name="dur" type="number" min="30" max="600" step="15" [(ngModel)]="s.default_duration_min" /></label>
            </div>
            <label class="field"><span>Chiusura iscrizioni (ore prima)</span><input name="close" type="number" min="0" max="336" [(ngModel)]="s.booking_close_hours" /></label>
            <label class="field"><span>Campo abituale</span><input name="vn" maxlength="80" [(ngModel)]="s.venue_name" /></label>
            <label class="field"><span>Indirizzo</span><input name="va" maxlength="160" [(ngModel)]="s.venue_address" /></label>
            <label class="field"><span>Link alla mappa</span><input name="vu" maxlength="300" inputmode="url" [(ngModel)]="s.venue_url" /></label>
            <button class="btn block" type="submit" [disabled]="busy()">Salva le impostazioni</button>
          </form>
        </section>
      }
    </main>

    <!-- un foglio per tutte le azioni -->
    <dialog #dlg class="sheet" aria-labelledby="adm-t" (close)="sheet.set(null)">
      @switch (sheet()) {
        @case ('member') {
          @if (member(); as m) {
            <div class="sheet-head"><h2 id="adm-t">{{ fullName(m) }}</h2><button class="icon-btn" (click)="close()" aria-label="Chiudi"><app-icon name="x" /></button></div>
            <div class="sheet-body">
              <form class="form" (ngSubmit)="saveMember(m)">
                <div class="grid2">
                  <label class="field"><span>Nome</span><input name="f" required maxlength="40" [(ngModel)]="edit.first" /></label>
                  <label class="field"><span>Cognome</span><input name="l" maxlength="60" [(ngModel)]="edit.last" /></label>
                </div>
                <label class="field"><span>Soprannome</span><input name="n" maxlength="30" [(ngModel)]="edit.nick" /></label>
                <button class="btn block" type="submit" [disabled]="busy()">Salva i dati</button>
              </form>
              <details class="fold" (toggle)="loadRatings()">
                <summary>Valori del giocatore <app-info-tip [lines]="['Li vedono solo i Leader.', 'Servono a bilanciare le squadre con «Riempi».', 'Il valore a mano, se c\\'è, vale al posto della media.']" /></summary>
                <form class="form" (ngSubmit)="saveRatings(m)">
                  <div class="grid2">
                    @for (k of ratingKeys; track k.key) {
                      <label class="field"><span>{{ k.label }}</span><input type="number" min="0" max="100" inputmode="numeric" [name]="k.key" [(ngModel)]="rate[k.key]" /></label>
                    }
                    <label class="field"><span>Valore a mano</span><input type="number" min="0" max="100" inputmode="numeric" name="ov" [(ngModel)]="rate.override" /></label>
                  </div>
                  <label class="field"><span>Nota</span><input name="note" maxlength="300" [(ngModel)]="rate.note" /></label>
                  <button class="btn block" type="submit" [disabled]="busy()">Salva i valori</button>
                </form>
              </details>
              <div class="list">
                @if (!m.guest && m.id !== session.uid()) {
                  <button class="btn block" [disabled]="busy()" (click)="tempPassword(m)"><app-icon name="key" [size]="18" />Password temporanea</button>
                }
                @if (m.avatar_path) { <button class="btn block" [disabled]="busy()" (click)="removeAvatar(m)">Togli la foto</button> }
                @if (m.id !== session.uid() && !session.isLeaderId(m.id)) {
                  <button class="btn block danger" [disabled]="busy()" (click)="deactivate(m)">Togli dal gruppo</button>
                }
              </div>
              @if (tempPw(); as pw) {
                <div class="card pw"><span class="small muted">Password temporanea (vale 24 ore, va cambiata al primo accesso):</span>
                  <b class="tnum">{{ pw }}</b><button class="btn sm" (click)="copy(pw)">Copia</button></div>
              }
            </div>
          }
        }
        @case ('guest') {
          <div class="sheet-head"><h2 id="adm-t">{{ member() ? session.name(member()!.id) : 'Nuovo giocatore' }}</h2><button class="icon-btn" (click)="close()" aria-label="Chiudi"><app-icon name="x" /></button></div>
          <div class="sheet-body">
            <form class="form" (ngSubmit)="saveGuest()">
              <div class="grid2">
                <label class="field"><span>Nome</span><input name="f" required maxlength="40" [(ngModel)]="edit.first" /></label>
                <label class="field"><span>Cognome</span><input name="l" maxlength="60" [(ngModel)]="edit.last" /></label>
              </div>
              <label class="field"><span>Soprannome</span><input name="n" maxlength="30" [(ngModel)]="edit.nick" /></label>
              <button class="btn block" [class.primary]="!member()" type="submit" [disabled]="busy()">{{ member() ? 'Salva' : 'Crea' }}</button>
            </form>
            @if (member(); as m) {
              <div class="list">
                <button class="btn primary block" [disabled]="busy()" (click)="invite(m)"><app-icon name="link" [size]="18" />{{ m.invite_pending ? 'Nuovo link di invito' : 'Link di invito' }}</button>
                @if (m.invite_pending) { <button class="btn block" [disabled]="busy()" (click)="revokeInvite(m)">Annulla l'invito</button> }
                <button class="btn block danger" [disabled]="busy()" (click)="deleteGuest(m)"><app-icon name="trash" [size]="18" />Elimina</button>
              </div>
              @if (link(); as l) {
                <div class="card pw">
                  <span class="small muted">Vale 7 giorni e si usa una volta. Mandalo solo a {{ session.name(m.id) }}.</span>
                  <span class="url">{{ l }}</span>
                  <div class="actions"><button class="btn sm" (click)="copy(l)">Copia</button>
                    @if (canShare) { <button class="btn sm primary" (click)="share(l, m)">Condividi</button> }</div>
                </div>
              }
            }
          </div>
        }
        @case ('punish') {
          <div class="sheet-head"><h2 id="adm-t">Metti in punizione</h2><button class="icon-btn" (click)="close()" aria-label="Chiudi"><app-icon name="x" /></button></div>
          <form class="sheet-body" (ngSubmit)="punish()">
            <label class="field"><span>Chi</span>
              <select name="who" required [(ngModel)]="pun.user">
                <option value="" disabled>Scegli</option>
                @for (m of punishable(); track m.id) { <option [value]="m.id">{{ session.name(m.id) }}{{ session.isLeaderId(m.id) ? ' (Leader: serve l\\'accordo)' : '' }}</option> }
              </select></label>
            <label class="field"><span>Fino a <small class="muted">(vuoto: fino a nuovo ordine)</small></span><input name="until" type="datetime-local" [(ngModel)]="pun.until" /></label>
            <label class="field"><span>Motivo <small class="muted">(lo vede il punito)</small></span><input name="why" maxlength="200" [(ngModel)]="pun.reason" /></label>
            <button class="btn primary block" type="submit" [disabled]="busy() || !pun.user">Conferma</button>
          </form>
        }
        @case ('delegate') {
          <div class="sheet-head"><h2 id="adm-t">Dai i tuoi poteri</h2><button class="icon-btn" (click)="close()" aria-label="Chiudi"><app-icon name="x" /></button></div>
          <form class="sheet-body" (ngSubmit)="delegate()">
            <label class="field"><span>A chi</span>
              <select name="who" required [(ngModel)]="del.user">
                <option value="" disabled>Scegli</option>
                @for (m of delegable(); track m.id) { <option [value]="m.id">{{ session.name(m.id) }}</option> }
              </select></label>
            <label class="field"><span>Fino a <small class="muted">(vuoto: finché li riprendi)</small></span><input name="until" type="datetime-local" [(ngModel)]="del.until" /></label>
            <button class="btn primary block" type="submit" [disabled]="busy() || !del.user">Dai i poteri</button>
          </form>
        }
        @case ('appoint') {
          <div class="sheet-head"><h2 id="adm-t">Nomina un Leader</h2><button class="icon-btn" (click)="close()" aria-label="Chiudi"><app-icon name="x" /></button></div>
          <div class="sheet-body">
            <ul class="rows">
              @for (m of appointable(); track m.id) {
                <li><button class="row" [disabled]="busy()" (click)="appoint(m)"><app-avatar [userId]="m.id" [size]="36" />
                  <span class="grow name">{{ session.name(m.id) }}</span><app-icon name="plus" [size]="18" /></button></li>
              }
            </ul>
          </div>
        }
        @case ('propose') {
          @if (target(); as t) {
            <div class="sheet-head"><h2 id="adm-t">{{ session.name(t) }}</h2><button class="icon-btn" (click)="close()" aria-label="Chiudi"><app-icon name="x" /></button></div>
            <form class="sheet-body" (ngSubmit)="propose(t)">
              <p class="small muted">Serve anche il sì dell'altro Leader: gli arriva un avviso.</p>
              <div class="seg" role="group" aria-label="Proposta">
                <button type="button" [attr.aria-pressed]="prop.kind === 'punish'" (click)="prop.kind = 'punish'">Punizione</button>
                <button type="button" [attr.aria-pressed]="prop.kind === 'demote'" (click)="prop.kind = 'demote'">Togli il ruolo</button>
              </div>
              @if (prop.kind === 'punish') {
                <label class="field"><span>Fino a <small class="muted">(vuoto: fino a nuovo ordine)</small></span><input name="until" type="datetime-local" [(ngModel)]="prop.until" /></label>
              }
              <label class="field"><span>Motivo</span><input name="why" maxlength="200" [(ngModel)]="prop.reason" /></label>
              <button class="btn primary block" type="submit" [disabled]="busy()">Proponi</button>
            </form>
          }
        }
      }
    </dialog>
  `,
  styles: `
    .none { padding: 0 4px; font-size: 0.875rem; }
    .proposal { display: flex; flex-direction: column; gap: 4px; background: var(--primary-soft); box-shadow: none; }
    .proposal .sub { font-size: 0.8125rem; color: var(--muted-fg); }
    .proposal .actions { margin-top: 8px; }
    .lbl { display: flex; align-items: center; gap: 2px; font-size: 0.875rem; font-weight: 500; }
    .list { display: flex; flex-direction: column; gap: 8px; }
    .pw { display: flex; flex-direction: column; gap: 8px; background: var(--muted); box-shadow: none; }
    .pw b { font-size: 1.25rem; letter-spacing: 0.04em; }
    .url { font-size: 0.8125rem; overflow-wrap: anywhere; }
    .fold { display: flex; flex-direction: column; }
    .fold summary { cursor: pointer; min-height: 44px; display: flex; align-items: center; gap: 4px; font-weight: 500; color: var(--primary); }
    .fold[open] summary { margin-bottom: 8px; }
    .rows .row.name { font-weight: 500; }
  `,
})
export class AdminPage implements OnInit {
  protected readonly session = inject(Session);
  private readonly api = inject(Api);
  private readonly toasts = inject(Toasts);
  private readonly confirm = inject(Confirm);
  private readonly dlg = viewChild.required<ElementRef<HTMLDialogElement>>('dlg');

  protected readonly ratingKeys = RATING_KEYS;
  protected readonly date = fmtDate;
  protected readonly when = fmtWhen;
  protected readonly canShare = typeof navigator.share === 'function';
  protected readonly busy = signal(false);
  protected readonly sheet = signal<Sheetname | null>(null);
  protected readonly member = signal<Member | null>(null);
  protected readonly target = signal<string | null>(null);
  protected readonly link = signal<string | null>(null);
  protected readonly tempPw = signal<string | null>(null);
  protected readonly query = signal('');
  protected readonly proposals = signal<LeaderProposal[]>([]);
  protected readonly punishments = signal<ActivePunishment[]>([]);
  private readonly ratings = signal(new Map<string, PlayerRatings>());
  protected s: Settings = this.blankSettings();
  protected edit = { first: '', last: '', nick: '' };
  protected rate: Record<string, number | string | null> & { override: number | null; note: string } = { override: null, note: '' };
  protected pun = { user: '', until: '', reason: '' };
  protected del = { user: '', until: '' };
  protected prop: { kind: 'punish' | 'demote'; until: string; reason: string } = { kind: 'punish', until: '', reason: '' };

  protected readonly punishedIds = computed(() => new Set(this.punishments().map((p) => p.user_id)));
  protected readonly pending = computed(() => this.session.members().filter((m) => m.pending));
  protected readonly guests = computed(() => this.session.activeMembers().filter((m) => m.guest));
  protected readonly members = computed(() => this.session.accountMembers());
  protected readonly former = computed(() => this.session.members().filter((m) => !m.active && !m.pending && !m.guest));
  protected readonly shownMembers = computed(() => {
    const q = this.query().trim().toLocaleLowerCase('it');
    return this.members().filter((m) => !q || `${m.first_name} ${m.last_name ?? ''} ${m.nickname ?? ''}`.toLocaleLowerCase('it').includes(q));
  });
  protected readonly punishable = computed(() => this.members().filter((m) => m.id !== this.session.uid() && !this.punishedIds().has(m.id)
    && (!this.session.isLeaderId(m.id) || this.session.isTrueLeader())));
  protected readonly delegable = computed(() => this.members().filter((m) => m.id !== this.session.uid() && !this.session.isLeaderId(m.id)));
  protected readonly appointable = computed(() => this.members().filter((m) => !this.session.isLeaderId(m.id)));

  ngOnInit(): void {
    void this.load();
  }

  private blankSettings(): Settings {
    const s = this.session.settings();
    return {
      invite_code: s?.invite_code ?? '', default_sport: s?.default_sport ?? 'beach', default_players_per_team: s?.default_players_per_team ?? 3,
      default_duration_min: s?.default_duration_min ?? 120, booking_close_hours: s?.booking_close_hours ?? 48,
      venue_name: s?.venue_name ?? '', venue_address: s?.venue_address ?? '', venue_url: s?.venue_url ?? '',
    };
  }

  private async load(): Promise<void> {
    await this.session.refresh().catch(() => undefined);
    this.s = this.blankSettings();
    const [pr, pu] = await Promise.all([
      this.session.isTrueLeader() ? this.api.openProposals().catch(() => []) : Promise.resolve([]),
      this.session.isLeader() ? this.api.activePunishments().catch(() => []) : Promise.resolve([]),
    ]);
    this.proposals.set(pr);
    this.punishments.set(pu);
  }

  protected fullName(m: Member): string {
    return [m.first_name, m.last_name].filter(Boolean).join(' ');
  }

  protected open(k: Sheetname): void {
    this.sheet.set(k);
    this.pun = { user: '', until: '', reason: '' };
    this.del = { user: '', until: '' };
    this.link.set(null);
    this.tempPw.set(null);
    const d = this.dlg().nativeElement;
    if (!d.open) d.showModal();
  }

  protected close(): void {
    this.dlg().nativeElement.close();
  }

  private async run(fn: () => Promise<unknown>, ok?: string, closeAfter = false): Promise<boolean> {
    this.busy.set(true);
    try {
      await fn();
      if (ok) this.toasts.show(ok);
      if (closeAfter) this.close();
      await this.load();
      return true;
    } catch (e) {
      this.toasts.error(errorMessage(e));
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  /* richieste */
  protected approve(m: Member) { return this.run(() => this.api.approve(m.id), `${m.first_name} è nel gruppo`); }
  protected async reject(m: Member) {
    if (!(await this.confirm.ask({ title: `Rifiutare la richiesta di ${m.first_name}?`, ok: 'Rifiuta', danger: true }))) return;
    await this.run(() => this.api.reject(m.id), 'Richiesta rifiutata');
  }

  /* Leader */
  protected openPropose(id: string): void {
    this.target.set(id);
    this.prop = { kind: 'punish', until: '', reason: '' };
    this.open('propose');
  }
  protected async propose(t: string): Promise<void> {
    const until = this.prop.kind === 'punish' && this.prop.until ? fromLocalInput(this.prop.until) : null;
    await this.run(async () => {
      const r = await this.api.proposeOnLeader(this.prop.kind, t, until, this.prop.reason.trim() || null);
      this.toasts.show(r.applied ? 'Fatto' : 'Proposta mandata: serve il sì dell\'altro Leader');
    }, undefined, true);
  }
  protected async decide(p: LeaderProposal, ok: boolean): Promise<void> {
    await this.run(async () => {
      const r = await this.api.decideProposal(p.id, ok);
      this.toasts.show(ok ? (r.applied ? 'Fatto: la proposta è approvata' : 'Hai detto sì') : 'Proposta respinta');
    });
  }
  protected async appoint(m: Member): Promise<void> {
    if (!(await this.confirm.ask({ title: `Nominare ${this.session.name(m.id)} Leader? Avrà gli stessi poteri tuoi.`, ok: 'Nomina' }))) return;
    await this.run(() => this.api.appointLeader(m.id), `${this.session.name(m.id)} è Leader`, true);
  }
  protected async resign(): Promise<void> {
    if (!(await this.confirm.ask({ title: 'Lasciare il ruolo di Leader? Per riaverlo serve una nuova nomina.', ok: 'Lascia', danger: true }))) return;
    await this.run(() => this.api.resignLeader(), 'Non sei più Leader');
  }

  /* deleghe */
  protected async delegate(): Promise<void> {
    await this.run(() => this.api.delegate(this.del.user, this.del.until ? fromLocalInput(this.del.until) : null), 'Poteri dati', true);
  }
  protected async revokeDelegation(): Promise<void> {
    await this.run(() => this.api.delegate(null, null), 'Poteri ripresi');
  }

  /* punizioni */
  protected async punish(): Promise<void> {
    const until = this.pun.until ? fromLocalInput(this.pun.until) : null;
    await this.run(async () => {
      const r = await this.api.punish(this.pun.user, until, this.pun.reason.trim() || null);
      this.toasts.show(r.proposal ? (r.applied ? 'Fatto' : 'È un Leader: proposta mandata all\'altro Leader') : 'In punizione');
    }, undefined, true);
  }
  protected async pardon(id: string): Promise<void> {
    await this.run(() => this.api.pardon(id), `Punizione tolta a ${this.session.name(id)}`);
  }

  /* senza account */
  protected newGuest(): void {
    this.member.set(null);
    this.edit = { first: '', last: '', nick: '' };
    this.open('guest');
  }
  protected openGuest(m: Member): void {
    this.member.set(m);
    this.edit = { first: m.first_name, last: m.last_name ?? '', nick: m.nickname ?? '' };
    this.open('guest');
  }
  protected async saveGuest(): Promise<void> {
    const m = this.member();
    const [f, l, n] = [this.edit.first.trim(), this.edit.last.trim() || null, this.edit.nick.trim() || null];
    if (!f) return;
    if (m) await this.run(() => this.api.updateGuest(m.id, f, l, n), 'Salvato');
    else await this.run(async () => {
      const id = await this.api.createGuest(f, l, n);
      await this.session.refresh();
      const created = this.session.memberMap().get(id);
      if (created) this.member.set(created);
    }, `${f} creato: ora puoi mandargli l'invito`);
  }
  protected async invite(m: Member): Promise<void> {
    await this.run(async () => {
      const r = await this.api.createInvite(m.id);
      this.link.set(new URL(`invito/${r.token}`, document.baseURI).href);
    });
  }
  protected async revokeInvite(m: Member): Promise<void> {
    await this.run(() => this.api.revokeInvite(m.id), 'Invito annullato');
    this.link.set(null);
  }
  protected async deleteGuest(m: Member): Promise<void> {
    if (!(await this.confirm.ask({ title: `Eliminare ${this.session.name(m.id)}? Sparisce anche dagli eventi.`, ok: 'Elimina', danger: true }))) return;
    await this.run(() => this.api.deleteGuest(m.id), 'Eliminato', true);
  }

  /* membri */
  protected openMember(m: Member): void {
    this.member.set(m);
    this.edit = { first: m.first_name, last: m.last_name ?? '', nick: m.nickname ?? '' };
    this.rate = { override: null, note: '' };
    this.open('member');
  }
  protected async loadRatings(): Promise<void> {
    if (!this.ratings().size) {
      try { this.ratings.set(new Map((await this.api.ratings()).map((r) => [r.user_id, r]))); } catch { /* restano vuoti */ }
    }
    const r = this.ratings().get(this.member()?.id ?? '');
    this.rate = { ...Object.fromEntries(RATING_KEYS.map((k) => [k.key, r?.[k.key] ?? null])), override: r?.override ?? null, note: r?.note ?? '' };
  }
  protected async saveRatings(m: Member): Promise<void> {
    const num = (v: unknown) => (v === null || v === '' || v === undefined ? null : Math.max(0, Math.min(100, Math.round(+v))));
    const p: Record<string, unknown> = Object.fromEntries(RATING_KEYS.map((k) => [k.key, num(this.rate[k.key])]));
    p['override'] = num(this.rate.override);
    p['note'] = this.rate.note.trim() || null;
    await this.run(async () => {
      await this.api.setRatings(m.id, p);
      this.ratings.set(new Map((await this.api.ratings()).map((r) => [r.user_id, r])));
    }, 'Valori salvati');
  }
  protected async saveMember(m: Member): Promise<void> {
    await this.run(() => this.api.adminUpdateProfile(m.id, { first_name: this.edit.first, last_name: this.edit.last, nickname: this.edit.nick }), 'Salvato');
  }
  protected async tempPassword(m: Member): Promise<void> {
    if (!(await this.confirm.ask({ title: `Generare una password temporanea per ${this.session.name(m.id)}? Quella di adesso smette di valere.`, ok: 'Genera' }))) return;
    this.busy.set(true);
    try {
      this.tempPw.set(await this.api.resetPassword(m.id));
    } catch (e) {
      this.toasts.error(errorMessage(e));
    } finally {
      this.busy.set(false);
    }
  }
  protected async removeAvatar(m: Member): Promise<void> {
    if (!(await this.confirm.ask({ title: `Togliere la foto di ${this.session.name(m.id)}?`, ok: 'Togli', danger: true }))) return;
    await this.run(() => this.api.removeMemberAvatar(m.id), 'Foto tolta');
  }
  protected async deactivate(m: Member): Promise<void> {
    if (!(await this.confirm.ask({ title: `Togliere ${this.session.name(m.id)} dal gruppo? Esce anche dagli eventi in arrivo.`, ok: 'Togli', danger: true }))) return;
    await this.run(() => this.api.deactivate(m.id), 'Tolto dal gruppo', true);
  }
  protected async deleteFormer(m: Member): Promise<void> {
    if (!(await this.confirm.ask({ title: `Eliminare per sempre ${this.fullName(m)}?`, ok: 'Elimina', danger: true }))) return;
    await this.run(async () => {
      const path = await this.api.deleteFormer(m.id);
      if (path) await this.api.removeAvatarFile(path).catch(() => undefined);
    }, 'Eliminato');
  }

  /* impostazioni */
  protected async saveSettings(): Promise<void> {
    const t = (v: string | null) => (v ?? '').trim() || null;
    await this.run(() => this.api.updateSettings({
      ...this.s, invite_code: t(this.s.invite_code), venue_name: t(this.s.venue_name), venue_address: t(this.s.venue_address), venue_url: t(this.s.venue_url),
      default_duration_min: +this.s.default_duration_min, booking_close_hours: +this.s.booking_close_hours,
    }), 'Impostazioni salvate');
  }

  protected async copy(text: string): Promise<void> {
    try { await navigator.clipboard.writeText(text); this.toasts.show('Copiato', 'info'); } catch { this.toasts.error('Copia non riuscita: tieni premuto sul testo'); }
  }

  protected async share(url: string, m: Member): Promise<void> {
    try { await navigator.share({ title: 'VolleyBT', text: `Ciao ${m.first_name}! Collega il tuo account a VolleyBT:`, url }); } catch { /* annullato */ }
  }
}
