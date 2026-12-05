import { afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, Injector, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { Api } from '../core/api';
import { Confirm } from '../core/confirm';
import { daysAgo, fmtDayLong, fmtTime } from '../core/format';
import { ChatMessage } from '../core/models';
import { scrollAppTo } from '../core/scroller';
import { Session } from '../core/session';
import { errorMessage, Supabase } from '../core/supabase';
import { Toasts } from '../core/toast';
import { Avatar } from '../ui/avatar';
import { Icon } from '../ui/icon';
import { EventStore } from './event-store';

/** Chat dell'evento: aperta fino a 24 ore dopo la fine. I messaggi arrivano da soli (Realtime). */
@Component({
  selector: 'app-chat-tab',
  imports: [FormsModule, Avatar, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (loading() && !messages().length) {
      @for (i of [1, 2, 3]; track i) { <div class="skel" style="height: 52px; width: 70%" [style.margin-left]="i === 2 ? 'auto' : '0'"></div> }
    } @else if (!messages().length) {
      <div class="empty">
        <span class="tile"><app-icon name="chat" /></span>
        <b>Nessun messaggio</b>
        <p>Per accordarsi su passaggi, palloni e terzo tempo.</p>
      </div>
    }
    <ol class="msgs" aria-live="polite">
      @for (m of groups(); track m.msg.id) {
        @if (m.day) { <li class="day">{{ m.day }}</li> }
        <li class="msg" [class.mine]="m.msg.user_id === session.uid()" [class.cont]="m.cont">
          @if (m.msg.user_id !== session.uid()) {
            @if (!m.cont) { <app-avatar [userId]="m.msg.user_id" [size]="30" /> } @else { <span class="spacer"></span> }
          }
          <div class="bubble" (click)="maybeDelete(m.msg)">
            @if (!m.cont && m.msg.user_id !== session.uid()) { <b class="who">{{ session.name(m.msg.user_id) }}</b> }
            <span class="body">{{ m.msg.body }}</span>
            <time class="at">{{ time(m.msg.created_at) }}</time>
          </div>
        </li>
      }
    </ol>
    @if (open()) {
      @if (session.punishment()) {
        <p class="closed muted">Sei in punizione: puoi leggere, ma non scrivere.</p>
      } @else {
        <form class="composer" (ngSubmit)="send()">
          <textarea class="input" name="body" rows="1" maxlength="1000" placeholder="Scrivi un messaggio" [(ngModel)]="text"
                    (keydown.enter)="enter($any($event))" aria-label="Messaggio"></textarea>
          <button class="round-btn send" type="submit" [disabled]="busy() || !text.trim()" aria-label="Invia"><app-icon name="send" [size]="20" /></button>
        </form>
      }
    } @else {
      <p class="closed muted">La chat di questo evento è chiusa.</p>
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: 8px; }
    .msgs { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
    .day { align-self: center; margin: 12px 0 4px; font-size: 0.75rem; font-weight: 600; color: var(--muted-fg); text-transform: capitalize; }
    .msg { display: flex; align-items: flex-end; gap: 8px; max-width: 86%; margin-top: 6px; }
    .msg.cont { margin-top: 0; }
    .msg.mine { align-self: flex-end; flex-direction: row-reverse; }
    .spacer { width: 30px; flex: none; }
    .bubble { display: flex; flex-direction: column; padding: 8px 12px; border-radius: 16px; background: var(--card); box-shadow: 0 0 0 1px var(--border);
      min-width: 0; overflow-wrap: anywhere; }
    .msg.mine .bubble { background: var(--primary); color: var(--primary-fg); box-shadow: none; }
    .who { font-size: 0.75rem; color: var(--primary); }
    .body { white-space: pre-wrap; }
    .at { align-self: flex-end; font-size: 0.6875rem; opacity: 0.7; }
    .composer { position: sticky; bottom: 0; display: flex; align-items: flex-end; gap: 8px; padding: 12px 0 4px; background: var(--bg); z-index: 2; }
    .composer textarea { flex: 1; resize: none; min-height: 44px; max-height: 140px; border-radius: 22px; padding: 10px 16px; field-sizing: content; }
    .send { background: var(--primary); color: var(--primary-fg); box-shadow: none; }
    .closed { text-align: center; padding: 16px; font-size: 0.875rem; }
  `,
})
export class ChatTab {
  protected readonly session = inject(Session);
  private readonly store = inject(EventStore);
  private readonly api = inject(Api);
  private readonly sb = inject(Supabase).client;
  private readonly toasts = inject(Toasts);
  private readonly confirm = inject(Confirm);
  private readonly injector = inject(Injector);

  protected readonly messages = signal<ChatMessage[]>([]);
  protected readonly loading = signal(true);
  protected readonly busy = signal(false);
  protected text = '';
  private channel: RealtimeChannel | null = null;
  protected readonly time = fmtTime;

  protected readonly open = computed(() => {
    const e = this.store.event();
    return !!e && this.store.now() <= Date.parse(e.chat_closes_at);
  });

  /** un giorno nuovo apre un separatore; messaggi di fila della stessa persona si attaccano */
  protected readonly groups = computed(() => {
    let lastDay = '', lastUser = '', lastAt = 0;
    return this.messages().map((msg) => {
      const d = fmtDayLong(msg.created_at);
      const ago = daysAgo(msg.created_at);
      const day = d !== lastDay ? (ago === 0 ? 'oggi' : ago === 1 ? 'ieri' : d) : null;
      const at = Date.parse(msg.created_at);
      const cont = !day && msg.user_id === lastUser && at - lastAt < 5 * 60_000;
      lastDay = d; lastUser = msg.user_id; lastAt = at;
      return { msg, day, cont };
    });
  });

  constructor() {
    const id = this.store.id();
    if (id) {
      void this.load(id);
      this.channel = this.sb.channel(`chat-${id}`)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages', filter: `event_id=eq.${id}` }, (p) => {
          const m = p.new as ChatMessage;
          if (!this.messages().some((x) => x.id === m.id)) { this.messages.update((l) => [...l, m]); this.toEnd(); }
        })
        .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'chat_messages' }, (p) => {
          const old = p.old as { id?: number };
          if (old.id) this.messages.update((l) => l.filter((x) => x.id !== old.id));
        })
        .subscribe();
    }
    inject(DestroyRef).onDestroy(() => void this.channel?.unsubscribe());
  }

  private async load(id: string): Promise<void> {
    try {
      this.messages.set(await this.api.chat(id));
      this.toEnd('instant');
    } catch (e) {
      this.toasts.error(errorMessage(e));
    } finally {
      this.loading.set(false);
    }
  }

  private toEnd(behavior: ScrollBehavior = 'smooth'): void {
    afterNextRender(() => scrollAppTo('end', behavior), { injector: this.injector });
  }

  protected enter(e: KeyboardEvent): void {
    // Invio manda (con la tastiera fisica); Maiusc+Invio va a capo
    if (e.shiftKey || matchMedia('(pointer: coarse)').matches) return;
    e.preventDefault();
    void this.send();
  }

  protected async send(): Promise<void> {
    const body = this.text.trim();
    const id = this.store.id();
    if (!body || !id) return;
    this.busy.set(true);
    try {
      const mid = await this.api.sendChat(id, body);
      this.text = '';
      // subito nella lista, senza aspettare Realtime
      if (!this.messages().some((x) => x.id === mid)) {
        this.messages.update((l) => [...l, { id: mid, event_id: id, user_id: this.session.uid()!, body, created_at: new Date().toISOString() }]);
        this.toEnd();
      }
    } catch (e) {
      this.toasts.error(errorMessage(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected async maybeDelete(m: ChatMessage): Promise<void> {
    const mine = m.user_id === this.session.uid();
    if (!mine && !this.session.isLeader()) return;
    if (!(await this.confirm.ask({ title: mine ? 'Eliminare il tuo messaggio?' : `Eliminare il messaggio di ${this.session.name(m.user_id)}?`, ok: 'Elimina', danger: true }))) return;
    try {
      await this.api.deleteChat(m.id);
      this.messages.update((l) => l.filter((x) => x.id !== m.id));
    } catch (e) {
      this.toasts.error(errorMessage(e));
    }
  }
}
