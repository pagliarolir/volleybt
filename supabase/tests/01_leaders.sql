-- I tre Leader, decisioni su un Leader, cessione dei poteri, punizioni
\pset tuples_only on
select mk_users(1, 7);
select ok((select founder_id from app_settings) = pid('P1') and (select role from profiles where id = pid('P1')) = 'leader',
          'il primo registrato è Leader e fondatore');

set role authenticated;
select as_user('P2');
select expect_error($$select appoint_leader(pid('P3'))$$, 'fondatore');
select as_user('P1');
select appoint_leader(pid('P2')), appoint_leader(pid('P3'));
select ok(cardinality(leader_ids()) = 3, 'tre Leader');
select expect_error($$select appoint_leader(pid('P4'))$$, 'già tre');

-- l'avvio dell'app funziona per tutti (legge cartellino e codice invito, che gli utenti non leggono)
select ok((bootstrap() -> 'settings') ? 'invite_code', 'avvio del Leader');
select as_user('P5');
select ok((bootstrap() -> 'me') is not null and (bootstrap() -> 'settings' ->> 'invite_code') is null, 'avvio di un giocatore');
select as_user('P1');

-- un Leader non si punisce da solo: serve l'altro Leader
select as_user('P2');
select ok(not ((punish_member(pid('P3'), now() + interval '1 day', 'Ritardi')) ->> 'applied')::boolean, 'proposta, non ancora applicata');
select ok(not is_punished(pid('P3')), 'P3 non è ancora punito');
select expect_error($$select punish_member(pid('P3'), null, null)$$, 'già una proposta aperta');
select as_user('P3');
select expect_error($$select decide_leader_proposal((select id from leader_proposals where status = 'open'), true)$$, 'non puoi decidere');
select as_user('P1');
select ok((decide_leader_proposal((select id from leader_proposals where status = 'open'), true) ->> 'applied')::boolean, 'il terzo Leader conferma');
select ok(is_punished(pid('P3')) and not has_leader_powers(pid('P3')) and is_leader(pid('P3')),
          'P3 è punito, resta Leader ma senza poteri');
select as_user('P3');
select expect_error($$select create_event('{"starts_at":"2099-01-01T10:00:00Z"}')$$, 'solo i leader');
select as_user('P1');
select pardon_member(pid('P3'));
select ok(has_leader_powers(pid('P3')), 'punizione revocata');

-- un giocatore si punisce subito
select as_user('P2');
select ok((punish_member(pid('P4'), null, 'Prova') ->> 'applied')::boolean, 'giocatore punito subito');
select as_user('P4');
select ok(my_punishment() ->> 'reason' = 'Prova', 'P4 vede il motivo');

-- cessione dei poteri
select as_user('P1');
select delegate_leadership(pid('P5'), now() + interval '2 days');
select ok(has_leader_powers(pid('P5')) and not is_leader(pid('P5')), 'P5 ha i poteri di P1');
select as_user('P5');
select expect_error($$select punish_member(pid('P2'), null, null)$$, 'solo gli altri leader');
select expect_error($$select appoint_leader(pid('P6'))$$, 'fondatore');
select ok((punish_member(pid('P6'), now() + interval '1 hour') ->> 'applied')::boolean, 'il delegato punisce un giocatore');
select as_user('P1');
select delegate_leadership(null);
select ok(not has_leader_powers(pid('P5')), 'delega revocata');

-- togliere un Leader: uno propone, l'altro respinge
select as_user('P1');
select propose_on_leader('demote', pid('P3'), null, 'Prova');
select as_user('P2');
select decide_leader_proposal((select id from leader_proposals where status = 'open'), false);
select ok((select status from leader_proposals where kind = 'demote') = 'rejected' and is_leader(pid('P3')), 'proposta respinta');
-- e poi la confermano
select as_user('P2');
select propose_on_leader('demote', pid('P3'), null, null);
select as_user('P1');
select decide_leader_proposal((select id from leader_proposals where status = 'open'), true);
select ok(not is_leader(pid('P3')), 'P3 non è più Leader');
-- ora il fondatore può nominarne un altro
select appoint_leader(pid('P7'));
select ok(is_leader(pid('P7')), 'nuovo Leader');
reset role;

select ok((select count(*) from notifications where kind = 'leader_proposal') >= 2, 'avvisi di proposta ai Leader');
select ok((select count(*) from notifications where kind = 'punished' and user_id = pid('P3')) = 1, 'avviso della punizione al Leader');
