-- ============================================================================
--  ItemBridge :: migration 0013 - register_server learns the gift policy
--
--  Operators should be able to pick a server's gift behaviour at registration
--  time instead of hand-editing rows.
-- ============================================================================

begin;

create or replace function bridge.register_server(
  p_id            text,
  p_display_name  text,
  p_loader        text,
  p_token         text,
  p_max_pending   integer default 10,
  p_max_items     integer default 36,
  p_max_bytes     integer default 262144,
  p_ttl_minutes   integer default 10080,
  p_gift_policy   text default 'require_recipient',
  p_allow_gifts   boolean default true
)
returns void
language plpgsql
security definer
set search_path = bridge, pg_temp
as $$
declare
  v_policy text := coalesce(p_gift_policy, 'require_recipient');
begin
  if p_token is null or char_length(p_token) < 24 then
    raise exception 'BRIDGE_WEAK_TOKEN' using errcode = 'P0001';
  end if;

  if v_policy not in ('open', 'require_recipient', 'require_staff', 'deny') then
    raise exception 'BRIDGE_BAD_GIFT_POLICY' using errcode = 'P0001';
  end if;

  insert into bridge.servers as s
    (id, display_name, loader, token_hash, token_hint,
     max_pending, max_items, max_payload_bytes, transfer_ttl_minutes,
     gift_policy, allow_gifts)
  values
    (p_id, p_display_name, p_loader,
     encode(sha256(convert_to(p_token, 'utf8')), 'hex'),
     right(p_token, 4),
     p_max_pending, p_max_items, p_max_bytes, p_ttl_minutes,
     v_policy, coalesce(p_allow_gifts, true))
  on conflict (id) do update
    set display_name         = excluded.display_name,
        loader               = excluded.loader,
        token_hash           = excluded.token_hash,
        token_hint           = excluded.token_hint,
        max_pending          = excluded.max_pending,
        max_items            = excluded.max_items,
        max_payload_bytes    = excluded.max_payload_bytes,
        transfer_ttl_minutes = excluded.transfer_ttl_minutes,
        gift_policy          = excluded.gift_policy,
        allow_gifts          = excluded.allow_gifts;
end
$$;

revoke all on function bridge.register_server(text, text, text, text, integer, integer, integer, integer, text, boolean)
  from public, anon, authenticated;
grant execute on function bridge.register_server(text, text, text, text, integer, integer, integer, integer, text, boolean)
  to service_role;

-- The eight-argument version from migration 0006 is superseded.
drop function if exists bridge.register_server(text, text, text, text, integer, integer, integer, integer);

commit;
