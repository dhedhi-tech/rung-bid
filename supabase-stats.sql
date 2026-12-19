-- Game stats for the admin page. Paste into Supabase: SQL Editor -> New query -> Run. Safe to run more than once.

-- One row per player per day they opened the game (guests included)
create table if not exists public.player_days (
  day date not null,
  pid text not null,
  signed boolean not null default false,
  primary key (day, pid)
);
create index if not exists player_days_pid on public.player_days (pid, day);
-- The name they typed (so one person on a new browser or phone still counts once) and their account id if signed in
alter table public.player_days add column if not exists name text;
alter table public.player_days add column if not exists uid text;

-- One row when a game starts and one when it finishes
create table if not exists public.game_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  kind text not null,          -- 'start' or 'finish'
  code text,
  n int,                        -- 4, 6 or 8 players
  joker boolean,
  lim int,                      -- hand limit: 6, 10 or 0 (full)
  humans int,                   -- real people at the table
  signed int,                   -- of those, signed in with Google
  hands int                     -- hands played (on finish)
);
create index if not exists game_log_at on public.game_log (at);
alter table public.game_log add column if not exists khul boolean not null default false; -- Khul games (Dec 16 2026, added by Claude via MCP)

-- Only the game server (service key) can read or write these
alter table public.player_days enable row level security;
alter table public.game_log enable row level security;

-- Daily summary (Pakistan time)
create or replace view public.admin_daily with (security_invoker = true) as
-- A person is counted by the name they typed, else their account, else their player id
-- Google's test phones (install_sources source 'google-test') and accounts they made (equipped.test) are left out (Dec 20 2026)
with k as (
  select day, signed,
         case when coalesce(lower(trim(name)), '') not in ('', 'player') then 'n:' || lower(trim(name))
              when uid is not null then 'u:' || uid
              else 'p:' || pid end as who
  from public.player_days
  where not exists (select 1 from public.install_sources i where i.pid = player_days.pid and i.source = 'google-test')
), f as (
  select who, min(day) as first_day from k group by who
), p as (
  select k.day,
         count(distinct k.who) as players,
         count(distinct k.who) filter (where k.signed) as signed_players,
         count(distinct k.who) filter (where f.first_day = k.day) as new_players,
         -- Played = typed a name or signed in; a visitor only opened the site (no name)
         count(distinct k.who) filter (where k.who not like 'p:%') as real_players,
         count(distinct k.who) filter (where k.who not like 'p:%' and f.first_day = k.day) as real_new,
         count(distinct k.who) filter (where k.who like 'p:%') as visitors
  from k join f using (who) group by k.day
), g as (
  select (at at time zone 'Asia/Karachi')::date as day,
         count(*) filter (where kind = 'start') as games_started,
         count(*) filter (where kind = 'finish') as games_finished,
         coalesce(sum(hands) filter (where kind = 'finish'), 0) as hands,
         count(*) filter (where kind = 'start' and joker) as joker_games,
         count(*) filter (where kind = 'start' and n = 4) as p4,
         count(*) filter (where kind = 'start' and n = 6) as p6,
         count(*) filter (where kind = 'start' and n = 8) as p8,
         count(*) filter (where kind = 'start' and humans = 1) as bot_games
  from public.game_log group by 1
), s as (
  select (created_at at time zone 'Asia/Karachi')::date as day, count(*) as signups
  from public.profiles where equipped->>'test' is null group by 1
), d as (select day from p union select day from g union select day from s)
select d.day,
       coalesce(p.players, 0) as players, coalesce(p.signed_players, 0) as signed_players, coalesce(p.new_players, 0) as new_players,
       coalesce(s.signups, 0) as signups,
       coalesce(g.games_started, 0) as games_started, coalesce(g.games_finished, 0) as games_finished, coalesce(g.hands, 0) as hands,
       coalesce(g.joker_games, 0) as joker_games, coalesce(g.p4, 0) as p4, coalesce(g.p6, 0) as p6, coalesce(g.p8, 0) as p8,
       coalesce(g.bot_games, 0) as bot_games,
       coalesce(p.real_players, 0) as real_players, coalesce(p.real_new, 0) as real_new, coalesce(p.visitors, 0) as visitors
from d left join p using (day) left join g using (day) left join s using (day);
revoke all on public.admin_daily from anon, authenticated;

-- App usage table (also in supabase-app.sql), needed by the players list below
create table if not exists public.app_days (day date not null, pid text not null, uid text, primary key (day, pid));
alter table public.app_days enable row level security;

-- One row per person: name, first and last day played, how many days, signed in, used the app
create or replace view public.admin_people with (security_invoker = true) as
with k as (
  select day, pid, signed, name,
         case when coalesce(lower(trim(name)), '') not in ('', 'player') then 'n:' || lower(trim(name))
              when uid is not null then 'u:' || uid
              else 'p:' || pid end as who
  from public.player_days
  where not exists (select 1 from public.install_sources i where i.pid = player_days.pid and i.source = 'google-test')
)
select who,
       (array_agg(name order by day desc) filter (where coalesce(trim(name), '') <> ''))[1] as name,
       min(day) as first_day, max(day) as last_day, count(distinct day) as days,
       bool_or(signed) as signed,
       bool_or(exists (select 1 from public.app_days a where a.pid = k.pid)) as app
from k group by who;
revoke all on public.admin_people from anon, authenticated;

-- Return rate: of new players, how many came back on another day, and how many still played a week later
create or replace view public.admin_retention with (security_invoker = true) as
with t as (select (now() at time zone 'Asia/Karachi')::date as today)
select count(*) filter (where first_day >= today - 30 and first_day < today) as new_30,
       count(*) filter (where first_day >= today - 30 and first_day < today and days >= 2) as back_30,
       count(*) filter (where first_day >= today - 37 and first_day <= today - 7) as new_week,
       count(*) filter (where first_day >= today - 37 and first_day <= today - 7 and last_day >= first_day + 7) as kept_week
from public.admin_people, t;
revoke all on public.admin_retention from anon, authenticated;
