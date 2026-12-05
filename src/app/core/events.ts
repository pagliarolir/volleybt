import { computed, inject, Injectable, signal } from '@angular/core';
import { Api } from './api';
import { Cache } from './cache';
import { EventRow } from './models';
import { errorMessage } from './supabase';

/** Elenco degli eventi (Home ed Eventi): mostrato subito dalla memoria, aggiornato in sottofondo. */
@Injectable({ providedIn: 'root' })
export class Events {
  private readonly api = inject(Api);
  private readonly cache = inject(Cache);
  readonly list = signal<EventRow[] | null>(null);
  readonly error = signal<string | null>(null);

  /** in arrivo (non ancora finiti), dal più vicino */
  readonly upcoming = computed(() =>
    (this.list() ?? []).filter((e) => Date.parse(e.starts_at) + e.duration_min * 60_000 > Date.now())
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at)));
  readonly past = computed(() =>
    (this.list() ?? []).filter((e) => Date.parse(e.starts_at) + e.duration_min * 60_000 <= Date.now()));
  /** il prossimo che si gioca davvero */
  readonly next = computed(() => this.upcoming().find((e) => e.status === 'scheduled') ?? null);

  async load(): Promise<void> {
    if (!this.list()) this.list.set(this.cache.get<EventRow[]>('events') ?? null);
    try {
      const l = await this.api.events(null, 100);
      this.list.set(l);
      this.error.set(null);
      this.cache.set('events', l, true);
    } catch (e) {
      if (!this.list()) this.error.set(errorMessage(e));
    }
  }
}
