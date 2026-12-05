-- =====================================================================
-- Conti: spese divise, pagamenti tra persone (PayPal, bonifico, Satispay,
-- contanti), debiti semplificati, cartellino giallo per la quota dei campi.
-- I soldi non passano dall'app: si segna chi ha pagato e chi riceve conferma.
-- =====================================================================

create or replace function public.pay_can_see(p_uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(is_active_member(p_uid), false)
$$;

create or replace function public.pay_require() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not pay_can_see() then raise exception 'Accesso richiesto'; end if;
end $$;

create or replace function public.pay_eur(p_cents integer) returns text
language sql immutable set search_path = public as $$
  select case when p_cents % 100 = 0 then (p_cents / 100)::text
              else replace(to_char(p_cents / 100.0, 'FM999999990.00'), '.', ',') end || ' €'
$$;

create or replace function public.pay_method_label(p text) returns text
language sql immutable as $$
  select case p when 'paypal' then 'PayPal' when 'iban' then 'bonifico' when 'satispay' then 'Satispay' else 'contanti' end
$$;

-- Saldo di ognuno: positivo = deve ricevere
create or replace function public.pay_balances() returns table (user_id uuid, net_cents bigint)
language sql stable security definer set search_path = public as $$
  select u, sum(v)::bigint from (
    select e.payer_id as u, s.amount_cents::bigint as v
    from pay_shares s join pay_expenses e on e.id = s.expense_id where e.deleted_at is null
    union all
    select s.user_id, -s.amount_cents from pay_shares s join pay_expenses e on e.id = s.expense_id where e.deleted_at is null
    union all
    select from_id, amount_cents from pay_settlements where status = 'confirmed'
    union all
    select to_id, -amount_cents from pay_settlements where status = 'confirmed'
  ) x group by u having sum(v) <> 0
$$;

-- Debiti semplificati: il minimo di passaggi
create or replace function public.pay_transfers() returns table (from_id uuid, to_id uuid, amount_cents bigint)
language plpgsql stable security definer set search_path = public as $$
declare cr uuid[]; crv bigint[]; db uuid[]; dbv bigint[]; i int := 1; j int := 1; m bigint;
begin
  select coalesce(array_agg(b.user_id order by b.net_cents desc, b.user_id), '{}'), coalesce(array_agg(b.net_cents order by b.net_cents desc, b.user_id), '{}')
    into cr, crv from pay_balances() b where b.net_cents > 0;
  select coalesce(array_agg(b.user_id order by b.net_cents, b.user_id), '{}'), coalesce(array_agg(-b.net_cents order by b.net_cents, b.user_id), '{}')
    into db, dbv from pay_balances() b where b.net_cents < 0;
  while i <= coalesce(array_length(cr, 1), 0) and j <= coalesce(array_length(db, 1), 0) loop
    m := least(crv[i], dbv[j]);
    from_id := db[j]; to_id := cr[i]; amount_cents := m; return next;
    crv[i] := crv[i] - m; dbv[j] := dbv[j] - m;
    if crv[i] = 0 then i := i + 1; end if;
    if dbv[j] = 0 then j := j + 1; end if;
  end loop;
end $$;

-- Quanto deve ancora per i campi (al massimo quanto deve in tutto). p_pending: conta anche i propri pagamenti in attesa
create or replace function public.pay_field_debt(p_uid uuid, p_pending boolean default false) returns bigint
language sql stable security definer set search_path = public as $$
  with sh as (
    select e.payer_id, s.user_id, s.amount_cents, e.event_id is not null as field
    from pay_shares s join pay_expenses e on e.id = s.expense_id where e.deleted_at is null
  ), st as (
    select from_id, to_id, amount_cents from pay_settlements
    where status = 'confirmed' or (p_pending and status = 'pending' and from_id = p_uid)
  ), t as (
    select
      coalesce((select sum(amount_cents) from sh where user_id = p_uid), 0)
        - coalesce((select sum(amount_cents) from sh where payer_id = p_uid), 0) as owe_all,
      coalesce((select sum(amount_cents) from sh where user_id = p_uid and field), 0)
        - coalesce((select sum(amount_cents) from sh where payer_id = p_uid and field), 0) as owe_field,
      coalesce((select sum(amount_cents) from st where from_id = p_uid), 0)
        - coalesce((select sum(amount_cents) from st where to_id = p_uid), 0) as paid
  )
  select greatest(0, least(owe_field - paid, owe_all - paid))::bigint from t
$$;

-- ---------------------------------------------------------------------
-- Spese
-- ---------------------------------------------------------------------
create or replace function public.pay_add_expense(p_title text, p_amount_cents integer, p_payer uuid, p_users uuid[], p_event uuid default null)
returns bigint
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); n int; c int; eid bigint; who uuid[]; u uuid; e events; other pay_expenses;
begin
  perform assert_not_punished();
  perform pay_require();
  if p_payer is null then raise exception 'Scegli chi ha pagato'; end if;
  if not exists (select 1 from profiles where id = p_payer and active) then raise exception 'Chi ha pagato non è nel gruppo'; end if;
  if coalesce(p_amount_cents, 0) <= 0 then raise exception 'Scrivi un importo maggiore di zero'; end if;
  if p_amount_cents > 10000000 then raise exception 'Importo troppo alto'; end if;
  if char_length(trim(coalesce(p_title, ''))) = 0 then raise exception 'Scrivi a cosa si riferisce la spesa'; end if;
  if p_event is not null then
    select * into e from events where id = p_event for update;   -- due "Dividi i campi" insieme non passano entrambi
    if e.id is null then raise exception 'Evento non trovato'; end if;
    if e.starts_at < now() - interval '3 days' and not has_leader_powers(me) then
      raise exception 'Sono passati più di 3 giorni dall''evento: i campi li può dividere solo un Leader';
    end if;
    select * into other from pay_expenses where event_id = p_event and deleted_at is null limit 1;
    if other.id is not null then
      raise exception 'I campi di questo evento sono già nei Conti (pagati da %)', display_name(other.payer_id);
    end if;
  end if;
  select array_agg(distinct x order by x) into who from unnest(coalesce(p_users, '{}')) x
   where exists (select 1 from profiles p where p.id = x and p.active);
  n := coalesce(array_length(who, 1), 0);
  if n = 0 then raise exception 'Scegli almeno una persona tra cui dividere'; end if;
  if n = 1 and who[1] = p_payer then raise exception 'Una spesa solo per chi l''ha pagata non crea debiti'; end if;
  insert into pay_expenses (title, amount_cents, payer_id, event_id, created_by)
  values (trim(p_title), p_amount_cents, p_payer, p_event, me) returning id into eid;
  -- quota arrotondata per eccesso al centesimo, uguale per tutti; chi ha pagato tiene il resto
  c := (p_amount_cents + n - 1) / n;
  foreach u in array who loop
    insert into pay_shares (expense_id, user_id, amount_cents)
    values (eid, u, case when u = p_payer then greatest(p_amount_cents - (n - 1) * c, 0) else c end);
  end loop;
  perform notify(array(select x from unnest(who) x where x <> p_payer and x <> me),
    'pay_expense', 'Nuova spesa: ' || trim(p_title),
    display_name(p_payer) || ' ha pagato ' || pay_eur(p_amount_cents) || ': la tua quota è ' || pay_eur(c)
      || case when p_event is not null then '. Da saldare entro le 12 del giorno dopo l''evento.' else '.' end, '/conti');
  if p_payer <> me then
    perform notify(array[p_payer], 'pay_expense', 'Spesa a tuo nome: ' || trim(p_title),
      display_name(me) || ' ha segnato che hai pagato ' || pay_eur(p_amount_cents) || ', divisi tra ' || n || '. Se non torna, puoi toglierla.', '/conti');
  end if;
  perform pay_cards_settle(array[p_payer]);
  return eid;
end $$;

create or replace function public.pay_delete_expense(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
declare e pay_expenses; me uuid := auth.uid(); who uuid[];
begin
  perform assert_not_punished();
  perform pay_require();
  select * into e from pay_expenses where id = p_id and deleted_at is null for update;
  if e.id is null then raise exception 'Spesa non trovata'; end if;
  if me not in (coalesce(e.created_by, e.payer_id), e.payer_id) and not has_leader_powers() then
    raise exception 'Può toglierla solo chi l''ha inserita o un Leader';
  end if;
  update pay_expenses set deleted_at = now() where id = p_id;
  select array_agg(distinct x) into who from (select e.payer_id as x union select user_id from pay_shares where expense_id = p_id) y;
  perform notify(array(select x from unnest(who) x where x <> me), 'pay_expense_deleted', 'Spesa tolta: ' || e.title,
    display_name(me) || ' ha tolto «' || e.title || '» (' || pay_eur(e.amount_cents) || '): i conti sono ricalcolati.', '/conti');
  perform pay_cards_settle(who);
end $$;

-- ---------------------------------------------------------------------
-- Pagamenti tra persone
-- ---------------------------------------------------------------------
create or replace function public.pay_mark_paid(p_to uuid, p_amount_cents integer, p_method text, p_from uuid default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); src uuid := coalesce(p_from, auth.uid()); boss boolean := has_leader_powers(auth.uid()); sid bigint;
begin
  -- niente assert_not_punished: anche chi è in punizione salda i conti
  perform pay_require();
  if src is distinct from me and p_to is distinct from me and not boss then raise exception 'Puoi segnare solo i tuoi pagamenti'; end if;
  if src = p_to then raise exception 'Chi paga e chi riceve devono essere diversi'; end if;
  if coalesce(p_amount_cents, 0) <= 0 then raise exception 'Scrivi un importo maggiore di zero'; end if;
  if p_method not in ('paypal', 'iban', 'satispay', 'cash') then raise exception 'Metodo di pagamento non valido'; end if;
  if not exists (select 1 from profiles where id = p_to and active) then raise exception 'Chi riceve non è nel gruppo'; end if;
  perform pg_advisory_xact_lock(hashtextextended('pay_mark:' || src::text || ':' || p_to::text, 0));
  if src = me and p_to <> me and exists (select 1 from pay_settlements where from_id = me and to_id = p_to and status = 'pending') then
    raise exception 'Hai già segnato un pagamento a questa persona: aspetta che lo confermi';
  end if;
  -- un Leader che segna per altri, o chi riceve che lo segna da sé: vale subito
  if (src <> me and boss) or p_to = me then
    insert into pay_settlements (from_id, to_id, amount_cents, method, status, created_by, decided_by, decided_at)
    values (src, p_to, p_amount_cents, p_method, 'confirmed', me, me, now()) returning id into sid;
    perform notify(array(select x from unnest(array[src, p_to]) x where x <> me), 'pay_confirmed', 'Pagamento registrato',
      display_name(me) || ' ha segnato che ' || display_name(src) || ' ha dato ' || pay_eur(p_amount_cents) || ' a ' || display_name(p_to) || '.', '/conti');
    perform pay_cards_settle(array[src]);
  else
    insert into pay_settlements (from_id, to_id, amount_cents, method, created_by)
    values (src, p_to, p_amount_cents, p_method, me) returning id into sid;
    perform notify(array[p_to], 'pay_check', 'Ti hanno pagato?',
      display_name(src) || ' dice di averti dato ' || pay_eur(p_amount_cents) || ' con ' || pay_method_label(p_method)
        || ': conferma se li hai ricevuti.', '/conti');
  end if;
  return sid;
end $$;

create or replace function public.pay_decide(p_id bigint, p_ok boolean) returns void
language plpgsql security definer set search_path = public as $$
declare s pay_settlements; me uuid := auth.uid();
begin
  perform pay_require();
  select * into s from pay_settlements where id = p_id and status = 'pending' for update;
  if s.id is null then raise exception 'Pagamento non trovato o già deciso'; end if;
  if me is distinct from s.to_id and not has_leader_powers(me) then raise exception 'Può confermarlo solo chi riceve i soldi'; end if;
  update pay_settlements set status = case when p_ok then 'confirmed' else 'rejected' end, decided_by = me, decided_at = now() where id = p_id;
  perform notify(array(select x from unnest(array[s.from_id]) x where x <> me),
    case when p_ok then 'pay_confirmed' else 'pay_rejected' end,
    case when p_ok then 'Pagamento confermato' else 'Pagamento non ricevuto' end,
    case when p_ok then display_name(s.to_id) || ' ha confermato di aver ricevuto ' || pay_eur(s.amount_cents) || '.'
         else display_name(s.to_id) || ' dice di non aver ricevuto ' || pay_eur(s.amount_cents) || ': il debito resta aperto.' end,
    '/conti');
  if p_ok then perform pay_cards_settle(array[s.from_id]); end if;
end $$;

-- Promemoria a chi deve: una volta al giorno, dalle 13
create or replace function public.pay_remind(p_from uuid) returns text
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); owed bigint; loc timestamp := now() at time zone tz();
begin
  perform assert_not_punished();
  perform pay_require();
  select amount_cents into owed from pay_transfers() t where t.from_id = p_from and t.to_id = me;
  if owed is null then raise exception 'Questa persona non ti deve niente'; end if;
  if extract(hour from loc) < 13 then return 'early'; end if;
  perform pg_advisory_xact_lock(hashtextextended('pay_remind:' || me::text || ':' || p_from::text, 0));
  if exists (select 1 from rate_events where user_id = me and kind = 'pay_remind:' || p_from::text
             and (at at time zone tz())::date = loc::date) then
    return 'already';
  end if;
  insert into rate_events (user_id, kind) values (me, 'pay_remind:' || p_from::text);
  perform notify(array[p_from], 'pay_remind', 'Promemoria: hai un debito',
    display_name(me) || ' ti ricorda che gli devi ' || pay_eur(owed::int) || '. Salda in Conti.', '/conti');
  return 'sent';
end $$;

-- ---------------------------------------------------------------------
-- Dati di pagamento
-- ---------------------------------------------------------------------
create or replace function public.pay_iban_ok(p_iban text) returns boolean
language plpgsql immutable set search_path = public as $$
declare s text; d text := ''; c text; r int := 0; i int;
begin
  if p_iban !~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$' then return false; end if;
  s := substr(p_iban, 5) || substr(p_iban, 1, 4);
  for i in 1 .. length(s) loop
    c := substr(s, i, 1);
    d := d || case when c ~ '[0-9]' then c else (ascii(c) - 55)::text end;
  end loop;
  for i in 1 .. length(d) loop r := (r * 10 + substr(d, i, 1)::int) % 97; end loop;
  return r = 1;
end $$;

create or replace function public.pay_iban_mask(p_iban text) returns text
language sql immutable set search_path = public as $$
  select case when p_iban is null then null else left(p_iban, 4) || repeat('*', greatest(length(p_iban) - 4, 0)) end
$$;

-- Numero Satispay: cifre, con prefisso internazionale (un cellulare italiano senza prefisso prende +39)
create or replace function public.pay_phone_normalize(p text) returns text
language plpgsql immutable as $$
declare v text := regexp_replace(coalesce(p, ''), '[\s\-\.\(\)/]', '', 'g');
begin
  if v = '' then return null; end if;
  if v ~ '^00' then v := '+' || substr(v, 3); end if;
  if v ~ '^3[0-9]{8,9}$' then v := '+39' || v; end if;
  if v !~ '^\+[0-9]{8,15}$' then raise exception 'Il numero Satispay non è valido: scrivilo con il prefisso, es. +39 333 1234567'; end if;
  return v;
end $$;

create or replace function public.pay_save_methods(p_paypal text, p_iban text, p_holder text, p_satispay text default null) returns void
language plpgsql security definer set search_path = public as $$
declare pp text; ib text;
begin
  perform pay_require();
  pp := nullif(regexp_replace(regexp_replace(trim(coalesce(p_paypal, '')), '^(https?://)?(www\.)?paypal\.me/', '', 'i'), '/.*$', ''), '');
  if pp is not null and pp !~ '^[A-Za-z0-9]{1,20}$' then raise exception 'Il nome PayPal.me può avere solo lettere e numeri (al massimo 20)'; end if;
  ib := nullif(upper(regexp_replace(coalesce(p_iban, ''), '\s', '', 'g')), '');
  if ib is not null and not pay_iban_ok(ib) then raise exception 'L''IBAN non è valido: controlla di averlo scritto tutto'; end if;
  insert into pay_methods (user_id, paypal, iban, holder, satispay, updated_at)
  values (auth.uid(), pp, ib, nullif(trim(coalesce(p_holder, '')), ''), pay_phone_normalize(p_satispay), now())
  on conflict (user_id) do update set paypal = excluded.paypal, iban = excluded.iban, holder = excluded.holder,
                                      satispay = excluded.satispay, updated_at = now();
end $$;

-- L'IBAN intero solo a chi deve pagare quella persona
create or replace function public.pay_reveal_iban(p_to uuid) returns text
language plpgsql stable security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  perform pay_require();
  if p_to = me then return (select iban from pay_methods where user_id = me); end if;
  if not exists (select 1 from pay_transfers() t where t.from_id = me and t.to_id = p_to) then
    raise exception 'Puoi copiare l''IBAN solo di chi devi pagare';
  end if;
  return (select iban from pay_methods where user_id = p_to);
end $$;

-- Chiede a chi deve ricevere di aggiungere i dati di pagamento (al massimo ogni 12 ore)
create or replace function public.pay_ask_methods(p_to uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  perform pay_require();
  if p_to is null or p_to = me or not pay_can_see(p_to) then return false; end if;
  if exists (select 1 from pay_methods where user_id = p_to and (paypal is not null or iban is not null or satispay is not null)) then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended('pay_ask:' || me::text || ':' || p_to::text, 0));
  if exists (select 1 from rate_events where user_id = me and kind = 'pay_ask:' || p_to::text and at > now() - interval '12 hours') then
    return false;
  end if;
  insert into rate_events (user_id, kind) values (me, 'pay_ask:' || p_to::text);
  perform notify(array[p_to], 'pay_ask_methods', 'Aggiungi i dati di pagamento',
    display_name(me) || ' vuole pagarti: aggiungi Satispay, PayPal o IBAN in Conti.', '/conti?dati=1');
  return true;
end $$;

create or replace function public.pay_clear_history() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform pay_require();
  insert into pay_methods (user_id, history_cleared_at) values (auth.uid(), now())
  on conflict (user_id) do update set history_cleared_at = now();
end $$;

create or replace function public.pay_clear_expenses() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform pay_require();
  insert into pay_methods (user_id, expenses_cleared_at) values (auth.uid(), now())
  on conflict (user_id) do update set expenses_cleared_at = now();
end $$;

-- ---------------------------------------------------------------------
-- Pagina Conti in una chiamata. I debiti di tutti solo ai Leader.
-- ---------------------------------------------------------------------
create or replace function public.pay_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me uuid := auth.uid(); boss boolean := has_leader_powers(auth.uid()); tr jsonb; people uuid[];
  cleared timestamptz := coalesce((select history_cleared_at from pay_methods where user_id = auth.uid()), '-infinity');
  exp_cleared timestamptz := coalesce((select expenses_cleared_at from pay_methods where user_id = auth.uid()), '-infinity');
begin
  perform pay_require();
  select coalesce(jsonb_agg(jsonb_build_object('from_id', t.from_id, 'to_id', t.to_id, 'amount_cents', t.amount_cents)), '[]'::jsonb)
    into tr from pay_transfers() t where boss or me in (t.from_id, t.to_id);
  -- dati di pagamento: i propri e quelli di chi si deve pagare (ai Leader quelli di chi riceve)
  select array_agg(distinct u) into people from (
    select me as u union select t.to_id from pay_transfers() t where boss or t.from_id = me) x;
  return jsonb_build_object(
    'me', me,
    'boss', boss,
    'balance_cents', coalesce((select net_cents from pay_balances() where user_id = me), 0),
    'field_debt_cents', pay_field_debt(me, false),
    'transfers', tr,
    'pending', coalesce((select jsonb_agg(to_jsonb(s) order by s.created_at desc) from pay_settlements s
                         where s.status = 'pending' and (boss or me in (s.from_id, s.to_id))), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(to_jsonb(s) order by s.decided_at desc) from (
                           select * from pay_settlements s where s.status <> 'pending' and (boss or me in (s.from_id, s.to_id))
                             and s.decided_at > cleared order by s.decided_at desc limit 30) s), '[]'::jsonb),
    'expenses', coalesce((select jsonb_agg(x order by (x->>'created_at') desc) from (
                           select jsonb_build_object('id', e.id, 'title', e.title, 'amount_cents', e.amount_cents, 'payer_id', e.payer_id,
                                    'event_id', e.event_id, 'created_by', e.created_by, 'created_at', e.created_at,
                                    'shares', (select jsonb_agg(jsonb_build_object('user_id', s.user_id, 'amount_cents', s.amount_cents) order by s.user_id)
                                               from pay_shares s where s.expense_id = e.id)) x
                           from pay_expenses e
                           where e.deleted_at is null and e.created_at > exp_cleared
                             and (boss or e.payer_id = me or exists (select 1 from pay_shares s where s.expense_id = e.id and s.user_id = me))
                           order by e.created_at desc limit 60) y), '[]'::jsonb),
    'methods', coalesce((select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'paypal', m.paypal,
                           'iban', case when m.user_id = me then m.iban else pay_iban_mask(m.iban) end, 'holder', m.holder, 'satispay', m.satispay))
                         from pay_methods m where m.user_id = any (people)), '[]'::jsonb),
    'cards', coalesce((select jsonb_agg(jsonb_build_object('user_id', c.user_id, 'created_at', c.created_at, 'event_id', c.event_id))
                       from pay_cards c where c.cleared_at is null and (boss or c.user_id = me)), '[]'::jsonb),
    'history_cleared_at', nullif(cleared, '-infinity'),
    'expenses_cleared_at', nullif(exp_cleared, '-infinity')
  );
end $$;

-- ---------------------------------------------------------------------
-- Cartellino giallo: alle 12 del giorno dopo l'evento a chi deve ancora la quota dei campi.
-- Impedisce di iscriversi; promemoria ogni 24 ore; si toglie da solo quando il debito è saldato.
-- ---------------------------------------------------------------------
create or replace function public.event_pay_deadline(e public.events) returns timestamptz
language sql stable as $$
  select ((((e.starts_at at time zone public.tz())::date + 1) + time '12:00')::timestamp) at time zone public.tz()
$$;

create or replace function public.event_midnight(e public.events) returns timestamptz
language sql stable as $$
  select (((e.starts_at at time zone public.tz())::date + 1)::timestamp) at time zone public.tz()
$$;

create or replace function public.pay_card_give(p_uid uuid, p_event uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if has_yellow_card(p_uid) then return; end if;
  insert into pay_cards (user_id, event_id) values (p_uid, p_event);
  perform notify(array[p_uid], 'pay_yellow', 'Cartellino giallo',
    'La quota dei campi non è stata pagata entro le 12: finché non saldi in Conti non puoi iscriverti agli eventi.', '/conti');
end $$;

create or replace function public.pay_cards_settle(p_users uuid[]) returns void
language plpgsql security definer set search_path = public as $$
declare u uuid;
begin
  for u in select distinct user_id from pay_cards where cleared_at is null and (p_users is null or user_id = any (p_users)) loop
    continue when pay_field_debt(u, false) > 0;
    update pay_cards set cleared_at = now() where user_id = u and cleared_at is null;
    perform notify(array[u], 'pay_card_cleared', 'Conti in regola',
      'Hai saldato e i pagamenti sono confermati: il cartellino giallo è tolto, puoi di nuovo iscriverti.', '/conti');
  end loop;
end $$;

create or replace function public.pay_cards_tick() returns void
language plpgsql security definer set search_path = public as $$
declare r record; u uuid; w uuid; carded uuid[] := '{}'; still uuid[];
begin
  -- 1) chi ha saldato perde il cartellino (di solito succede già alla conferma)
  perform pay_cards_settle(null);

  -- 2) eventi con la spesa dei campi arrivati alla scadenza e non ancora controllati
  for r in
    select ev.id as event_id, event_midnight(ev) as midnight,
           (select min(x.created_at) from pay_expenses x where x.event_id = ev.id and x.deleted_at is null) as created
    from events ev
    where exists (select 1 from pay_expenses x where x.event_id = ev.id and x.deleted_at is null)
      and not exists (select 1 from pay_card_checks k where k.event_id = ev.id)
      and now() >= event_pay_deadline(ev)
  loop
    insert into pay_card_checks (event_id) values (r.event_id) on conflict do nothing;
    continue when r.created > r.midnight;   -- campi inseriti dopo la mezzanotte dell'evento: niente cartellini
    still := '{}';
    for u in
      select distinct s.user_id from pay_shares s join pay_expenses x on x.id = s.expense_id join profiles p on p.id = s.user_id
      where x.event_id = r.event_id and x.deleted_at is null and s.user_id <> x.payer_id and not p.guest and p.active
    loop
      continue when u = any (carded);
      if pay_field_debt(u, true) > 0 then
        perform pay_card_give(u, r.event_id);
        carded := carded || u;
      elsif pay_field_debt(u, false) > 0 then
        still := still || u;   -- in regola solo grazie a un pagamento in attesa: si aspetta chi riceve
      end if;
    end loop;
    if cardinality(still) > 0 then update pay_card_checks set waiting = still where event_id = r.event_id; end if;
  end loop;

  -- 3) pagamenti che erano in attesa alla scadenza: se poi il debito resta, arriva il cartellino
  for r in select event_id, checked_at, waiting from pay_card_checks where cardinality(waiting) > 0 loop
    still := '{}';
    foreach w in array r.waiting loop
      if exists (select 1 from pay_settlements where from_id = w and status = 'pending' and created_at <= r.checked_at) then
        still := still || w;
      elsif not (w = any (carded)) and pay_field_debt(w, false) > 0 then
        perform pay_card_give(w, r.event_id);
        carded := carded || w;
      end if;
    end loop;
    update pay_card_checks set waiting = still where event_id = r.event_id;
  end loop;

  -- 4) promemoria ogni 24 ore a chi ha il giallo
  for r in select id, user_id from pay_cards where cleared_at is null and reminded_at <= now() - interval '24 hours' loop
    update pay_cards set reminded_at = now() where id = r.id;
    perform notify(array[r.user_id], 'pay_card_reminder', 'Promemoria: quota dei campi',
      'Hai ancora ' || pay_eur(pay_field_debt(r.user_id, false)::int) || ' da saldare: con il cartellino giallo non puoi iscriverti agli eventi.', '/conti');
  end loop;
end $$;

create or replace function public.pay_card_seen(p_id bigint) returns void
language sql security definer set search_path = public as $$
  update pay_cards set seen_at = coalesce(seen_at, now()) where id = p_id and user_id = auth.uid();
$$;

-- Chi ha il giallo adesso (per il segno accanto al nome, senza importi)
create or replace function public.pay_cards_active() returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct user_id), '{}') from pay_cards where cleared_at is null and is_active_member(auth.uid())
$$;
