import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, signal, viewChild } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Api } from '../core/api';
import { Confirm } from '../core/confirm';
import { COLOR, Game, TeamColor } from '../core/models';
import { Session } from '../core/session';
import { errorMessage } from '../core/supabase';
import { Toasts } from '../core/toast';
import { Icon } from '../ui/icon';
import { InfoTip } from '../ui/info-tip';
import { Sheet } from '../ui/sheet';
import { EventStore } from './event-store';

/** set vinti da una parte */
export function setsWon(mine: number[] | null, theirs: number[] | null): number {
  if (!mine || !theirs) return 0;
  return mine.filter((p, i) => p > theirs[i]).length;
}

/** Scheda Calendario: turni e campi, tutti contro tutti; risultati e jolly li mettono i Leader. */
@Component({
  selector: 'app-schedule-tab',
  imports: [NgTemplateOutlet, FormsModule, Icon, InfoTip, Sheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (session.isLeader() && !store.cancelled()) {
      @if (store.teams().length >= 2 && store.games().length && !store.event()?.plan_published_at) {
        <div class="card notice">
          <div class="grow"><b>Squadre e calendario pronti?</b><span class="sub">Annunciandoli, ognuno riceve la sua squadra.</span></div>
          <button class="btn sm primary" [disabled]="busy()" (click)="publish()">Annuncia</button>
        </div>
      }
    }

    @if (store.games().length) {
      <div class="summary">
        <span>{{ store.games().length }} partit{{ store.games().length === 1 ? 'a' : 'e' }} · {{ store.rounds().length }} turn{{ store.rounds().length === 1 ? 'o' : 'i' }} · {{ courts() }} camp{{ courts() === 1 ? 'o' : 'i' }}</span>
        <app-info-tip [lines]="pointsInfo()" />
        <span class="grow"></span>
        @if (session.isLeader() && !store.cancelled()) {
          <button class="icon-btn" (click)="openAdd()" aria-label="Aggiungi una partita"><app-icon name="plus" /></button>
          <button class="icon-btn" [disabled]="busy()" (click)="generate()" aria-label="Rifai il calendario"><app-icon name="refresh" /></button>
        }
      </div>

      @for (r of store.rounds(); track r.round) {
        <section class="section">
          <div class="section-head"><h2>Turno {{ r.round }}</h2>
            <span class="meta">{{ playedIn(r.games) }}/{{ r.games.length }}</span></div>
          <ul class="rows">
            @for (g of r.games; track g.id) {
              <li>
                <button class="row game" [class.mine]="isMine(g)" [disabled]="!session.isLeader()" (click)="openGame(g)">
                  @if (courts() > 1) { <span class="court tnum">C{{ g.court }}</span> }
                  <div class="teams">
                    <div class="side" [class.win]="winner(g) === 'a'">
                      <i class="swatch" [style.background]="hex(g.team_a)"></i><span class="tname">{{ store.teamName(g.team_a) }}</span>
                      <b class="pts tnum">{{ score(g, 'a') }}</b>
                    </div>
                    <div class="side" [class.win]="winner(g) === 'b'">
                      <i class="swatch" [style.background]="hex(g.team_b)"></i><span class="tname">{{ store.teamName(g.team_b) }}</span>
                      <b class="pts tnum">{{ score(g, 'b') }}</b>
                    </div>
                    @if (g.a_points && g.a_points.length > 1) {
                      <span class="sets tnum">{{ setsText(g) }}</span>
                    }
                    @if (store.gameJollies().get(g.id); as js) {
                      <span class="jolly">Jolly: {{ jollyText(js) }}</span>
                    }
                  </div>
                  @if (session.isLeader()) { <app-icon name="chevron" [size]="18" class="muted" /> }
                </button>
              </li>
            }
          </ul>
        </section>
      }
    } @else {
      <div class="empty">
        <span class="tile"><app-icon name="calendar" /></span>
        <b>Calendario da fare</b>
        <p>Tutte le squadre si affrontano una volta, a turni, su uno o due campi.</p>
        @if (session.isLeader() && !store.cancelled()) {
          <button class="btn primary" [disabled]="busy() || store.teams().length < 2" (click)="generate()">Genera il calendario</button>
          @if (store.teams().length < 2) { <p class="small">Prima servono almeno due squadre.</p> }
        }
      </div>
    }

    <!-- partita: risultato, jolly, modifiche -->
    <dialog #gameDlg class="sheet" aria-labelledby="game-t">
      @if (game(); as g) {
        <div class="sheet-head"><h2 id="game-t">Turno {{ g.round }}@if (courts() > 1) { · campo {{ g.court }} }</h2>
          <button class="icon-btn" (click)="gameDlg.close()" aria-label="Chiudi"><app-icon name="x" /></button></div>
        <div class="sheet-body">
          <form class="form" (ngSubmit)="saveResult()">
            <div class="score-grid" [style.--sets]="setRows().length">
              <span></span>
              @for (s of setRows(); track $index) { <span class="hd">{{ setRows().length > 1 ? 'Set ' + ($index + 1) : 'Punti' }}</span> }
              <span class="tn"><i class="swatch" [style.background]="hex(g.team_a)"></i>{{ store.teamName(g.team_a) }}</span>
              @for (s of setRows(); track $index) {
                <input class="input tnum" inputmode="numeric" maxlength="2" [name]="'a' + $index" [ngModel]="aPts()[$index]" (ngModelChange)="setPt('a', $index, $event)"
                       [attr.aria-label]="store.teamName(g.team_a) + ', set ' + ($index + 1)" />
              }
              <span class="tn"><i class="swatch" [style.background]="hex(g.team_b)"></i>{{ store.teamName(g.team_b) }}</span>
              @for (s of setRows(); track $index) {
                <input class="input tnum" inputmode="numeric" maxlength="2" [name]="'b' + $index" [ngModel]="bPts()[$index]" (ngModelChange)="setPt('b', $index, $event)"
                       [attr.aria-label]="store.teamName(g.team_b) + ', set ' + ($index + 1)" />
              }
            </div>
            @if (bestOf()) { <p class="small muted">Al meglio di {{ store.event()?.sets_count }}: lascia vuoti i set non giocati.</p> }
            @if (resErr()) { <p class="err" role="alert">{{ resErr() }}</p> }
            <div class="actions">
              @if (g.a_points) { <button type="button" class="btn danger" [disabled]="busy()" (click)="clearResult()">Cancella</button> }
              <button type="submit" class="btn primary" [disabled]="busy()">Salva il risultato</button>
            </div>
          </form>

          @if (store.jollies().length) {
            <div class="field">
              <span class="lbl">Jolly in questa partita
                <app-info-tip [lines]="['Scegli con chi gioca ogni jolly in questa partita.', 'Il risultato conta per lui come se fosse della squadra.']" /></span>
              <ul class="rows">
                @for (id of store.jollies(); track id) {
                  <li class="row jrow">
                    <span class="grow name">{{ session.name(id) }}</span>
                    <div class="seg small" role="group" [attr.aria-label]="'Con chi gioca ' + session.name(id)">
                      <button type="button" [attr.aria-pressed]="jollyTeam(g, id) === null" (click)="setJolly(g, id, null)">No</button>
                      <button type="button" [attr.aria-pressed]="jollyTeam(g, id) === g.team_a" (click)="setJolly(g, id, g.team_a)"><i class="swatch" [style.background]="store.teamHex(g.team_a)"></i>{{ store.teamName(g.team_a) }}</button>
                      <button type="button" [attr.aria-pressed]="jollyTeam(g, id) === g.team_b" (click)="setJolly(g, id, g.team_b)"><i class="swatch" [style.background]="store.teamHex(g.team_b)"></i>{{ store.teamName(g.team_b) }}</button>
                    </div>
                  </li>
                }
              </ul>
            </div>
          }

          <details class="more">
            <summary>Cambia squadre, turno o campo</summary>
            <ng-container *ngTemplateOutlet="slotForm" />
            <button type="button" class="btn danger block" [disabled]="busy()" (click)="removeGame(g)"><app-icon name="trash" [size]="18" />Elimina la partita</button>
          </details>
        </div>
      }
    </dialog>

    <dialog #addDlg class="sheet" aria-labelledby="add-g">
      <div class="sheet-head"><h2 id="add-g">Nuova partita</h2>
        <button class="icon-btn" (click)="addDlg.close()" aria-label="Chiudi"><app-icon name="x" /></button></div>
      <div class="sheet-body"><ng-container *ngTemplateOutlet="slotForm" /></div>
    </dialog>

    <ng-template #slotForm>
      <form class="form" (ngSubmit)="saveSlot()">
        <div class="grid2">
          <label class="field"><span>Squadra</span>
            <select name="sa" [(ngModel)]="slot.a">@for (t of store.teams(); track t.id) { <option [value]="t.id">{{ t.name }}</option> }</select></label>
          <label class="field"><span>Contro</span>
            <select name="sb" [(ngModel)]="slot.b">@for (t of store.teams(); track t.id) { <option [value]="t.id">{{ t.name }}</option> }</select></label>
          <label class="field"><span>Turno</span><input name="sr" type="number" min="1" max="999" [(ngModel)]="slot.round" /></label>
          <label class="field"><span>Campo</span>
            <select name="sc" [(ngModel)]="slot.court"><option [ngValue]="1">1</option><option [ngValue]="2">2</option></select></label>
        </div>
        @if (slotErr()) { <p class="err" role="alert">{{ slotErr() }}</p> }
        <button class="btn block" type="submit" [disabled]="busy()">{{ slot.id ? 'Salva le modifiche' : 'Aggiungi' }}</button>
      </form>
    </ng-template>
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: 20px; }
    .notice { display: flex; align-items: center; gap: 12px; background: var(--primary-soft); box-shadow: none; }
    .notice .grow { flex: 1; display: flex; flex-direction: column; }
    .notice .sub { font-size: 0.8125rem; color: var(--muted-fg); }
    .summary { display: flex; align-items: center; gap: 4px; font-size: 0.875rem; color: var(--muted-fg); padding: 0 4px; }
    .grow { flex: 1; }
    .game { align-items: center; padding-block: 12px; }
    .game:disabled { opacity: 1; cursor: default; }
    .game.mine { box-shadow: inset 3px 0 0 var(--primary); }
    .court { flex: none; font-size: 0.75rem; font-weight: 700; color: var(--muted-fg); background: var(--muted); border-radius: var(--r-s); padding: 2px 6px; }
    .teams { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
    .side { display: flex; align-items: center; gap: 8px; }
    .side .tname { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .side.win { font-weight: 600; }
    .pts { min-width: 28px; text-align: right; font-weight: 600; }
    .sets, .jolly { font-size: 0.8125rem; color: var(--muted-fg); }
    .score-grid { display: grid; grid-template-columns: minmax(0, 1.4fr) repeat(var(--sets), minmax(48px, 1fr)); gap: 8px; align-items: center; }
    .score-grid .hd { font-size: 0.75rem; color: var(--muted-fg); text-align: center; font-weight: 600; }
    .score-grid .tn { display: flex; align-items: center; gap: 6px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .score-grid input { text-align: center; padding: 8px 4px; font-size: 1.125rem; font-weight: 600; }
    .lbl { display: flex; align-items: center; gap: 2px; font-size: 0.875rem; font-weight: 500; }
    .jrow { flex-wrap: wrap; row-gap: 8px; }
    .jrow .seg { flex: none; max-width: 100%; }
    .seg.small button { flex: none; display: inline-flex; align-items: center; gap: 6px; min-height: 32px; padding: 0 10px; font-size: 0.8125rem;
      max-width: 132px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .seg.small .swatch { width: 10px; height: 10px; }
    .more { display: flex; flex-direction: column; gap: 12px; }
    .more summary { cursor: pointer; font-weight: 500; color: var(--primary); min-height: 44px; display: flex; align-items: center; }
    .more[open] { gap: 16px; }
    .more[open] > :not(summary) { margin-top: 12px; }
  `,
})
export class ScheduleTab {
  protected readonly store = inject(EventStore);
  protected readonly session = inject(Session);
  private readonly api = inject(Api);
  private readonly toasts = inject(Toasts);
  private readonly confirm = inject(Confirm);
  private readonly gameDlg = viewChild.required<ElementRef<HTMLDialogElement>>('gameDlg');
  private readonly addDlg = viewChild.required<ElementRef<HTMLDialogElement>>('addDlg');

  protected readonly busy = signal(false);
  protected readonly gameId = signal<string | null>(null);
  protected readonly game = computed(() => this.store.games().find((g) => g.id === this.gameId()) ?? null);
  protected readonly aPts = signal<string[]>([]);
  protected readonly bPts = signal<string[]>([]);
  protected readonly resErr = signal<string | null>(null);
  protected readonly slotErr = signal<string | null>(null);
  protected slot: { id: string | null; a: string; b: string; round: number; court: 1 | 2 } = { id: null, a: '', b: '', round: 1, court: 1 };

  protected readonly courts = computed(() => this.store.event()?.courts_auto ?? 1);
  protected readonly setRows = computed(() => Array(this.store.event()?.sets_count ?? 1).fill(0));
  protected readonly bestOf = computed(() => { const n = this.store.event()?.sets_count ?? 1; return n > 1 && n % 2 === 1; });
  protected readonly pointsInfo = computed(() => {
    const n = this.store.event()?.sets_count ?? 1;
    const l = ['In classifica: 3 punti a chi vince, 0 a chi perde.'];
    if (n > 1 && n % 2) l.push(`Se si arriva al ${n}º set: 2 punti a chi vince e 1 a chi perde.`);
    if (n % 2 === 0) l.push('Con i set pari: 1 punto a testa.');
    l.push('A pari punti contano il quoziente set e poi quello punti.');
    return l;
  });

  protected hex(teamId: string): string {
    const t = this.store.teamMap().get(teamId);
    return t ? COLOR.get(t.color as TeamColor)?.hex ?? '#888' : '#888';
  }

  protected playedIn(games: Game[]): number { return games.filter((g) => g.a_points).length; }

  protected isMine(g: Game): boolean {
    const uid = this.session.uid() ?? '';
    const t = this.store.teamOf().get(uid)?.id;
    return (!!t && (g.team_a === t || g.team_b === t)) || !!this.store.gameJollies().get(g.id)?.some((j) => j.user_id === uid);
  }

  protected winner(g: Game): 'a' | 'b' | null {
    if (!g.a_points || !g.b_points) return null;
    const a = setsWon(g.a_points, g.b_points), b = setsWon(g.b_points, g.a_points);
    return a > b ? 'a' : b > a ? 'b' : null;
  }

  protected score(g: Game, side: 'a' | 'b'): string {
    if (!g.a_points || !g.b_points) return '–';
    if (g.a_points.length === 1) return String(side === 'a' ? g.a_points[0] : g.b_points[0]);
    return String(side === 'a' ? setsWon(g.a_points, g.b_points) : setsWon(g.b_points, g.a_points));
  }

  protected setsText(g: Game): string {
    return (g.a_points ?? []).map((p, i) => `${p}-${g.b_points?.[i]}`).join(' · ');
  }

  protected jollyText(js: { user_id: string; team_id: string }[]): string {
    return js.map((j) => `${this.session.name(j.user_id)} con i ${this.store.teamName(j.team_id)}`).join(', ');
  }

  protected jollyTeam(g: Game, user: string): string | null {
    return this.store.gameJollies().get(g.id)?.find((j) => j.user_id === user)?.team_id ?? null;
  }

  protected openGame(g: Game): void {
    if (!this.session.isLeader()) return;
    const n = this.store.event()?.sets_count ?? 1;
    this.gameId.set(g.id);
    this.aPts.set(Array.from({ length: n }, (_, i) => g.a_points?.[i]?.toString() ?? ''));
    this.bPts.set(Array.from({ length: n }, (_, i) => g.b_points?.[i]?.toString() ?? ''));
    this.resErr.set(null);
    this.slotErr.set(null);
    this.slot = { id: g.id, a: g.team_a, b: g.team_b, round: g.round, court: g.court };
    this.gameDlg().nativeElement.showModal();
  }

  protected openAdd(): void {
    const t = this.store.teams();
    this.slot = { id: null, a: t[0]?.id ?? '', b: t[1]?.id ?? '', round: (this.store.rounds().at(-1)?.round ?? 0) + 1, court: 1 };
    this.slotErr.set(null);
    this.addDlg().nativeElement.showModal();
  }

  protected setPt(side: 'a' | 'b', i: number, v: string): void {
    const s = side === 'a' ? this.aPts : this.bPts;
    const l = [...s()];
    l[i] = (v ?? '').replace(/\D/g, '').slice(0, 2);
    s.set(l);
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

  protected async saveResult(): Promise<void> {
    const g = this.game();
    if (!g) return;
    const a: number[] = [], b: number[] = [];
    for (let i = 0; i < this.aPts().length; i++) {
      const x = this.aPts()[i], y = this.bPts()[i];
      if (!x && !y) continue;
      if (!x || !y) { this.resErr.set(`Manca un punteggio nel set ${i + 1}.`); return; }
      a.push(+x); b.push(+y);
    }
    if (!a.length) { this.resErr.set('Scrivi i punti delle due squadre.'); return; }
    this.resErr.set(null);
    this.busy.set(true);
    try {
      await this.api.saveResult(g.id, a, b);
      await this.store.reload();
      this.toasts.show('Risultato salvato');
      this.gameDlg().nativeElement.close();
    } catch (e) {
      this.resErr.set(errorMessage(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected async clearResult(): Promise<void> {
    const g = this.game();
    if (!g || !(await this.confirm.ask({ title: 'Cancellare il risultato di questa partita?', ok: 'Cancella', danger: true }))) return;
    if (await this.run(() => this.api.saveResult(g.id, null, null), 'Risultato cancellato')) this.gameDlg().nativeElement.close();
  }

  protected async setJolly(g: Game, user: string, team: string | null): Promise<void> {
    await this.run(() => this.api.setJolly(g.id, user, team));
  }

  protected async saveSlot(): Promise<void> {
    const s = this.slot;
    if (!s.a || !s.b || s.a === s.b) { this.slotErr.set('Scegli due squadre diverse.'); return; }
    this.slotErr.set(null);
    this.busy.set(true);
    try {
      if (s.id) await this.api.updateGame(s.id, s.a, s.b, +s.round, +s.court);
      else await this.api.addGame(this.store.id()!, s.a, s.b, +s.round || null, +s.court);
      await this.store.reload();
      this.toasts.show(s.id ? 'Partita aggiornata' : 'Partita aggiunta');
      (s.id ? this.gameDlg() : this.addDlg()).nativeElement.close();
    } catch (e) {
      this.slotErr.set(errorMessage(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected async removeGame(g: Game): Promise<void> {
    if (!(await this.confirm.ask({ title: 'Eliminare questa partita dal calendario?', ok: 'Elimina', danger: true }))) return;
    if (await this.run(() => this.api.deleteGame(g.id), 'Partita eliminata')) this.gameDlg().nativeElement.close();
  }

  protected async generate(): Promise<void> {
    const id = this.store.id()!;
    if (this.store.games().length &&
        !(await this.confirm.ask({ title: 'Rifare il calendario da capo? Le partite di adesso si tolgono.', ok: 'Rifai' }))) return;
    this.busy.set(true);
    try {
      let n: number;
      try {
        n = await this.api.generateCalendar(id, false);
      } catch (e) {
        if ((e as { code?: string }).code !== 'VBT10') throw e;
        if (!(await this.confirm.ask({ title: 'Ci sono già dei risultati: rifacendo il calendario si perdono. Continuare?', ok: 'Rifai', danger: true }))) return;
        n = await this.api.generateCalendar(id, true);
      }
      await this.store.reload();
      this.toasts.show(`Calendario fatto: ${n} partit${n === 1 ? 'a' : 'e'}`);
    } catch (e) {
      this.toasts.error(errorMessage(e));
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
}
