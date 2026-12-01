-- ============================================================================
--  ItemBridge :: migration 0017 - trust maintenance, health and grants
-- ============================================================================

begin;

-- Expired trust is not dangerous (is_trusted checks the clock) but it should not
-- accumulate forever.
create or replace function bridge.expire_transfers(p_limit integer default 5000)
returns integer
language plpgsql
security definer
set search_path = bridge, pg_temp
as $$
declare
  v_count integer;
begin
  delete from bridge.trust t where t.expires_at <= now();

  with expired as (
    select t.id
      from bridge.transfers t
     where t.status in ('pending', 'awaiting_approval')
       and t.expires_at <= now()
     order by t.expires_at
     limit greatest(coalesce(p_limit, 5000), 1)
       for update skip locked
  )
  update bridge.transfers t
     set status = 'expired',
         payload = jsonb_build_object('purged', true)
    from expired e
   where t.id = e.id;

  get diagnostics v_count = row_count;
  return v_count;
end
$$;

create or replace function bridge.health()
returns jsonb
language sql
security definer
set search_path = bridge, pg_temp
as $$
  select jsonb_build_object(
           'servers',            (select count(*) from bridge.servers),
           'servers_online',     (select count(*) from bridge.servers where enabled),
           'players',            (select count(*) from bridge.players),
           'pending',            (select count(*) from bridge.transfers
                                   where status in ('pending', 'awaiting_approval')),
           'awaiting_approval',  (select count(*) from bridge.transfers
                                   where status = 'awaiting_approval'),
           'trusted_pairs',      (select count(*) from bridge.trust where expires_at > now()),
           'claimed_24h',        (select count(*) from bridge.transfers
                                   where status = 'claimed' and claimed_at > now() - interval '24 hours'),
           'now',                now()
         );
$$;

-- The trust table is reachable only through its functions, exactly like the rest.
alter table bridge.trust enable row level security;
revoke all on table bridge.trust from public, anon, authenticated;
grant select, insert, update, delete on table bridge.trust to service_role;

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

commit;
