import { computed, inject, Injectable, Injector, signal } from '@angular/core';
import { Router } from '@angular/router';
import type { Session as AuthSession } from '@supabase/supabase-js';
import { environment } from '../../environments/environment';
import { Api } from './api';
import { Cache } from './cache';
import { onForeground } from './foreground';
import { Bootstrap, Me, Member, Profile, Punishment, Settings } from './models';
import { Supabase } from './supabase';

// Letto al caricamento del modulo, prima che Supabase consumi e ripulisca l'indirizzo del link di recupero
const RECOVERY_LINK = /type=recovery/.test(location.hash + location.search);

/** Stato dell'utente collegato e anagrafica del gruppo. */
@Injectable({ providedIn: 'root' })
export class Session {
  private readonly sb = inject(Supabase).client;
  private readonly injector = inject(Injector);
  private readonly cache = inject(Cache);

  /** Entrato dal link dell'email di recupero: deve scegliere una nuova password. */
  readonly recovering = signal(RECOVERY_LINK);

  readonly auth = signal<AuthSession | null>(null);
  readonly me = signal<Me | null>(null);
  readonly members = signal<Member[]>([]);
  readonly settings = signal<Settings | null>(null);
  readonly ready = signal(false);
  /** punizione in corso (cartellino rosso dei Leader) */
  readonly punishment = signal<Punishment | null>(null);
  /** cartellino giallo: quota dei campi non saldata entro le 12 del giorno dopo l'evento */
  readonly yellowCard = signal<Bootstrap['yellow_card']>(null);
  /** id utente -> link firmato della foto profilo */
  readonly avatarUrls = signal(new Map<string, string>());
  private readonly signedAvatars = new Map<string, { url: string; expires: number }>();

  readonly uid = computed(() => this.auth()?.user.id ?? null);
  readonly profile = computed<Profile | null>(() => this.me()?.profile ?? null);
  /** poteri da Leader (Leader o delegato, non in punizione) */
  readonly isLeader = computed(() => this.me()?.leader_powers ?? false);
  /** Leader di ruolo (uno dei tre) */
  readonly isTrueLeader = computed(() => this.me()?.is_leader ?? false);
  readonly leaderIds = computed(() => this.me()?.leaders ?? []);
  readonly memberMap = computed(() => new Map(this.members().map((m) => [m.id, m])));
  readonly activeMembers = computed(() =>
    this.members().filter((m) => m.active && !m.pending).sort((a, b) => this.name(a.id).localeCompare(this.name(b.id), 'it')),
  );
  /** membri con un account: gli unici che possono agire (ricevere poteri, essere puniti…) */
  readonly accountMembers = computed(() => this.activeMembers().filter((m) => !m.guest));

  private readonly readyPromise: Promise<void>;

  constructor() {
    this.readyPromise = this.init();
  }

  whenReady(): Promise<void> {
    return this.readyPromise;
  }

  private async init(): Promise<void> {
    const { data } = await this.sb.auth.getSession();
    this.auth.set(data.session);
    this.cache.setUser(data.session?.user.id ?? null);
    // con i dati dell'ultima volta l'app parte subito e si aggiorna in sottofondo
    if (data.session && this.restoreSaved()) void this.refresh().catch(() => undefined);
    else if (data.session) await this.refresh().catch(() => undefined);
    this.ready.set(true);
    this.sb.auth.onAuthStateChange((event, session) => {
      this.auth.set(session);
      if (event === 'SIGNED_IN') { this.cache.setUser(session?.user.id ?? null); void this.refresh(); }
      if (event === 'PASSWORD_RECOVERY') {
        this.recovering.set(true);
        void this.injector.get(Router).navigateByUrl('/nuova-password');
      }
      if (event === 'SIGNED_OUT') {
        this.cache.clear();
        this.cache.setUser(null);
        this.me.set(null);
        this.members.set([]);
        this.punishment.set(null);
        this.yellowCard.set(null);
      }
    });
    onForeground(() => { if (this.auth()) void this.refresh().catch(() => undefined); });
  }

  private restoreSaved(): boolean {
    const b = this.cache.get<Bootstrap>('bootstrap');
    if (!b?.me || !b.members?.length) return false;
    this.apply(b);
    this.restoreAvatars(b.members);
    return true;
  }

  private apply(b: Bootstrap): void {
    this.me.set(b.me);
    this.punishment.set(b.punishment ?? null);
    this.yellowCard.set(b.yellow_card ?? null);
    this.settings.set(b.settings ?? null);
    this.members.set(b.members ?? []);
  }

  async refresh(): Promise<void> {
    const b = await this.injector.get(Api).bootstrap();
    if (!b) return;
    this.apply(b);
    this.cache.set('bootstrap', b, true);
    await this.signAvatars(b.members ?? []);
  }

  /** Le foto stanno in un contenitore privato: link firmati validi 7 giorni, rinnovati solo quando servono. */
  private async signAvatars(members: Member[]): Promise<void> {
    const week = 7 * 24 * 3600;
    const now = Date.now();
    const toSign = [...new Set(members.map((m) => m.avatar_path).filter((p): p is string => !!p))]
      .filter((p) => (this.signedAvatars.get(p)?.expires ?? 0) < now + 24 * 3600_000);
    if (toSign.length) {
      const { data } = await this.sb.storage.from('avatars').createSignedUrls(toSign, week);
      for (const d of data ?? []) {
        if (d.path && d.signedUrl) this.signedAvatars.set(d.path, { url: d.signedUrl, expires: now + week * 1000 });
      }
      this.cache.set('avatars', [...this.signedAvatars], true);
    }
    this.publishAvatars(members);
  }

  private restoreAvatars(members: Member[]): void {
    const now = Date.now();
    for (const [path, v] of this.cache.get<[string, { url: string; expires: number }][]>('avatars') ?? []) {
      if (v.expires > now + 3600_000) this.signedAvatars.set(path, v);
    }
    this.publishAvatars(members);
  }

  private publishAvatars(members: Member[]): void {
    const urls = new Map<string, string>();
    for (const m of members) {
      const s = m.avatar_path ? this.signedAvatars.get(m.avatar_path) : undefined;
      if (s) urls.set(m.id, s.url);
    }
    this.avatarUrls.set(urls);
  }

  /** Nome da mostrare: soprannome se c'è, altrimenti nome. */
  name(id: string | null | undefined): string {
    if (!id) return '';
    const m = this.memberMap().get(id);
    if (!m) return 'Ex giocatore';
    return m.nickname?.trim() || m.first_name;
  }

  fullName(id: string): string {
    const m = this.memberMap().get(id);
    if (!m) return 'Ex giocatore';
    return [m.first_name, m.last_name].filter(Boolean).join(' ');
  }

  initials(id: string): string {
    const words = this.name(id).trim().split(/\s+/);
    return (words.length > 1 ? words[0][0] + words[1][0] : words[0].slice(0, 2)).toUpperCase();
  }

  isLeaderId(id: string): boolean {
    return this.leaderIds().includes(id);
  }

  async signIn(email: string, password: string) {
    return this.sb.auth.signInWithPassword({ email, password });
  }

  /** linkToken: invito personale a collegarsi a un giocatore creato da un Leader */
  async signUp(email: string, password: string, firstName: string, inviteCode: string, linkToken: string | null = null) {
    return this.sb.auth.signUp({
      email,
      password,
      options: {
        data: { first_name: firstName, invite_code: inviteCode || null, link_token: linkToken },
        emailRedirectTo: location.origin + document.baseURI.replace(location.origin, ''),
      },
    });
  }

  async requestPasswordReset(email: string) {
    return this.sb.auth.resetPasswordForEmail(email, { redirectTo: new URL('nuova-password', document.baseURI).href });
  }

  async updatePassword(password: string): Promise<void> {
    const { error } = await this.sb.auth.updateUser({ password });
    if (error) throw error;
    await this.injector.get(Api).passwordChanged();
    this.recovering.set(false);
    await this.refresh();
  }

  async signInWithGoogle() {
    return this.sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: document.baseURI } });
  }

  get googleEnabled(): boolean {
    return environment.googleLogin;
  }

  async signOut(): Promise<void> {
    this.cache.clear();
    this.cache.setUser(null);
    await this.sb.auth.signOut();
  }
}
