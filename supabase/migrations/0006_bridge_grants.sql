-- ============================================================================
--  ItemBridge :: migration 0006 - server registration + privilege lockdown
-- ============================================================================

begin;

-- Make the migration portable: Supabase already ships these roles, a plain
-- PostgreSQL instance (or the test harness) does not.
do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if not exists (select 1 from pg_roles where rolname = r) then
      execute format('create role %I nologin', r);
    end if;
  end loop;
end
$$;

-- ---------------------------------------------------------------------------
-- register_server: create/rotate a server credential. Only the SHA-256 hash of
-- the token is persisted; the plaintext must be copied into the server config.
-- ---------------------------------------------------------------------------
create or replace function bridge.register_server(
  p_id            text,
  p_display_name  text,
  p_loader        text,
  p_token         text,
  p_max_pending   integer default 10,
  p_max_items     integer default 36,
  p_max_bytes     integer default 262144,
  p_ttl_minutes   integer default 10080
)
returns void
language plpgsql
security definer
set search_path = bridge, pg_temp
as $$
begin
  if p_token is null or char_length(p_token) < 24 then
    raise exception 'BRIDGE_WEAK_TOKEN' using errcode = 'P0001';
  end if;

  insert into bridge.servers as s
    (id, display_name, loader, token_hash, token_hint,
     max_pending, max_items, max_payload_bytes, transfer_ttl_minutes)
  values
    (p_id, p_display_name, p_loader,
     encode(sha256(convert_to(p_token, 'utf8')), 'hex'),
     right(p_token, 4),
     p_max_pending, p_max_items, p_max_bytes, p_ttl_minutes)
  on conflict (id) do update
    set display_name         = excluded.display_name,
        loader               = excluded.loader,
        token_hash           = excluded.token_hash,
        token_hint           = excluded.token_hint,
        max_pending          = excluded.max_pending,
        max_items            = excluded.max_items,
        max_payload_bytes    = excluded.max_payload_bytes,
        transfer_ttl_minutes = excluded.transfer_ttl_minutes;
end
$$;

-- ---------------------------------------------------------------------------
-- Lockdown. Nothing in `bridge` is reachable with an anon / authenticated JWT.
-- Only the service role (which bypasses RLS and is held exclusively by the
-- edge function) can touch it.
-- ---------------------------------------------------------------------------
alter table bridge.servers   enable row level security;
alter table bridge.players   enable row level security;
alter table bridge.transfers enable row level security;
alter table bridge.events    enable row level security;

revoke all on schema bridge from public;
revoke all on schema bridge from anon, authenticated;
grant usage on schema bridge to service_role;

revoke all on all tables in schema bridge from public;
revoke all on all tables in schema bridge from anon, authenticated;
grant select, insert, update, delete on all tables in schema bridge to service_role;
grant usage, select on all sequences in schema bridge to service_role;

do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as signature
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'bridge'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.signature);
    execute format('grant execute on function %s to service_role', f.signature);
  end loop;
end
$$;

alter default privileges in schema bridge revoke all on tables from public, anon, authenticated;
alter default privileges in schema bridge revoke all on sequences from public, anon, authenticated;
alter default privileges in schema bridge revoke execute on functions from public, anon, authenticated;

commit;
