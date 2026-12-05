import { ChangeDetectionStrategy, Component, computed, inject, OnInit, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Api } from '../core/api';
import { daysAgo, fmtDayLong, fmtTime } from '../core/format';
import { Notice } from '../core/models';
import { errorMessage } from '../core/supabase';
import { Toasts } from '../core/toast';
import { Unread } from '../core/unread';
import { Icon } from '../ui/icon';

const ICON: Record<string, string> = {
  event_new: 'calendar', event_changed: 'pencil', event_cancelled: 'x', bookings_closed: 'lock', plan_published: 'megaphone',
  team_change: 'swap', withdrawal: 'logout', booked_by_leader: 'check', removed_by_leader: 'x', chat: 'chat',
  punished: 'card', pardoned: 'check', role: 'shield', delegation: 'shield', leader_proposal: 'shield', leader_proposal_done: 'shield',
  member_pending: 'users', member_approved: 'check', guest_linked: 'link',
  pay_expense: 'euro', pay_check: 'euro', pay_confirmed: 'euro', pay_rejected: 'euro', pay_reminder: 'bell', pay_ask_methods: 'wallet',
  pay_card: 'card', pay_card_reminder: 'card',
};

/** Avvisi: tutto quello che è arrivato anche come notifica. Aprendo la pagina diventano letti. */
@Component({
  selector: 'app-inbox',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="page">
      <header class="page-head"><h1>Avvisi</h1></header>
      @if (items(); as list) {
        @if (list.length) {
          @for (g of groups(); track g.day) {
            <section class="section">
              <div class="section-head"><h2>{{ g.day }}</h2></div>
              <ul class="rows">
                @for (n of g.items; track n.id) {
                  <li class="item" [class.unread]="!n.read_at">
                    <button class="row" (click)="open(n)">
                      <span class="tile"><app-icon [name]="icon(n.kind)" [size]="20" /></span>
                      <span class="grow">
                        <b>{{ n.title }}</b>
                        <span class="body">{{ n.body }}</span>
                        <span class="at">{{ time(n.created_at) }}</span>
                      </span>
                    </button>
                    <button class="icon-btn del" (click)="remove(n)" aria-label="Elimina l'avviso"><app-icon name="x" [size]="16" /></button>
                  </li>
                }
              </ul>
            </section>
          }
        } @else {
          <div class="empty">
            <span class="tile"><app-icon name="bell" /></span>
            <b>Nessun avviso</b>
            <p>Qui trovi nuovi eventi, squadre, cambi e conti.</p>
          </div>
        }
      } @else if (err()) {
        <div class="empty"><span class="tile"><app-icon name="alert" /></span><b>{{ err() }}</b>
          <button class="btn" (click)="load()">Riprova</button></div>
      } @else {
        @for (i of [1, 2, 3, 4]; track i) { <div class="skel" style="height: 72px; border-radius: var(--r-2xl)"></div> }
      }
    </main>
  `,
  styles: `
    .item { position: relative; display: flex; align-items: stretch; border-bottom: 1px solid var(--border); }
    .item:last-child { border-bottom: 0; }
    .item .row { border-bottom: 0; align-items: flex-start; padding-right: 4px; }
    .item.unread .tile { background: var(--primary); color: var(--primary-fg); }
    .grow b { font-weight: 600; }
    .body { font-size: 0.875rem; color: var(--fg); white-space: normal; }
    .at { font-size: 0.75rem; color: var(--muted-fg); margin-top: 2px; }
    .del { align-self: center; margin-right: 4px; }
  `,
})
export class InboxPage implements OnInit {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly toasts = inject(Toasts);
  private readonly unread = inject(Unread);
  protected readonly items = signal<Notice[] | null>(null);
  protected readonly err = signal<string | null>(null);
  protected readonly time = fmtTime;

  protected readonly groups = computed(() => {
    const out: { day: string; items: Notice[] }[] = [];
    for (const n of this.items() ?? []) {
      const ago = daysAgo(n.created_at);
      const day = ago === 0 ? 'Oggi' : ago === 1 ? 'Ieri' : fmtDayLong(n.created_at);
      const g = out.at(-1);
      if (g && g.day === day) g.items.push(n); else out.push({ day, items: [n] });
    }
    return out;
  });

  ngOnInit(): void {
    void this.load();
  }

  async load(): Promise<void> {
    try {
      const l = await this.api.notifications();
      this.items.set(l);
      this.err.set(null);
      if (l.some((n) => !n.read_at)) {
        await this.api.markRead(null);
        void this.unread.refresh();
      }
    } catch (e) {
      this.err.set(errorMessage(e));
    }
  }

  protected icon(kind: string): string { return ICON[kind] ?? 'bell'; }

  protected open(n: Notice): void {
    if (n.url) void this.router.navigateByUrl(n.url);
  }

  protected async remove(n: Notice): Promise<void> {
    this.items.update((l) => (l ?? []).filter((x) => x.id !== n.id));
    try { await this.api.deleteNotice(n.id); } catch (e) { this.toasts.error(errorMessage(e)); void this.load(); }
  }
}
