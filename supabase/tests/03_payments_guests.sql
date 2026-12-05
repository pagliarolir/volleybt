-- Conti (Satispay, giallo alle 12 del giorno dopo, promemoria ogni 24 ore), ospiti, inviti e fusione dei profili
\pset tuples_only on
select mk_users(1, 6);
create temp table ev (id uuid); grant all on ev to authenticated;
create function eid() returns uuid language sql as $$ select id from ev $$;
grant execute on function eid() to authenticated;
create function t_sid(p uuid) returns bigint language sql security definer as $$ select id from pay_settlements where from_id = p order by id desc limit 1 $$;
grant execute on function t_sid(uuid) to authenticated;

set role authenticated;
select as_user('P1');
insert into ev select create_event(jsonb_build_object('starts_at', now() + interval '3 days'));
do $$ begin for i in 1..4 loop perform as_user('P' || i); perform book(eid(), true); end loop; end $$;

-- dati di pagamento: Satispay con prefisso automatico
select as_user('P1');
select pay_save_methods(null, null, null, '333 123 4567');
reset role;
select ok((select satispay from pay_methods where user_id = pid('P1')) = '+393331234567', 'Satispay normalizzato');
set role authenticated;
select expect_error($$select pay_save_methods(null, null, null, '12')$$, 'satispay non è valido');

-- spesa dei campi (anche prima dell'evento): 40 € tra 4
select pay_add_expense('Campi', 4000, pid('P1'), array[pid('P1'), pid('P2'), pid('P3'), pid('P4')], eid());
select expect_error($$select pay_add_expense('Campi', 4000, pid('P1'), array[pid('P2')], eid())$$, 'già nei conti');
select as_user('P2');
select ok((pay_overview() ->> 'field_debt_cents')::int = 1000, 'P2 deve 10 €');
select ok((pay_overview() -> 'methods' -> 0 ->> 'satispay') = '+393331234567', 'P2 vede il Satispay di chi deve pagare');
select ok((event_bundle(eid()) -> 'field_expense' ->> 'my_share')::int = 1000, 'nell''evento P2 vede la sua quota');
select as_user('P1');
select ok((event_bundle(eid()) -> 'field_expense' ->> 'my_share') is null, 'chi ha pagato i campi non ha quota da saldare');
select as_user('P3');
select ok((pay_overview() -> 'methods') @> jsonb_build_array(jsonb_build_object('user_id', pid('P1'))), 'P3 vede i dati di P1');

-- P2 paga con Satispay, P1 conferma
select as_user('P2');
select pay_mark_paid(pid('P1'), 1000, 'satispay');
select as_user('P1');
select pay_decide(t_sid(pid('P2')), true);
-- P3 segna un pagamento che resta in attesa; P4 non paga
select as_user('P3');
select pay_mark_paid(pid('P1'), 1000, 'cash');

-- l'evento è passato: alle 12 del giorno dopo arriva il giallo a chi deve ancora
reset role;
update events set starts_at = now() - interval '3 days';
update pay_expenses set created_at = now() - interval '3 days';
select pay_cards_tick();
select ok(has_yellow_card(pid('P4')) and not has_yellow_card(pid('P2')) and not has_yellow_card(pid('P3')),
          'giallo a P4; P2 in regola; P3 aspetta la conferma');
select ok((select waiting from pay_card_checks) = array[pid('P3')], 'P3 in attesa');
-- P1 rifiuta il pagamento di P3: al giro dopo, giallo anche a lui
set role authenticated;
select as_user('P1');
select pay_decide(t_sid(pid('P3')), false);
reset role;
select pay_cards_tick();
select ok(has_yellow_card(pid('P3')), 'giallo a P3 dopo il rifiuto');

-- con il giallo non ci si iscrive
set role authenticated;
select as_user('P1');
insert into ev select create_event(jsonb_build_object('starts_at', now() + interval '6 days'));
delete from ev where id = (select id from events order by starts_at limit 1);
select as_user('P4');
select expect_error($$select book(eid(), true)$$, 'cartellino giallo');

-- promemoria ogni 24 ore
reset role;
select pay_cards_tick();
select ok((select count(*) from notifications where kind = 'pay_card_reminder') = 0, 'nessun promemoria prima di 24 ore');
update pay_cards set reminded_at = now() - interval '25 hours';
select pay_cards_tick();
select ok((select count(*) from notifications where kind = 'pay_card_reminder') = 2, 'promemoria a P3 e P4');
select pay_cards_tick();
select ok((select count(*) from notifications where kind = 'pay_card_reminder') = 2, 'non due volte nelle 24 ore');

-- P4 paga e P1 conferma: il giallo se ne va, ci si può iscrivere
set role authenticated;
select as_user('P4');
select pay_mark_paid(pid('P1'), 1000, 'paypal');
select as_user('P1');
select pay_decide(t_sid(pid('P4')), true);
select as_user('P4');
select ok((book(eid(), true) ->> 'status') = 'in', 'senza giallo P4 si iscrive');

-- ospite: creato dal Leader, iscritto, in una spesa; poi l'invito
select as_user('P1');
create temp table g (id uuid);
insert into g select create_guest('Mario', 'Rossi', 'Super');
select leader_book(eid(), (select id from g), true);
select pay_add_expense('Palloni', 1200, pid('P1'), array[pid('P1'), (select id from g)]);
create temp table tk1 (t text);
insert into tk1 select create_guest_invite((select id from g)) ->> 'token';
select ok((select t from tk1) is not null, 'link di invito');
select as_user('P2');
select expect_error($$select create_guest_invite((select id from g))$$, 'solo i leader');

-- P5 ha già un account con il suo storico: apre il link e i profili si uniscono
select as_user('P5');
select book(eid(), true);
select ok(claim_guest_profile((select t from tk1)) = 'Mario', 'profilo collegato');
reset role;
select ok(not exists (select 1 from profiles where id = (select id from g)), 'il profilo senza account non c''è più');
select ok((select count(*) from bookings where user_id = pid('P5') and event_id = eid()) = 1, 'una sola iscrizione');
select ok((select amount_cents from pay_shares where user_id = pid('P5')) = 600, 'la quota passa all''account');
select ok((select last_name from profiles where id = pid('P5')) = 'Rossi', 'i dati mancanti si prendono dal profilo');

-- registrazione direttamente dal link: entra subito nel gruppo anche con il codice invito
update app_settings set invite_code = 'segreto';
set role authenticated;
select as_user('P1');
create temp table g2 (id uuid);
insert into g2 select create_guest('Luca');
create temp table tk (t text);
insert into tk select create_guest_invite((select id from g2)) ->> 'token';
reset role;
insert into auth.users (email, raw_user_meta_data) values ('luca@x.it', jsonb_build_object('first_name', 'Luca', 'link_token', (select t from tk)));
select ok((select active and not pending from profiles where first_name = 'Luca' and not guest), 'entrato senza approvazione');
select ok(not exists (select 1 from profiles where guest and first_name = 'Luca'), 'unito al profilo creato dal Leader');
-- senza codice: in attesa
insert into auth.users (email, raw_user_meta_data) values ('anna@x.it', '{"first_name":"Anna"}');
select ok((select pending from profiles where first_name = 'Anna'), 'senza codice resta in attesa');
select ok(exists (select 1 from notifications where kind = 'member_pending'), 'i Leader lo sanno');

-- chi è in punizione legge ma non scrive in chat
set role authenticated;
select as_user('P1');
select punish_member(pid('P6'), null, null);
select as_user('P6');
select expect_error($$select send_chat(eid(), 'ciao')$$, 'punizione');
select ok((select count(*) from events) > 0, 'chi è punito legge gli eventi');
-- le tabelle dei conti non si leggono direttamente
select expect_error($$select * from pay_expenses$$, 'permission denied');
-- i valori dei giocatori solo ai Leader
select as_user('P1');
select set_player_ratings(pid('P2'), '{"serve": 70, "attack": 80}');
select ok((select count(*) from player_ratings) = 1, 'il Leader vede i valori');
select as_user('P2');
select ok((select count(*) from player_ratings) = 0, 'gli altri no');
reset role;
