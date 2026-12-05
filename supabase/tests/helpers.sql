-- Aiuti per gli scenari: utenti P1…Pn, cambio di identità, controlli che fermano il test.
create table public.t_ids (n text primary key, id uuid);
grant select on public.t_ids to authenticated, service_role;

-- crea gli account P<da>…P<a> (il primo account del database diventa Leader e fondatore)
create function public.mk_users(p_from int, p_to int) returns void language sql as $$
  insert into auth.users (email, raw_user_meta_data)
  select 'p' || g || '@x.it', jsonb_build_object('first_name', 'P' || g) from generate_series(p_from, p_to) g order by g;
  insert into public.t_ids select first_name, id from public.profiles where first_name ~ '^P[0-9]+$' on conflict do nothing;
$$;

create function public.as_user(p text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', (select id::text from public.t_ids where n = p), false)
$$;

create function public.pid(p text) returns uuid language sql stable as $$ select id from public.t_ids where n = p $$;

create function public.ok(p boolean, p_msg text) returns text language plpgsql as $$
begin
  if not coalesce(p, false) then raise exception 'CONTROLLO FALLITO: %', p_msg; end if;
  return 'ok: ' || p_msg;
end $$;

-- p_sql deve fallire con un messaggio che contiene p_fragment
create function public.expect_error(p_sql text, p_fragment text) returns text language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if position(lower(p_fragment) in lower(sqlerrm)) = 0 then
      raise exception 'CONTROLLO FALLITO: atteso «%», arrivato «%» da: %', p_fragment, sqlerrm, p_sql;
    end if;
    return 'ok (errore atteso): ' || p_fragment;
  end;
  raise exception 'CONTROLLO FALLITO: doveva fallire con «%»: %', p_fragment, p_sql;
end $$;

grant execute on function public.mk_users(int, int), public.as_user(text), public.pid(text), public.ok(boolean, text),
  public.expect_error(text, text) to authenticated, service_role;
