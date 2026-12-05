import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import { Session } from '../core/session';
import { Icon } from '../ui/icon';

@Component({
  selector: 'app-pending',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="page">
      <div class="empty">
        <span class="tile"><app-icon [name]="session.profile()?.pending ? 'clock' : 'lock'" /></span>
        @if (session.profile()?.pending) {
          <b>Richiesta inviata</b>
          <p>Un Leader deve approvare il tuo ingresso nel gruppo. Ti arriva un avviso appena fatto.</p>
        } @else {
          <b>Account non attivo</b>
          <p>Questo account è stato tolto dal gruppo. Se pensi sia un errore, scrivi a un Leader.</p>
        }
        <div class="actions">
          <button class="btn primary" (click)="check()">Controlla di nuovo</button>
          <button class="btn ghost" (click)="logout()">Esci</button>
        </div>
      </div>
    </main>
  `,
})
export class PendingPage {
  protected readonly session = inject(Session);
  private readonly router = inject(Router);

  protected async check(): Promise<void> {
    await this.session.refresh().catch(() => undefined);
    const p = this.session.profile();
    if (p?.active && !p.pending) await this.router.navigateByUrl('/');
  }

  protected async logout(): Promise<void> {
    await this.session.signOut();
    await this.router.navigateByUrl('/accesso');
  }
}
