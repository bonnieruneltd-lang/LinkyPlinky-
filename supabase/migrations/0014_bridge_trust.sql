-- ============================================================================
--  ItemBridge :: migration 0014 - mutual trust between two accounts
--
--  Approving a gift is a statement about a *pair* of accounts, not about one
--  direction. Once Bob accepts something from Alice, they are mutually trusted
--  for `servers.trust_minutes`, and transfers flow both ways without another
--  approval. Revoking or letting it expire puts the gate back.
-- ============================================================================

begin;

alter table bridge.servers
  add column if not exists trust_minutes integer not null default 10080;

alter table bridge.servers drop constraint if exists servers_trust_minutes_check;
alter table bridge.servers
  add constraint servers_trust_minutes_check
  check (trust_minutes between 0 and 525600);

create table if not exists bridge.trust (
  player_a   uuid not null references bridge.players (uuid) on delete cascade,
  player_b   uuid not null references bridge.players (uuid) on delete cascade,
  server_id  text not null references bridge.servers (id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  primary key (player_a, player_b),
  -- Normalised ordering so a pair is stored exactly once.
  constraint trust_ordered check (player_a < player_b)
);

create index if not exists trust_expiry_idx on bridge.trust (expires_at);

-- ---------------------------------------------------------------------------
-- trust_pair: (re)establish mutual trust, using the approving server's window.
-- Returns the expiry, or NULL when that server has trust disabled.
-- ---------------------------------------------------------------------------
create or replace function bridge.trust_pair(p_a uuid, p_b uuid, p_server text)
returns timestamptz
language plpgsql
security definer
set search_path = bridge, pg_temp
as $$
declare
  v_minutes integer;
  v_expires timestamptz;
begin
  if p_a is null or p_b is null or p_a = p_b then
    return null;
  end if;

  select s.trust_minutes into v_minutes from bridge.servers s where s.id = p_server;
  if v_minutes is null or v_minutes <= 0 then
    return null;
  end if;

  v_expires := now() + make_interval(mins => v_minutes);

  insert into bridge.trust as t (player_a, player_b, server_id, expires_at)
  values (least(p_a, p_b), greatest(p_a, p_b), p_server, v_expires)
  on conflict (player_a, player_b) do update
    set server_id = excluded.server_id,
        expires_at = excluded.expires_at,
        created_at = now();

  return v_expires;
end
$$;

-- ---------------------------------------------------------------------------
-- is_trusted: symmetric by construction.
-- ---------------------------------------------------------------------------
create or replace function bridge.is_trusted(p_a uuid, p_b uuid)
returns boolean
language sql
stable
security definer
set search_path = bridge, pg_temp
as $$
  select exists (
    select 1
      from bridge.trust t
     where t.player_a = least(p_a, p_b)
       and t.player_b = greatest(p_a, p_b)
       and t.expires_at > now()
  );
$$;

create or replace function bridge.revoke_trust(p_actor uuid, p_other uuid)
returns boolean
language plpgsql
security definer
set search_path = bridge, pg_temp
as $$
declare
  v_removed integer;
begin
  delete from bridge.trust t
   where t.player_a = least(p_actor, p_other)
     and t.player_b = greatest(p_actor, p_other);
  get diagnostics v_removed = row_count;

  if v_removed > 0 then
    perform bridge.log_event(p_actor, null, 'untrust', 'allowed', null, null,
                             jsonb_build_object('other', p_other));
  end if;

  return v_removed > 0;
end
$$;

create or replace function bridge.list_trust(p_uuid uuid)
returns table (other_uuid uuid, other_name text, created_at timestamptz, expires_at timestamptz)
language sql
stable
security definer
set search_path = bridge, pg_temp
as $$
  select case when t.player_a = p_uuid then t.player_b else t.player_a end,
         p.name,
         t.created_at,
         t.expires_at
    from bridge.trust t
    join bridge.players p
      on p.uuid = case when t.player_a = p_uuid then t.player_b else t.player_a end
   where (t.player_a = p_uuid or t.player_b = p_uuid)
     and t.expires_at > now()
   order by t.expires_at desc;
$$;

commit;
