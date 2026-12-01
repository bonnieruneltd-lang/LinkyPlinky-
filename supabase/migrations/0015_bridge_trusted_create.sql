-- ============================================================================
--  ItemBridge :: migration 0015 - create_transfer honours mutual trust
-- ============================================================================

begin;

-- The result gains a column, so the old function has to be dropped.
drop function if exists bridge.create_transfer(text, uuid, text, uuid, text, jsonb, integer, integer, text, text, integer, integer);

create or replace function bridge.create_transfer(
  p_server         text,
  p_owner          uuid,
  p_owner_name     text,
  p_recipient      uuid,
  p_recipient_name text,
  p_payload        jsonb,
  p_item_count     integer,
  p_payload_bytes  integer,
  p_note           text,
  p_mc_version     text,
  p_data_version   integer,
  p_ttl_minutes    integer
)
returns table (
  outcome           text,
  claim_key         text,
  transfer_id       uuid,
  expires_at        timestamptz,
  pending           integer,
  requires_approval boolean
)
language plpgsql
security definer
set search_path = bridge, pg_temp
as $$
declare
  v_server  bridge.servers;
  v_player  bridge.players;
  v_pending integer := 0;
  v_ttl     integer;
  v_key     text;
  v_row     bridge.transfers;
  v_try     integer;
  v_gift    boolean := (p_recipient is not null and p_recipient <> p_owner);
  v_trusted boolean := false;
begin
  if p_owner is null then
    raise exception 'BRIDGE_PLAYER_REQUIRED' using errcode = 'P0001';
  end if;

  select s.* into v_server from bridge.servers s where s.id = p_server;
  if not found then
    raise exception 'BRIDGE_UNKNOWN_SERVER' using errcode = 'P0001';
  end if;
  if not v_server.enabled then
    return query select 'server_disabled'::text, null::text, null::uuid, null::timestamptz, 0, false;
    return;
  end if;

  v_player := bridge.touch_player(p_owner, p_owner_name);
  if v_player.blocked then
    perform bridge.log_event(p_owner, p_server, 'create_transfer', 'blocked', null, null, null);
    return query select 'player_blocked'::text, null::text, null::uuid, null::timestamptz, 0, false;
    return;
  end if;

  -- Sending to another account is a separate permission per server.
  if v_gift and not v_server.allow_gifts then
    perform bridge.log_event(p_owner, p_server, 'create_transfer', 'gifts_disabled',
                             null, null, jsonb_build_object('recipient', p_recipient));
    return query select 'gifts_disabled'::text, null::text, null::uuid, null::timestamptz, 0, false;
    return;
  end if;

  if not bridge.rate_limit(p_owner, 'create_transfer', 30, 300) then
    perform bridge.log_event(p_owner, p_server, 'create_transfer', 'rate_limited', null, null, null);
    return query select 'rate_limited'::text, null::text, null::uuid, null::timestamptz, 0, false;
    return;
  end if;

  if p_item_count is null or p_item_count < 1 then
    perform bridge.log_event(p_owner, p_server, 'create_transfer', 'empty', null, null, null);
    return query select 'empty'::text, null::text, null::uuid, null::timestamptz, 0, false;
    return;
  end if;

  if p_item_count > v_server.max_items
     or coalesce(p_payload_bytes, 0) > v_server.max_payload_bytes then
    perform bridge.log_event(p_owner, p_server, 'create_transfer', 'too_large',
                             null, null, jsonb_build_object('items', p_item_count,
                                                            'bytes', p_payload_bytes));
    return query select 'too_large'::text, null::text, null::uuid, null::timestamptz, 0, false;
    return;
  end if;

  select count(*) into v_pending
    from bridge.transfers t
   where t.owner_uuid = p_owner
     and t.status in ('pending', 'awaiting_approval')
     and t.expires_at > now();

  if v_pending >= v_server.max_pending then
    perform bridge.log_event(p_owner, p_server, 'create_transfer', 'quota_exceeded',
                             null, null, jsonb_build_object('pending', v_pending,
                                                            'limit', v_server.max_pending));
    return query select 'quota_exceeded'::text, null::text, null::uuid, null::timestamptz, v_pending, false;
    return;
  end if;

  if p_recipient is not null then
    perform bridge.touch_player(p_recipient, p_recipient_name);
  end if;

  -- A pair that has already approved each other moves items both ways with no
  -- further ceremony; the recipient simply claims the key.
  if v_gift then
    v_trusted := bridge.is_trusted(p_owner, p_recipient);
  end if;

  v_ttl := least(greatest(coalesce(p_ttl_minutes, v_server.transfer_ttl_minutes), 5),
                 v_server.transfer_ttl_minutes);

  for v_try in 1..8 loop
    v_key := bridge.generate_claim_key();
    begin
      insert into bridge.transfers as tr
        (claim_key, owner_uuid, recipient_uuid, source_server, payload,
         item_count, payload_bytes, note, minecraft_version, data_version, expires_at,
         requires_approval, status)
      values
        (v_key, p_owner, p_recipient, p_server, p_payload,
         p_item_count, greatest(coalesce(p_payload_bytes, 0), 0),
         nullif(trim(coalesce(p_note, '')), ''), p_mc_version, p_data_version,
         now() + make_interval(mins => v_ttl),
         v_gift and not v_trusted,
         case when v_gift and not v_trusted then 'awaiting_approval'::bridge.transfer_status
              else 'pending'::bridge.transfer_status end)
      returning tr.* into v_row;

      exit;
    exception when unique_violation then
      v_row := null;
    end;
  end loop;

  if v_row.id is null then
    raise exception 'BRIDGE_KEY_GENERATION_FAILED' using errcode = 'P0001';
  end if;

  perform bridge.log_event(p_owner, p_server, 'create_transfer',
                           case when v_gift and v_trusted then 'trusted'
                                when v_gift then 'awaiting_approval'
                                else 'allowed' end,
                           v_row.claim_key, v_row.id,
                           jsonb_build_object('items', v_row.item_count,
                                              'bytes', v_row.payload_bytes,
                                              'recipient', p_recipient,
                                              'trusted', v_trusted));

  return query select 'created'::text, v_row.claim_key, v_row.id, v_row.expires_at,
                      v_pending + 1, v_row.requires_approval;
end
$$;

commit;
