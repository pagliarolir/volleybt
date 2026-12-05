import { inject, Injectable } from '@angular/core';
import {
  ActivePunishment, Bootstrap, ChatMessage, EventBundle, EventRow, LeaderProposal, Notice, PayMethod, PayOverview, PlayerRatings,
  Profile, Settings, Sport,
} from './models';
import { Supabase } from './supabase';

/** Dati di un evento da creare o modificare (solo i campi presenti cambiano). */
export interface EventInput {
  sport?: Sport;
  title?: string | null;
  starts_at?: string;
  duration_min?: number;
  players_per_team?: number;
  sets_count?: number;
  set_points?: number;
  courts?: 1 | 2 | null;
  venue_name?: string | null;
  venue_address?: string | null;
  venue_url?: string | null;
}

export interface TeamInput {
  id?: string;
  name: string;
  color: string;
  players: { user_id: string; x: number; y: number }[];
}

/** Tutte le chiamate al database: le funzioni SQL controllano permessi e regole, qui si passano solo i dati. */
@Injectable({ providedIn: 'root' })
export class Api {
  private readonly sb = inject(Supabase).client;

  private async rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
    const { data, error } = await this.sb.rpc(fn, args);
    if (error) throw error;
    return data as T;
  }

  /* ---------- sessione ---------- */
  bootstrap() { return this.rpc<Bootstrap>('bootstrap'); }
  passwordChanged() { return this.rpc<void>('password_changed'); }

  async updateMyProfile(p: Partial<Pick<Profile, 'first_name' | 'last_name' | 'nickname' | 'birth_date' | 'height_cm' | 'weight_kg' | 'visibility' | 'avatar_path' | 'notify_prefs'>>, uid: string) {
    const { error } = await this.sb.from('profiles').update(p).eq('id', uid);
    if (error) throw error;
  }

  /** foto profilo: file nuovo nel contenitore privato, poi il percorso nel profilo, poi via il file vecchio */
  async setAvatar(userId: string, photo: Blob, oldPath: string | null): Promise<void> {
    const path = `${userId}/${crypto.randomUUID()}.jpg`;
    const up = await this.sb.storage.from('avatars').upload(path, photo, { contentType: 'image/jpeg', cacheControl: '604800', upsert: false });
    if (up.error) throw up.error;
    const res = await this.sb.from('profiles').update({ avatar_path: path }).eq('id', userId);
    if (res.error) {
      await this.sb.storage.from('avatars').remove([path]);
      throw res.error;
    }
    if (oldPath) await this.sb.storage.from('avatars').remove([oldPath]);
  }

  async removeAvatar(userId: string, path: string): Promise<void> {
    const res = await this.sb.from('profiles').update({ avatar_path: null }).eq('id', userId);
    if (res.error) throw res.error;
    await this.sb.storage.from('avatars').remove([path]);
  }

  /** toglie dallo Storage un file rimasto senza profilo (ex membro eliminato) */
  async removeAvatarFile(path: string): Promise<void> {
    await this.sb.storage.from('avatars').remove([path]);
  }

  /** Leader: toglie la foto di un altro (l'interessato riceve un avviso) */
  async removeMemberAvatar(userId: string): Promise<void> {
    const path = await this.rpc<string | null>('remove_member_avatar', { p_user: userId });
    if (path) await this.sb.storage.from('avatars').remove([path]);
  }

  /* ---------- avvisi ---------- */
  async notifications(limit = 80): Promise<Notice[]> {
    const { data, error } = await this.sb.from('notifications')
      .select('id, kind, title, body, url, event_id, created_at, read_at').order('created_at', { ascending: false }).limit(limit);
    if (error) throw error;
    return (data ?? []) as Notice[];
  }
  async unreadCount(): Promise<number> {
    const { count, error } = await this.sb.from('notifications').select('id', { count: 'exact', head: true }).is('read_at', null);
    if (error) throw error;
    return count ?? 0;
  }
  markRead(ids: number[] | null = null) { return this.rpc<void>('mark_notifications_read', { p_ids: ids }); }
  deleteNotice(id: number) { return this.rpc<void>('delete_notification', { p_id: id }); }

  /* ---------- eventi ---------- */
  events(from: string | null = null, limit = 60) { return this.rpc<EventRow[]>('events_list', { p_from: from, p_limit: limit }); }
  event(id: string) { return this.rpc<EventBundle | null>('event_bundle', { p_event: id }); }
  createEvent(p: EventInput) { return this.rpc<string>('create_event', { p }); }
  updateEvent(id: string, p: EventInput) { return this.rpc<void>('update_event', { p_event: id, p }); }
  cancelEvent(id: string, reason: string | null) { return this.rpc<void>('cancel_event', { p_event: id, p_reason: reason }); }
  restoreEvent(id: string) { return this.rpc<void>('restore_event', { p_event: id }); }
  deleteEvent(id: string) { return this.rpc<void>('delete_event', { p_event: id }); }
  book(id: string, inn: boolean) { return this.rpc<{ status: 'in' | 'out'; position?: number; extra?: boolean }>('book', { p_event: id, p_in: inn }); }
  leaderBook(id: string, user: string, inn: boolean) { return this.rpc<{ status: 'in' | 'out' }>('leader_book', { p_event: id, p_user: user, p_in: inn }); }
  moveBooking(id: string, user: string, after: string | null) { return this.rpc<void>('leader_move_booking', { p_event: id, p_user: user, p_after: after }); }
  saveTeams(id: string, teams: TeamInput[]) { return this.rpc<void>('save_teams', { p_event: id, p_teams: teams }); }
  generateCalendar(id: string, force = false) { return this.rpc<number>('generate_calendar', { p_event: id, p_force: force }); }
  addGame(id: string, a: string, b: string, round: number | null, court: number) {
    return this.rpc<string>('add_game', { p_event: id, p_a: a, p_b: b, p_round: round, p_court: court });
  }
  updateGame(game: string, a: string, b: string, round: number, court: number) {
    return this.rpc<void>('update_game', { p_game: game, p_a: a, p_b: b, p_round: round, p_court: court });
  }
  deleteGame(game: string) { return this.rpc<void>('delete_game', { p_game: game }); }
  setJolly(game: string, user: string, team: string | null) { return this.rpc<void>('set_game_jolly', { p_game: game, p_user: user, p_team: team }); }
  saveResult(game: string, a: number[] | null, b: number[] | null) { return this.rpc<void>('save_game_result', { p_game: game, p_a: a, p_b: b }); }
  publishPlan(id: string) { return this.rpc<number>('publish_plan', { p_event: id }); }

  async chat(eventId: string): Promise<ChatMessage[]> {
    const { data, error } = await this.sb.from('chat_messages').select('*').eq('event_id', eventId).order('created_at').limit(500);
    if (error) throw error;
    return (data ?? []) as ChatMessage[];
  }
  sendChat(id: string, body: string) { return this.rpc<number>('send_chat', { p_event: id, p_body: body }); }
  deleteChat(id: number) { return this.rpc<void>('delete_chat', { p_id: id }); }

  /* ---------- gruppo e Leader ---------- */
  appointLeader(user: string) { return this.rpc<void>('appoint_leader', { p_user: user }); }
  resignLeader() { return this.rpc<void>('resign_leader'); }
  proposeOnLeader(kind: 'punish' | 'demote', target: string, until: string | null, reason: string | null) {
    return this.rpc<{ id: number; applied: boolean }>('propose_on_leader', { p_kind: kind, p_target: target, p_until: until, p_reason: reason });
  }
  decideProposal(id: number, ok: boolean) { return this.rpc<{ applied: boolean }>('decide_leader_proposal', { p_id: id, p_ok: ok }); }
  openProposals() { return this.rpc<LeaderProposal[]>('open_leader_proposals'); }
  delegate(user: string | null, until: string | null) { return this.rpc<void>('delegate_leadership', { p_user: user, p_until: until }); }
  punish(user: string, until: string | null, reason: string | null) {
    return this.rpc<{ proposal: boolean; applied?: boolean }>('punish_member', { p_user: user, p_until: until, p_reason: reason });
  }
  pardon(user: string) { return this.rpc<void>('pardon_member', { p_user: user }); }
  activePunishments() { return this.rpc<ActivePunishment[]>('active_punishments'); }
  approve(user: string) { return this.rpc<void>('approve_member', { p_user: user }); }
  reject(user: string) { return this.rpc<void>('reject_member', { p_user: user }); }
  deactivate(user: string) { return this.rpc<void>('deactivate_member', { p_user: user }); }
  deleteFormer(user: string) { return this.rpc<string>('delete_former_member', { p_user: user }); }
  adminUpdateProfile(user: string, p: Record<string, unknown>) { return this.rpc<void>('admin_update_profile', { p_user: user, p }); }
  createGuest(first: string, last: string | null, nick: string | null) {
    return this.rpc<string>('create_guest', { p_first: first, p_last: last, p_nickname: nick });
  }
  updateGuest(user: string, first: string, last: string | null, nick: string | null) {
    return this.rpc<void>('update_guest', { p_user: user, p_first: first, p_last: last, p_nickname: nick });
  }
  deleteGuest(user: string) { return this.rpc<void>('delete_guest', { p_user: user }); }
  createInvite(user: string) { return this.rpc<{ token: string; expires_at: string }>('create_guest_invite', { p_user: user }); }
  revokeInvite(user: string) { return this.rpc<void>('revoke_guest_invite', { p_user: user }); }
  inviteInfo(token: string) { return this.rpc<{ first_name: string; nickname: string | null; expires_at: string } | null>('invite_info', { p_token: token }); }
  claimGuest(token: string) { return this.rpc<string>('claim_guest_profile', { p_token: token }); }
  updateSettings(p: Partial<Settings>) { return this.rpc<void>('update_settings', { p }); }
  setRatings(user: string, p: Partial<PlayerRatings>) { return this.rpc<void>('set_player_ratings', { p_user: user, p }); }
  async ratings(): Promise<PlayerRatings[]> {
    const { data, error } = await this.sb.from('player_ratings').select('*');
    if (error) throw error;
    return (data ?? []) as PlayerRatings[];
  }

  /** password temporanea per un membro (funzione del server: solo Leader, mai su un altro Leader) */
  async resetPassword(user: string): Promise<string> {
    const { data, error } = await this.sb.functions.invoke('admin-reset-password', { body: { user_id: user } });
    if (error) {
      const ctx = (error as { context?: Response }).context;
      const body = ctx ? await ctx.json().catch(() => null) as { message?: string } | null : null;
      throw new Error(body?.message ?? 'Non è stato possibile generare la password');
    }
    return (data as { temp_password: string }).temp_password;
  }

  /* ---------- conti ---------- */
  payOverview() { return this.rpc<PayOverview>('pay_overview'); }
  payAddExpense(title: string, cents: number, payer: string, users: string[], event: string | null = null) {
    return this.rpc<number>('pay_add_expense', { p_title: title, p_amount_cents: cents, p_payer: payer, p_users: users, p_event: event });
  }
  payDeleteExpense(id: number) { return this.rpc<void>('pay_delete_expense', { p_id: id }); }
  payMarkPaid(to: string, cents: number, method: PayMethod, from: string | null = null) {
    return this.rpc<number>('pay_mark_paid', { p_to: to, p_amount_cents: cents, p_method: method, p_from: from });
  }
  payDecide(id: number, ok: boolean) { return this.rpc<void>('pay_decide', { p_id: id, p_ok: ok }); }
  payRemind(from: string) { return this.rpc<void>('pay_remind', { p_from: from }); }
  paySaveMethods(paypal: string | null, iban: string | null, holder: string | null, satispay: string | null) {
    return this.rpc<void>('pay_save_methods', { p_paypal: paypal, p_iban: iban, p_holder: holder, p_satispay: satispay });
  }
  payRevealIban(to: string) { return this.rpc<string | null>('pay_reveal_iban', { p_to: to }); }
  payAskMethods(to: string) { return this.rpc<void>('pay_ask_methods', { p_to: to }); }
  payClearHistory() { return this.rpc<void>('pay_clear_history'); }
  payClearExpenses() { return this.rpc<void>('pay_clear_expenses'); }
  payCardSeen(id: number) { return this.rpc<void>('pay_card_seen', { p_id: id }); }
}
