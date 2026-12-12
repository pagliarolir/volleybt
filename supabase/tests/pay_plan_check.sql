-- Controlli del piano dei Conti (migrazione 8, come la 74 di calcetto), usati dal test 04: plan_check() fallisce con un errore se il piano
-- non torna. Serve la tabella ids (n, id) del test.
-- Niente JIT nei test: compilare le query di ogni controllo costa ~0,4 s, cento volte il controllo stesso
-- (il piano vero non ne risente: stessi tempi con e senza).
set jit = off;
-- i controlli: falliscono con un errore se il piano non torna
create function plan_check() returns text language plpgsql security definer as $$
declare bad text;
begin
  if to_regclass('pg_temp.pp') is not null then drop table pp; end if;
  create temp table pp as select * from pay_plan();
  -- 1) ognuno paga o riceve esattamente il suo saldo
  select string_agg(coalesce((select n from ids where id = u), u::text), ', ') into bad from (
    select coalesce(b.user_id, p.u) as u from pay_balances() b
    full join (select x.u, sum(x.v) as v from (select to_id as u, amount_cents as v from pp union all select from_id, -amount_cents from pp) x group by x.u) p
      on p.u = b.user_id
    where coalesce(b.net_cents, 0) <> coalesce(p.v, 0)) y;
  if bad is not null then raise exception 'saldo diverso dal piano per: %', bad; end if;
  -- 2) al massimo una persona in mezzo; niente importi a zero, a sé stessi o doppi, né nei due sensi
  if exists (select 1 from pp t, jsonb_array_elements(t.parts) p where jsonb_array_length(p->'via') > 1) then raise exception 'più di una persona in mezzo'; end if;
  if exists (select 1 from pp a join pp b on a.to_id = b.from_id and a.from_id = b.to_id) then raise exception 'pagamenti nei due sensi'; end if;
  if exists (select 1 from pp where amount_cents <= 0 or from_id = to_id) then raise exception 'importo non valido'; end if;
  if exists (select from_id, to_id from pp group by 1, 2 having count(*) > 1) then raise exception 'coppia doppia'; end if;
  -- 3) i pezzi fanno l'importo, e in mezzo non c'è né chi paga né chi riceve né la stessa persona due volte
  if exists (select 1 from pp t where t.amount_cents <> (select sum((p->>'amount_cents')::bigint) from jsonb_array_elements(t.parts) p)) then
    raise exception 'i pezzi non fanno l''importo'; end if;
  if exists (select 1 from pp t, jsonb_array_elements(t.parts) p
             where (p->>'amount_cents')::bigint <= 0
                or p->'via' ? t.from_id::text or p->'via' ? t.to_id::text
                or jsonb_array_length(p->'via') <> (select count(distinct v) from jsonb_array_elements_text(p->'via') v)) then
    raise exception 'pezzo non valido'; end if;
  -- 4) ogni passaggio di un pezzo è un debito vero tra quelle due persone, e non oltre quanto si dovevano
  with it as (
    select s.user_id as a, e.payer_id as b, s.amount_cents::bigint as v from pay_shares s join pay_expenses e on e.id = s.expense_id
    where e.deleted_at is null and s.user_id <> e.payer_id
    union all select to_id, from_id, amount_cents from pay_settlements where status = 'confirmed'
  ), d0 as (select a, b, sum(v) - coalesce((select sum(v) from it y where y.a = x.b and y.b = x.a), 0) as owe from it x group by a, b),
  hops as (
    select c[i] as a, c[i + 1] as b, amt from (
      select array[t.from_id] || array(select v::uuid from jsonb_array_elements_text(p->'via') with ordinality q(v, o) order by o) || t.to_id as c,
             (p->>'amount_cents')::bigint as amt
      from pp t, jsonb_array_elements(t.parts) p) z, generate_series(1, cardinality(c) - 1) i)
  select string_agg(format('%s>%s', (select n from ids where id = h.a), (select n from ids where id = h.b)), ', ') into bad
  from (select a, b, sum(amt) as used from hops group by a, b) h
  where h.used > coalesce((select owe from d0 where d0.a = h.a and d0.b = h.b), 0);
  if bad is not null then raise exception 'passaggio senza debito vero: %', bad; end if;
  -- 5) si salta sempre quando si può: nessuno riceve un debito diretto e ne paga un altro diretto; sempre lo stesso risultato
  if exists (select 1 from pp a join pp b on b.from_id = a.to_id and b.to_id <> a.from_id
             where exists (select 1 from jsonb_array_elements(a.parts) p where jsonb_array_length(p->'via') = 0)
               and exists (select 1 from jsonb_array_elements(b.parts) p where jsonb_array_length(p->'via') = 0)) then
    raise exception 'debito diretto non girato';
  end if;
  if (select jsonb_agg(to_jsonb(p) order by from_id, to_id) from pp p) is distinct from
     (select jsonb_agg(to_jsonb(p) order by from_id, to_id) from pay_plan() p) then raise exception 'risultato non stabile'; end if;
  return 'ok';
end $$;
grant execute on function plan_check() to authenticated;
