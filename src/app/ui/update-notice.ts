import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { SwUpdate } from '@angular/service-worker';
import { filter } from 'rxjs';
import { Icon } from './icon';

/** «Nuova versione pronta»: si attiva quando l'app va in secondo piano. L'avviso si chiude da solo dopo 10 secondi. */
@Component({
  selector: 'app-update-notice',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (shown()) {
      <div class="toast notice" role="status">
        <span class="grow">Nuova versione pronta: si attiva alla prossima apertura.</span>
        <button type="button" class="icon-btn" (click)="shown.set(false)" aria-label="Chiudi"><app-icon name="x" [size]="16" /></button>
      </div>
    }
  `,
  styles: `
    :host { display: contents; }
    .notice { display: flex; align-items: center; gap: 4px; padding: 4px 4px 4px 16px; }
    .grow { flex: 1; min-width: 0; }
    .icon-btn { color: inherit; }
  `,
})
export class UpdateNotice {
  protected readonly shown = signal(false);

  constructor() {
    const sw = inject(SwUpdate);
    if (!sw.isEnabled) return;
    sw.versionUpdates.pipe(filter((e) => e.type === 'VERSION_READY')).subscribe(() => {
      this.shown.set(true);
      setTimeout(() => this.shown.set(false), 10000);
      document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && location.reload(), { once: true });
    });
  }
}
