-- ============================================================================
--  ItemBridge :: migration 0010 - approve_transfer
-- ============================================================================

begin;

-- Called by the *receiving* server. `p_is_staff` is asserted by that server,
-- which owns its own permission system; the bridge trusts the server token
-- holder for exactly this kind of statement.
create or replace function bridge.approve_transfer(
  p_server     text,
  p_actor      uuid,
  p_actor_name text,
  p_claim_key  text,
  p_is_staff   boolean default false
)
returns table (outcome text, transfer_id uuid, claim_key text, expires_at timestamptz, policy text)
language plpgsql
security definer
set search_path = bridge, pg_temp
as $$
declare
  v_server bridge.servers;
  v_key    text;
  v_row    bridge.transfers;
begin
  select s.* into v_server from bridge.servers s where s.id = p_server;
  if not found then
    raise exception 'BRIDGE_UNKNOWN_SERVER' using errcode = 'P0001';
  end if;
  if not v_server.enabled then
    return query select 'server_disabled'::text, null::uuid, null::text, null::timestamptz, null::text;
    return;
  end if;

  v_key := bridge.normalize_claim_key(p_claim_key);
  if v_key is null then
    return query select 'invalid_key'::text, null::uuid, null::text, null::timestamptz, null::text;
    return;
  end if;

  perform bridge.touch_player(p_actor, p_actor_name);

  select t.* into v_row
    from bridge.transfers t
   where t.claim_key = v_key
     for update;

  if not found then
    perform bridge.log_event(p_actor, p_server, 'approve', 'not_found', v_key, null, null);
    return query select 'not_found'::text, null::uuid, null::text, null::timestamptz, null::text;
    return;
  end if;

  if v_row.status = 'pending' then
    return query select 'already_approved'::text, v_row.id, v_key, v_row.expires_at, v_server.gift_policy;
    return;
  end if;

  if v_row.status <> 'awaiting_approval' then
    return query select v_row.status::text, v_row.id, v_key, v_row.expires_at, v_server.gift_policy;
    return;
  end if;

  if v_server.gift_policy = 'deny' then
    perform bridge.log_event(p_actor, p_server, 'approve', 'gift_disabled', v_key, v_row.id, null);
    return query select 'gift_disabled'::text, v_row.id, v_key, v_row.expires_at, v_server.gift_policy;
    return;
  end if;

  if not coalesce(p_is_staff, false) then
    if v_row.recipient_uuid is distinct from p_actor then
      perform bridge.log_event(p_actor, p_server, 'approve', 'not_recipient', v_key, v_row.id, null);
      return query select 'not_recipient'::text, v_row.id, v_key, v_row.expires_at, v_server.gift_policy;
      return;
    end if;

    if v_server.gift_policy = 'require_staff' then
      perform bridge.log_event(p_actor, p_server, 'approve', 'staff_required', v_key, v_row.id, null);
      return query select 'staff_approval_required'::text, v_row.id, v_key, v_row.expires_at, v_server.gift_policy;
      return;
    end if;
  end if;

  update bridge.transfers t
     set status = 'pending',
         approved_at = now(),
         approved_by = p_actor,
         approved_by_server = p_server
   where t.id = v_row.id
     and t.status = 'awaiting_approval';

  perform bridge.log_event(p_actor, p_server, 'approve', 'allowed', v_key, v_row.id,
                           jsonb_build_object('staff', coalesce(p_is_staff, false),
                                              'policy', v_server.gift_policy));

  return query select 'approved'::text, v_row.id, v_key, v_row.expires_at, v_server.gift_policy;
end
$$;

commit;
