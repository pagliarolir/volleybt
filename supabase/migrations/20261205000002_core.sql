-- =====================================================================
-- Funzioni di base: orari, poteri dei Leader, notifiche, registrazione, sessione
-- =====================================================================

create or replace function public.tz() returns text
language sql stable as $$ select timezone from public.app_settings where id = 1 $$;

-- "sabato 15/06 alle 17:00"
create or replace function public.fmt_when(p timestamptz) returns text
language sql stable as $$
  select (array['domenica','lunedì','martedì','mercoledì','giovedì','venerdì','sabato'])
           [extract(dow from p at time zone public.tz())::int + 1]
         || ' ' || to_char(p at time zone public.tz(), 'DD/MM "alle" HH24:MI')
$$;

create or replace function public.event_ends_at(e public.events) returns timestamptz
language sql stable as $$ select e.starts_at + make_interval(mins => e.duration_min) $$;

-- chat aperta dalla creazione fino a 24 ore dopo la fine
create or replace function public.chat_closes_at(e public.events) returns timestamptz
language sql stable as $$ select public.event_ends_at(e) + interval '24 hours' $$;

create or replace function public.sport_label(p_sport text) returns text
language sql immutable as $$ select case p_sport when 'indoor' then 'Pallavolo' else 'Beach volley' end $$;

create or replace function public.event_label(e public.events) returns text
language sql stable as $$ select coalesce(nullif(trim(e.title), ''), public.sport_label(e.sport)) || ' di ' || public.fmt_when(e.starts_at) $$;

-- ---------------------------------------------------------------------
-- Punizioni e poteri
-- ---------------------------------------------------------------------
create or replace function public.is_punished(p_uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select p_uid is not null and exists (
    select 1 from punishments
    where user_id = p_uid and revoked_at is null and starts_at <= now()
      and (ends_at is null or ends_at > now()))
$$;

create or replace function public.is_active_member(p_uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = p_uid and active and not guest)
$$;

-- Leader titolare (uno dei tre), anche se in punizione
create or replace function public.is_leader(p_uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = p_uid and active and not guest and role = 'leader')
$$;

create or replace function public.leader_ids() returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(id order by created_at), '{}') from profiles where active and not guest and role = 'leader'
$$;

-- Chi può comandare adesso: un Leader non in punizione, o chi ha ricevuto i poteri da un Leader
create or replace function public.has_leader_powers(p_uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select p_uid is not null
     and is_active_member(p_uid)
     and not is_punished(p_uid)
     and (
       is_leader(p_uid)
       or exists (select 1 from leadership_delegations d
                  where d.delegate_id = p_uid and (d.until is null or d.until > now()) and is_leader(d.leader_id))
     )
$$;

-- Leader e delegati: ricevono gli avvisi di servizio
create or replace function public.staff_ids() returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct u), '{}') from (
    select unnest(leader_ids()) as u
    union
    select d.delegate_id from leadership_delegations d
    where (d.until is null or d.until > now()) and is_leader(d.leader_id) and is_active_member(d.delegate_id)
  ) s
$$;

create or replace function public.require_leader_powers(p_message text default 'Solo i Leader possono farlo') returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not has_leader_powers() then raise exception '%', p_message; end if;
end $$;

-- Ogni funzione con cui un giocatore interviene chiama questa all'inizio
create or replace function public.assert_not_punished() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if is_punished(auth.uid()) then
    raise exception using errcode = 'VBT01', message = 'Sei in punizione: puoi consultare l''app, ma non partecipare';
  end if;
end $$;

-- Nome che vedono gli altri: il soprannome se il nome è nascosto
create or replace function public.display_name(p_uid uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when coalesce((visibility->>'first_name')::boolean, true) or nullif(trim(nickname), '') is null
              then first_name else nickname end
  from profiles where id = p_uid
$$;

-- ---------------------------------------------------------------------
-- Notifiche: si accodano qui, il dispatcher le spedisce come push
-- ---------------------------------------------------------------------
-- Categoria che ognuno può spegnere dal Profilo (null = arriva sempre)
create or replace function public.notify_category(p_kind text) returns text
language sql immutable as $$
  select case
    when p_kind = 'chat' then 'chat'
    when p_kind = 'event_new' then 'events'
    when p_kind in ('event_changed', 'event_cancelled') then 'event_changes'
    when p_kind = 'plan_published' then 'plan'
    when p_kind = 'withdrawal' then 'withdrawal'
  end
$$;

create or replace function public.notify_wanted(p_prefs jsonb, p_kind text) returns boolean
language sql immutable as $$
  select case
    when public.notify_category(p_kind) is null then true
    else coalesce((p_prefs ->> public.notify_category(p_kind))::boolean, public.notify_category(p_kind) <> 'chat')
  end
$$;

create or replace function public.notify(
  p_users uuid[], p_kind text, p_title text, p_body text,
  p_url text default null, p_event uuid default null, p_actions jsonb default null
) returns void
language sql security definer set search_path = public as $$
  insert into notifications (user_id, kind, title, body, url, event_id, actions)
  select p.id, p_kind, p_title, p_body, p_url, p_event, p_actions
  from profiles p
  where p.active and not p.guest and p.id = any (p_users)
    and public.notify_wanted(p.notify_prefs, p_kind)
    -- inviti ad agire: non a chi è in punizione
    and not (p_kind = any (array['event_new','bookings_closed','member_pending','pay_ask_methods','leader_proposal'])
             and public.is_punished(p.id))
$$;

-- Un'unica chiamata HTTP per ogni insert in coda (trigger a livello di statement)
create or replace function public.kick_dispatcher() returns void
language plpgsql security definer set search_path = public as $$
declare
  v_url text;
  v_secret text;
begin
  begin
    select decrypted_secret into v_url from vault.decrypted_secrets where name = 'dispatch_url';
    select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'dispatch_secret';
  exception when others then
    return;   -- vault non configurato: gli avvisi restano in app
  end;
  if v_url is null then return; end if;
  perform net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-dispatch-secret', v_secret));
end $$;

create or replace function public.trg_notifications_dispatch() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform kick_dispatcher();
  return null;
end $$;

create trigger notifications_dispatch
after insert on public.notifications
for each statement execute function public.trg_notifications_dispatch();

create or replace function public.claim_notifications(p_limit int default 200)
returns setof public.notifications
language sql security definer set search_path = public as $$
  update notifications n set push_claimed_at = now()
  where n.id in (
    select id from notifications where push_claimed_at is null
    order by id limit p_limit for update skip locked)
  returning n.*
$$;

create or replace function public.mark_notifications_read(p_ids bigint[] default null) returns void
language sql security definer set search_path = public as $$
  update notifications set read_at = now()
  where user_id = auth.uid() and read_at is null and (p_ids is null or id = any (p_ids))
$$;

create or replace function public.delete_notification(p_id bigint) returns void
language sql security definer set search_path = public as $$
  delete from notifications where id = p_id and user_id = auth.uid()
$$;

-- Limite di frequenza
create or replace function public.rate_limit(p_kind text, p_max integer, p_window interval, p_message text) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null then return; end if;   -- lavori pianificati: nessun limite
  if (select count(*) from rate_events where user_id = me and kind = p_kind and at > now() - p_window) >= p_max then
    raise exception '%', p_message using errcode = 'P0429';
  end if;
  insert into rate_events (user_id, kind) values (me, p_kind);
  delete from rate_events where at < now() - interval '2 days';
end $$;

-- ---------------------------------------------------------------------
-- Registrazione: crea il profilo. Il primo account diventa Leader e fondatore.
-- Con il link di un invito l'account si unisce al giocatore creato dal Leader.
-- ---------------------------------------------------------------------
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_name text;
  v_first boolean := not exists (select 1 from profiles where not guest);
  v_guest uuid;
  v_code text;
  v_ok boolean;
begin
  v_name := coalesce(
    nullif(trim(v_meta->>'first_name'), ''),
    nullif(split_part(trim(coalesce(v_meta->>'full_name', v_meta->>'name', '')), ' ', 1), ''),
    split_part(new.email, '@', 1),
    'Giocatore');
  select invite_code into v_code from app_settings where id = 1;
  select id into v_guest from profiles
   where guest and invite_token is not null and invite_token = (v_meta->>'link_token') and invite_expires_at > now();
  v_ok := v_first or v_guest is not null or coalesce(v_code, '') = '' or coalesce((v_meta->>'invite_code') = v_code, false);

  insert into profiles (id, first_name, last_name, role, active, pending)
  values (new.id, left(v_name, 40), nullif(trim(v_meta->>'last_name'), ''),
          case when v_first then 'leader' else 'user' end, v_ok, not v_ok);
  if v_first then update app_settings set founder_id = new.id where id = 1; end if;

  if v_guest is not null then
    begin
      perform merge_profiles(v_guest, new.id);
      perform notify(staff_ids(), 'guest_linked', 'Account collegato',
        v_name || ' ha creato il suo account dall''invito ed è collegato al suo profilo.', '/gestione');
    exception when others then
      raise warning 'Collegamento non riuscito: %', sqlerrm;
    end;
  end if;

  if not v_ok then
    perform notify(staff_ids(), 'member_pending', 'Nuova richiesta di accesso', v_name || ' vuole unirsi al gruppo.', '/gestione');
  end if;
  return new;
end $$;

create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

create or replace function public.handle_deleted_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from profiles where id = old.id;
  return old;
end $$;

create trigger on_auth_user_deleted
after delete on auth.users
for each row execute function public.handle_deleted_user();

-- Nome nascosto: serve un soprannome, che diventa visibile
create or replace function public.trg_profiles_name_visibility() returns trigger
language plpgsql set search_path = public as $$
begin
  if not coalesce((new.visibility->>'first_name')::boolean, true) then
    if nullif(trim(coalesce(new.nickname, '')), '') is null then
      raise exception 'Per nascondere il nome serve un soprannome';
    end if;
    new.visibility := new.visibility || '{"nickname": true}'::jsonb;
  end if;
  return new;
end $$;

create trigger profiles_name_visibility
before insert or update of visibility, nickname on public.profiles
for each row execute function public.trg_profiles_name_visibility();

-- Al massimo tre Leader
create or replace function public.trg_profiles_three_leaders() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.role = 'leader' and (select count(*) from profiles where role = 'leader' and active and id <> new.id) >= 3 then
    raise exception 'I Leader sono già tre';
  end if;
  return new;
end $$;

create trigger profiles_three_leaders
before insert or update of role on public.profiles
for each row when (new.role = 'leader') execute function public.trg_profiles_three_leaders();

-- ---------------------------------------------------------------------
-- Elenco dei membri visto da chi chiede (rispetta i campi nascosti)
-- ---------------------------------------------------------------------
create or replace function public.members_list()
returns table (id uuid, first_name text, last_name text, nickname text, birth_date date, height_cm smallint,
               weight_kg numeric, role text, active boolean, pending boolean, guest boolean, created_at timestamptz,
               last_seen_at timestamptz, avatar_path text, invite_pending boolean)
language sql stable security definer set search_path = public as $$
  with me as (select auth.uid() as uid, public.has_leader_powers() as boss)
  select
    p.id,
    case when p.id = me.uid or coalesce((p.visibility->>'first_name')::boolean, true) or nullif(trim(p.nickname), '') is null
         then p.first_name else p.nickname end,
    case when p.id = me.uid or me.boss or (p.visibility->>'last_name')::boolean then p.last_name end,
    case when p.id = me.uid or (p.visibility->>'nickname')::boolean or not coalesce((p.visibility->>'first_name')::boolean, true)
         then p.nickname end,
    case when p.id = me.uid or (p.visibility->>'birth_date')::boolean then p.birth_date end,
    case when p.id = me.uid or (p.visibility->>'height_cm')::boolean then p.height_cm end,
    case when p.id = me.uid or (p.visibility->>'weight_kg')::boolean then p.weight_kg end,
    p.role, p.active, p.pending, p.guest, p.created_at,
    case when me.boss or p.id = me.uid then p.last_seen_at end,
    case when p.id = me.uid or coalesce((p.visibility->>'avatar')::boolean, true) then p.avatar_path end,
    case when me.boss then p.guest and p.invite_token is not null and p.invite_expires_at > now() else false end
  from public.profiles p cross join me
  where me.uid is not null and public.is_active_member(me.uid)
    and (p.active or me.boss or exists (select 1 from public.bookings b where b.user_id = p.id))
$$;

create view public.members with (security_invoker = true) as select * from public.members_list();
grant select on public.members to authenticated;
grant select on public.members to service_role;

-- ---------------------------------------------------------------------
-- Sessione: aggiorna l'ultimo accesso e restituisce profilo e poteri
-- ---------------------------------------------------------------------
create or replace function public.touch() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_profile profiles;
begin
  if v_uid is null then raise exception 'Accesso richiesto'; end if;
  update profiles set last_seen_at = now() where id = v_uid and active returning * into v_profile;
  if not found then select * into v_profile from profiles where id = v_uid; end if;
  return jsonb_build_object(
    'profile', to_jsonb(v_profile) - 'invite_token',
    'leader_powers', has_leader_powers(v_uid),
    'is_leader', is_leader(v_uid),
    'founder', (select founder_id from app_settings where id = 1) = v_uid,
    'leaders', to_jsonb(leader_ids()),
    -- i poteri che ho dato e quelli che ho ricevuto
    'delegation_given', (select jsonb_build_object('delegate_id', delegate_id, 'until', until)
                         from leadership_delegations where leader_id = v_uid and (until is null or until > now())),
    'delegations_received', coalesce((select jsonb_agg(jsonb_build_object('leader_id', leader_id, 'until', until))
                         from leadership_delegations where delegate_id = v_uid and (until is null or until > now())
                           and is_leader(leader_id)), '[]'::jsonb)
  );
end $$;

create or replace function public.my_punishment() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('ends_at', ends_at, 'reason', reason, 'since', starts_at)
  from punishments
  where user_id = auth.uid() and revoked_at is null and starts_at <= now() and (ends_at is null or ends_at > now())
  order by created_at desc limit 1
$$;

-- Tutto ciò che serve all'avvio in una sola chiamata
create or replace function public.bootstrap() returns jsonb
language sql set search_path = public as $$
  select jsonb_build_object(
    'me', touch(),
    'punishment', my_punishment(),
    'yellow_card', (select jsonb_build_object('id', id, 'created_at', created_at, 'seen', seen_at is not null)
                    from pay_cards where user_id = auth.uid() and cleared_at is null order by id limit 1),
    'members', coalesce((select jsonb_agg(to_jsonb(m)) from members m), '[]'::jsonb),
    'settings', (select jsonb_build_object('default_sport', default_sport, 'default_players_per_team', default_players_per_team,
                   'default_duration_min', default_duration_min, 'booking_close_hours', booking_close_hours,
                   'venue_name', venue_name, 'venue_address', venue_address, 'venue_url', venue_url,
                   'invite_code', case when has_leader_powers() then invite_code end)
                 from app_settings where id = 1)
  )
$$;
