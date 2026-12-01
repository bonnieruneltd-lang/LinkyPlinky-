-- ============================================================================
--  ItemBridge :: migration 0011 - reject_transfer
-- ============================================================================

begin;

-- Staff, the recipient or the owner can refuse a gift. The payload is purged:
-- a rejected transfer never becomes claimable.
create or replace function bridge.reject_transfer(
  p_server     text,
  p_actor      uuid,
  p_actor_name text,
  p_claim_key  text,
  p_is_staff   boolean default false,
  p_reason     text default null
)
returns table (outcome text, transfer_id uuid)
language plpgsql
security definer
set search_path = bridge, pg_temp
as $$
declare
  v_key text;
  v_row bridge.transfers;
begin
  v_key := bridge.normalize_claim_key(p_claim_key);
  if v_key is null then
    return query select 'invalid_key'::text, null::uuid;
    return;
  end if;

  perform bridge.touch_player(p_actor, p_actor_name);

  select t.* into v_row
    from bridge.transfers t
   where t.claim_key = v_key
     for update;

  if not found then
    perform bridge.log_event(p_actor, p_server, 'reject', 'not_found', v_key, null, null);
    return query select 'not_found'::text, null::uuid;
    return;
  end if;

  if not coalesce(p_is_staff, false)
     and v_row.owner_uuid <> p_actor
     and coalesce(v_row.recipient_uuid, v_row.owner_uuid) <> p_actor then
    perform bridge.log_event(p_actor, p_server, 'reject', 'not_yours', v_key, v_row.id, null);
    return query select 'not_yours'::text, v_row.id;
    return;
  end if;

  if v_row.status not in ('pending', 'awaiting_approval') then
    return query select v_row.status::text, v_row.id;
    return;
  end if;

  update bridge.transfers t
     set status = 'rejected',
         rejected_at = now(),
         rejection_reason = nullif(trim(coalesce(p_reason, '')), ''),
         payload = jsonb_build_object('purged', true)
   where t.id = v_row.id;

  perform bridge.log_event(p_actor, p_server, 'reject', 'allowed', v_key, v_row.id,
                           jsonb_build_object('staff', coalesce(p_is_staff, false),
                                              'reason', p_reason));

  return query select 'rejected'::text, v_row.id;
end
$$;

-- ---------------------------------------------------------------------------
-- resolve_player: gift targets are resolved against known bridge accounts, so
-- the plugin/mod never has to call Mojang's rate limited API. A player becomes
-- known the first time they use the bridge on any server.
-- ---------------------------------------------------------------------------
create or replace function bridge.resolve_player(p_name text)
returns table (player_uuid uuid, player_name text, seen_at timestamptz)
language sql
security definer
set search_path = bridge, pg_temp
as $$
  select p.uuid, p.name, p.last_seen_at
    from bridge.players p
   where lower(p.name) = lower(trim(p_name))
     and not p.blocked
   limit 1;
$$;

commit;
