-- ============================================================================
--  ItemBridge :: migration 0012 - inbox state, maintenance, grants
-- ============================================================================

begin;

-- Return type changes, so the old function has to go.
drop function if exists bridge.list_transfers(text, uuid, integer);

create or replace function bridge.list_transfers(
  p_server text,
  p_uuid   uuid,
  p_limit  integer default 20
)
returns table (
  claim_key          text,
  transfer_id        uuid,
  direction          text,
  state              text,
  requires_approval  boolean,
  counterparty       text,
  source_server      text,
  item_count         integer,
  note               text,
  created_at         timestamptz,
  expires_at         timestamptz,
  expires_in_seconds integer
)
language plpgsql
security definer
set search_path = bridge, pg_temp
as $$
begin
  return query
    select t.claim_key,
           t.id,
           case when t.owner_uuid = p_uuid then 'outgoing' else 'incoming' end,
           case when t.status = 'awaiting_approval' then 'awaiting_approval'
                when t.requires_approval and t.approved_at is not null then 'approved'
                else 'pending' end,
           t.requires_approval,
           case when t.owner_uuid = p_uuid
                then coalesce(rp.name, 'yourself')
                else coalesce(op.name, 'unknown') end,
           t.source_server,
           t.item_count,
           t.note,
           t.created_at,
           t.expires_at,
           greatest(0, extract(epoch from (t.expires_at - now()))::integer)
      from bridge.transfers t
      left join bridge.players rp on rp.uuid = t.recipient_uuid
      left join bridge.players op on op.uuid = t.owner_uuid
     where t.status in ('pending', 'awaiting_approval')
       and t.expires_at > now()
       and (t.owner_uuid = p_uuid or t.recipient_uuid = p_uuid)
     order by t.created_at desc
     limit least(greatest(coalesce(p_limit, 20), 1), 100);
end
$$;

-- Gifts waiting for approval must expire like everything else.
create or replace function bridge.expire_transfers(p_limit integer default 5000)
returns integer
language plpgsql
security definer
set search_path = bridge, pg_temp
as $$
declare
  v_count integer;
begin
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

create or replace function bridge.purge_transfers(p_retain_days integer default 30)
returns integer
language plpgsql
security definer
set search_path = bridge, pg_temp
as $$
declare
  v_count integer;
begin
  delete from bridge.transfers t
   where t.status not in ('pending', 'awaiting_approval')
     and t.created_at < now() - make_interval(days => greatest(coalesce(p_retain_days, 30), 1));
  get diagnostics v_count = row_count;

  delete from bridge.events e
   where e.created_at < now() - interval '14 days';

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
           'claimed_24h',        (select count(*) from bridge.transfers
                                   where status = 'claimed' and claimed_at > now() - interval '24 hours'),
           'now',                now()
         );
$$;

-- Functions created above need the same lockdown as the originals.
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
