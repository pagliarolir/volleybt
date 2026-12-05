-- =====================================================================
-- VolleyBT — schema
-- Tutte le date sono timestamptz; il fuso di riferimento è in app_settings.
-- Le scritture passano da funzioni "security definer" (file successivi):
-- le tabelle hanno RLS attiva e ad authenticated si dà di norma solo select.
-- =====================================================================

create extension if not exists pgcrypto;
create extension if not exists pg_net;
create extension if not exists pg_cron;

-- ---------------------------------------------------------------------
-- Impostazioni globali (riga unica)
-- ---------------------------------------------------------------------
create table public.app_settings (
  id                  smallint primary key default 1 check (id = 1),
  timezone            text     not null default 'Europe/Rome',
  invite_code         text,     -- se impostato, chi si registra senza codice resta in attesa di approvazione
  founder_id          uuid,     -- il primo registrato: nomina gli altri due Leader
  -- valori proposti alla creazione di un evento
  default_sport       text     not null default 'beach' check (default_sport in ('beach','indoor')),
  default_players_per_team smallint not null default 3 check (default_players_per_team between 2 and 6),
  default_duration_min smallint not null default 120 check (default_duration_min between 30 and 600),
  booking_close_hours smallint not null default 48 check (booking_close_hours between 0 and 336),
  venue_name          text check (char_length(venue_name) <= 80),
  venue_address       text check (char_length(venue_address) <= 160),
  venue_url           text check (char_length(venue_url) <= 300)
);
insert into public.app_settings default values;

-- ---------------------------------------------------------------------
-- Persone. Un profilo è un account (stesso id di auth.users) oppure un
-- giocatore senza account creato da un Leader (guest), collegabile con un invito.
-- ---------------------------------------------------------------------
create table public.profiles (
  id            uuid primary key default gen_random_uuid(),
  first_name    text not null check (char_length(trim(first_name)) between 1 and 40),
  last_name     text check (char_length(last_name) <= 60),
  nickname      text check (char_length(nickname) <= 30),
  birth_date    date,
  height_cm     smallint check (height_cm between 120 and 230),
  weight_kg     numeric(5,1) check (weight_kg between 30 and 250),
  -- quali campi facoltativi vedono gli altri
  visibility    jsonb not null default
    '{"first_name":true,"last_name":true,"nickname":true,"birth_date":false,"height_cm":false,"weight_kg":false,"avatar":true}',
  role          text not null default 'user' check (role in ('leader','user')),
  last_seen_at  timestamptz not null default now(),
  active        boolean not null default true,
  pending       boolean not null default false,   -- registrato, in attesa di approvazione
  guest         boolean not null default false,   -- senza account
  invite_token  text unique,
  invite_expires_at timestamptz,
  must_change_password boolean not null default false,
  password_reset_at timestamptz,
  avatar_path   text,
  notify_prefs  jsonb not null default '{}',
  created_at    timestamptz not null default now(),
  constraint profiles_avatar_path_own_folder check (
    avatar_path is null
    or (avatar_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$' and split_part(avatar_path, '/', 1) = id::text))
);

-- Cessione dei poteri: ogni Leader può darli a una persona, con scadenza facoltativa
create table public.leadership_delegations (
  leader_id    uuid primary key references public.profiles (id) on delete cascade,
  delegate_id  uuid not null references public.profiles (id) on delete cascade,
  until        timestamptz,
  created_at   timestamptz not null default now(),
  check (leader_id <> delegate_id)
);
create index leadership_delegations_delegate on public.leadership_delegations (delegate_id);

-- Decisioni su un Leader (punirlo o togliergli il ruolo): una proposta che gli altri Leader confermano
create table public.leader_proposals (
  id           bigint generated always as identity primary key,
  kind         text not null check (kind in ('punish','demote')),
  target_id    uuid not null references public.profiles (id) on delete cascade,
  proposed_by  uuid references public.profiles (id) on delete set null,
  until        timestamptz,                        -- per le punizioni: fino a quando (null = fino a revoca)
  reason       text check (char_length(reason) <= 200),
  approvals    uuid[] not null default '{}',
  status       text not null default 'open' check (status in ('open','approved','rejected','cancelled','expired')),
  decided_by   uuid references public.profiles (id) on delete set null,
  decided_at   timestamptz,
  created_at   timestamptz not null default now()
);
create unique index leader_proposals_one_open on public.leader_proposals (kind, target_id) where status = 'open';

create table public.punishments (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  starts_at   timestamptz not null default now(),
  ends_at     timestamptz,
  reason      text check (char_length(reason) <= 200),
  created_by  uuid references public.profiles (id) on delete set null,
  proposal_id bigint references public.leader_proposals (id) on delete set null,
  created_at  timestamptz not null default now(),
  revoked_at  timestamptz,
  revoked_by  uuid references public.profiles (id) on delete set null
);
create index punishments_user on public.punishments (user_id) where revoked_at is null;

-- ---------------------------------------------------------------------
-- Eventi: un pomeriggio di beach volley o una serata di pallavolo, con più squadre
-- ---------------------------------------------------------------------
create table public.events (
  id                uuid primary key default gen_random_uuid(),
  sport             text not null default 'beach' check (sport in ('beach','indoor')),
  title             text check (char_length(title) <= 60),
  starts_at         timestamptz not null,
  duration_min      smallint not null default 120 check (duration_min between 30 and 600),
  players_per_team  smallint not null default 3 check (players_per_team between 2 and 6),
  sets_count        smallint not null default 1 check (sets_count between 1 and 5),
  set_points        smallint not null default 15 check (set_points in (15, 21, 25)),
  courts            smallint check (courts in (1, 2)),       -- null: 2 con almeno 4 squadre, altrimenti 1
  bookings_close_at timestamptz not null,                     -- calcolato dal trigger
  status            text not null default 'scheduled' check (status in ('scheduled','cancelled')),
  venue_name        text check (char_length(venue_name) <= 80),
  venue_address     text check (char_length(venue_address) <= 160),
  venue_url         text check (char_length(venue_url) <= 300),
  plan_published_at timestamptz,                              -- squadre e calendario annunciati
  sent_close        boolean not null default false,           -- avviso ai Leader alla chiusura già mandato
  created_by        uuid references public.profiles (id) on delete set null,
  created_at        timestamptz not null default now()
);
create index events_starts_at on public.events (starts_at);

-- Iscrizioni: 'in' iscritto, 'out' ritirato. L'ordine di arrivo decide chi è "in campo" e chi "extra".
create table public.bookings (
  event_id    uuid not null references public.events (id) on delete cascade,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  status      text not null check (status in ('in','out')),
  sort_key    timestamptz not null default clock_timestamp(),
  placed_by   uuid references public.profiles (id) on delete set null,   -- inserito o spostato da un Leader
  withdrew_late boolean not null default false,                         -- ritirato dopo la chiusura
  updated_at  timestamptz not null default now(),
  primary key (event_id, user_id)
);
create index bookings_order on public.bookings (event_id, status, sort_key);
create index bookings_user on public.bookings (user_id);

-- Squadre dell'evento: nome e colore scelti di volta in volta
create table public.teams (
  id          uuid primary key default gen_random_uuid(),
  event_id    uuid not null references public.events (id) on delete cascade,
  name        text not null check (char_length(trim(name)) between 1 and 30),
  color       text not null,
  sort        smallint not null default 0,
  created_at  timestamptz not null default now(),
  unique (event_id, color)
);
create index teams_event on public.teams (event_id, sort);

-- Giocatori disposti nella metà campo della squadra (x, y tra 0 e 1). Chi è iscritto ma non è in una squadra è un Jolly.
create table public.team_players (
  event_id    uuid not null references public.events (id) on delete cascade,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  team_id     uuid not null references public.teams (id) on delete cascade,
  x           real not null default 0.5 check (x between 0 and 1),
  y           real not null default 0.5 check (y between 0 and 1),
  sort        smallint not null default 0,
  primary key (event_id, user_id)
);
create index team_players_team on public.team_players (team_id);

-- Calendario: tutti contro tutti. round = turno, court = campo 1 o 2.
-- a_points[i], b_points[i] = punti delle due squadre nel set i (null = da giocare)
create table public.games (
  id          uuid primary key default gen_random_uuid(),
  event_id    uuid not null references public.events (id) on delete cascade,
  round       smallint not null check (round between 1 and 999),
  court       smallint not null default 1 check (court in (1, 2)),
  team_a      uuid not null references public.teams (id) on delete cascade,
  team_b      uuid not null references public.teams (id) on delete cascade,
  a_points    smallint[],
  b_points    smallint[],
  entered_by  uuid references public.profiles (id) on delete set null,
  entered_at  timestamptz,
  created_at  timestamptz not null default now(),
  check (team_a <> team_b),
  check ((a_points is null) = (b_points is null)),
  check (a_points is null or cardinality(a_points) = cardinality(b_points))
);
create unique index games_slot on public.games (event_id, round, court);
create index games_team_a on public.games (team_a);
create index games_team_b on public.games (team_b);

-- Jolly di una singola partita: il Leader decide sul momento con quale squadra gioca
create table public.game_jollies (
  game_id     uuid not null references public.games (id) on delete cascade,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  team_id     uuid not null references public.teams (id) on delete cascade,
  primary key (game_id, user_id)
);
create index game_jollies_user on public.game_jollies (user_id);
create index game_jollies_team on public.game_jollies (team_id);

-- ---------------------------------------------------------------------
-- Chat dell'evento
-- ---------------------------------------------------------------------
create table public.chat_messages (
  id         bigint generated always as identity primary key,
  event_id   uuid not null references public.events (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  body       text not null check (char_length(trim(body)) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index chat_messages_event on public.chat_messages (event_id, created_at);
create index chat_messages_user on public.chat_messages (user_id);

-- ---------------------------------------------------------------------
-- Valori dei giocatori (solo i Leader li vedono)
-- ---------------------------------------------------------------------
create table public.player_ratings (
  user_id     uuid primary key references public.profiles (id) on delete cascade,
  serve       smallint check (serve between 0 and 100),
  reception   smallint check (reception between 0 and 100),
  setting     smallint check (setting between 0 and 100),
  attack      smallint check (attack between 0 and 100),
  block       smallint check (block between 0 and 100),
  defense     smallint check (defense between 0 and 100),
  override    smallint check (override between 0 and 100),   -- valore a mano, prevale sulla media
  note        text check (char_length(note) <= 300),
  updated_at  timestamptz not null default now(),
  updated_by  uuid references public.profiles (id) on delete set null
);

-- ---------------------------------------------------------------------
-- Sticker: tabelle pronte, per ora nessuno sticker e nessuna regola per ottenerli (nascosti nell'app)
-- ---------------------------------------------------------------------
create table public.achievements (
  id          uuid primary key default gen_random_uuid(),
  code        text unique,
  number      integer,
  name        text not null check (char_length(name) <= 60),
  mission     text check (char_length(mission) <= 300),
  image_path  text,
  created_at  timestamptz not null default now()
);
create table public.player_achievements (
  user_id        uuid not null references public.profiles (id) on delete cascade,
  achievement_id uuid not null references public.achievements (id) on delete cascade,
  unlocked_at    timestamptz not null default now(),
  awarded_by     uuid references public.profiles (id) on delete set null,
  primary key (user_id, achievement_id)
);
create index player_achievements_achievement on public.player_achievements (achievement_id);

-- ---------------------------------------------------------------------
-- Conti: spese divise tra i presenti, pagamenti tra persone, cartellino giallo
-- ---------------------------------------------------------------------
create table public.pay_methods (
  user_id     uuid primary key references public.profiles (id) on delete cascade,
  paypal      text,
  iban        text,
  holder      text,
  satispay    text,          -- numero di telefono collegato a Satispay
  updated_at  timestamptz not null default now(),
  history_cleared_at  timestamptz,
  expenses_cleared_at timestamptz
);

create table public.pay_expenses (
  id           bigint generated always as identity primary key,
  title        text not null check (char_length(trim(title)) between 1 and 80),
  amount_cents integer not null check (amount_cents > 0),
  payer_id     uuid not null references public.profiles (id),
  event_id     uuid references public.events (id) on delete set null,   -- spesa dei campi di un evento
  created_by   uuid references public.profiles (id) on delete set null,
  created_at   timestamptz not null default now(),
  deleted_at   timestamptz
);
create index pay_expenses_payer on public.pay_expenses (payer_id);
create index pay_expenses_event on public.pay_expenses (event_id);
create index pay_expenses_created_at on public.pay_expenses (created_at desc);

create table public.pay_shares (
  expense_id   bigint not null references public.pay_expenses (id) on delete cascade,
  user_id      uuid not null references public.profiles (id),
  amount_cents integer not null check (amount_cents >= 0),
  primary key (expense_id, user_id)
);
create index pay_shares_user on public.pay_shares (user_id);

create table public.pay_settlements (
  id           bigint generated always as identity primary key,
  from_id      uuid not null references public.profiles (id),
  to_id        uuid not null references public.profiles (id),
  amount_cents integer not null check (amount_cents > 0),
  method       text not null check (method in ('paypal','iban','satispay','cash')),
  status       text not null default 'pending' check (status in ('pending','confirmed','rejected')),
  created_by   uuid references public.profiles (id) on delete set null,
  created_at   timestamptz not null default now(),
  decided_by   uuid references public.profiles (id) on delete set null,
  decided_at   timestamptz,
  check (from_id <> to_id)
);
create index pay_settlements_from on public.pay_settlements (from_id, status);
create index pay_settlements_to on public.pay_settlements (to_id, status);

-- Cartellino giallo: quota dei campi non pagata entro le 12 del giorno dopo l'evento.
-- Impedisce di iscriversi finché il debito non è saldato; promemoria ogni 24 ore.
create table public.pay_cards (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  event_id    uuid references public.events (id) on delete set null,
  created_at  timestamptz not null default now(),
  reminded_at timestamptz not null default now(),
  seen_at     timestamptz,
  cleared_at  timestamptz
);
create index pay_cards_active on public.pay_cards (user_id) where cleared_at is null;
create index pay_cards_event on public.pay_cards (event_id);

-- Eventi già controllati per i cartellini; waiting = chi era in regola solo grazie a un pagamento in attesa
create table public.pay_card_checks (
  event_id    uuid primary key references public.events (id) on delete cascade,
  checked_at  timestamptz not null default now(),
  waiting     uuid[] not null default '{}'
);

-- ---------------------------------------------------------------------
-- Notifiche
-- ---------------------------------------------------------------------
create table public.push_subscriptions (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  endpoint    text not null unique,
  p256dh      text not null,
  auth        text not null,
  user_agent  text,
  created_at  timestamptz not null default now()
);
create index push_subscriptions_user on public.push_subscriptions (user_id);

-- Coda delle notifiche: è anche la casella Avvisi dell'app
create table public.notifications (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  kind        text not null,
  title       text not null,
  body        text not null,
  url         text,
  event_id    uuid references public.events (id) on delete cascade,
  actions     jsonb,            -- es. [{"action":"in","title":"Ci sono"}]
  created_at  timestamptz not null default now(),
  push_claimed_at timestamptz,
  read_at     timestamptz
);
create index notifications_user on public.notifications (user_id, created_at desc);
create index notifications_pending on public.notifications (id) where push_claimed_at is null;
create index notifications_event on public.notifications (event_id);

-- Limite di frequenza per le azioni ripetibili (chat, promemoria)
create table public.rate_events (
  user_id  uuid not null references public.profiles (id) on delete cascade,
  kind     text not null,
  at       timestamptz not null default now()
);
create index rate_events_user on public.rate_events (user_id, kind, at);

-- ---------------------------------------------------------------------
-- Permessi espliciti (Supabase non li assegna più in automatico alle nuove tabelle)
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['app_settings','profiles','leadership_delegations','leader_proposals','punishments',
    'events','bookings','teams','team_players','games','game_jollies','chat_messages','player_ratings',
    'achievements','player_achievements','pay_methods','pay_expenses','pay_shares','pay_settlements',
    'pay_cards','pay_card_checks','push_subscriptions','notifications','rate_events'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
  end loop;
end $$;

-- lettura per i membri (le regole sono nel file della sicurezza)
grant select on public.app_settings, public.profiles, public.leadership_delegations, public.leader_proposals,
  public.punishments, public.events, public.bookings, public.teams, public.team_players, public.games,
  public.game_jollies, public.chat_messages, public.player_ratings, public.achievements, public.player_achievements,
  public.notifications, public.push_subscriptions to authenticated;
-- il proprio profilo: solo questi campi, il resto passa dalle funzioni
grant update (first_name, last_name, nickname, birth_date, height_cm, weight_kg, visibility, avatar_path, notify_prefs)
  on public.profiles to authenticated;
-- i propri dispositivi per le notifiche push
grant insert, delete on public.push_subscriptions to authenticated;
grant usage on all sequences in schema public to authenticated;
