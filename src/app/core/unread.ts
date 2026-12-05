import { effect, inject, Injectable, signal } from '@angular/core';
import { Api } from './api';
import { onForeground } from './foreground';
import { Session } from './session';
import { Supabase } from './supabase';

/** Avvisi non letti (pallino sulla voce Avvisi): si aggiorna all'avvio, al ritorno in primo piano e con Realtime. */
@Injectable({ providedIn: 'root' })
export class Unread {
  private readonly api = inject(Api);
  private readonly sb = inject(Supabase).client;
  readonly count = signal(0);
  private channel: ReturnType<typeof this.sb.channel> | null = null;

  constructor() {
    const session = inject(Session);
    effect(() => {
      const uid = session.uid();
      void this.channel?.unsubscribe();
      this.channel = null;
      if (!uid) { this.count.set(0); return; }
      void this.refresh();
      this.channel = this.sb.channel(`avvisi-${uid}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications', filter: `user_id=eq.${uid}` }, () => void this.refresh())
        .subscribe();
    });
    onForeground(() => void this.refresh(), 5_000);
  }

  async refresh(): Promise<void> {
    try { this.count.set(await this.api.unreadCount()); } catch { /* offline: resta il numero di prima */ }
  }
}
