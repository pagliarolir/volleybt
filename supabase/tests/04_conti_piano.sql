-- Conti (migrazione 8, lo stesso calcolo di calcetto): debiti semplificati solo lungo debiti veri, con i pezzi;
-- giri chiusi, catene, cartellini con debiti girati, niente pagamenti doppi, chi vede cosa,
-- tutti i casi tra 4 persone, il giorno del passaggio dal vecchio calcolo, tempi e simulazione casuale.
\pset tuples_only on
select mk_users(1, 10);
create table ids as select n, id from t_ids; grant select on ids to authenticated;
\ir pay_plan_check.sql

create function pids(p text[]) returns uuid[] language sql stable as $$ select array_agg(id order by n) from ids where n = any (p) $$;
grant execute on function pids(text[]) to authenticated;
-- quanto deve dare a a b nel piano (0 se niente)
create function owes(a text, b text) returns bigint language sql security definer as $$
  select coalesce((select amount_cents from pay_plan() where from_id = pid(a) and to_id = pid(b)), 0) $$;
create function n_plan() returns bigint language sql security definer as $$ select count(*) from pay_plan() $$;
grant execute on function owes(text, text), n_plan() to authenticated;
create function clean() returns void language sql as $$
  delete from pay_cards where true; delete from pay_card_checks where true;
  delete from pay_settlements where true; delete from pay_shares where true; delete from pay_expenses where true $$;
-- una spesa scritta direttamente (per le simulazioni): quota arrotondata per eccesso, chi ha pagato tiene il resto
create function spesa(p_payer uuid, p_amount int, p_who uuid[]) returns void language plpgsql as $$
declare e bigint; n int := cardinality(p_who); c int;
begin
  if n = 0 or (n = 1 and p_who[1] = p_payer) then return; end if;
  c := (p_amount + n - 1) / n;
  insert into pay_expenses (title, amount_cents, payer_id) values ('S', p_amount, p_payer) returning id into e;
  insert into pay_shares (expense_id, user_id, amount_cents)
  select e, u, case when u = p_payer then greatest(p_amount - (n - 1) * c, 0) else c end from unnest(p_who) u;
end $$;

set role authenticated;

-- 1) l'esempio di calcetto: P4 deve 3 € a P2 e 3 € a P3, P2 deve 3 € a P3 → P4 dà 6 € a P3, 3 diretti e 3 via P2
select as_user('P2'); select pay_add_expense('Pizza', 600, pid('P2'), pids(array['P2', 'P4']));
select as_user('P3'); select pay_add_expense('Campi', 900, pid('P3'), pids(array['P2', 'P3', 'P4']));
select ok(n_plan() = 1 and owes('P4', 'P3') = 600, 'un solo pagamento: P4 dà 6 € a P3');
reset role;
select ok((select parts from pay_plan()) @> jsonb_build_array(jsonb_build_object('amount_cents', 300, 'via', '[]'::jsonb),
            jsonb_build_object('amount_cents', 300, 'via', jsonb_build_array(pid('P2')))), 'i pezzi: 3 € diretti e 3 € via P2');
select ok(plan_check() = 'ok', 'piano controllato');

-- 2) due campi da 30 € tra gli stessi 10, pagati da P2 e da P3: ognuno 3 € a chi ha pagato; tra P2 e P3 si annulla
select clean();
set role authenticated;
select as_user('P2'); select pay_add_expense('Campi 1', 3000, pid('P2'), pids(array['P1','P2','P3','P4','P5','P6','P7','P8','P9','P10']));
select as_user('P3'); select pay_add_expense('Campi 2', 3000, pid('P3'), pids(array['P1','P2','P3','P4','P5','P6','P7','P8','P9','P10']));
reset role;
select ok(n_plan() = 16 and (select bool_and(amount_cents = 300) from pay_plan()), '16 pagamenti da 3 €');
select ok(owes('P2', 'P3') = 0 and owes('P3', 'P2') = 0, 'niente tra P2 e P3');
-- col vecchio calcolo si sarebbero accoppiati i saldi: qualcuno pagava 6 € a uno solo dei due, anche senza debiti con lui

-- 3) debiti senza legami non si incrociano
select clean();
set role authenticated;
select as_user('P5'); select pay_add_expense('Birre', 400, pid('P5'), pids(array['P5', 'P6']));
select as_user('P7'); select pay_add_expense('Panini', 400, pid('P7'), pids(array['P7', 'P8']));
reset role;
select ok(n_plan() = 2 and owes('P6', 'P5') = 200 and owes('P8', 'P7') = 200, 'P6 paga P5, P8 paga P7');

-- 4) giro chiuso: P4 deve a P5, P5 a P6, P6 a P4 → nessuno paga
select clean();
select spesa(pid('P5'), 1000, pids(array['P4', 'P5'])), spesa(pid('P6'), 1000, pids(array['P5', 'P6'])), spesa(pid('P4'), 1000, pids(array['P4', 'P6']));
select ok(n_plan() = 0, 'giro chiuso: nessun pagamento');

-- 5) catena di quattro: al massimo uno in mezzo → due pagamenti
select clean();
select spesa(pid('P6'), 800, pids(array['P5', 'P6'])), spesa(pid('P7'), 800, pids(array['P6', 'P7'])), spesa(pid('P8'), 800, pids(array['P7', 'P8']));
select ok(n_plan() = 2, 'catena: due pagamenti');
select ok(plan_check() = 'ok', 'catena controllata');

-- 6) cartellino con un debito girato: campi di P3 (evento di 3 giorni fa), pizza di P2.
--    P2 deve i campi ma P4 paga P3 al posto suo → niente giallo a P2; giallo a P4, tolto quando paga
select clean();
set role authenticated;
select as_user('P1');
create temp table ev (id uuid); grant all on ev to authenticated;
insert into ev select create_event(jsonb_build_object('starts_at', now() + interval '3 days'));
select as_user('P3'); select pay_add_expense('Campi', 900, pid('P3'), pids(array['P2', 'P3', 'P4']), (select id from ev));
select as_user('P2'); select pay_add_expense('Pizza', 600, pid('P2'), pids(array['P2', 'P4']));
reset role;
update events set starts_at = now() - interval '3 days' where id = (select id from ev);
update pay_expenses set created_at = now() - interval '3 days' where event_id = (select id from ev);
select pay_cards_tick();
select ok(not has_yellow_card(pid('P2')), 'P2 non ha il giallo: i suoi campi li paga P4');
select ok(has_yellow_card(pid('P4')), 'P4 ha il giallo');
set role authenticated;
select as_user('P3'); select pay_mark_paid(pid('P3'), 600, 'satispay', pid('P4'));
reset role;
select ok(not has_yellow_card(pid('P4')) and n_plan() = 0, 'P4 paga P3: giallo tolto, nessun debito');

-- 7) chi vede cosa, promemoria e IBAN seguono il piano (di nuovo l'esempio 1)
select clean();
select spesa(pid('P2'), 600, pids(array['P2', 'P4'])), spesa(pid('P3'), 900, pids(array['P2', 'P3', 'P4']));
set role authenticated;
select as_user('P3'); select pay_save_methods(null, 'IT60X0542811101000000123456', 'P3', null);
select as_user('P2'); select pay_save_methods(null, 'IT60X0542811101000000123456', 'P2', null);
select as_user('P2');
select ok(jsonb_array_length(pay_overview() -> 'transfers') = 1, 'chi sta in mezzo vede il pagamento fatto al posto suo');
select expect_error($$select pay_remind(pid('P4'))$$, 'non ti deve niente');
select as_user('P5');
select ok(jsonb_array_length(pay_overview() -> 'transfers') = 0, 'chi non c''entra non vede niente');
select as_user('P1');
select ok(jsonb_array_length(pay_overview() -> 'transfers') = 1, 'il Leader vede tutto');
select as_user('P4');
select ok(pay_reveal_iban(pid('P3')) like 'IT60%', 'P4 copia l''IBAN di chi deve pagare');
select expect_error($$select pay_reveal_iban(pid('P2'))$$, 'solo di chi devi pagare');
select ok((pay_overview() -> 'methods') @> jsonb_build_array(jsonb_build_object('user_id', pid('P3'))), 'P4 vede i dati di P3');

-- 8) niente pagamenti doppi
--    P4 «Ho pagato» 6 €, poi P3 «Ricevuti» 6 € da P4 → un solo pagamento, confermato; poi «Confermo» non dà errore
select as_user('P4'); select pay_mark_paid(pid('P3'), 600, 'satispay');
select as_user('P3'); select pay_mark_paid(pid('P3'), 600, 'satispay', pid('P4'));
reset role;
select ok((select count(*) from pay_settlements) = 1 and (select status from pay_settlements) = 'confirmed', 'un solo pagamento, confermato');
create temp table s1 as select id from pay_settlements; grant select on s1 to authenticated;
set role authenticated;
select as_user('P3'); select pay_decide((select id from s1), true);
select ok(true, 'riconfermare non dà errore');
select expect_error($$select pay_decide((select id from s1), false)$$, 'già deciso');
--    P5 «Ho pagato» 1 €, P6 «Ricevuti» 3 € → 1 € confermato + 2 € in più
reset role; select clean(); select spesa(pid('P6'), 1000, pids(array['P5', 'P6'])); set role authenticated;
select as_user('P5'); select pay_mark_paid(pid('P6'), 100, 'cash');
select as_user('P6'); select pay_mark_paid(pid('P6'), 300, 'cash', pid('P5'));
reset role;
select ok((select array_agg(amount_cents order by amount_cents) from pay_settlements where status = 'confirmed') = array[100, 200], 'confermato 1 € più 2 €');
--    il Leader che segna per altri un importo più basso: vale quello in attesa
select clean(); select spesa(pid('P6'), 1000, pids(array['P5', 'P6'])); set role authenticated;
select as_user('P5'); select pay_mark_paid(pid('P6'), 500, 'cash');
select as_user('P1'); select pay_mark_paid(pid('P6'), 200, 'cash', pid('P5'));
reset role;
select ok((select array_agg(amount_cents) from pay_settlements where status = 'confirmed') = array[500], 'vale quello in attesa, 5 €');
select ok(n_plan() = 0, 'P5 in pari');
set role authenticated;
select as_user('P5');
select expect_error($$select pay_mark_paid(pid('P6'), 100, 'bitcoin')$$, 'non valido');
reset role;

-- 9) l'ordine delle spese non conta
select clean();
create temp table sp (k int, payer uuid, amount int, who uuid[]);
insert into sp select g, (select id from ids order by md5(g::text || n) limit 1), 100 + (g * 37) % 900,
  (select array_agg(id) from ids where md5(g::text || n || 'x') < '8') from generate_series(1, 25) g;
select count(spesa(payer, amount, who)) from sp;
create temp table p1 as select from_id, to_id, amount_cents from pay_plan();
select clean();
select count(spesa(payer, amount, who)) from (select * from sp order by k desc) x;
select ok((select count(*) from (select * from p1 except select from_id, to_id, amount_cents from pay_plan()) d) = 0
          and (select count(*) from p1) = n_plan(), 'stesse spese al contrario: stesso piano');

-- 10) tutti i casi tra 4 persone: per ogni coppia «A deve a B», «B deve ad A» o niente (729 casi), importi diversi
do $$
declare ppl uuid[] := pids(array['P1', 'P2', 'P3', 'P4']); k int; x int; d int; i int; j int; pair int;
begin
  for k in 0 .. 728 loop
    delete from pay_shares where true; delete from pay_expenses where true; delete from pay_settlements where true;
    x := k; pair := 0;
    for i in 1 .. 3 loop for j in i + 1 .. 4 loop
      pair := pair + 1; d := x % 3; x := x / 3;
      if d = 1 then perform spesa(ppl[j], 2 * (100 * pair + 7), array[ppl[i], ppl[j]]);
      elsif d = 2 then perform spesa(ppl[i], 2 * (100 * pair + 7), array[ppl[i], ppl[j]]); end if;
    end loop; end loop;
    perform plan_check();
    -- pagando il piano non resta niente
    insert into pay_settlements (from_id, to_id, amount_cents, method, status) select from_id, to_id, amount_cents, 'cash', 'confirmed' from pay_plan();
    if exists (select 1 from pay_plan()) or exists (select 1 from pay_balances()) then raise exception 'caso %: pagato il piano resta qualcosa', k; end if;
  end loop;
end $$;
select ok(true, 'tutti i 729 casi tra 4 persone');

-- 11) il giorno del passaggio: 20 settimane pagate col vecchio calcolo (saldi accoppiati, anche a chi non c'entrava),
--     poi il nuovo piano: torna con i saldi, ogni pezzo si spiega, e pagandolo si chiude tutto
select clean();
do $$
declare ppl uuid[] := (select array_agg(id order by n) from ids); w int; r record; cr uuid[]; crv bigint[]; db uuid[]; dbv bigint[]; i int; j int; m bigint;
begin
  perform setseed(0.11);
  for w in 1 .. 20 loop
    perform spesa(ppl[1 + floor(random() * 10)::int], 3000, array(select p from unnest(ppl) p order by random() limit 6 + floor(random() * 4)::int));
    -- il vecchio calcolo
    select array_agg(user_id order by net_cents desc, user_id), array_agg(net_cents order by net_cents desc, user_id) into cr, crv from pay_balances() where net_cents > 0;
    select array_agg(user_id order by net_cents, user_id), array_agg(-net_cents order by net_cents, user_id) into db, dbv from pay_balances() where net_cents < 0;
    i := 1; j := 1;
    while i <= coalesce(array_length(cr, 1), 0) and j <= coalesce(array_length(db, 1), 0) loop
      m := least(crv[i], dbv[j]);
      if random() < 0.7 then
        insert into pay_settlements (from_id, to_id, amount_cents, method, status) values (db[j], cr[i], m, 'cash', 'confirmed');
      end if;
      crv[i] := crv[i] - m; dbv[j] := dbv[j] - m;
      if crv[i] = 0 then i := i + 1; end if;
      if dbv[j] = 0 then j := j + 1; end if;
    end loop;
  end loop;
  perform plan_check();
  insert into pay_settlements (from_id, to_id, amount_cents, method, status) select from_id, to_id, amount_cents, 'cash', 'confirmed' from pay_plan();
  if exists (select 1 from pay_plan()) or exists (select 1 from pay_balances()) then raise exception 'dopo il passaggio resta qualcosa'; end if;
end $$;
select ok(true, 'passaggio dal vecchio calcolo');

-- 12) tempi: 30 persone, 150 spese, 80 pagamenti a caso → piano e pagina sotto i 2 secondi
select clean();
select mk_users(11, 30);
insert into ids select n, id from t_ids where n not in (select n from ids);
do $$ declare ppl uuid[] := (select array_agg(id) from ids); g int; a uuid; b uuid; t0 timestamptz; ms numeric;
begin
  perform setseed(0.37);
  for g in 1 .. 150 loop
    perform spesa(ppl[1 + floor(random() * cardinality(ppl))::int], 300 + floor(random() * 3000)::int,
                  array(select p from unnest(ppl) p order by random() limit 2 + floor(random() * 9)::int));
  end loop;
  for g in 1 .. 80 loop
    a := ppl[1 + floor(random() * cardinality(ppl))::int]; b := ppl[1 + floor(random() * cardinality(ppl))::int];
    continue when a = b;
    insert into pay_settlements (from_id, to_id, amount_cents, method, status) values (a, b, 100 + floor(random() * 3000)::int, 'cash', 'confirmed');
  end loop;
  t0 := clock_timestamp(); perform count(*) from pay_plan(); ms := extract(epoch from clock_timestamp() - t0) * 1000;
  raise notice 'piano: % ms', round(ms);
  if ms > 2000 then raise exception 'piano troppo lento: % ms', round(ms); end if;
  perform set_config('request.jwt.claim.sub', pid('P1')::text, false);
  t0 := clock_timestamp(); perform pay_overview(); ms := extract(epoch from clock_timestamp() - t0) * 1000;
  raise notice 'pagina: % ms', round(ms);
  if ms > 2000 then raise exception 'pagina troppo lenta: % ms', round(ms); end if;
  perform plan_check();
end $$;
select ok(true, 'tempi sotto i 2 secondi con 30 persone');

-- 13) simulazione: 500 giri casuali di spese, pagamenti (confermati, in attesa, rifiutati, anche in eccesso) e spese tolte
select clean();
do $$
declare g int; ppl uuid[] := (select array_agg(id order by n) from ids where n in ('P1','P2','P3','P4','P5','P6','P7','P8','P9','P10'));
  a uuid; b uuid; st text;
begin
  perform setseed(0.42);
  for g in 1 .. 500 loop
    if g % 50 = 1 then delete from pay_settlements where true; delete from pay_shares where true; delete from pay_expenses where true; end if;
    if random() < 0.55 then
      a := ppl[1 + floor(random() * 10)::int];
      perform spesa(a, 1 + floor(random() * 5000)::int,
                    array(select p from unnest(ppl) p where random() < 0.4 or (p = a and random() < 0.8)));
    elsif random() < 0.85 then
      a := ppl[1 + floor(random() * 10)::int]; b := ppl[1 + floor(random() * 10)::int];
      continue when a = b;
      st := (array['confirmed', 'confirmed', 'pending', 'rejected'])[1 + floor(random() * 4)::int];
      insert into pay_settlements (from_id, to_id, amount_cents, method, status)
      values (a, b, coalesce((select amount_cents from pay_plan() where from_id = a and to_id = b and random() < 0.7), 1 + floor(random() * 2000)::int), 'cash', st);
    else
      update pay_expenses set deleted_at = now() where id = (select id from pay_expenses where deleted_at is null order by random() limit 1);
    end if;
    perform plan_check();
  end loop;
  insert into pay_settlements (from_id, to_id, amount_cents, method, status) select from_id, to_id, amount_cents, 'cash', 'confirmed' from pay_plan();
  if exists (select 1 from pay_plan()) or exists (select 1 from pay_balances()) then raise exception 'pagato il piano resta qualcosa'; end if;
end $$;
select ok(true, 'simulazione di 500 giri');
