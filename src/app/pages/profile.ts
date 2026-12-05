import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Api } from '../core/api';
import { Confirm } from '../core/confirm';
import { fmtWhen } from '../core/format';
import { toSquareJpeg } from '../core/image';
import { NotifyPrefs, Visibility } from '../core/models';
import { Push } from '../core/push';
import { Session } from '../core/session';
import { errorMessage } from '../core/supabase';
import { THEMES, Theme, ThemeChoice } from '../core/theme';
import { Toasts } from '../core/toast';
import { Avatar } from '../ui/avatar';
import { Icon } from '../ui/icon';
import { InfoTip } from '../ui/info-tip';

const NOTIFY: { key: keyof NotifyPrefs; label: string; leaders?: boolean }[] = [
  { key: 'events', label: 'Nuovi eventi' },
  { key: 'event_changes', label: 'Cambi e annullamenti' },
  { key: 'plan', label: 'Squadre e calendario' },
  { key: 'chat', label: 'Messaggi in chat' },
  { key: 'withdrawal', label: 'Ritiri dopo la chiusura', leaders: true },
];

const VISIBLE: { key: keyof Visibility; label: string }[] = [
  { key: 'last_name', label: 'Cognome' },
  { key: 'nickname', label: 'Soprannome' },
  { key: 'birth_date', label: 'Data di nascita' },
  { key: 'height_cm', label: 'Altezza' },
  { key: 'weight_kg', label: 'Peso' },
  { key: 'avatar', label: 'Foto' },
];

/** Profilo: foto, dati, chi vede cosa, notifiche, aspetto e account. Le statistiche personali per ora sono nascoste. */
@Component({
  selector: 'app-profile',
  imports: [FormsModule, RouterLink, Avatar, Icon, InfoTip],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="page">
      @if (session.profile(); as p) {
        <header class="me">
          <div class="photo">
            @if (preview(); as pv) { <img class="avatar" [src]="pv.url" alt="" width="88" height="88" /> }
            @else { <app-avatar [userId]="p.id" [size]="88" /> }
            <label class="round-btn cam" aria-label="Cambia foto">
              <app-icon name="camera" [size]="18" />
              <input type="file" accept="image/*" class="sr-only" (change)="pickPhoto($event)" />
            </label>
          </div>
          <div class="who">
            <h1>{{ session.fullName(p.id) }}</h1>
            <div class="badges">
              @if (session.isTrueLeader()) { <span class="badge primary"><app-icon name="shield" [size]="14" />Leader</span> }
              @else if (session.isLeader()) { <span class="badge primary"><app-icon name="shield" [size]="14" />Poteri da Leader</span> }
              @if (session.me()?.founder) { <span class="badge">Fondatore</span> }
              @if (session.yellowCard()) { <span class="badge warning"><i class="yellow-card" aria-hidden="true"></i>Giallo</span> }
              @if (session.punishment()) { <span class="badge negative">In punizione</span> }
            </div>
          </div>
        </header>
        @if (preview()) {
          <div class="actions">
            <button class="btn" (click)="cancelPhoto()">Annulla</button>
            <button class="btn primary" [disabled]="busy()" (click)="savePhoto()">Usa questa foto</button>
          </div>
        } @else if (p.avatar_path) {
          <button class="btn ghost sm self" [disabled]="busy()" (click)="removePhoto()">Togli la foto</button>
        }

        @if (session.punishment(); as pu) {
          <div class="card warn">
            <b>Sei in punizione</b>
            <span>{{ pu.ends_at ? 'Fino a ' + when(pu.ends_at) : 'Fino a nuovo ordine' }}@if (pu.reason) { · {{ pu.reason }} }</span>
            <span class="muted small">Puoi guardare tutto, ma non iscriverti né scrivere in chat.</span>
          </div>
        }

        @if (session.isLeader() || session.isTrueLeader()) {
          <a class="card link" routerLink="/gestione">
            <span class="tile"><app-icon name="settings" /></span>
            <span class="grow"><b>Gestione</b><span class="sub">Gruppo, Leader, punizioni, inviti e impostazioni</span></span>
            <app-icon name="chevron" [size]="18" class="muted" />
          </a>
        }

        <section class="section">
          <div class="section-head"><h2>I tuoi dati</h2></div>
          <form class="card form" (ngSubmit)="saveData()">
            <div class="grid2">
              <label class="field"><span>Nome</span><input name="fn" required maxlength="40" [(ngModel)]="d.first_name" autocomplete="given-name" /></label>
              <label class="field"><span>Cognome</span><input name="ln" maxlength="60" [(ngModel)]="d.last_name" autocomplete="family-name" /></label>
            </div>
            <label class="field"><span>Soprannome</span><input name="nn" maxlength="30" [(ngModel)]="d.nickname" /></label>
            <div class="grid2">
              <label class="field"><span>Nato il</span><input name="bd" type="date" [(ngModel)]="d.birth_date" /></label>
              <label class="field"><span>Altezza (cm)</span><input name="h" type="number" min="120" max="230" inputmode="numeric" [(ngModel)]="d.height_cm" /></label>
            </div>
            <label class="field half"><span>Peso (kg)</span><input name="w" type="number" min="30" max="250" step="0.1" inputmode="decimal" [(ngModel)]="d.weight_kg" /></label>
            <button class="btn block" type="submit" [disabled]="busy()">Salva</button>
          </form>
        </section>

        <section class="section">
          <div class="section-head"><h2>Chi vede cosa
            <app-info-tip [lines]="['Il nome lo vedono sempre tutti.', 'Spento: gli altri non lo vedono. I Leader vedono comunque il cognome.']" /></h2></div>
          <ul class="rows">
            @for (v of visible; track v.key) {
              <li><label class="row check"><span class="grow">{{ v.label }}</span>
                <input type="checkbox" [checked]="p.visibility[v.key]" (change)="setVisible(v.key, $any($event.target).checked)" /></label></li>
            }
          </ul>
        </section>

        <section class="section">
          <div class="section-head"><h2>Notifiche</h2></div>
          <div class="card push">
            @switch (push.state()) {
              @case ('on') { <span class="grow">Le notifiche sono attive su questo dispositivo.</span>
                <button class="btn sm" (click)="togglePush(false)">Spegni</button> }
              @case ('off') { <span class="grow">Ricevi un avviso per eventi, squadre e conti.</span>
                <button class="btn sm primary" (click)="togglePush(true)">Attiva</button> }
              @case ('denied') { <span class="grow muted">Le notifiche sono bloccate nelle impostazioni del browser.</span> }
              @case ('needs-install') { <span class="grow muted">Su iPhone le notifiche arrivano solo con l'app aggiunta alla schermata Home (Condividi → Aggiungi alla schermata Home).</span> }
              @default { <span class="grow muted">Questo browser non supporta le notifiche.</span> }
            }
          </div>
          <ul class="rows">
            @for (n of notify(); track n.key) {
              <li><label class="row check"><span class="grow">{{ n.label }}</span>
                <input type="checkbox" [checked]="pref(n.key)" (change)="setPref(n.key, $any($event.target).checked)" /></label></li>
            }
          </ul>
        </section>

        <section class="section">
          <div class="section-head"><h2>Aspetto</h2></div>
          <div class="themes" role="radiogroup" aria-label="Tema">
            @for (t of themes; track t.key) {
              <button type="button" class="theme" role="radio" [attr.aria-checked]="theme.choice() === t.key" (click)="setTheme(t.key)">
                <span class="sw" aria-hidden="true"><i [style.background]="t.swatch[0]"></i><i [style.background]="t.swatch[1]"></i></span>
                <span>{{ t.label }}</span>
              </button>
            }
          </div>
        </section>

        <section class="section">
          <div class="section-head"><h2>Account</h2></div>
          <div class="rows">
            <a class="row" routerLink="/nuova-password"><app-icon name="key" class="muted" /><span class="grow">Cambia password</span><app-icon name="chevron" [size]="18" class="muted" /></a>
            <button class="row" (click)="logout()"><app-icon name="logout" class="muted" /><span class="grow">Esci</span></button>
          </div>
        </section>
      }
    </main>
  `,
  styles: `
    .me { display: flex; align-items: center; gap: 16px; }
    .photo { position: relative; flex: none; }
    .photo img { border-radius: 999px; object-fit: cover; }
    .cam { position: absolute; right: -4px; bottom: -4px; width: 36px; height: 36px; cursor: pointer; }
    .who { min-width: 0; display: flex; flex-direction: column; gap: 6px; }
    .who h1 { font-size: 1.5rem; font-weight: 600; letter-spacing: -0.015em; overflow-wrap: anywhere; }
    .badges { display: flex; flex-wrap: wrap; gap: 6px; }
    .self { align-self: flex-start; }
    .warn { display: flex; flex-direction: column; gap: 2px; background: var(--negative-soft); box-shadow: none; }
    .link { display: flex; align-items: center; gap: 12px; text-decoration: none; color: inherit; }
    .link .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; }
    .link .sub { font-size: 0.8125rem; color: var(--muted-fg); }
    .half { max-width: calc(50% - 6px); }
    .push { display: flex; align-items: center; gap: 12px; font-size: 0.875rem; }
    .push .grow { flex: 1; }
    .row.check { min-height: 52px; cursor: pointer; }
    .themes { display: grid; grid-template-columns: repeat(auto-fill, minmax(100px, 1fr)); gap: 8px; }
    .theme { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 12px 8px; border: 0; border-radius: var(--r-xl); cursor: pointer;
      background: var(--card); color: var(--fg); box-shadow: var(--card-shadow), 0 0 0 1px var(--border); font-weight: 500; font-size: 0.875rem; }
    .theme[aria-checked='true'] { box-shadow: 0 0 0 2px var(--primary); }
    .sw { display: flex; width: 44px; height: 28px; border-radius: var(--r-m); overflow: hidden; box-shadow: inset 0 0 0 1px oklch(0 0 0 / 12%); }
    .sw i { flex: 1; }
  `,
})
export class ProfilePage {
  protected readonly session = inject(Session);
  protected readonly push = inject(Push);
  protected readonly theme = inject(Theme);
  private readonly api = inject(Api);
  private readonly toasts = inject(Toasts);
  private readonly confirm = inject(Confirm);
  private readonly router = inject(Router);

  protected readonly themes = THEMES;
  protected readonly visible = VISIBLE;
  protected readonly when = fmtWhen;
  protected readonly busy = signal(false);
  protected readonly preview = signal<{ blob: Blob; url: string } | null>(null);
  protected d = { first_name: '', last_name: '', nickname: '', birth_date: '', height_cm: null as number | null, weight_kg: null as number | null };
  protected readonly notify = computed(() => NOTIFY.filter((n) => !n.leaders || this.session.isLeader()));

  constructor() {
    effect(() => {
      const p = this.session.profile();
      if (!p) return;
      untracked(() => {
        this.d = { first_name: p.first_name, last_name: p.last_name ?? '', nickname: p.nickname ?? '', birth_date: p.birth_date ?? '',
          height_cm: p.height_cm, weight_kg: p.weight_kg };
      });
    });
  }

  private async save(patch: Parameters<Api['updateMyProfile']>[0], ok?: string): Promise<void> {
    const uid = this.session.uid();
    if (!uid) return;
    this.busy.set(true);
    try {
      await this.api.updateMyProfile(patch, uid);
      await this.session.refresh();
      if (ok) this.toasts.show(ok);
    } catch (e) {
      this.toasts.error(errorMessage(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected async saveData(): Promise<void> {
    const t = (s: string) => s.trim() || null;
    if (!this.d.first_name.trim()) { this.toasts.error('Scrivi il tuo nome.'); return; }
    await this.save({
      first_name: this.d.first_name.trim(), last_name: t(this.d.last_name), nickname: t(this.d.nickname), birth_date: this.d.birth_date || null,
      height_cm: this.d.height_cm ? +this.d.height_cm : null, weight_kg: this.d.weight_kg ? +this.d.weight_kg : null,
    }, 'Dati salvati');
  }

  protected async setVisible(k: keyof Visibility, on: boolean): Promise<void> {
    const p = this.session.profile();
    if (p) await this.save({ visibility: { ...p.visibility, [k]: on } });
  }

  protected pref(k: keyof NotifyPrefs): boolean {
    const v = this.session.profile()?.notify_prefs?.[k];
    return v ?? k !== 'chat';
  }

  protected async setPref(k: keyof NotifyPrefs, on: boolean): Promise<void> {
    const p = this.session.profile();
    if (p) await this.save({ notify_prefs: { ...p.notify_prefs, [k]: on } });
  }

  protected async togglePush(on: boolean): Promise<void> {
    try {
      if (on) await this.push.enable(); else await this.push.disable();
    } catch (e) {
      this.toasts.error(errorMessage(e));
      void this.push.check();
    }
  }

  protected setTheme(t: ThemeChoice): void {
    this.theme.set(t);
  }

  protected async pickPhoto(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      const blob = await toSquareJpeg(file);
      this.cancelPhoto();
      this.preview.set({ blob, url: URL.createObjectURL(blob) });
    } catch (err) {
      this.toasts.error(errorMessage(err));
    }
  }

  protected cancelPhoto(): void {
    const p = this.preview();
    if (p) URL.revokeObjectURL(p.url);
    this.preview.set(null);
  }

  protected async savePhoto(): Promise<void> {
    const p = this.preview();
    const uid = this.session.uid();
    if (!p || !uid) return;
    this.busy.set(true);
    try {
      await this.api.setAvatar(uid, p.blob, this.session.profile()?.avatar_path ?? null);
      this.cancelPhoto();
      await this.session.refresh();
      this.toasts.show('Foto aggiornata');
    } catch (err) {
      this.toasts.error(errorMessage(err));
    } finally {
      this.busy.set(false);
    }
  }

  protected async removePhoto(): Promise<void> {
    const uid = this.session.uid();
    const path = this.session.profile()?.avatar_path;
    if (!uid || !path || !(await this.confirm.ask({ title: 'Togliere la foto profilo?', ok: 'Togli', danger: true }))) return;
    this.busy.set(true);
    try {
      await this.api.removeAvatar(uid, path);
      await this.session.refresh();
      this.toasts.show('Foto tolta');
    } catch (err) {
      this.toasts.error(errorMessage(err));
    } finally {
      this.busy.set(false);
    }
  }

  protected async logout(): Promise<void> {
    if (!(await this.confirm.ask({ title: 'Uscire da VolleyBT su questo dispositivo?', ok: 'Esci' }))) return;
    await this.session.signOut();
    await this.router.navigateByUrl('/accesso');
  }
}
