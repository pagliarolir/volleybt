-- Conti: lo stesso calcolo di calcetto (migrazioni 74 e 76 di calcetto, 10-11/12/2026).
-- 1) Debiti semplificati solo lungo debiti veri. Prima si accoppiavano i saldi (il creditore più grande con il debitore
--    più grande), quindi capitava di pagare chi non aveva mai anticipato niente per noi. Ora si parte da quanto si deve
--    ogni coppia (quote meno pagamenti confermati, scalati tra i due), i giri chiusi si annullano (è il caso di chi ha
--    già pagato seguendo un conto semplificato), poi si salta chi sta in mezzo: se A deve a B e B deve a C, A paga C.
--    Mai più di una persona in mezzo, così ogni pezzo si spiega con una frase.
-- 2) Ogni pagamento da fare dice da cosa viene (`parts`: importo e `via`, chi stava in mezzo) e quanto è già segnato in
--    attesa di conferma (`pending_cents`). Lo vede chi paga, chi riceve, chi sta in mezzo e chi ha i poteri da Leader.
-- 3) Niente pagamenti doppi: chi riceve (o un Leader per altri) che segna un pagamento mentre c'è già un «Ho pagato»
--    in attesa della stessa persona conferma quello; confermare un pagamento già confermato non dà errore.

-- I pezzi di un debito sono un elenco jsonb [{a: centesimi, c: [chi deve, (chi sta in mezzo,) chi riceve]}].
-- Prende p_m centesimi dall'inizio dell'elenco (con p_direct solo dai pezzi diretti): taken si sposta, rest resta.
create or replace function public.pay_seg_take(p_segs jsonb, p_m bigint, p_direct boolean, out taken jsonb, out rest jsonb)
language plpgsql immutable set search_path = public as $$
declare s jsonb; a bigint; need bigint := p_m;
begin
  taken := '[]'; rest := '[]';
  for s in select x from jsonb_array_elements(coalesce(p_segs, '[]')) with ordinality q(x, o) order by o loop
    a := (s->>'a')::bigint;
    if need <= 0 or (p_direct and jsonb_array_length(s->'c') <> 2) then rest := rest || jsonb_build_array(s);
    elsif a <= need then taken := taken || jsonb_build_array(s); need := need - a;
    else
      taken := taken || jsonb_build_array(jsonb_set(s, '{a}', to_jsonb(need)));
      rest := rest || jsonb_build_array(jsonb_set(s, '{a}', to_jsonb(a - need)));
      need := 0;
    end if;
  end loop;
end $$;
revoke execute on function public.pay_seg_take(jsonb, bigint, boolean) from public, anon, authenticated;

-- quanto di un debito è diretto (si può girare a chi sta dopo)
create or replace function public.pay_seg_direct(p_segs jsonb) returns bigint
language sql immutable set search_path = public as $$
  select coalesce(sum((x->>'a')::bigint), 0)::bigint from jsonb_array_elements(coalesce(p_segs, '[]')) x where jsonb_array_length(x->'c') = 2
$$;
revoke execute on function public.pay_seg_direct(jsonb) from public, anon, authenticated;

-- unisce due elenchi diretti della stessa somma: (A, B) seguito da (B, C) diventa (A, B, C)
create or replace function public.pay_seg_join(p_l jsonb, p_r jsonb) returns jsonb
language plpgsql immutable set search_path = public as $$
declare i int := 0; j int := 0; nl int := jsonb_array_length(p_l); nr int := jsonb_array_length(p_r);
  al bigint; ar bigint; m bigint; res jsonb := '[]';
begin
  if nl > 0 then al := (p_l->0->>'a')::bigint; end if;
  if nr > 0 then ar := (p_r->0->>'a')::bigint; end if;
  while i < nl and j < nr loop
    m := least(al, ar);
    res := res || jsonb_build_array(jsonb_build_object('a', m, 'c', (p_l->i->'c') || ((p_r->j->'c') - 0)));
    al := al - m; ar := ar - m;
    if al = 0 then i := i + 1; if i < nl then al := (p_l->i->>'a')::bigint; end if; end if;
    if ar = 0 then j := j + 1; if j < nr then ar := (p_r->j->>'a')::bigint; end if; end if;
  end loop;
  return res;
end $$;
revoke execute on function public.pay_seg_join(jsonb, jsonb) from public, anon, authenticated;

-- somma due elenchi: pezzi con lo stesso giro diventano uno; prima i diretti, poi i più grandi
create or replace function public.pay_seg_add(p_a jsonb, p_b jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('a', y.a, 'c', y.c) order by jsonb_array_length(y.c), y.a desc, y.c::text), '[]')
  from (select x->'c' as c, sum((x->>'a')::bigint) as a
        from jsonb_array_elements(coalesce(p_a, '[]') || coalesce(p_b, '[]')) x group by x->'c') y
  where y.a > 0
$$;
revoke execute on function public.pay_seg_add(jsonb, jsonb) from public, anon, authenticated;

-- i pagamenti da fare, con i pezzi di cui sono fatti (parts: [{amount_cents, via: [chi sta in mezzo]}])
create or replace function public.pay_plan() returns table (from_id uuid, to_id uuid, amount_cents bigint, parts jsonb)
language plpgsql stable security definer set search_path = public as $$
declare
  ef uuid[] := '{}'; et uuid[] := '{}'; ea bigint[] := '{}'; es jsonb[] := '{}';
  r record; x record; v uuid; u uuid; w uuid; bi int; bo int; k int; rv int; m bigint; c bigint; tl jsonb; tr jsonb; ns jsonb;
  rem uuid[]; nr uuid[]; path uuid[]; nx uuid; pos int; i int;
begin
  -- 1) quanto si deve ogni coppia: chi ha una quota deve a chi ha pagato; un pagamento confermato scala il debito
  --    (oltre il debito diventa un credito); i debiti tra le stesse due persone si scalano tra loro
  for r in
    with it as (
      select s.user_id as a, e.payer_id as b, s.amount_cents::bigint as v
      from pay_shares s join pay_expenses e on e.id = s.expense_id
      where e.deleted_at is null and s.user_id <> e.payer_id and s.amount_cents > 0
      union all
      select st.to_id, st.from_id, st.amount_cents::bigint from pay_settlements st where st.status = 'confirmed'
    ), p as (
      select least(it.a, it.b) as lo, greatest(it.a, it.b) as hi, sum(case when it.a < it.b then it.v else -it.v end) as n
      from it group by 1, 2
    )
    select case when p.n > 0 then p.lo else p.hi end as f, case when p.n > 0 then p.hi else p.lo end as t, abs(p.n) as a
    from p where p.n <> 0 order by 1, 2
  loop
    ef := array_append(ef, r.f); et := array_append(et, r.t); ea := array_append(ea, r.a);
  end loop;

  -- 2) giri chiusi: si annullano. Si tolgono a ripetizione chi non deve più niente o non deve ricevere più niente da chi
  --    resta; se resta qualcuno, seguendo i suoi debiti si torna per forza su una persona già vista: quello è un giro,
  --    e si scala il debito più piccolo da tutti. Alla fine non ci sono giri: se tutti sono in pari, nessuno paga.
  loop
    select coalesce(array_agg(distinct z.y), '{}') into rem from unnest(ef, et, ea) q(f, t, a), lateral (values (q.f), (q.t)) z(y) where q.a > 0;
    loop
      select coalesce(array_agg(n), '{}') into nr from unnest(rem) n
      where exists (select 1 from unnest(ef, et, ea) q(f, t, a) where q.a > 0 and q.f = n and q.t = any (rem))
        and exists (select 1 from unnest(ef, et, ea) q(f, t, a) where q.a > 0 and q.t = n and q.f = any (rem));
      exit when cardinality(nr) = cardinality(rem);
      rem := nr;
    end loop;
    exit when cardinality(rem) = 0;
    path := array[(select n from unnest(rem) n order by n limit 1)];
    loop
      select q.t into nx from unnest(ef, et, ea) q(f, t, a) where q.a > 0 and q.f = path[cardinality(path)] and q.t = any (rem) order by q.t limit 1;
      pos := array_position(path, nx);
      if pos is not null then path := path[pos:] || nx; exit; end if;
      path := path || nx;
    end loop;
    select min(q.a) into c from unnest(ef, et, ea) q(f, t, a), generate_series(1, cardinality(path) - 1) g
    where q.f = path[g] and q.t = path[g + 1] and q.a > 0;
    for i in 1 .. cardinality(path) - 1 loop
      select q.k into k from unnest(ef, et, ea) with ordinality q(f, t, a, k) where q.f = path[i] and q.t = path[i + 1] and q.a > 0;
      ea[k] := ea[k] - c;
    end loop;
  end loop;
  for k in 1 .. coalesce(array_length(ef, 1), 0) loop
    es := array_append(es, case when ea[k] > 0 then jsonb_build_array(jsonb_build_object('a', ea[k], 'c', jsonb_build_array(ef[k], et[k]))) else '[]' end);
  end loop;

  -- 3) chi deve e insieme deve ricevere si salta: A deve a B e B deve a C → A paga C. Si girano solo debiti diretti,
  --    quindi in mezzo c'è al massimo una persona. Prima chi è più vicino al pari. I debiti diretti possono solo
  --    calare (quelli nuovi hanno sempre qualcuno in mezzo): basta un passaggio per persona, e ogni passo finisce.
  --    Senza giri non ne nascono di nuovi (A paga C solo se C era già raggiungibile da A).
  for v in
    select z.u from (
      select q.t as u, q.a from unnest(ef, et, ea) q(f, t, a)
      union all
      select q.f, -q.a from unnest(ef, et, ea) q(f, t, a)
    ) z group by z.u
    having bool_or(z.a > 0) and bool_or(z.a < 0)
    order by abs(sum(z.a)), z.u
  loop
    loop
      bi := null; bo := null;
      -- la coppia da unire: meglio se tra i due c'è già un debito (si somma, nessun pagamento in più), poi la più grande
      select i.k, o.k, least(pay_seg_direct(es[i.k]), pay_seg_direct(es[o.k])) into bi, bo, m
      from unnest(ef, et, ea) with ordinality i(f, t, a, k)
      join unnest(ef, et, ea) with ordinality o(f, t, a, k) on o.f = v and o.a > 0 and o.t <> i.f
      where i.t = v and i.a > 0 and pay_seg_direct(es[i.k]) > 0 and pay_seg_direct(es[o.k]) > 0
      order by exists (select 1 from unnest(ef, et, ea) z(f, t, a)
                       where z.a > 0 and ((z.f = i.f and z.t = o.t) or (z.f = o.t and z.t = i.f))) desc,
               least(pay_seg_direct(es[i.k]), pay_seg_direct(es[o.k])) desc, i.f, o.t
      limit 1;
      exit when bi is null;
      u := ef[bi]; w := et[bo];
      select * into x from pay_seg_take(es[bi], m, true); tl := x.taken; es[bi] := x.rest; ea[bi] := ea[bi] - m;
      select * into x from pay_seg_take(es[bo], m, true); tr := x.taken; es[bo] := x.rest; ea[bo] := ea[bo] - m;
      ns := pay_seg_join(tl, tr);
      -- se w deve già qualcosa a u si scala (senza giri non succede, ma per sicurezza)
      rv := null;
      select q.k into rv from unnest(ef, et, ea) with ordinality q(f, t, a, k) where q.f = w and q.t = u and q.a > 0;
      if rv is not null then
        c := least(ea[rv], m);
        select * into x from pay_seg_take(es[rv], c, false); es[rv] := x.rest; ea[rv] := ea[rv] - c;
        select * into x from pay_seg_take(ns, c, false); ns := x.rest;
        m := m - c;
      end if;
      if m > 0 then
        k := null;
        select q.k into k from unnest(ef, et) with ordinality q(f, t, k) where q.f = u and q.t = w;
        if k is null then
          ef := array_append(ef, u); et := array_append(et, w); ea := array_append(ea, m); es := array_append(es, pay_seg_add(ns, null));
        else
          ea[k] := ea[k] + m; es[k] := pay_seg_add(es[k], ns);
        end if;
      end if;
    end loop;
  end loop;

  -- 4) risultato: i pezzi dicono quanto e chi c'era in mezzo (via: nessuno o una persona)
  for k in 1 .. coalesce(array_length(ef, 1), 0) loop
    continue when ea[k] <= 0;
    from_id := ef[k]; to_id := et[k]; amount_cents := ea[k];
    select coalesce(jsonb_agg(jsonb_build_object('amount_cents', (s->>'a')::bigint, 'via', (s->'c') - 0 - (-1)) order by o), '[]')
      into parts from jsonb_array_elements(pay_seg_add(es[k], null)) with ordinality q(s, o);
    return next;
  end loop;
end $$;
revoke execute on function public.pay_plan() from public, anon, authenticated;

-- stessi campi di prima per chi li usa (promemoria, IBAN da copiare, cartellini)
create or replace function public.pay_transfers() returns table (from_id uuid, to_id uuid, amount_cents bigint)
language sql stable security definer set search_path = public as $$
  select p.from_id, p.to_id, p.amount_cents from pay_plan() p
$$;
revoke execute on function public.pay_transfers() from public, anon, authenticated;

-- Pagina Conti: i pagamenti da fare con i pezzi e quanto è in attesa. Li vede chi paga, chi riceve, chi sta in mezzo
-- (così capisce perché il suo debito o il suo credito è passato a un altro) e chi ha i poteri da Leader.
create or replace function public.pay_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me uuid := auth.uid(); boss boolean := has_leader_powers(auth.uid()); tr jsonb; people uuid[];
  cleared timestamptz := coalesce((select history_cleared_at from pay_methods where user_id = auth.uid()), '-infinity');
  exp_cleared timestamptz := coalesce((select expenses_cleared_at from pay_methods where user_id = auth.uid()), '-infinity');
begin
  perform pay_require();
  select coalesce(jsonb_agg(jsonb_build_object('from_id', t.from_id, 'to_id', t.to_id, 'amount_cents', t.amount_cents, 'parts', t.parts,
           'pending_cents', coalesce((select sum(s.amount_cents) from pay_settlements s
                                      where s.status = 'pending' and s.from_id = t.from_id and s.to_id = t.to_id), 0))
           order by t.amount_cents desc, t.from_id, t.to_id), '[]'::jsonb)
    into tr from pay_plan() t
   where boss or me in (t.from_id, t.to_id)
      or exists (select 1 from jsonb_array_elements(t.parts) p where p->'via' ? me::text);
  -- dati di pagamento: i propri e quelli di chi si deve pagare (ai Leader quelli di tutti quelli che ricevono)
  select array_agg(distinct u) into people from (
    select me as u union select (t->>'to_id')::uuid from jsonb_array_elements(tr) t where boss or (t->>'from_id')::uuid = me) x;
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
revoke execute on function public.pay_overview() from public, anon;
grant execute on function public.pay_overview() to authenticated;

-- Niente pagamenti doppi: chi riceve (o un Leader per altri) che segna un pagamento già segnato «Ho pagato» lo conferma
create or replace function public.pay_mark_paid(p_to uuid, p_amount_cents integer, p_method text, p_from uuid default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); src uuid := coalesce(p_from, auth.uid()); boss boolean := has_leader_powers(auth.uid()); sid bigint;
  pend pay_settlements;
begin
  -- niente assert_not_punished: anche chi è in punizione salda i conti
  perform pay_require();
  if src is distinct from me and p_to is distinct from me and not boss then raise exception 'Puoi segnare solo i tuoi pagamenti'; end if;
  if src = p_to then raise exception 'Chi paga e chi riceve devono essere diversi'; end if;
  if coalesce(p_amount_cents, 0) <= 0 then raise exception 'Scrivi un importo maggiore di zero'; end if;
  if p_amount_cents > 10000000 then raise exception 'Importo troppo alto'; end if;
  if p_method not in ('paypal', 'iban', 'satispay', 'cash') then raise exception 'Metodo di pagamento non valido'; end if;
  if not exists (select 1 from profiles where id = src and active) then raise exception 'Chi paga non è nel gruppo'; end if;
  if not exists (select 1 from profiles where id = p_to and active) then raise exception 'Chi riceve non è nel gruppo'; end if;
  -- due tocchi rapidi arrivano insieme: il secondo aspetta il primo e poi trova il pagamento già segnato
  perform pg_advisory_xact_lock(hashtextextended('pay_mark:' || src::text || ':' || p_to::text, 0));
  if src = me and exists (select 1 from pay_settlements where from_id = me and to_id = p_to and status = 'pending') then
    raise exception 'Hai già segnato un pagamento a questa persona: aspetta che lo confermi';
  end if;
  -- un Leader che segna per altri, o chi riceve che lo segna da sé: vale subito
  if (src <> me and boss) or p_to = me then
    select * into pend from pay_settlements where from_id = src and to_id = p_to and status = 'pending'
    order by created_at limit 1 for update;
    if pend.id is not null then
      -- c'era già un «Ho pagato» in attesa: si conferma quello, più l'eventuale differenza se ora l'importo è più alto
      update pay_settlements set status = 'confirmed', decided_by = me, decided_at = now() where id = pend.id;
      sid := pend.id;
      if p_amount_cents > pend.amount_cents then
        insert into pay_settlements (from_id, to_id, amount_cents, method, status, created_by, decided_by, decided_at)
        values (src, p_to, p_amount_cents - pend.amount_cents, p_method, 'confirmed', me, me, now());
      end if;
      perform notify(array(select x from unnest(array[src, p_to]) x where x <> me), 'pay_confirmed', 'Pagamento confermato',
        display_name(me) || ' ha confermato che ' || display_name(src) || ' ha dato '
          || pay_eur(greatest(p_amount_cents, pend.amount_cents)) || ' a ' || display_name(p_to) || '.', '/conti');
    else
      insert into pay_settlements (from_id, to_id, amount_cents, method, status, created_by, decided_by, decided_at)
      values (src, p_to, p_amount_cents, p_method, 'confirmed', me, me, now()) returning id into sid;
      perform notify(array(select x from unnest(array[src, p_to]) x where x <> me), 'pay_confirmed', 'Pagamento registrato',
        display_name(me) || ' ha segnato che ' || display_name(src) || ' ha dato ' || pay_eur(p_amount_cents) || ' a ' || display_name(p_to) || '.', '/conti');
    end if;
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
revoke execute on function public.pay_mark_paid(uuid, integer, text, uuid) from public, anon;
grant execute on function public.pay_mark_paid(uuid, integer, text, uuid) to authenticated;

-- Confermare un pagamento già confermato (per esempio da «Ricevuti» un attimo prima) non è un errore
create or replace function public.pay_decide(p_id bigint, p_ok boolean) returns void
language plpgsql security definer set search_path = public as $$
declare s pay_settlements; me uuid := auth.uid();
begin
  perform pay_require();
  select * into s from pay_settlements where id = p_id and status = 'pending' for update;
  if s.id is null then
    if p_ok and exists (select 1 from pay_settlements where id = p_id and status = 'confirmed' and (to_id = me or has_leader_powers(me))) then return; end if;
    raise exception 'Pagamento non trovato o già deciso';
  end if;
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
revoke execute on function public.pay_decide(bigint, boolean) from public, anon;
grant execute on function public.pay_decide(bigint, boolean) to authenticated;
