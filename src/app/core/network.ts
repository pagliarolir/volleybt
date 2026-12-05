import { Injectable, signal } from '@angular/core';

/**
 * Stato della rete per la striscia «Sei offline». Al ritorno della rete i dati si aggiornano da soli
 * (core/foreground.ts ascolta anche l'evento `online`).
 */
@Injectable({ providedIn: 'root' })
export class Network {
  readonly online = signal(navigator.onLine);
  /** «Di nuovo online», per un paio di secondi */
  readonly back = signal(false);
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    addEventListener('offline', () => {
      clearTimeout(this.timer);
      this.back.set(false);
      this.online.set(false);
    });
    addEventListener('online', () => {
      this.online.set(true);
      this.back.set(true);
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.back.set(false), 2000);
    });
  }
}
