-- ============================================================================
--  ItemBridge :: migration 0016 - approval creates mutual trust
--
--  Both paths that let a gift through (an explicit approval, and an `open`
--  server auto-accepting) now record a symmetric trust entry, so the same two
--  accounts can move items in *either* direction without repeating the process.
-- ============================================================================

begin;

create or replace function bridge.claim_transfer(
  p_server         text,
  p_claimer        uuid,
  p_claimer_name   text,
  p_claim_key      text,
  p_data_version   integer default null,
  p_allow_mismatch boolean default false
)
returns table (
  outcome           text,
  transfer_id       uuid,
  claim_key         text,
  payload           jsonb,
  item_count        integer,
  minecraft_version text,
  data_version      integer,
  expires_at        timestamptz
)
language plpgsql
security definer
set search_path = bridge, pg_temp
as $$
declare
  v_server  bridge.servers;
  v_player  bridge.players;
  v_key     text;
  v_row     bridge.transfers;
  v_payload jsonb;
begin
  if p_claimer is null then
    raise exception 'BRIDGE_PLAYER_REQUIRED' using errcode = 'P0001';
  end if;

  select s.* into v_server from bridge.servers s where s.id = p_server;
  if not found then
    raise exception 'BRIDGE_UNKNOWN_SERVER' using errcode = 'P0001';
  end if;
  if not v_server.enabled then
    return query select 'server_disabled'::text, null::uuid, null::text, null::jsonb,
                        null::integer, null::text, null::integer, null::timestamptz;
    return;
  end if;

  v_key := bridge.normalize_claim_key(p_claim_key);
  if v_key is null then
    perform bridge.log_event(p_claimer, p_server, 'claim', 'invalid_key', null, null, null);
    return query select 'invalid_key'::text, null::uuid, null::text, null::jsonb,
                        null::integer, null::text, null::integer, null::timestamptz;
    return;
  end if;

  v_player := bridge.touch_player(p_claimer, p_claimer_name);
  if v_player.blocked then
    perform bridge.log_event(p_claimer, p_server, 'claim', 'blocked', v_key, null, null);
    return query select 'player_blocked'::text, null::uuid, null::text, null::jsonb,
                        null::integer, null::text, null::integer, null::timestamptz;
    return;
  end if;

  if not bridge.rate_limit(p_claimer, 'claim', 20, 300) then
    perform bridge.log_event(p_claimer, p_server, 'claim', 'rate_limited', v_key, null, null);
    return query select 'rate_limited'::text, null::uuid, null::text, null::jsonb,
                        null::integer, null::text, null::integer, null::timestamptz;
    return;
  end if;

  select t.* into v_row
    from bridge.transfers t
   where t.claim_key = v_key
     for update;

  if not found then
    perform bridge.log_event(p_claimer, p_server, 'claim', 'not_found', v_key, null, null);
    return query select 'not_found'::text, null::uuid, null::text, null::jsonb,
                        null::integer, null::text, null::integer, null::timestamptz;
    return;
  end if;

  if v_row.status = 'claimed' then
    perform bridge.log_event(p_claimer, p_server, 'claim', 'already_claimed', v_key, v_row.id, null);
    return query select 'already_claimed'::text, v_row.id, null::text, null::jsonb,
                        null::integer, null::text, null::integer, v_row.expires_at;
    return;
  end if;

  if v_row.status = 'cancelled' then
    perform bridge.log_event(p_claimer, p_server, 'claim', 'cancelled', v_key, v_row.id, null);
    return query select 'cancelled'::text, v_row.id, null::text, null::jsonb,
                        null::integer, null::text, null::integer, v_row.expires_at;
    return;
  end if;

  if v_row.status = 'rejected' then
    perform bridge.log_event(p_claimer, p_server, 'claim', 'rejected', v_key, v_row.id, null);
    return query select 'rejected'::text, v_row.id, null::text, null::jsonb,
                        null::integer, null::text, null::integer, v_row.expires_at;
    return;
  end if;

  if v_row.status = 'expired' or v_row.expires_at <= now() then
    update bridge.transfers t
       set status = 'expired',
           payload = jsonb_build_object('purged', true)
     where t.id = v_row.id
       and t.status in ('pending', 'awaiting_approval');
    perform bridge.log_event(p_claimer, p_server, 'claim', 'expired', v_key, v_row.id, null);
    return query select 'expired'::text, v_row.id, null::text, null::jsonb,
                        null::integer, null::text, null::integer, v_row.expires_at;
    return;
  end if;


  -- Only the owner, or an explicitly designated recipient, may redeem the key.
  if v_row.owner_uuid <> p_claimer
     and coalesce(v_row.recipient_uuid, v_row.owner_uuid) <> p_claimer then
    update bridge.transfers t
       set failed_attempts = t.failed_attempts + 1
     where t.id = v_row.id;
    perform bridge.log_event(p_claimer, p_server, 'claim', 'not_yours', v_key, v_row.id, null);
    return query select 'not_yours'::text, v_row.id, null::text, null::jsonb,
                        null::integer, null::text, null::integer, v_row.expires_at;
    return;
  end if;

  -- A gift only becomes claimable once the receiving server is happy with it.
  if v_row.status = 'awaiting_approval' then
    if v_server.gift_policy = 'deny' then
      perform bridge.log_event(p_claimer, p_server, 'claim', 'gift_disabled', v_key, v_row.id,
                               jsonb_build_object('policy', v_server.gift_policy));
      return query select 'gift_disabled'::text, v_row.id, null::text, null::jsonb,
                          null::integer, null::text, null::integer, v_row.expires_at;
      return;
    end if;

    if v_server.gift_policy = 'open' then
      -- This server accepts gifts without a human in the loop; record who
      -- effectively approved it so the audit trail stays complete.
      update bridge.transfers t
         set status = 'pending',
             approved_at = now(),
             approved_by = v_row.recipient_uuid,
             approved_by_server = p_server
       where t.id = v_row.id
         and t.status = 'awaiting_approval'
      returning t.* into v_row;

      if not found then
        perform bridge.log_event(p_claimer, p_server, 'claim', 'already_approved', v_key, v_row.id, null);
        return query select 'already_claimed'::text, v_row.id, null::text, null::jsonb,
                            null::integer, null::text, null::integer, v_row.expires_at;
        return;
      end if;

      perform bridge.log_event(p_claimer, p_server, 'approve', 'auto', v_key, v_row.id,
                               jsonb_build_object('policy', v_server.gift_policy));

      -- An accepted pair moves items both ways from now on.
      perform bridge.trust_pair(v_row.owner_uuid, v_row.recipient_uuid, p_server);
    else
      perform bridge.log_event(p_claimer, p_server, 'claim', 'awaiting_approval', v_key, v_row.id,
                               jsonb_build_object('policy', v_server.gift_policy));
      return query select 'awaiting_approval'::text, v_row.id, v_key, null::jsonb,
                          null::integer, v_row.minecraft_version, v_row.data_version, v_row.expires_at;
      return;
    end if;
  end if;

  -- Item data is only interpretable between servers that speak the same
  -- Minecraft data version. Refuse *before* consuming the key so nothing is
  -- destroyed; the player can retry with --force from a matching server.
  if not coalesce(p_allow_mismatch, false)
     and p_data_version is not null
     and v_row.data_version is not null
     and v_row.data_version <> p_data_version then
    perform bridge.log_event(p_claimer, p_server, 'claim', 'version_mismatch', v_key, v_row.id,
                             jsonb_build_object('stored', v_row.data_version,
                                                'offered', p_data_version));
    return query select 'version_mismatch'::text, v_row.id, null::text, null::jsonb,
                        null::integer, v_row.minecraft_version, v_row.data_version, v_row.expires_at;
    return;
  end if;

  update bridge.transfers t
     set status = 'claimed',
         claimed_at = now(),
         claimed_server = p_server
   where t.id = v_row.id
     and t.status = 'pending'
  returning t.* into v_row;

  if not found then
    perform bridge.log_event(p_claimer, p_server, 'claim', 'already_claimed', v_key, v_row.id, null);
    return query select 'already_claimed'::text, v_row.id, null::text, null::jsonb,
                        null::integer, null::text, null::integer, v_row.expires_at;
    return;
  end if;

  v_payload := v_row.payload;

  update bridge.transfers t
     set payload = jsonb_build_object('purged', true)
   where t.id = v_row.id;

  perform bridge.log_event(p_claimer, p_server, 'claim', 'allowed', v_key, v_row.id,
                           jsonb_build_object('items', v_row.item_count));

  return query select 'claimed'::text, v_row.id, v_row.claim_key, v_payload,
                      v_row.item_count, v_row.minecraft_version, v_row.data_version,
                      v_row.expires_at;
end
$$;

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

  -- Approval is mutual: the pair may now transfer in both directions.
  perform bridge.trust_pair(v_row.owner_uuid, v_row.recipient_uuid, p_server);

  return query select 'approved'::text, v_row.id, v_key, v_row.expires_at, v_server.gift_policy;
end
$$;

commit;
