-- ============================================================================
--  ItemBridge :: migration 0005 - cancel / list / maintenance / lockdown
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- cancel_transfer: owner (or recipient) can pull a pending key back.
-- ---------------------------------------------------------------------------
create or replace function bridge.cancel_transfer(
  p_server   text,
  p_actor    uuid,
  p_claim_key text
)
returns table (outcome text, transfer_id uuid)
language plpgsql
security definer
set search_path = bridge, pg_temp
as $$
declare
  v_key  text;
  v_row  bridge.transfers;
begin
  v_key := bridge.normalize_claim_key(p_claim_key);
  if v_key is null then
    return query select 'invalid_key'::text, null::uuid;
    return;
  end if;

  select t.* into v_row
    from bridge.transfers t
   where t.claim_key = v_key
     for update;

  if not found then
    return query select 'not_found'::text, null::uuid;
    return;
  end if;

  if v_row.owner_uuid <> p_actor and coalesce(v_row.recipient_uuid, v_row.owner_uuid) <> p_actor then
    return query select 'not_yours'::text, v_row.id;
    return;
  end if;

  if v_row.status <> 'pending' then
    return query select v_row.status::text, v_row.id;
    return;
  end if;

  update bridge.transfers t
     set status = 'cancelled',
         cancelled_at = now(),
         payload = jsonb_build_object('purged', true)
   where t.id = v_row.id;

  perform bridge.log_event(p_actor, p_server, 'cancel', 'allowed', v_key, v_row.id, null);
  return query select 'cancelled'::text, v_row.id;
end
$$;

-- ---------------------------------------------------------------------------
-- list_transfers: the player's own mailbox (no payload, just metadata).
-- ---------------------------------------------------------------------------
create or replace function bridge.list_transfers(
  p_server text,
  p_uuid   uuid,
  p_limit  integer default 20
)
returns table (
  claim_key          text,
  transfer_id        uuid,
  direction          text,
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
           t.source_server,
           t.item_count,
           t.note,
           t.created_at,
           t.expires_at,
           greatest(0, extract(epoch from (t.expires_at - now()))::integer)
      from bridge.transfers t
     where t.status = 'pending'
       and t.expires_at > now()
       and (t.owner_uuid = p_uuid or t.recipient_uuid = p_uuid)
     order by t.created_at desc
     limit least(greatest(coalesce(p_limit, 20), 1), 100);
end
$$;

-- ---------------------------------------------------------------------------
-- Maintenance: expire old keys (payload is purged) and prune history.
-- Meant to be run by pg_cron every 5 minutes:
--   select cron.schedule('bridge-tick', '*/5 * * * *',
--                        $$select bridge.expire_transfers(); select bridge.purge_transfers();$$);
-- ---------------------------------------------------------------------------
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
     where t.status = 'pending'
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
   where t.status <> 'pending'
     and t.created_at < now() - make_interval(days => greatest(coalesce(p_retain_days, 30), 1));
  get diagnostics v_count = row_count;

  delete from bridge.events e
   where e.created_at < now() - make_interval(days => 14);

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
           'servers',       (select count(*) from bridge.servers),
           'servers_online',(select count(*) from bridge.servers where enabled),
           'players',       (select count(*) from bridge.players),
           'pending',       (select count(*) from bridge.transfers where status = 'pending'),
           'claimed_24h',   (select count(*) from bridge.transfers
                              where status = 'claimed' and claimed_at > now() - interval '24 hours'),
           'now',           now()
         );
$$;

commit;
