-- Evento: creazione, iscrizioni senza limite, chiusura a 48 ore, squadre, calendario, risultati, classifica
\pset tuples_only on
select mk_users(1, 14);
create temp table ev (id uuid); grant all on ev to authenticated;
create function eid() returns uuid language sql as $$ select id from ev $$;
grant execute on function eid() to authenticated;

set role authenticated;
select as_user('P2');
select expect_error($$select create_event('{"starts_at":"2099-01-01T10:00:00Z"}')$$, 'solo i leader');
select as_user('P1');
select expect_error($$select create_event('{"starts_at":"2000-01-01T10:00:00Z"}')$$, 'futuro');
insert into ev select create_event(jsonb_build_object('starts_at', now() + interval '5 days'));
reset role;
select ok((select sport = 'beach' and players_per_team = 3 and sets_count = 1 and set_points = 15 from events),
          'default: beach volley, 3 contro 3, un set da 15');
select ok((select bookings_close_at = starts_at - interval '48 hours' from events), 'iscrizioni chiuse 48 ore prima');
select ok((select count(*) from notifications where kind = 'event_new' and actions is not null) = 13, 'avviso "Ci sono" agli altri 13');

-- iscrizioni: i primi 6 in campo, poi extra, senza limite
set role authenticated;
do $$ begin for i in 1..13 loop perform as_user('P' || i); perform book(eid(), true); end loop; end $$;
select as_user('P7');
select ok((book(eid(), true) ->> 'position')::int = 7, 'P7 settimo: idempotente');
select ok(booking_position(eid(), pid('P6')) = 6 and booking_position(eid(), pid('P13')) = 13, 'ordine di arrivo');
select as_user('P14');
select book(eid(), false);
select ok((select status from bookings where user_id = pid('P14')) = 'out', '"non ci sono" registrato');

-- cartellino giallo: niente iscrizione
reset role;
insert into pay_cards (user_id) values (pid('P14'));
set role authenticated;
select as_user('P14');
select expect_error($$select book(eid(), true)$$, 'cartellino giallo');
reset role;
delete from pay_cards;

-- squadre: 13 iscritti, 4 squadre da 3 e un jolly
set role authenticated;
select as_user('P2');
select expect_error($$select save_teams(eid(), '[]')$$, 'solo i leader');
select as_user('P1');
select expect_error(format($$select save_teams(eid(), '[{"name":"A","color":"red","players":[{"user_id":"%s"},{"user_id":"%s"},{"user_id":"%s"},{"user_id":"%s"}]}]')$$,
  pid('P1'), pid('P2'), pid('P3'), pid('P4')), 'più di 3');
select expect_error(format($$select save_teams(eid(), '[{"name":"A","color":"red","players":[{"user_id":"%s"}]},{"name":"B","color":"red","players":[]}]')$$, pid('P1')), 'stesso colore');
select expect_error(format($$select save_teams(eid(), '[{"name":"A","color":"red","players":[{"user_id":"%s"}]},{"name":"B","color":"blue","players":[{"user_id":"%s"}]}]')$$, pid('P1'), pid('P1')), 'in due squadre');
select expect_error(format($$select save_teams(eid(), '[{"name":"A","color":"red","players":[{"user_id":"%s"}]}]')$$, pid('P14')), 'non è iscritto');
select save_teams(eid(), (
  select jsonb_agg(jsonb_build_object('name', team_color_name(c), 'color', c,
    'players', (select jsonb_agg(jsonb_build_object('user_id', pid('P' || ((t - 1) * 3 + k)), 'x', 0.3 * k, 'y', 0.5)) from generate_series(1, 3) k)) order by t)
  from unnest(array['red','blue','yellow','green']) with ordinality as x(c, t)));
reset role;
select ok((select count(*) from teams) = 4 and (select count(*) from team_players) = 12, '4 squadre da 3');

-- calendario: 4 squadre → 2 campi, 3 turni, 6 partite, ogni coppia una volta
set role authenticated;
select as_user('P1');
select ok(generate_calendar(eid()) = 6, '6 partite');
reset role;
select ok((select count(distinct round) from games) = 3 and (select max(court) from games) = 2, '3 turni su 2 campi');
select ok((select count(*) from (select least(team_a::text, team_b::text), greatest(team_a::text, team_b::text) from games group by 1, 2 having count(*) = 1) x) = 6,
          'ogni coppia una sola volta');
select ok(not exists (select 1 from (select round, unnest(array[team_a, team_b]) t from games) x group by round, t having count(*) > 1),
          'nessuna squadra due volte nello stesso turno');

-- 5 squadre: 10 partite, una squadra riposa a ogni turno
update events set players_per_team = 2;
select trim_teams(eid());
set role authenticated;
select as_user('P1');
select save_teams(eid(), (
  select jsonb_agg(jsonb_build_object('name', team_color_name(c), 'color', c,
    'players', (select jsonb_agg(jsonb_build_object('user_id', pid('P' || ((t - 1) * 2 + k)))) from generate_series(1, 2) k)) order by t)
  from unnest(array['red','blue','yellow','green','orange']) with ordinality as x(c, t)));
select ok(generate_calendar(eid()) = 10, '5 squadre: 10 partite');
reset role;
select ok(not exists (select 1 from (select round, unnest(array[team_a, team_b]) t from games) x group by round, t having count(*) > 1),
          'con 5 squadre nessun doppio turno');
select ok((select count(*) from (select least(team_a::text, team_b::text), greatest(team_a::text, team_b::text) from games group by 1, 2) x) = 10,
          'tutte le 10 coppie');

-- risultati: un set da 15
set role authenticated;
select as_user('P1');
create temp view g1 as select id, team_a, team_b from games order by round, court limit 1;
select save_game_result((select id from g1), array[15], array[11]);
select expect_error($$select save_game_result((select id from g1), array[15, 10], array[11, 15])$$, 'al massimo 1 set');
select expect_error($$select save_game_result((select id from g1), array[15], array[15])$$, 'parità');
select ok((select points from event_standings(eid()) where team_id = (select team_a from g1)) = 3, 'vittoria = 3 punti');
-- al meglio di 3: 2-1 vale 2 punti a chi vince e 1 a chi perde
select update_event(eid(), '{"sets_count":3}');
select expect_error($$select save_game_result((select id from g1), array[15], array[11])$$, 'manca qualche set');
select expect_error($$select save_game_result((select id from g1), array[15, 15, 15], array[10, 10, 10])$$, 'già decisa');
select save_game_result((select id from g1), array[15, 10, 15], array[11, 15, 13]);
select ok((select points from event_standings(eid()) where team_id = (select team_a from g1)) = 2
      and (select points from event_standings(eid()) where team_id = (select team_b from g1)) = 1, '2-1: 2 punti e 1 punto');
-- due set tutti giocati: pari = 1 punto a testa
select update_event(eid(), '{"sets_count":2}');
select save_game_result((select id from g1), array[15, 10], array[11, 15]);
select ok((select points from event_standings(eid()) where team_id = (select team_b from g1)) = 1, 'set pari: 1 punto');
select ok((select sets_won from event_standings(eid()) where team_id = (select team_a from g1)) = 1, 'set contati');
select update_event(eid(), '{"sets_count":1}');

-- jolly: chi non è in squadra gioca una partita con una delle due squadre
select expect_error(format($$select set_game_jolly((select id from g1), '%s', (select team_a from g1))$$, pid('P1')), 'già in una squadra');
select set_game_jolly((select id from g1), pid('P13'), (select team_a from g1));
select expect_error(format($$select set_game_jolly((select id from games where round = (select round from games where id = (select id from g1)) and id <> (select id from g1) limit 1), '%s',
  (select team_a from games where round = (select round from games where id = (select id from g1)) and id <> (select id from g1) limit 1))$$, pid('P13')), 'già un''altra partita');

-- ritiro dopo la chiusura: avviso ai Leader, esce dalla squadra
reset role;
update events set bookings_close_at = now() - interval '1 minute';
set role authenticated;
select as_user('P14');
select expect_error($$select book(eid(), true)$$, 'chiuse');
select as_user('P3');
select book(eid(), false);
reset role;
select ok((select count(*) from notifications where kind = 'withdrawal') = 1, 'avviso di ritiro ai Leader');
select ok(not exists (select 1 from team_players where user_id = pid('P3')), 'esce dalla squadra');
select ok(not exists (select 1 from game_jollies where user_id = pid('P3')), 'niente jolly per chi si ritira');

-- chiusura: avviso ai Leader con i numeri
select run_scheduler();
select ok((select body from notifications where kind = 'bookings_closed') like '12 iscritti%', 'avviso di chiusura ai Leader');
select run_scheduler();
select ok((select count(*) from notifications where kind = 'bookings_closed') = 1, 'una sola volta');

-- annuncio: ognuno sa la sua squadra
set role authenticated;
select as_user('P1');
select ok(publish_plan(eid()) = 11, 'annuncio agli altri 11 iscritti');
reset role;
select ok((select body from notifications where kind = 'plan_published' and user_id = pid('P13')) like 'Sei jolly%', 'il jolly lo sa');

-- cambio di formato: le squadre si accorciano
set role authenticated;
select as_user('P1');
select update_event(eid(), '{"players_per_team":2}');
reset role;
select ok(not exists (select 1 from team_players group by team_id having count(*) > 2), 'squadre accorciate');

-- calendario con risultati: rifarlo chiede conferma
set role authenticated;
select as_user('P1');
select expect_error($$select generate_calendar(eid())$$, 'già dei risultati');
select ok(generate_calendar(eid(), true) = 10, 'rifatto con conferma');

-- chat
select as_user('P5');
select send_chat(eid(), 'Porto il pallone');
reset role;
select ok((select count(*) from notifications where kind = 'chat') = 0, 'la chat è spenta di default');
update profiles set notify_prefs = '{"chat": true}' where id = pid('P6');
set role authenticated;
select as_user('P5');
select send_chat(eid(), 'E l''acqua');
reset role;
select ok((select count(*) from notifications where kind = 'chat') = 1, 'avviso a chi l''ha acceso');

-- bundle e statistiche
set role authenticated;
select as_user('P4');
select ok(jsonb_array_length(event_bundle(eid()) -> 'games') = 10, 'il bundle ha il calendario');
select ok((select count(*) from events_list()) = 1, 'elenco eventi');
reset role;
