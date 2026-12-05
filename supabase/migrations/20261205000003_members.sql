-- =====================================================================
-- Persone: i tre Leader, cessione dei poteri, decisioni su un Leader,
-- punizioni, giocatori senza account e inviti, gestione del gruppo
-- =====================================================================

-- ---------------------------------------------------------------------
-- I tre Leader. Il fondatore (primo registrato) nomina gli altri due;
-- se il fondatore non è più Leader, può nominare qualunque Leader.
-- ---------------------------------------------------------------------
create or replace function public.can_appoint_leaders(p_uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select is_leader(p_uid) and not is_punished(p_uid) and (
    (select founder_id from app_settings where id = 1) = p_uid
    or not is_leader((select founder_id from app_settings where id = 1)))
$$;

create or replace function public.appoint_leader(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not can_appoint_leaders() then raise exception 'I Leader li nomina il fondatore del gruppo'; end if;
  if not exists (select 1 from profiles where id = p_user and active and not guest and not pending) then
    raise exception 'Giocatore non trovato o senza account';
  end if;
  if is_leader(p_user) then return; end if;
  update profiles set role = 'leader' where id = p_user;   -- il trigger impedisce il quarto
  update leader_proposals set status = 'cancelled', decided_at = now() where target_id = p_user and status = 'open';
  perform notify(array[p_user], 'role', 'Sei un Leader', display_name(auth.uid()) || ' ti ha nominato Leader del gruppo.', '/gestione');
  perform notify(array(select x from unnest(leader_ids()) x where x not in (p_user, auth.uid())), 'role',
    'Nuovo Leader', display_name(p_user) || ' è ora uno dei Leader.', '/gestione');
end $$;

-- Un Leader può lasciare il ruolo da sé
create or replace function public.resign_leader() returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if not is_leader(me) then raise exception 'Non sei un Leader'; end if;
  if cardinality(leader_ids()) = 1 then raise exception 'Sei l''unico Leader: prima nominane un altro'; end if;
  update profiles set role = 'user' where id = me;
  delete from leadership_delegations where leader_id = me;
  perform notify(leader_ids(), 'role', 'Un Leader ha lasciato', display_name(me) || ' non è più Leader.', '/gestione');
end $$;

-- ---------------------------------------------------------------------
-- Decisioni su un Leader: un Leader propone, gli altri Leader (escluso il
-- diretto interessato) confermano. Se non c'è nessun altro, vale subito.
-- ---------------------------------------------------------------------
create or replace function public.proposal_voters(p public.leader_proposals) returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(x), '{}') from unnest(leader_ids()) x where x <> p.target_id
$$;

create or replace function public.apply_leader_proposal(p_id bigint, p_by uuid) returns void
language plpgsql security definer set search_path = public as $$
declare p leader_proposals;
begin
  select * into p from leader_proposals where id = p_id for update;
  update leader_proposals set status = 'approved', decided_by = p_by, decided_at = now() where id = p_id;
  if p.kind = 'punish' then
    update punishments set revoked_at = now(), revoked_by = p_by
     where user_id = p.target_id and revoked_at is null and (ends_at is null or ends_at > now());
    insert into punishments (user_id, ends_at, reason, created_by, proposal_id)
    values (p.target_id, p.until, p.reason, p.proposed_by, p.id);
    perform notify(array[p.target_id], 'punished', 'Sei in punizione',
      'Gli altri Leader ti hanno messo in punizione '
        || case when p.until is null then 'fino a nuovo ordine' else 'fino a ' || fmt_when(p.until) end
        || coalesce('. Motivo: ' || p.reason, '') || '. Puoi consultare l''app, ma non partecipare né comandare.', '/');
  else
    update profiles set role = 'user' where id = p.target_id;
    delete from leadership_delegations where leader_id = p.target_id;
    perform notify(array[p.target_id], 'role', 'Non sei più Leader',
      'Gli altri Leader hanno deciso di toglierti il ruolo' || coalesce('. Motivo: ' || p.reason, '') || '.', '/');
  end if;
  perform notify(array(select x from unnest(leader_ids()) x where x <> p.target_id and x <> p_by), 'leader_proposal_done',
    case p.kind when 'punish' then 'Leader in punizione' else 'Leader rimosso' end,
    display_name(p.target_id) || case p.kind when 'punish' then ' è in punizione.' else ' non è più Leader.' end, '/gestione');
end $$;

create or replace function public.propose_on_leader(p_kind text, p_target uuid, p_until timestamptz default null, p_reason text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); v_id bigint; v_voters uuid[]; p leader_proposals;
begin
  if not is_leader(me) or is_punished(me) then raise exception 'Solo un Leader può proporlo'; end if;
  if p_kind not in ('punish', 'demote') then raise exception 'Proposta non valida'; end if;
  if p_target = me then raise exception 'Non puoi farlo su te stesso'; end if;
  if not is_leader(p_target) then raise exception '% non è un Leader', display_name(p_target); end if;
  if p_until is not null and p_until <= now() then raise exception 'Scegli una scadenza futura'; end if;
  if exists (select 1 from leader_proposals where kind = p_kind and target_id = p_target and status = 'open') then
    raise exception 'C''è già una proposta aperta su %', display_name(p_target);
  end if;
  insert into leader_proposals (kind, target_id, proposed_by, until, reason, approvals)
  values (p_kind, p_target, me, p_until, nullif(trim(p_reason), ''), array[me]) returning * into p;
  v_id := p.id;
  v_voters := proposal_voters(p);
  if v_voters <@ p.approvals then
    perform apply_leader_proposal(v_id, me);
    return jsonb_build_object('id', v_id, 'applied', true);
  end if;
  perform notify(array(select x from unnest(v_voters) x where x <> me), 'leader_proposal',
    case p_kind when 'punish' then 'Punire un Leader?' else 'Togliere un Leader?' end,
    display_name(me) || case p_kind when 'punish' then ' propone di mettere in punizione ' else ' propone di togliere il ruolo a ' end
      || display_name(p_target) || coalesce(' (' || nullif(trim(p_reason), '') || ')', '') || ': serve il tuo sì.', '/gestione');
  return jsonb_build_object('id', v_id, 'applied', false);
end $$;

create or replace function public.decide_leader_proposal(p_id bigint, p_ok boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); p leader_proposals;
begin
  select * into p from leader_proposals where id = p_id and status = 'open' for update;
  if p.id is null then raise exception 'Proposta non trovata o già decisa'; end if;
  if not (me = any (proposal_voters(p))) or is_punished(me) then raise exception 'Non puoi decidere su questa proposta'; end if;
  if p_ok then
    update leader_proposals set approvals = array(select distinct x from unnest(approvals || me) x) where id = p_id returning * into p;
    if proposal_voters(p) <@ p.approvals then
      perform apply_leader_proposal(p_id, me);
      return jsonb_build_object('applied', true);
    end if;
    return jsonb_build_object('applied', false);
  end if;
  update leader_proposals set status = case when me = p.proposed_by then 'cancelled' else 'rejected' end,
                              decided_by = me, decided_at = now() where id = p_id;
  if me <> p.proposed_by then
    perform notify(array[p.proposed_by], 'leader_proposal_done', 'Proposta respinta',
      display_name(me) || ' non è d''accordo su ' || display_name(p.target_id) || '.', '/gestione');
  end if;
  return jsonb_build_object('applied', false);
end $$;

create or replace function public.open_leader_proposals() returns setof public.leader_proposals
language sql stable security definer set search_path = public as $$
  select * from leader_proposals where status = 'open' and is_leader(auth.uid()) and target_id <> auth.uid() order by created_at
$$;

-- ---------------------------------------------------------------------
-- Cessione dei poteri: ogni Leader a una persona, con scadenza facoltativa.
-- p_user null = revoca. Il delegato comanda come un Leader, ma non nomina
-- o toglie Leader e non può punirli.
-- ---------------------------------------------------------------------
create or replace function public.delegate_leadership(p_user uuid, p_until timestamptz default null) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if not is_leader(me) or is_punished(me) then raise exception 'Solo un Leader può cedere i suoi poteri'; end if;
  if p_user is null then
    delete from leadership_delegations where leader_id = me;
    return;
  end if;
  if p_user = me then raise exception 'Scegli un''altra persona'; end if;
  if not is_active_member(p_user) then raise exception 'Giocatore non trovato o senza account'; end if;
  if p_until is not null and p_until <= now() then raise exception 'Scegli una scadenza futura'; end if;
  insert into leadership_delegations (leader_id, delegate_id, until) values (me, p_user, p_until)
  on conflict (leader_id) do update set delegate_id = excluded.delegate_id, until = excluded.until, created_at = now();
  perform notify(array[p_user], 'delegation', 'Hai i poteri di un Leader',
    display_name(me) || ' ti ha ceduto i suoi poteri '
      || case when p_until is null then 'fino a nuovo avviso.' else 'fino a ' || fmt_when(p_until) || '.' end, '/gestione');
end $$;

-- ---------------------------------------------------------------------
-- Punizioni. Su un Leader serve l'accordo degli altri Leader (proposta).
-- ---------------------------------------------------------------------
create or replace function public.punish_member(p_user uuid, p_until timestamptz, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := auth.uid();
  v_reason text := nullif(trim(p_reason), '');
  v_id bigint;
begin
  if exists (select 1 from profiles where id = p_user and guest) then
    raise exception '% non ha un account: prima va collegato con un invito', display_name(p_user);
  end if;
  if not has_leader_powers(v_actor) then raise exception 'Solo i Leader possono mettere in punizione'; end if;
  if p_user = v_actor then raise exception 'Non puoi punire te stesso'; end if;
  if not is_active_member(p_user) then raise exception 'Giocatore non trovato'; end if;
  if p_until is not null and p_until <= now() then raise exception 'Scegli una scadenza futura'; end if;
  if is_leader(p_user) then
    if not is_leader(v_actor) then raise exception 'Un Leader lo possono punire solo gli altri Leader'; end if;
    return propose_on_leader('punish', p_user, p_until, v_reason) || jsonb_build_object('proposal', true);
  end if;

  update punishments set revoked_at = now(), revoked_by = v_actor
   where user_id = p_user and revoked_at is null and (ends_at is null or ends_at > now());
  insert into punishments (user_id, ends_at, reason, created_by) values (p_user, p_until, v_reason, v_actor) returning id into v_id;
  perform notify(array[p_user], 'punished', 'Sei in punizione',
    display_name(v_actor) || ' ti ha messo in punizione '
      || case when p_until is null then 'fino a nuovo ordine' else 'fino a ' || fmt_when(p_until) end
      || coalesce('. Motivo: ' || v_reason, '') || '. Puoi consultare l''app, ma non partecipare.', '/');
  return jsonb_build_object('id', v_id, 'proposal', false, 'applied', true);
end $$;

create or replace function public.pardon_member(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not has_leader_powers() then raise exception 'Solo i Leader possono revocare una punizione'; end if;
  if p_user = auth.uid() then raise exception 'Non puoi toglierti la punizione da solo'; end if;
  update punishments set revoked_at = now(), revoked_by = auth.uid()
   where user_id = p_user and revoked_at is null and (ends_at is null or ends_at > now());
  if not found then raise exception '% non è in punizione', display_name(p_user); end if;
  perform notify(array[p_user], 'pardoned', 'Punizione revocata', 'La tua punizione è stata revocata: bentornato in campo.', '/');
end $$;

create or replace function public.active_punishments()
returns table (user_id uuid, ends_at timestamptz, reason text, since timestamptz, created_by uuid)
language sql stable security definer set search_path = public as $$
  select p.user_id, p.ends_at, p.reason, p.starts_at, p.created_by
  from punishments p
  where has_leader_powers() and p.revoked_at is null and p.starts_at <= now() and (p.ends_at is null or p.ends_at > now())
  order by p.created_at desc
$$;

-- ---------------------------------------------------------------------
-- Gruppo: approvazioni, uscite, profili degli altri
-- ---------------------------------------------------------------------
create or replace function public.approve_member(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_leader_powers('Solo i Leader possono approvare');
  update profiles set active = true, pending = false where id = p_user and pending;
  if not found then raise exception 'Richiesta non trovata'; end if;
  perform notify(array[p_user], 'welcome', 'Benvenuto in VolleyBT', 'Ora puoi iscriverti agli eventi.', '/');
end $$;

-- Esce dal gruppo: lo storico resta
create or replace function public.deactivate_member(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_leader_powers('Solo i Leader possono togliere qualcuno dal gruppo');
  if p_user = auth.uid() then raise exception 'Non puoi toglierti da solo'; end if;
  if is_leader(p_user) then raise exception 'Prima va tolto il ruolo di Leader (serve l''accordo degli altri Leader)'; end if;
  if not exists (select 1 from profiles where id = p_user) then raise exception 'Giocatore non trovato'; end if;
  -- libera le iscrizioni agli eventi futuri
  update bookings b set status = 'out', updated_at = now()
    from events e where e.id = b.event_id and b.user_id = p_user and b.status = 'in' and e.starts_at > now();
  delete from team_players tp using events e where e.id = tp.event_id and tp.user_id = p_user and e.starts_at > now();
  update profiles set active = false, pending = false, role = 'user' where id = p_user;
  delete from push_subscriptions where user_id = p_user;
  delete from leadership_delegations where delegate_id = p_user;
end $$;

-- Elimina definitivamente un ex giocatore (con i suoi dati)
create or replace function public.delete_former_member(p_user uuid) returns text
language plpgsql security definer set search_path = public as $$
declare v_p profiles;
begin
  perform require_leader_powers('Solo i Leader eliminano gli ex giocatori');
  select * into v_p from profiles where id = p_user;
  if not found then raise exception 'Giocatore non trovato'; end if;
  if p_user = auth.uid() then raise exception 'Questo profilo non si può eliminare'; end if;
  if v_p.active or v_p.pending then raise exception '% fa ancora parte del gruppo: prima va tolto', v_p.first_name; end if;
  if exists (select 1 from pay_shares s join pay_expenses e on e.id = s.expense_id where e.deleted_at is null and s.user_id = p_user)
     or exists (select 1 from pay_expenses where payer_id = p_user and deleted_at is null)
     or exists (select 1 from pay_settlements where p_user in (from_id, to_id)) then
    raise exception '% compare nei Conti: si può solo togliere dal gruppo', v_p.first_name;
  end if;
  delete from profiles where id = p_user;
  if not v_p.guest then delete from auth.users where id = p_user; end if;
  return v_p.avatar_path;
end $$;

-- Rifiuta una richiesta di accesso
create or replace function public.reject_member(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_leader_powers('Solo i Leader possono rifiutare una richiesta');
  if not exists (select 1 from profiles where id = p_user and pending) then raise exception 'Richiesta non trovata'; end if;
  delete from profiles where id = p_user;
  delete from auth.users where id = p_user;
end $$;

create or replace function public.admin_update_profile(p_user uuid, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_leader_powers('Solo i Leader modificano il profilo degli altri');
  if p ? 'first_name' and nullif(trim(p ->> 'first_name'), '') is null then raise exception 'Il nome è obbligatorio'; end if;
  update profiles set
    first_name = case when p ? 'first_name' then left(trim(p ->> 'first_name'), 40) else first_name end,
    last_name  = case when p ? 'last_name'  then nullif(trim(p ->> 'last_name'), '') else last_name end,
    nickname   = case when p ? 'nickname'   then nullif(trim(p ->> 'nickname'), '') else nickname end,
    birth_date = case when p ? 'birth_date' then nullif(p ->> 'birth_date', '')::date else birth_date end,
    height_cm  = case when p ? 'height_cm'  then nullif(p ->> 'height_cm', '')::smallint else height_cm end,
    weight_kg  = case when p ? 'weight_kg'  then nullif(p ->> 'weight_kg', '')::numeric else weight_kg end
  where id = p_user;
  if not found then raise exception 'Giocatore non trovato'; end if;
end $$;

-- ---------------------------------------------------------------------
-- Foto profilo: contenitore privato "avatars", cartella = id del giocatore
-- ---------------------------------------------------------------------
create or replace function public.admin_set_avatar(p_user uuid, p_path text) returns text
language plpgsql security definer set search_path = public as $$
declare v_old text;
begin
  perform require_leader_powers('Solo i Leader cambiano la foto degli altri');
  if p_path is null or p_path !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$' or split_part(p_path, '/', 1) <> p_user::text then
    raise exception 'Percorso della foto non valido';
  end if;
  select avatar_path into v_old from profiles where id = p_user;
  update profiles set avatar_path = p_path where id = p_user;
  return v_old;
end $$;

create or replace function public.remove_member_avatar(p_user uuid) returns text
language plpgsql security definer set search_path = public as $$
declare v_path text;
begin
  perform require_leader_powers('Solo i Leader possono togliere una foto');
  select avatar_path into v_path from profiles where id = p_user;
  if v_path is null then return null; end if;
  update profiles set avatar_path = null where id = p_user;
  if p_user is distinct from auth.uid() then
    perform notify(array[p_user], 'avatar_removed', 'Foto profilo rimossa',
      display_name(auth.uid()) || ' ha rimosso la tua foto profilo. Puoi caricarne un''altra dal Profilo.', '/profilo?scheda=foto');
  end if;
  return v_path;
end $$;

-- ---------------------------------------------------------------------
-- Password temporanea data da un Leader (funzione admin-reset-password)
-- ---------------------------------------------------------------------
create or replace function public.can_reset_password(p_target uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(
    case
      when p_target is null or p_target = auth.uid() then false
      when not is_active_member(p_target) then false
      when is_leader(p_target) then is_leader(auth.uid()) and has_leader_powers()   -- un Leader solo da un altro Leader
      else has_leader_powers()
    end, false)
$$;

create or replace function public.mark_password_reset(p_target uuid, p_actor uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update profiles set must_change_password = true, password_reset_at = now() where id = p_target;
  perform notify(array[p_target], 'password_reset', 'Password reimpostata',
    display_name(p_actor) || ' ha reimpostato la tua password. Al prossimo accesso ne sceglierai una nuova: quella temporanea vale 24 ore.',
    '/profilo?scheda=sicurezza');
  perform notify(array(select x from unnest(leader_ids()) x where x not in (p_actor, p_target)), 'password_reset_staff',
    'Password reimpostata', display_name(p_actor) || ' ha reimpostato la password di ' || display_name(p_target) || '.', '/gestione');
end $$;

create or replace function public.password_changed() returns void
language sql security definer set search_path = public as $$
  update profiles set must_change_password = false, password_reset_at = null where id = auth.uid()
$$;

create or replace function public.expire_temp_passwords() returns integer
language plpgsql security definer set search_path = public, extensions as $$
declare r record; n int := 0;
  has_pw boolean := exists (select 1 from information_schema.columns
                            where table_schema = 'auth' and table_name = 'users' and column_name = 'encrypted_password');
begin
  for r in select id from profiles
           where must_change_password and password_reset_at is not null and password_reset_at < now() - interval '24 hours' loop
    if has_pw then
      execute 'update auth.users set encrypted_password = crypt($1, gen_salt(''bf'')) where id = $2'
        using encode(gen_random_bytes(24), 'base64'), r.id;
    end if;
    update profiles set password_reset_at = null where id = r.id;
    perform notify(array[r.id], 'password_reset', 'Password temporanea scaduta',
      'Sono passate 24 ore: la password temporanea non vale più. Chiedine una nuova a un Leader.', '/');
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------------
-- Giocatori senza account e inviti a collegarsi
-- ---------------------------------------------------------------------
create or replace function public.create_guest(p_first text, p_last text default null, p_nickname text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform require_leader_powers('Solo i Leader possono aggiungere giocatori senza account');
  if nullif(trim(p_first), '') is null then raise exception 'Il nome è obbligatorio'; end if;
  insert into profiles (first_name, last_name, nickname, guest, active, pending)
  values (left(trim(p_first), 40), nullif(trim(p_last), ''), nullif(trim(p_nickname), ''), true, true, false)
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.update_guest(p_user uuid, p_first text, p_last text default null, p_nickname text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_leader_powers('Solo i Leader possono modificare i giocatori senza account');
  if nullif(trim(p_first), '') is null then raise exception 'Il nome è obbligatorio'; end if;
  update profiles set first_name = left(trim(p_first), 40), last_name = nullif(trim(p_last), ''), nickname = nullif(trim(p_nickname), '')
   where id = p_user and guest;
  if not found then raise exception 'Giocatore senza account non trovato'; end if;
end $$;

create or replace function public.delete_guest(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_leader_powers('Solo i Leader possono eliminare i giocatori senza account');
  if exists (select 1 from pay_shares where user_id = p_user) or exists (select 1 from pay_expenses where payer_id = p_user)
     or exists (select 1 from pay_settlements where p_user in (from_id, to_id)) then
    raise exception 'Compare nei Conti: invitalo a collegarsi invece di eliminarlo';
  end if;
  delete from profiles where id = p_user and guest;
  if not found then raise exception 'Giocatore senza account non trovato'; end if;
end $$;

-- Link valido 7 giorni, per una sola persona: crearne uno nuovo annulla il precedente
create or replace function public.create_guest_invite(p_user uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_token text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
begin
  perform require_leader_powers('Solo i Leader possono invitare');
  update profiles set invite_token = v_token, invite_expires_at = now() + interval '7 days' where id = p_user and guest;
  if not found then raise exception 'Giocatore senza account non trovato'; end if;
  return jsonb_build_object('token', v_token, 'expires_at', now() + interval '7 days');
end $$;

create or replace function public.revoke_guest_invite(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_leader_powers('Solo i Leader possono annullare un invito');
  update profiles set invite_token = null, invite_expires_at = null where id = p_user and guest;
end $$;

-- Pagina dell'invito: anche senza accesso
create or replace function public.invite_info(p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('first_name', first_name, 'nickname', nickname, 'expires_at', invite_expires_at)
  from profiles where guest and invite_token is not null and invite_token = p_token and invite_expires_at > now()
$$;

-- Chi ha già un account apre il link: i due profili diventano uno (storico compreso)
create or replace function public.claim_guest_profile(p_token text) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_guest profiles;
begin
  if v_uid is null then raise exception 'Accedi prima di collegare il profilo'; end if;
  if not exists (select 1 from profiles where id = v_uid and not guest) then raise exception 'Profilo non trovato'; end if;
  select * into v_guest from profiles
   where guest and invite_token is not null and invite_token = p_token and invite_expires_at > now() for update;
  if not found then raise exception 'Invito non valido o scaduto: chiedine uno nuovo a un Leader'; end if;
  perform merge_profiles(v_guest.id, v_uid);
  perform notify(staff_ids(), 'guest_linked', 'Account collegato',
    display_name(v_uid) || ' ha collegato il suo account al profilo di ' || v_guest.first_name || '.', '/gestione');
  return v_guest.first_name;
end $$;

-- Sposta tutto da p_from a p_into ed elimina p_from. Dove entrambi hanno una riga per lo stesso
-- evento o partita, resta quella dell'account.
create or replace function public.merge_profiles(p_from uuid, p_into uuid) returns void
language plpgsql security definer set search_path = public as $$
declare g profiles;
begin
  if p_from = p_into then return; end if;
  select * into g from profiles where id = p_from;
  if not found then raise exception 'Profilo da collegare non trovato'; end if;

  -- iscrizioni, squadre e jolly: una riga per evento o partita
  delete from bookings x where x.user_id = p_from and exists (select 1 from bookings y where y.user_id = p_into and y.event_id = x.event_id);
  update bookings set user_id = p_into where user_id = p_from;
  update bookings set placed_by = p_into where placed_by = p_from;
  delete from team_players x where x.user_id = p_from and exists (select 1 from team_players y where y.user_id = p_into and y.event_id = x.event_id);
  update team_players set user_id = p_into where user_id = p_from;
  delete from game_jollies x where x.user_id = p_from and exists (select 1 from game_jollies y where y.user_id = p_into and y.game_id = x.game_id);
  update game_jollies set user_id = p_into where user_id = p_from;
  -- chi è in squadra non è anche jolly nello stesso evento
  delete from game_jollies j using games g2, team_players tp
   where j.game_id = g2.id and tp.event_id = g2.event_id and tp.user_id = j.user_id and j.user_id = p_into;

  update games set entered_by = p_into where entered_by = p_from;
  update events set created_by = p_into where created_by = p_from;
  update chat_messages set user_id = p_into where user_id = p_from;
  update notifications set user_id = p_into where user_id = p_from;
  update punishments set user_id = p_into where user_id = p_from;
  update punishments set created_by = p_into where created_by = p_from;
  update punishments set revoked_by = p_into where revoked_by = p_from;

  -- conti: spese, quote e pagamenti; i dati di pagamento restano quelli dell'account
  update pay_expenses set payer_id = p_into where payer_id = p_from;
  update pay_expenses set created_by = p_into where created_by = p_from;
  update pay_shares x set amount_cents = x.amount_cents + y.amount_cents
    from pay_shares y where y.user_id = p_from and x.user_id = p_into and x.expense_id = y.expense_id;
  delete from pay_shares x where x.user_id = p_from and exists (select 1 from pay_shares y where y.user_id = p_into and y.expense_id = x.expense_id);
  update pay_shares set user_id = p_into where user_id = p_from;
  update pay_settlements set from_id = p_into where from_id = p_from;
  update pay_settlements set to_id = p_into where to_id = p_from;
  update pay_settlements set created_by = p_into where created_by = p_from;
  update pay_settlements set decided_by = p_into where decided_by = p_from;
  delete from pay_settlements where from_id = to_id;
  delete from pay_methods where user_id = p_from;
  update pay_cards set user_id = p_into where user_id = p_from;

  -- valori e sticker: si tengono quelli dell'account, i mancanti dal profilo
  insert into player_ratings (user_id, serve, reception, setting, attack, block, defense, override, note, updated_at, updated_by)
  select p_into, serve, reception, setting, attack, block, defense, override, note, updated_at, updated_by
  from player_ratings where user_id = p_from on conflict (user_id) do nothing;
  delete from player_ratings where user_id = p_from;
  insert into player_achievements (user_id, achievement_id, unlocked_at, awarded_by)
  select p_into, achievement_id, unlocked_at, awarded_by from player_achievements where user_id = p_from on conflict do nothing;
  delete from player_achievements where user_id = p_from;

  -- dati anagrafici: restano quelli dell'account, i mancanti si prendono dal profilo
  update profiles p set
    last_name = coalesce(p.last_name, g.last_name),
    nickname = coalesce(p.nickname, g.nickname),
    birth_date = coalesce(p.birth_date, g.birth_date),
    height_cm = coalesce(p.height_cm, g.height_cm),
    weight_kg = coalesce(p.weight_kg, g.weight_kg),
    active = true, pending = false
  where p.id = p_into;

  delete from profiles where id = p_from;
end $$;

-- ---------------------------------------------------------------------
-- Valori dei giocatori: li vedono e li cambiano solo i Leader
-- ---------------------------------------------------------------------
create or replace function public.set_player_ratings(p_user uuid, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_leader_powers('Solo i Leader assegnano i valori');
  if not exists (select 1 from profiles where id = p_user) then raise exception 'Giocatore non trovato'; end if;
  insert into player_ratings (user_id, serve, reception, setting, attack, block, defense, override, note, updated_at, updated_by)
  values (p_user, (p->>'serve')::smallint, (p->>'reception')::smallint, (p->>'setting')::smallint, (p->>'attack')::smallint,
          (p->>'block')::smallint, (p->>'defense')::smallint, (p->>'override')::smallint, nullif(trim(p->>'note'), ''), now(), auth.uid())
  on conflict (user_id) do update set
    serve = excluded.serve, reception = excluded.reception, setting = excluded.setting, attack = excluded.attack,
    block = excluded.block, defense = excluded.defense, override = excluded.override, note = excluded.note,
    updated_at = now(), updated_by = auth.uid();
end $$;

-- ---------------------------------------------------------------------
-- Sticker: solo gestione a mano dei Leader, per ora nascosti nell'app
-- ---------------------------------------------------------------------
create or replace function public.create_achievement(p_name text, p_mission text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform require_leader_powers();
  insert into achievements (name, mission, number)
  values (trim(p_name), nullif(trim(p_mission), ''), coalesce((select max(number) from achievements), 0) + 1) returning id into v_id;
  return v_id;
end $$;

create or replace function public.award_achievement(p_user uuid, p_achievement uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_leader_powers();
  insert into player_achievements (user_id, achievement_id, awarded_by) values (p_user, p_achievement, auth.uid()) on conflict do nothing;
end $$;

create or replace function public.revoke_achievement(p_user uuid, p_achievement uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_leader_powers();
  delete from player_achievements where user_id = p_user and achievement_id = p_achievement;
end $$;

create or replace function public.delete_achievement(p_achievement uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_leader_powers();
  delete from achievements where id = p_achievement;
end $$;

-- ---------------------------------------------------------------------
-- Impostazioni del gruppo
-- ---------------------------------------------------------------------
create or replace function public.update_settings(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_leader_powers('Solo i Leader cambiano le impostazioni');
  update app_settings set
    invite_code = case when p ? 'invite_code' then nullif(trim(p->>'invite_code'), '') else invite_code end,
    default_sport = case when p ? 'default_sport' then p->>'default_sport' else default_sport end,
    default_players_per_team = case when p ? 'default_players_per_team' then (p->>'default_players_per_team')::smallint else default_players_per_team end,
    default_duration_min = case when p ? 'default_duration_min' then (p->>'default_duration_min')::smallint else default_duration_min end,
    booking_close_hours = case when p ? 'booking_close_hours' then (p->>'booking_close_hours')::smallint else booking_close_hours end,
    venue_name = case when p ? 'venue_name' then nullif(trim(p->>'venue_name'), '') else venue_name end,
    venue_address = case when p ? 'venue_address' then nullif(trim(p->>'venue_address'), '') else venue_address end,
    venue_url = case when p ? 'venue_url' then normalize_url(p->>'venue_url') else venue_url end
  where id = 1;
end $$;

-- link accettato solo http/https; "www.…" diventa "https://www.…"
create or replace function public.normalize_url(p text) returns text
language plpgsql immutable as $$
declare v text := nullif(trim(coalesce(p, '')), '');
begin
  if v is null then return null; end if;
  if v ~* '^www\.' then v := 'https://' || v; end if;
  if v !~* '^https?://[^\s]+$' then raise exception 'Il link deve iniziare con http:// o https://'; end if;
  return v;
end $$;
