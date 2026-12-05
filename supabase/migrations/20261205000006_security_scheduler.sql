-- =====================================================================
-- Sicurezza (regole di lettura, permessi sulle funzioni), foto profilo,
-- tempo reale, azioni rapide dalle notifiche e lavori pianificati
-- =====================================================================

-- ---------------------------------------------------------------------
-- Regole di lettura (le scritture passano tutte dalle funzioni)
-- ---------------------------------------------------------------------
-- impostazioni: tutto tranne il codice invito (che arriva ai Leader da bootstrap)
revoke select on public.app_settings from authenticated;
grant select (id, timezone, founder_id, default_sport, default_players_per_team, default_duration_min, booking_close_hours,
              venue_name, venue_address, venue_url) on public.app_settings to authenticated;
create policy "membri leggono" on public.app_settings for select to authenticated using (public.is_active_member());

create policy "il mio profilo" on public.profiles for select to authenticated using (id = auth.uid());
create policy "modifico il mio profilo" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

create policy "membri leggono" on public.leadership_delegations for select to authenticated using (public.is_active_member());
create policy "i Leader leggono" on public.leader_proposals for select to authenticated using (public.is_leader());
create policy "le mie punizioni o i Leader" on public.punishments for select to authenticated
  using (user_id = auth.uid() or public.has_leader_powers());

create policy "membri leggono" on public.events for select to authenticated using (public.is_active_member());
create policy "membri leggono" on public.bookings for select to authenticated using (public.is_active_member());
create policy "membri leggono" on public.teams for select to authenticated using (public.is_active_member());
create policy "membri leggono" on public.team_players for select to authenticated using (public.is_active_member());
create policy "membri leggono" on public.games for select to authenticated using (public.is_active_member());
create policy "membri leggono" on public.game_jollies for select to authenticated using (public.is_active_member());
create policy "membri leggono" on public.chat_messages for select to authenticated using (public.is_active_member());
create policy "membri leggono" on public.achievements for select to authenticated using (public.is_active_member());
create policy "membri leggono" on public.player_achievements for select to authenticated using (public.is_active_member());
create policy "solo i Leader" on public.player_ratings for select to authenticated using (public.has_leader_powers());

create policy "i miei avvisi" on public.notifications for select to authenticated using (user_id = auth.uid());
create policy "i miei dispositivi" on public.push_subscriptions for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
-- conti, cartellini e limiti: nessuna lettura diretta, solo dalle funzioni

-- ---------------------------------------------------------------------
-- Foto profilo: contenitore privato, solo JPEG fino a 512 KB
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', false, 524288, array['image/jpeg'])
on conflict (id) do nothing;

create policy "foto profilo: le vedono i membri attivi" on storage.objects for select to authenticated
  using (bucket_id = 'avatars' and public.is_active_member());
create policy "foto profilo: ognuno carica la propria, i Leader tutte" on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars' and public.is_active_member()
              and ((storage.foldername(name))[1] = auth.uid()::text or public.has_leader_powers()));
create policy "foto profilo: si cancella la propria, i Leader tutte" on storage.objects for delete to authenticated
  using (bucket_id = 'avatars' and ((storage.foldername(name))[1] = auth.uid()::text or public.has_leader_powers()));

-- ---------------------------------------------------------------------
-- Tempo reale: le modifiche dei Leader si vedono subito
-- ---------------------------------------------------------------------
alter publication supabase_realtime add table public.events, public.bookings, public.teams, public.team_players,
  public.games, public.game_jollies, public.chat_messages, public.notifications;

-- ---------------------------------------------------------------------
-- Pulsanti delle notifiche (funzione quick-action, con il servizio)
-- ---------------------------------------------------------------------
create or replace function public.quick_action(p_user uuid, p_event uuid, p_action text) returns text
language plpgsql security definer set search_path = public as $$
declare v_res jsonb;
begin
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  case p_action
    when 'in' then
      v_res := book(p_event, true);
      return case when (v_res->>'extra')::boolean then 'Sei iscritto, tra gli extra (numero ' || (v_res->>'position') || ').'
                  else 'Sei iscritto (numero ' || coalesce(v_res->>'position', '?') || ').' end;
    when 'out' then
      perform book(p_event, false);
      return 'Ok, non ci sei.';
    else
      raise exception 'Azione sconosciuta';
  end case;
end $$;

-- ---------------------------------------------------------------------
-- Lavori pianificati (pg_cron ogni 5 minuti)
-- ---------------------------------------------------------------------
create or replace function public.run_scheduler() returns void
language plpgsql security definer set search_path = public as $$
declare e events; n int; v_min int; v_teams int; v_games int; v_body text;
begin
  -- chiusura delle iscrizioni: avviso ai Leader (e ai delegati) con i numeri dell'evento
  for e in select * from events where status = 'scheduled' and not sent_close and bookings_close_at <= now() and starts_at > now() for update skip locked loop
    update events set sent_close = true where id = e.id;
    n := cardinality(event_participants(e.id));
    v_min := event_min_players(e);
    select count(*) into v_teams from teams where event_id = e.id;
    select count(*) into v_games from games where event_id = e.id;
    v_body := n || case when n = 1 then ' iscritto' else ' iscritti' end || ' per ' || event_label(e) || '. ';
    if n < v_min then
      v_body := v_body || 'Mancano ' || (v_min - n) || ' giocatori per due squadre da ' || e.players_per_team || ': aggiungi qualcuno, cambia formato o annulla.';
    elsif v_teams < 2 then
      v_body := v_body || 'Fate le squadre e il calendario.';
    elsif v_games = 0 then
      v_body := v_body || 'Le squadre ci sono: manca il calendario.';
    elsif e.plan_published_at is null then
      v_body := v_body || 'Squadre e calendario pronti: annunciateli.';
    else
      v_body := v_body || 'Tutto pronto.';
    end if;
    perform notify(staff_ids(), 'bookings_closed', 'Iscrizioni chiuse', v_body, '/evento/' || e.id || '/strumenti', e.id);
  end loop;

  perform pay_cards_tick();
  perform expire_temp_passwords();

  -- proposte sui Leader senza risposta da 7 giorni
  update leader_proposals set status = 'expired', decided_at = now() where status = 'open' and created_at < now() - interval '7 days';
  -- inviti scaduti
  update profiles set invite_token = null, invite_expires_at = null where guest and invite_expires_at < now() - interval '1 day';
  delete from rate_events where at < now() - interval '2 days';
end $$;

select cron.schedule('volleybt-scheduler', '*/5 * * * *', 'select public.run_scheduler()');

-- ---------------------------------------------------------------------
-- Permessi sulle funzioni: di base nessuno; l'app chiama solo quelle elencate
-- ---------------------------------------------------------------------
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;

do $$
declare n text;
begin
  foreach n in array array[
    -- regole di lettura e vista dei membri
    'is_active_member', 'has_leader_powers', 'is_leader', 'is_punished', 'members_list', 'leader_ids', 'has_yellow_card',
    -- sessione e avvisi
    'bootstrap', 'touch', 'my_punishment', 'mark_notifications_read', 'delete_notification',
    -- gruppo e Leader
    'can_appoint_leaders', 'appoint_leader', 'resign_leader', 'propose_on_leader', 'decide_leader_proposal', 'open_leader_proposals',
    'delegate_leadership', 'punish_member', 'pardon_member', 'active_punishments', 'approve_member', 'reject_member',
    'deactivate_member', 'delete_former_member', 'admin_update_profile', 'admin_set_avatar', 'remove_member_avatar',
    'can_reset_password', 'password_changed', 'create_guest', 'update_guest', 'delete_guest', 'create_guest_invite',
    'revoke_guest_invite', 'invite_info', 'claim_guest_profile', 'set_player_ratings', 'create_achievement',
    'award_achievement', 'revoke_achievement', 'delete_achievement', 'update_settings',
    -- eventi
    'create_event', 'update_event', 'cancel_event', 'restore_event', 'delete_event', 'book', 'leader_book', 'leader_move_booking',
    'save_teams', 'generate_calendar', 'add_game', 'update_game', 'delete_game', 'set_game_jolly', 'save_game_result',
    'event_standings', 'publish_plan', 'event_bundle', 'events_list', 'send_chat', 'delete_chat', 'player_stats', 'team_colors',
    'team_color_name', 'booking_position',
    -- conti
    'pay_add_expense', 'pay_delete_expense', 'pay_mark_paid', 'pay_decide', 'pay_remind', 'pay_save_methods', 'pay_reveal_iban',
    'pay_ask_methods', 'pay_clear_history', 'pay_clear_expenses', 'pay_overview', 'pay_card_seen', 'pay_cards_active'
  ] loop
    execute (select string_agg(format('grant execute on function %s to authenticated', p.oid::regprocedure), '; ')
             from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = n);
  end loop;
end $$;

-- la pagina dell'invito si apre anche prima di accedere
grant execute on function public.invite_info(text) to anon;
