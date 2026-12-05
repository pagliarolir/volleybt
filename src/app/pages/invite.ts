import { ChangeDetectionStrategy, Component, inject, input, OnInit, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api } from '../core/api';
import { Session } from '../core/session';
import { errorMessage } from '../core/supabase';
import { Toasts } from '../core/toast';
import { Icon } from '../ui/icon';

/** Link d'invito (valido una volta, per 7 giorni) a collegare un account a un giocatore creato da un Leader. */
@Component({
  selector: 'app-invite',
  imports: [RouterLink, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="page">
      @if (loading()) {
        <div class="skel" style="height: 32px; width: 60%"></div>
        <div class="skel" style="height: 120px; border-radius: var(--r-2xl)"></div>
      } @else if (!info()) {
        <div class="empty">
          <span class="tile"><app-icon name="link" /></span>
          <b>Invito non valido</b>
          <p>Il link è scaduto o è già stato usato. Chiedine uno nuovo a un Leader.</p>
          <a class="btn" routerLink="/">Vai all'app</a>
        </div>
      } @else {
        <header class="page-head"><h1>Ciao {{ info()!.first_name }}!</h1></header>
        <div class="card stack">
          <p>Un Leader ha creato il tuo profilo nel gruppo: le partite che hai giocato sono già lì. Collegalo a un account per iscriverti agli eventi e seguire tutto.</p>
          @if (session.auth()) {
            <p class="small muted">Sei collegato come {{ session.name(session.uid()) }}: il profilo di {{ info()!.first_name }} si unisce al tuo account.</p>
            <button class="btn primary block" [disabled]="busy()" (click)="claim()">Collega al mio account</button>
          } @else {
            <a class="btn primary block" routerLink="/accesso" [queryParams]="{ invito: token(), modo: 'nuovo' }">Crea il mio account</a>
            <a class="btn block" routerLink="/accesso" [queryParams]="{ invito: token() }">Ho già un account</a>
          }
        </div>
      }
    </main>
  `,
  styles: `.stack { display: flex; flex-direction: column; gap: 12px; }`,
})
export class InvitePage implements OnInit {
  readonly token = input.required<string>();
  protected readonly session = inject(Session);
  private readonly api = inject(Api);
  private readonly toasts = inject(Toasts);
  private readonly router = inject(Router);
  protected readonly info = signal<{ first_name: string } | null>(null);
  protected readonly loading = signal(true);
  protected readonly busy = signal(false);

  async ngOnInit(): Promise<void> {
    await this.session.whenReady();
    this.info.set(await this.api.inviteInfo(this.token()).catch(() => null));
    this.loading.set(false);
  }

  protected async claim(): Promise<void> {
    this.busy.set(true);
    try {
      const name = await this.api.claimGuest(this.token());
      await this.session.refresh();
      this.toasts.show(`Fatto: il profilo di ${name} ora è il tuo.`);
      await this.router.navigateByUrl('/');
    } catch (e) {
      this.toasts.error(errorMessage(e));
    } finally {
      this.busy.set(false);
    }
  }
}
