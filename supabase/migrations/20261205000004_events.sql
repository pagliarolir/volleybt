-- =====================================================================
-- Eventi: creazione, iscrizioni, squadre, calendario, risultati, classifica, chat
-- =====================================================================

create or replace function public.team_colors() returns text[]
language sql immutable as $$
  select array['red','blue','yellow','green','orange','purple','black','white','sky','pink','teal','gray']
$$;

create or replace function public.team_color_name(p text) returns text
language sql immutable as $$
  select case p when 'red' then 'Rossi' when 'blue' then 'Blu' when 'yellow' then 'Gialli' when 'green' then 'Verdi'
    when 'orange' then 'Arancioni' when 'purple' then 'Viola' when 'black' then 'Neri' when 'white' then 'Bianchi'
    when 'sky' then 'Azzurri' when 'pink' then 'Rosa' when 'teal' then 'Turchesi' when 'gray' then 'Grigi' else p end
$$;

-- Orario di chiusura delle iscrizioni e campo abituale alla creazione
create or replace function public.trg_events_config() returns trigger
language plpgsql security definer set search_path = public as $$
declare s app_settings;
begin
  select * into s from app_settings where id = 1;
  if tg_op = 'INSERT' or new.starts_at is distinct from old.starts_at then
    new.bookings_close_at := new.starts_at - make_interval(hours => s.booking_close_hours);
    if tg_op = 'UPDATE' and new.bookings_close_at > now() then new.sent_close := false; end if;
  end if;
  if tg_op = 'INSERT' and new.venue_name is null and new.venue_address is null then
    new.venue_name := s.venue_name; new.venue_address := s.venue_address; new.venue_url := s.venue_url;
  end if;
  return new;
end $$;

create trigger events_config before insert or update of starts_at on public.events
for each row execute function public.trg_events_config();

-- Quanti servono perché si giochi: due squadre complete
create or replace function public.event_min_players(e public.events) returns int
language sql immutable as $$ select e.players_per_team * 2 $$;

create or replace function public.event_participants(p_event uuid) returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(user_id order by sort_key), '{}') from bookings where event_id = p_event and status = 'in'
$$;

-- Posizione nell'ordine di arrivo (1, 2, …) o null se non iscritto
create or replace function public.booking_position(p_event uuid, p_user uuid) returns int
language sql stable security definer set search_path = public as $$
  select pos from (
    select user_id, row_number() over (order by sort_key)::int as pos from bookings where event_id = p_event and status = 'in'
  ) x where user_id = p_user
$$;

create or replace function public.get_event(p_event uuid, p_lock boolean default false) returns public.events
language plpgsql security definer set search_path = public as $$
declare e events;
begin
  if p_lock then select * into e from events where id = p_event for update;
  else select * into e from events where id = p_event; end if;
  if e.id is null then raise exception 'Evento non trovato'; end if;
  return e;
end $$;

-- ---------------------------------------------------------------------
-- Creazione e modifica (solo Leader)
-- ---------------------------------------------------------------------
create or replace function public.create_event(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare s app_settings; v_id uuid; e events; v_start timestamptz := (p->>'starts_at')::timestamptz;
begin
  perform require_leader_powers('Solo i Leader creano gli eventi');
  select * into s from app_settings where id = 1;
  if v_start is null then raise exception 'Scegli giorno e ora'; end if;
  if v_start <= now() then raise exception 'Scegli un orario futuro'; end if;
  insert into events (sport, title, starts_at, duration_min, players_per_team, sets_count, set_points, courts,
                      venue_name, venue_address, venue_url, created_by)
  values (coalesce(p->>'sport', s.default_sport), nullif(trim(p->>'title'), ''), v_start,
          coalesce((p->>'duration_min')::smallint, s.default_duration_min),
          coalesce((p->>'players_per_team')::smallint, s.default_players_per_team),
          coalesce((p->>'sets_count')::smallint, 1), coalesce((p->>'set_points')::smallint, 15),
          (p->>'courts')::smallint,
          case when p ? 'venue_name' then nullif(trim(p->>'venue_name'), '') end,
          case when p ? 'venue_address' then nullif(trim(p->>'venue_address'), '') end,
          case when p ? 'venue_url' then normalize_url(p->>'venue_url') end,
          auth.uid())
  returning * into e;
  v_id := e.id;
  perform notify(array(select id from profiles where active and not guest and not pending and id <> auth.uid()),
    'event_new', 'Nuovo evento: ' || sport_label(e.sport),
    fmt_when(e.starts_at) || coalesce(' · ' || e.venue_name, '') || '. Iscrizioni fino a ' || fmt_when(e.bookings_close_at) || '.',
    '/evento/' || v_id, v_id, '[{"action":"in","title":"Ci sono"}]'::jsonb);
  return v_id;
end $$;

-- Toglie da una squadra i giocatori oltre il numero previsto (gli ultimi messi diventano jolly)
create or replace function public.trim_teams(p_event uuid) returns void
language sql security definer set search_path = public as $$
  delete from team_players tp using (
    select x.event_id, x.user_id, row_number() over (partition by x.team_id order by x.sort, x.user_id) as n
    from team_players x where x.event_id = p_event
  ) r, events e
  where tp.event_id = r.event_id and tp.user_id = r.user_id and e.id = p_event and r.n > e.players_per_team
$$;

create or replace function public.update_event(p_event uuid, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare old_e events; e events; v_changes text[] := '{}';
begin
  perform require_leader_powers('Solo i Leader modificano gli eventi');
  old_e := get_event(p_event, true);
  if p ? 'starts_at' and (p->>'starts_at')::timestamptz is distinct from old_e.starts_at and (p->>'starts_at')::timestamptz <= now() then
    raise exception 'Scegli un orario futuro';
  end if;
  update events set
    sport = case when p ? 'sport' then p->>'sport' else sport end,
    title = case when p ? 'title' then nullif(trim(p->>'title'), '') else title end,
    starts_at = case when p ? 'starts_at' then (p->>'starts_at')::timestamptz else starts_at end,
    duration_min = case when p ? 'duration_min' then (p->>'duration_min')::smallint else duration_min end,
    players_per_team = case when p ? 'players_per_team' then (p->>'players_per_team')::smallint else players_per_team end,
    sets_count = case when p ? 'sets_count' then (p->>'sets_count')::smallint else sets_count end,
    set_points = case when p ? 'set_points' then (p->>'set_points')::smallint else set_points end,
    courts = case when p ? 'courts' then (p->>'courts')::smallint else courts end,
    venue_name = case when p ? 'venue_name' then nullif(trim(p->>'venue_name'), '') else venue_name end,
    venue_address = case when p ? 'venue_address' then nullif(trim(p->>'venue_address'), '') else venue_address end,
    venue_url = case when p ? 'venue_url' then normalize_url(p->>'venue_url') else venue_url end
  where id = p_event returning * into e;
  if e.players_per_team < old_e.players_per_team then perform trim_teams(p_event); end if;

  if e.starts_at <> old_e.starts_at then v_changes := v_changes || ('ora: ' || fmt_when(e.starts_at)); end if;
  if e.venue_name is distinct from old_e.venue_name or e.venue_address is distinct from old_e.venue_address then
    v_changes := v_changes || ('campo: ' || coalesce(e.venue_name, e.venue_address, 'da definire'));
  end if;
  if e.sport <> old_e.sport then v_changes := v_changes || ('si gioca a ' || lower(sport_label(e.sport))); end if;
  if e.players_per_team <> old_e.players_per_team then
    v_changes := v_changes || (e.players_per_team || ' contro ' || e.players_per_team);
  end if;
  if cardinality(v_changes) > 0 and e.status = 'scheduled' then
    perform notify(array(select x from unnest(event_participants(p_event)) x where x <> auth.uid()), 'event_changed',
      'Evento cambiato', initcap(sport_label(e.sport)) || ' di ' || fmt_when(old_e.starts_at) || ': ' || array_to_string(v_changes, ', ') || '.',
      '/evento/' || p_event, p_event);
  end if;
end $$;

create or replace function public.cancel_event(p_event uuid, p_reason text default null) returns void
language plpgsql security definer set search_path = public as $$
declare e events;
begin
  perform require_leader_powers('Solo i Leader annullano gli eventi');
  e := get_event(p_event, true);
  if e.status = 'cancelled' then return; end if;
  update events set status = 'cancelled' where id = p_event;
  perform notify(array(select x from unnest(event_participants(p_event)) x where x <> auth.uid()), 'event_cancelled',
    'Evento annullato', event_label(e) || ' è annullato' || coalesce(': ' || nullif(trim(p_reason), ''), '') || '.',
    '/evento/' || p_event, p_event);
end $$;

create or replace function public.restore_event(p_event uuid) returns void
language plpgsql security definer set search_path = public as $$
declare e events;
begin
  perform require_leader_powers('Solo i Leader ripristinano gli eventi');
  e := get_event(p_event, true);
  if e.status = 'scheduled' then return; end if;
  update events set status = 'scheduled' where id = p_event;
  perform notify(array(select x from unnest(event_participants(p_event)) x where x <> auth.uid()), 'event_changed',
    'Evento confermato', event_label(e) || ' si fa di nuovo.', '/evento/' || p_event, p_event);
end $$;

-- Eliminazione definitiva: solo se non ci sono risultati né spese dei campi
create or replace function public.delete_event(p_event uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_leader_powers('Solo i Leader eliminano gli eventi');
  perform get_event(p_event, true);
  if exists (select 1 from games where event_id = p_event and a_points is not null) then
    raise exception 'Ci sono già dei risultati: puoi solo annullarlo';
  end if;
  if exists (select 1 from pay_expenses where event_id = p_event and deleted_at is null) then
    raise exception 'La spesa dei campi è nei Conti: toglila prima di eliminare l''evento';
  end if;
  delete from events where id = p_event;
end $$;

-- ---------------------------------------------------------------------
-- Iscrizioni. Senza limite: in ordine di arrivo, i primi (due squadre
-- complete) sono "in campo", gli altri "extra". Alla chiusura (48 ore prima)
-- i partecipanti si fissano: da lì ci si può solo ritirare.
-- ---------------------------------------------------------------------
-- Chi esce dall'evento esce anche da squadra e jolly
create or replace function public.leave_event_teams(p_event uuid, p_user uuid) returns text
language plpgsql security definer set search_path = public as $$
declare v_team text;
begin
  select t.name into v_team from team_players tp join teams t on t.id = tp.team_id where tp.event_id = p_event and tp.user_id = p_user;
  delete from team_players where event_id = p_event and user_id = p_user;
  delete from game_jollies j using games g where g.id = j.game_id and g.event_id = p_event and j.user_id = p_user;
  return v_team;
end $$;

create or replace function public.has_yellow_card(p_uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from pay_cards where user_id = p_uid and cleared_at is null)
$$;

create or replace function public.book(p_event uuid, p_in boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); e events; b bookings; v_team text; v_pos int;
begin
  if me is null or not is_active_member(me) then raise exception 'Accesso richiesto'; end if;
  perform assert_not_punished();
  perform rate_limit('book', 20, interval '10 minutes', 'Troppi cambi in poco tempo: riprova tra qualche minuto.');
  e := get_event(p_event, true);
  if e.status = 'cancelled' then raise exception 'L''evento è annullato'; end if;
  if e.starts_at <= now() then raise exception 'L''evento è già iniziato'; end if;
  select * into b from bookings where event_id = p_event and user_id = me for update;

  if p_in then
    if b.status = 'in' then
      return jsonb_build_object('status', 'in', 'position', booking_position(p_event, me));
    end if;
    if now() >= e.bookings_close_at then
      raise exception using errcode = 'VBT03', message = 'Le iscrizioni sono chiuse: chiedi a un Leader di aggiungerti';
    end if;
    if has_yellow_card(me) then
      raise exception using errcode = 'VBT02', message = 'Hai un cartellino giallo: salda la quota dei campi in Conti per iscriverti';
    end if;
    insert into bookings (event_id, user_id, status, sort_key, placed_by, withdrew_late, updated_at)
    values (p_event, me, 'in', clock_timestamp(), null, false, now())
    on conflict (event_id, user_id) do update set status = 'in', sort_key = clock_timestamp(), placed_by = null,
                                                  withdrew_late = false, updated_at = now();
    v_pos := booking_position(p_event, me);
    return jsonb_build_object('status', 'in', 'position', v_pos, 'extra', v_pos > event_min_players(e));
  end if;

  -- ritiro (o "non ci sono")
  if b.status = 'in' then
    update bookings set status = 'out', withdrew_late = now() >= e.bookings_close_at, updated_at = now()
     where event_id = p_event and user_id = me;
    v_team := leave_event_teams(p_event, me);
    if now() >= e.bookings_close_at then
      perform notify(array(select x from unnest(staff_ids()) x where x <> me), 'withdrawal', 'Ritiro: ' || display_name(me),
        display_name(me) || ' si è ritirato da ' || event_label(e) || coalesce(' (era nei ' || v_team || ')', '') || '.',
        '/evento/' || p_event, p_event);
    end if;
  elsif b.event_id is null then
    insert into bookings (event_id, user_id, status) values (p_event, me, 'out');
  end if;
  return jsonb_build_object('status', 'out');
end $$;

-- I Leader iscrivono o tolgono chiunque, in ogni momento
create or replace function public.leader_book(p_event uuid, p_user uuid, p_in boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); e events; b bookings;
begin
  perform require_leader_powers('Solo i Leader iscrivono gli altri');
  e := get_event(p_event, true);
  if e.status = 'cancelled' then raise exception 'L''evento è annullato'; end if;
  if not exists (select 1 from profiles where id = p_user and active and not pending) then raise exception 'Giocatore non trovato'; end if;
  select * into b from bookings where event_id = p_event and user_id = p_user for update;
  if p_in then
    if b.status = 'in' then return jsonb_build_object('status', 'in'); end if;
    insert into bookings (event_id, user_id, status, sort_key, placed_by, updated_at)
    values (p_event, p_user, 'in', clock_timestamp(), me, now())
    on conflict (event_id, user_id) do update set status = 'in', sort_key = clock_timestamp(), placed_by = me,
                                                  withdrew_late = false, updated_at = now();
    if p_user <> me then
      perform notify(array[p_user], 'booked_by_leader', 'Sei iscritto',
        display_name(me) || ' ti ha iscritto a ' || event_label(e) || '.', '/evento/' || p_event, p_event);
    end if;
    return jsonb_build_object('status', 'in', 'position', booking_position(p_event, p_user));
  end if;
  if b.status = 'in' then
    update bookings set status = 'out', placed_by = me, updated_at = now() where event_id = p_event and user_id = p_user;
    perform leave_event_teams(p_event, p_user);
    if p_user <> me then
      perform notify(array[p_user], 'removed_by_leader', 'Non sei più iscritto',
        display_name(me) || ' ti ha tolto da ' || event_label(e) || '.', '/evento/' || p_event, p_event);
    end if;
  end if;
  return jsonb_build_object('status', 'out');
end $$;

-- Sposta un iscritto subito dopo un altro nell'ordine (p_after null = in cima)
create or replace function public.leader_move_booking(p_event uuid, p_user uuid, p_after uuid) returns void
language plpgsql security definer set search_path = public as $$
declare k_after timestamptz; k_next timestamptz; k_first timestamptz;
begin
  perform require_leader_powers('Solo i Leader cambiano l''ordine');
  perform get_event(p_event, true);
  if not exists (select 1 from bookings where event_id = p_event and user_id = p_user and status = 'in') then
    raise exception 'Giocatore non iscritto';
  end if;
  if p_after = p_user then return; end if;
  if p_after is null then
    select min(sort_key) into k_first from bookings where event_id = p_event and status = 'in' and user_id <> p_user;
    update bookings set sort_key = coalesce(k_first, clock_timestamp()) - interval '1 second', placed_by = auth.uid(), updated_at = now()
     where event_id = p_event and user_id = p_user;
    return;
  end if;
  select sort_key into k_after from bookings where event_id = p_event and user_id = p_after and status = 'in';
  if k_after is null then raise exception 'Giocatore di riferimento non iscritto'; end if;
  select min(sort_key) into k_next from bookings
   where event_id = p_event and status = 'in' and user_id <> p_user and sort_key > k_after;
  update bookings set sort_key = case when k_next is null then k_after + interval '1 second' else k_after + (k_next - k_after) / 2 end,
                      placed_by = auth.uid(), updated_at = now()
   where event_id = p_event and user_id = p_user;
end $$;

-- ---------------------------------------------------------------------
-- Squadre: i Leader salvano tutte le squadre dell'evento in una volta.
-- p_teams = [{ "id": uuid?, "name": text, "color": text,
--              "players": [{ "user_id": uuid, "x": 0..1, "y": 0..1 }] }]
-- Le squadre non elencate vengono tolte (con le loro partite).
-- ---------------------------------------------------------------------
create or replace function public.save_teams(p_event uuid, p_teams jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  e events; t jsonb; pl jsonb; v_id uuid; i int := 0; j int;
  v_ids uuid[] := '{}'; v_users uuid[] := '{}'; v_colors text[] := '{}';
  v_old jsonb; v_moved uuid[]; u uuid;
begin
  perform require_leader_powers('Solo i Leader fanno le squadre');
  e := get_event(p_event, true);
  if jsonb_typeof(coalesce(p_teams, '[]'::jsonb)) <> 'array' then raise exception 'Formato delle squadre non valido'; end if;

  -- controlli
  for t in select * from jsonb_array_elements(coalesce(p_teams, '[]'::jsonb)) loop
    if nullif(trim(t->>'name'), '') is null then raise exception 'Ogni squadra ha bisogno di un nome'; end if;
    if char_length(trim(t->>'name')) > 30 then raise exception 'Il nome «%» è troppo lungo (al massimo 30 caratteri)', trim(t->>'name'); end if;
    if not ((t->>'color') = any (team_colors())) then raise exception 'Colore non valido'; end if;
    if (t->>'color') = any (v_colors) then raise exception 'Due squadre non possono avere lo stesso colore'; end if;
    v_colors := v_colors || (t->>'color');
    if jsonb_array_length(coalesce(t->'players', '[]'::jsonb)) > e.players_per_team then
      raise exception '«%» ha più di % giocatori', trim(t->>'name'), e.players_per_team;
    end if;
    for pl in select * from jsonb_array_elements(coalesce(t->'players', '[]'::jsonb)) loop
      u := (pl->>'user_id')::uuid;
      if u = any (v_users) then raise exception '% è in due squadre', display_name(u); end if;
      if not exists (select 1 from bookings where event_id = p_event and user_id = u and status = 'in') then
        raise exception '% non è iscritto all''evento', coalesce(display_name(u), 'Un giocatore');
      end if;
      v_users := v_users || u;
    end loop;
    if (t->>'id') is not null and exists (select 1 from teams where id = (t->>'id')::uuid and event_id <> p_event) then
      raise exception 'Squadra non valida';
    end if;
  end loop;

  -- squadra di ciascuno prima del salvataggio, per avvisare chi cambia
  select coalesce(jsonb_object_agg(user_id, team_id), '{}') into v_old from team_players where event_id = p_event;

  -- le squadre tolte se ne vanno con le loro partite
  delete from teams where event_id = p_event and id not in (
    select (x->>'id')::uuid from jsonb_array_elements(coalesce(p_teams, '[]'::jsonb)) x where x->>'id' is not null);
  delete from team_players where event_id = p_event;
  -- colori liberati prima di riassegnarli (vincolo unico per evento)
  update teams set color = 'tmp-' || id where event_id = p_event;

  for t in select * from jsonb_array_elements(coalesce(p_teams, '[]'::jsonb)) loop
    i := i + 1;
    v_id := coalesce((t->>'id')::uuid, gen_random_uuid());
    insert into teams (id, event_id, name, color, sort) values (v_id, p_event, trim(t->>'name'), t->>'color', i)
    on conflict (id) do update set name = excluded.name, color = excluded.color, sort = excluded.sort;
    v_ids := v_ids || v_id;
    j := 0;
    for pl in select * from jsonb_array_elements(coalesce(t->'players', '[]'::jsonb)) loop
      j := j + 1;
      insert into team_players (event_id, user_id, team_id, x, y, sort)
      values (p_event, (pl->>'user_id')::uuid, v_id,
              least(greatest(coalesce((pl->>'x')::real, 0.5), 0), 1), least(greatest(coalesce((pl->>'y')::real, 0.5), 0), 1), j);
    end loop;
  end loop;

  -- chi ora è in squadra non è più jolly
  delete from game_jollies jj using games g, team_players tp
   where jj.game_id = g.id and g.event_id = p_event and tp.event_id = p_event and tp.user_id = jj.user_id;

  -- squadre già annunciate: avviso a chi ha cambiato squadra
  if e.plan_published_at is not null then
    select coalesce(array_agg(x.u), '{}') into v_moved from (
      select b.user_id as u from bookings b
      left join team_players tp on tp.event_id = b.event_id and tp.user_id = b.user_id
      where b.event_id = p_event and b.status = 'in'
        and (v_old ->> b.user_id::text) is distinct from tp.team_id::text
        and b.user_id <> auth.uid()) x;
    for u in select unnest(v_moved) loop
      perform notify(array[u], 'team_change', 'Cambio di squadra',
        coalesce('Ora sei nei ' || (select t2.name from team_players tp join teams t2 on t2.id = tp.team_id
                                    where tp.event_id = p_event and tp.user_id = u), 'Ora sei jolly')
          || ' per ' || event_label(e) || '.', '/evento/' || p_event || '/squadre', p_event);
    end loop;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Calendario: tutti contro tutti una volta. Con almeno 4 squadre si usano
-- due campi (se non deciso diversamente): in ogni turno due partite.
-- ---------------------------------------------------------------------
create or replace function public.event_courts(e public.events) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(e.courts, case when (select count(*) from teams where event_id = e.id) >= 4 then 2 else 1 end)
$$;

create or replace function public.generate_calendar(p_event uuid, p_force boolean default false) returns int
language plpgsql security definer set search_path = public as $$
declare
  e events; t uuid[]; arr uuid[]; n int; m int; r int; i int; a uuid; b uuid; x uuid;
  pa uuid[] := '{}'; pb uuid[] := '{}'; done boolean[]; k int; left_n int; slot int := 0; placed int; busy uuid[]; v_courts int;
begin
  perform require_leader_powers('Solo i Leader fanno il calendario');
  e := get_event(p_event, true);
  select coalesce(array_agg(id order by sort, created_at), '{}') into t from teams where event_id = p_event;
  n := cardinality(t);
  if n < 2 then raise exception 'Servono almeno due squadre'; end if;
  if exists (select 1 from games where event_id = p_event and a_points is not null) and not p_force then
    raise exception using errcode = 'VBT10', message = 'Ci sono già dei risultati: rifacendo il calendario si perdono';
  end if;
  delete from games where event_id = p_event;
  v_courts := event_courts(e);

  -- metodo del cerchio: la prima squadra resta ferma, le altre ruotano; con squadre dispari una riposa
  arr := t;
  if n % 2 = 1 then arr := array_append(arr, null::uuid); end if;
  m := cardinality(arr);
  for r in 1 .. m - 1 loop
    for i in 1 .. m / 2 loop
      a := arr[i]; b := arr[m + 1 - i];
      if a is not null and b is not null then
        if i = 1 and r % 2 = 0 then x := a; a := b; b := x; end if;   -- alterna chi è "prima"
        pa := pa || a; pb := pb || b;
      end if;
    end loop;
    arr := array[arr[1]] || arr[m:m] || arr[2:m - 1];
  end loop;

  -- turni: fino a v_courts partite insieme, senza che una squadra giochi due volte nello stesso turno
  k := cardinality(pa);
  done := array_fill(false, array[k]);
  left_n := k;
  while left_n > 0 loop
    slot := slot + 1; placed := 0; busy := '{}';
    for i in 1 .. k loop
      exit when placed >= v_courts;
      if not done[i] and not (pa[i] = any (busy)) and not (pb[i] = any (busy)) then
        placed := placed + 1;
        insert into games (event_id, round, court, team_a, team_b) values (p_event, slot, placed, pa[i], pb[i]);
        done[i] := true; busy := busy || pa[i] || pb[i]; left_n := left_n - 1;
      end if;
    end loop;
  end loop;
  return k;
end $$;

create or replace function public.check_game_slot(p_event uuid, p_game uuid, p_round int, p_court int, p_a uuid, p_b uuid) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if p_a = p_b then raise exception 'Scegli due squadre diverse'; end if;
  if (select count(*) from teams where event_id = p_event and id in (p_a, p_b)) <> 2 then raise exception 'Squadra non valida'; end if;
  if p_court not in (1, 2) then raise exception 'Il campo è 1 o 2'; end if;
  if p_round < 1 or p_round > 999 then raise exception 'Turno non valido'; end if;
  if exists (select 1 from games where event_id = p_event and round = p_round and court = p_court and id is distinct from p_game) then
    raise exception 'Nel turno % il campo % è già occupato', p_round, p_court;
  end if;
  if exists (select 1 from games where event_id = p_event and round = p_round and id is distinct from p_game
             and (team_a in (p_a, p_b) or team_b in (p_a, p_b))) then
    raise exception 'Una delle due squadre gioca già nel turno %', p_round;
  end if;
end $$;

create or replace function public.add_game(p_event uuid, p_a uuid, p_b uuid, p_round int default null, p_court int default 1) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_round int; v_id uuid;
begin
  perform require_leader_powers('Solo i Leader cambiano il calendario');
  perform get_event(p_event, true);
  v_round := coalesce(p_round, (select coalesce(max(round), 0) + 1 from games where event_id = p_event));
  perform check_game_slot(p_event, null, v_round, coalesce(p_court, 1), p_a, p_b);
  insert into games (event_id, round, court, team_a, team_b) values (p_event, v_round, coalesce(p_court, 1), p_a, p_b) returning id into v_id;
  return v_id;
end $$;

create or replace function public.update_game(p_game uuid, p_a uuid, p_b uuid, p_round int, p_court int) returns void
language plpgsql security definer set search_path = public as $$
declare g games;
begin
  perform require_leader_powers('Solo i Leader cambiano il calendario');
  select * into g from games where id = p_game for update;
  if g.id is null then raise exception 'Partita non trovata'; end if;
  perform check_game_slot(g.event_id, p_game, p_round, p_court, p_a, p_b);
  update games set team_a = p_a, team_b = p_b, round = p_round, court = p_court,
    -- squadre cambiate: il risultato e i jolly non valgono più
    a_points = case when (p_a, p_b) = (g.team_a, g.team_b) then a_points when (p_a, p_b) = (g.team_b, g.team_a) then b_points end,
    b_points = case when (p_a, p_b) = (g.team_a, g.team_b) then b_points when (p_a, p_b) = (g.team_b, g.team_a) then a_points end
  where id = p_game;
  delete from game_jollies where game_id = p_game and team_id not in (p_a, p_b);
end $$;

create or replace function public.delete_game(p_game uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_leader_powers('Solo i Leader cambiano il calendario');
  delete from games where id = p_game;
  if not found then raise exception 'Partita non trovata'; end if;
end $$;

-- Un jolly gioca questa partita con una delle due squadre (p_team null = non gioca)
create or replace function public.set_game_jolly(p_game uuid, p_user uuid, p_team uuid) returns void
language plpgsql security definer set search_path = public as $$
declare g games; v_other int;
begin
  perform require_leader_powers('Solo i Leader decidono dove gioca un jolly');
  select * into g from games where id = p_game for update;
  if g.id is null then raise exception 'Partita non trovata'; end if;
  if p_team is null then
    delete from game_jollies where game_id = p_game and user_id = p_user;
    return;
  end if;
  if p_team not in (g.team_a, g.team_b) then raise exception 'La squadra non gioca questa partita'; end if;
  if not exists (select 1 from bookings where event_id = g.event_id and user_id = p_user and status = 'in') then
    raise exception '% non è iscritto', coalesce(display_name(p_user), 'Il giocatore');
  end if;
  if exists (select 1 from team_players where event_id = g.event_id and user_id = p_user) then
    raise exception '% è già in una squadra', display_name(p_user);
  end if;
  select x.round into v_other from game_jollies j join games x on x.id = j.game_id
   where j.user_id = p_user and x.event_id = g.event_id and x.round = g.round and x.id <> p_game limit 1;
  if v_other is not null then raise exception '% gioca già un''altra partita nel turno %', display_name(p_user), g.round; end if;
  insert into game_jollies (game_id, user_id, team_id) values (p_game, p_user, p_team)
  on conflict (game_id, user_id) do update set team_id = excluded.team_id;
end $$;

-- ---------------------------------------------------------------------
-- Risultati: punti di ogni set. 1 set; "al meglio di" con 3 o 5; tutti giocati con 2 o 4.
-- ---------------------------------------------------------------------
create or replace function public.sets_won(p_mine smallint[], p_theirs smallint[]) returns int
language sql immutable as $$
  select coalesce(count(*) filter (where a > b), 0)::int from unnest(p_mine, p_theirs) as s(a, b)
$$;

create or replace function public.save_game_result(p_game uuid, p_a int[], p_b int[]) returns void
language plpgsql security definer set search_path = public as $$
declare g games; e events; n int; i int; wa int := 0; wb int := 0; need int;
begin
  perform require_leader_powers('Solo i Leader inseriscono i risultati');
  select * into g from games where id = p_game for update;
  if g.id is null then raise exception 'Partita non trovata'; end if;
  e := get_event(g.event_id);
  if p_a is null or cardinality(p_a) = 0 then
    update games set a_points = null, b_points = null, entered_by = auth.uid(), entered_at = now() where id = p_game;
    return;
  end if;
  n := cardinality(p_a);
  if p_b is null or cardinality(p_b) <> n then raise exception 'Servono i punti di entrambe le squadre per ogni set'; end if;
  if n > e.sets_count then raise exception 'Si giocano al massimo % set', e.sets_count; end if;
  need := case when e.sets_count % 2 = 1 then e.sets_count / 2 + 1 end;   -- set da vincere ("al meglio di")
  for i in 1 .. n loop
    if p_a[i] is null or p_b[i] is null or p_a[i] < 0 or p_b[i] < 0 or p_a[i] > 99 or p_b[i] > 99 then
      raise exception 'Punti del set % non validi', i;
    end if;
    if p_a[i] = p_b[i] then raise exception 'Il set % non può finire in parità', i; end if;
    if need is not null and (wa >= need or wb >= need) then raise exception 'La partita era già decisa prima del set %', i; end if;
    if p_a[i] > p_b[i] then wa := wa + 1; else wb := wb + 1; end if;
  end loop;
  if need is not null and wa < need and wb < need then raise exception 'Manca qualche set: si vince con % set', need; end if;
  if need is null and n <> e.sets_count then raise exception 'Vanno inseriti tutti e % i set', e.sets_count; end if;
  update games set a_points = p_a::smallint[], b_points = p_b::smallint[], entered_by = auth.uid(), entered_at = now() where id = p_game;
end $$;

-- Esito di una partita: punti in classifica per le due squadre
-- 3 a chi vince; al meglio di 3 o 5, se si arriva all'ultimo set: 2 a chi vince e 1 a chi perde; set pari: 1 a testa
create or replace function public.game_points(p_sets_count int, p_a smallint[], p_b smallint[]) returns int[]
language plpgsql immutable as $$
declare wa int := public.sets_won(p_a, p_b); wb int := public.sets_won(p_b, p_a);
begin
  if p_a is null then return null; end if;
  if wa = wb then return array[1, 1]; end if;
  if p_sets_count % 2 = 1 and p_sets_count > 1 and least(wa, wb) = p_sets_count / 2 then
    return case when wa > wb then array[2, 1] else array[1, 2] end;
  end if;
  return case when wa > wb then array[3, 0] else array[0, 3] end;
end $$;

create or replace function public.event_standings(p_event uuid)
returns table (team_id uuid, name text, color text, played int, won int, drawn int, lost int, points int,
               sets_won int, sets_lost int, points_won int, points_lost int, rank int)
language sql stable security definer set search_path = public as $$
  with e as (select * from events where id = p_event and is_active_member()),
  side as (
    select g.team_a as team, g.a_points as mine, g.b_points as theirs, (game_points(e.sets_count, g.a_points, g.b_points))[1] as pts
    from games g join e on e.id = g.event_id where g.a_points is not null
    union all
    select g.team_b, g.b_points, g.a_points, (game_points(e.sets_count, g.a_points, g.b_points))[2]
    from games g join e on e.id = g.event_id where g.a_points is not null
  ),
  agg as (
    select t.id, t.name, t.color, t.sort,
      count(s.team)::int as played,
      count(*) filter (where sets_won(s.mine, s.theirs) > sets_won(s.theirs, s.mine))::int as won,
      count(*) filter (where s.team is not null and sets_won(s.mine, s.theirs) = sets_won(s.theirs, s.mine))::int as drawn,
      count(*) filter (where sets_won(s.mine, s.theirs) < sets_won(s.theirs, s.mine))::int as lost,
      coalesce(sum(s.pts), 0)::int as points,
      coalesce(sum(sets_won(s.mine, s.theirs)), 0)::int as sw,
      coalesce(sum(sets_won(s.theirs, s.mine)), 0)::int as sl,
      coalesce(sum((select sum(x) from unnest(s.mine) x)), 0)::int as pw,
      coalesce(sum((select sum(x) from unnest(s.theirs) x)), 0)::int as pl
    from teams t join e on e.id = t.event_id
    left join side s on s.team = t.id
    group by t.id, t.name, t.color, t.sort
  )
  select id, name, color, played, won, drawn, lost, points, sw, sl, pw, pl,
    rank() over (order by points desc, (sw::numeric / greatest(sl, 1)) desc, (pw::numeric / greatest(pl, 1)) desc)::int
  from agg
  order by points desc, (sw::numeric / greatest(sl, 1)) desc, (pw::numeric / greatest(pl, 1)) desc, sort
$$;

-- ---------------------------------------------------------------------
-- Annuncio di squadre e calendario: avviso a ogni iscritto con la sua squadra
-- ---------------------------------------------------------------------
create or replace function public.publish_plan(p_event uuid) returns int
language plpgsql security definer set search_path = public as $$
declare e events; r record; n int := 0;
begin
  perform require_leader_powers('Solo i Leader annunciano squadre e calendario');
  e := get_event(p_event, true);
  if not exists (select 1 from teams where event_id = p_event) then raise exception 'Prima fai le squadre'; end if;
  update events set plan_published_at = now() where id = p_event;
  for r in
    select b.user_id, t.name from bookings b
    left join team_players tp on tp.event_id = b.event_id and tp.user_id = b.user_id
    left join teams t on t.id = tp.team_id
    where b.event_id = p_event and b.status = 'in' and b.user_id <> auth.uid()
  loop
    perform notify(array[r.user_id], 'plan_published', 'Squadre e calendario pronti',
      case when r.name is null then 'Sei jolly: entri nelle partite dove serve. '
           else 'Giochi nei ' || r.name || '. ' end || event_label(e) || '.',
      '/evento/' || p_event || '/calendario', p_event);
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------------
-- Tutto l'evento in una chiamata (pagina dell'evento)
-- ---------------------------------------------------------------------
create or replace function public.event_bundle(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare e events;
begin
  if not is_active_member() then raise exception 'Accesso richiesto'; end if;
  select * into e from events where id = p_event;
  if e.id is null then return null; end if;
  return jsonb_build_object(
    'event', to_jsonb(e) || jsonb_build_object('ends_at', event_ends_at(e), 'chat_closes_at', chat_closes_at(e),
                                               'min_players', event_min_players(e), 'courts_auto', event_courts(e)),
    'bookings', coalesce((select jsonb_agg(jsonb_build_object('user_id', user_id, 'status', status, 'sort_key', sort_key,
                              'placed_by', placed_by, 'withdrew_late', withdrew_late, 'updated_at', updated_at) order by status, sort_key)
                          from bookings where event_id = p_event), '[]'::jsonb),
    'teams', coalesce((select jsonb_agg(to_jsonb(t) order by t.sort, t.created_at) from teams t where t.event_id = p_event), '[]'::jsonb),
    'team_players', coalesce((select jsonb_agg(to_jsonb(tp) order by tp.team_id, tp.sort) from team_players tp where tp.event_id = p_event), '[]'::jsonb),
    'games', coalesce((select jsonb_agg(to_jsonb(g) order by g.round, g.court) from games g where g.event_id = p_event), '[]'::jsonb),
    'jollies', coalesce((select jsonb_agg(to_jsonb(j)) from game_jollies j join games g on g.id = j.game_id where g.event_id = p_event), '[]'::jsonb),
    'standings', coalesce((select jsonb_agg(to_jsonb(s)) from event_standings(p_event) s), '[]'::jsonb),
    'field_expense', (select jsonb_build_object('id', x.id, 'amount_cents', x.amount_cents, 'payer_id', x.payer_id,
                        'my_share', (select s.amount_cents from pay_shares s where s.expense_id = x.id and s.user_id = auth.uid()
                                       and s.user_id <> x.payer_id))
                      from pay_expenses x where x.event_id = p_event and x.deleted_at is null limit 1)
  );
end $$;

-- Elenco degli eventi con i numeri essenziali (pagina Eventi e Home)
create or replace function public.events_list(p_from timestamptz default null, p_limit int default 60)
returns table (id uuid, sport text, title text, starts_at timestamptz, duration_min smallint, players_per_team smallint,
               status text, venue_name text, bookings_close_at timestamptz, booked int, my_status text, my_position int,
               teams int, games int, games_played int, plan_published_at timestamptz)
language sql stable security definer set search_path = public as $$
  select e.id, e.sport, e.title, e.starts_at, e.duration_min, e.players_per_team, e.status, e.venue_name, e.bookings_close_at,
    (select count(*) from bookings b where b.event_id = e.id and b.status = 'in')::int,
    (select b.status from bookings b where b.event_id = e.id and b.user_id = auth.uid()),
    booking_position(e.id, auth.uid()),
    (select count(*) from teams t where t.event_id = e.id)::int,
    (select count(*) from games g where g.event_id = e.id)::int,
    (select count(*) from games g where g.event_id = e.id and g.a_points is not null)::int,
    e.plan_published_at
  from events e
  where is_active_member() and (p_from is null or e.starts_at >= p_from)
  order by e.starts_at desc
  limit greatest(1, least(coalesce(p_limit, 60), 200))
$$;

-- ---------------------------------------------------------------------
-- Chat dell'evento: dalla creazione a 24 ore dopo la fine
-- ---------------------------------------------------------------------
create or replace function public.send_chat(p_event uuid, p_body text) returns bigint
language plpgsql security definer set search_path = public as $$
declare e events; v_id bigint;
begin
  if not is_active_member() then raise exception 'Accesso richiesto'; end if;
  perform assert_not_punished();
  e := get_event(p_event);
  if now() > chat_closes_at(e) then raise exception 'La chat di questo evento è chiusa'; end if;
  if char_length(trim(coalesce(p_body, ''))) = 0 then raise exception 'Scrivi qualcosa'; end if;
  perform rate_limit('chat', 12, interval '1 minute', 'Stai scrivendo troppo in fretta: aspetta un momento.');
  insert into chat_messages (event_id, user_id, body) values (p_event, auth.uid(), left(trim(p_body), 1000)) returning id into v_id;
  return v_id;
end $$;

create or replace function public.delete_chat(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from chat_messages
   where id = p_id and ((user_id = auth.uid() and not is_punished()) or has_leader_powers());
  if not found then raise exception 'Messaggio non trovato'; end if;
end $$;

create or replace function public.trg_chat_notify() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform notify(
    array(
      select u from (select unnest(event_participants(new.event_id)) as u union select unnest(staff_ids())) x
      where u <> new.user_id
        and not exists (select 1 from notifications n
                        where n.user_id = x.u and n.kind = 'chat' and n.event_id = new.event_id
                          and n.read_at is null and n.created_at > now() - interval '10 minutes')),
    'chat', 'Chat: ' || display_name(new.user_id), left(new.body, 140), '/evento/' || new.event_id || '/chat', new.event_id);
  return null;
end $$;

create trigger chat_notify after insert on public.chat_messages
for each row execute function public.trg_chat_notify();

-- ---------------------------------------------------------------------
-- Statistiche personali: i dati si raccolgono, nell'app per ora sono nascoste
-- ---------------------------------------------------------------------
create or replace function public.player_stats(p_from timestamptz default null, p_to timestamptz default null)
returns table (user_id uuid, events int, games int, won int, drawn int, lost int, sets_won int, sets_lost int,
               points_won int, points_lost int, jolly_games int)
language sql stable security definer set search_path = public as $$
  with ev as (
    select id, sets_count from events
    where status = 'scheduled' and starts_at <= now() and is_active_member()
      and (p_from is null or starts_at >= p_from) and (p_to is null or starts_at < p_to)
  ),
  plays as (   -- (giocatore, partita, punti miei, punti loro, jolly?)
    select tp.user_id, g.id, case when tp.team_id = g.team_a then g.a_points else g.b_points end as mine,
           case when tp.team_id = g.team_a then g.b_points else g.a_points end as theirs, false as jolly
    from games g join ev on ev.id = g.event_id join team_players tp on tp.event_id = g.event_id and tp.team_id in (g.team_a, g.team_b)
    where g.a_points is not null
    union all
    select j.user_id, g.id, case when j.team_id = g.team_a then g.a_points else g.b_points end,
           case when j.team_id = g.team_a then g.b_points else g.a_points end, true
    from games g join ev on ev.id = g.event_id join game_jollies j on j.game_id = g.id
    where g.a_points is not null
  )
  select p.id,
    (select count(*) from bookings b join ev on ev.id = b.event_id where b.user_id = p.id and b.status = 'in')::int,
    count(pl.id)::int,
    count(*) filter (where sets_won(pl.mine, pl.theirs) > sets_won(pl.theirs, pl.mine))::int,
    count(*) filter (where pl.id is not null and sets_won(pl.mine, pl.theirs) = sets_won(pl.theirs, pl.mine))::int,
    count(*) filter (where sets_won(pl.mine, pl.theirs) < sets_won(pl.theirs, pl.mine))::int,
    coalesce(sum(sets_won(pl.mine, pl.theirs)), 0)::int,
    coalesce(sum(sets_won(pl.theirs, pl.mine)), 0)::int,
    coalesce(sum((select sum(x) from unnest(pl.mine) x)), 0)::int,
    coalesce(sum((select sum(x) from unnest(pl.theirs) x)), 0)::int,
    count(*) filter (where pl.jolly)::int
  from profiles p left join plays pl on pl.user_id = p.id
  where is_active_member()
  group by p.id
$$;
