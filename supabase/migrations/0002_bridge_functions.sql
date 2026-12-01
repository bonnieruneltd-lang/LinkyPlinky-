-- ============================================================================
--  ItemBridge :: migration 0002 - claim keys, transfers, rate limits
--
--  Design notes
--  * Business failures are returned as an `outcome` column instead of raising,
--    so that the audit row and the attempt counter are committed even when a
--    claim is rejected (a raised exception would roll them back).
--  * Exceptions are reserved for contract violations: unknown server, bad
--    arguments, disabled server.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- Claim keys: 8 chars from Crockford base32 (no I, L, O, U) => 40 bits, shown
-- as XXXX-XXXX. 256/32 == 8 so the modulo below is unbiased.
-- ---------------------------------------------------------------------------
create or replace function bridge.generate_claim_key()
returns text
language plpgsql
volatile
set search_path = bridge, pg_temp
as $$
declare
  alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  raw      bytea := decode(md5(random()::text || clock_timestamp()::text ||
                              pg_backend_pid()::text || txid_current()::text), 'hex');
  out_key  text := '';
  i        integer;
begin
  for i in 0..7 loop
    out_key := out_key || substr(alphabet, (get_byte(raw, i) % 32) + 1, 1);
    if i = 3 then
      out_key := out_key || '-';
    end if;
  end loop;
  return out_key;
end
$$;

-- Accepts "abcd1234", "ABCD-1234", " abcd 1234 " ... and returns canonical form.
create or replace function bridge.normalize_claim_key(p_key text)
returns text
language plpgsql
immutable
set search_path = bridge, pg_temp
as $$
declare
  v text;
begin
  if p_key is null then
    return null;
  end if;
  v := upper(regexp_replace(p_key, '[^A-Za-z0-9]', '', 'g'));
  -- common look-alike corrections typed by humans
  v := translate(v, 'ILOU', '1100');
  if char_length(v) <> 8 then
    return null;
  end if;
  return substr(v, 1, 4) || '-' || substr(v, 5, 4);
end
$$;

-- ---------------------------------------------------------------------------
-- Server authentication. The plaintext token is never stored.
-- ---------------------------------------------------------------------------
create or replace function bridge.authenticate_server(p_server text, p_token text)
returns bridge.servers
language plpgsql
security definer
set search_path = bridge, pg_temp
as $$
declare
  v_server bridge.servers;
  v_hash   text;
begin
  if p_server is null or p_token is null then
    raise exception 'BRIDGE_MISSING_CREDENTIALS' using errcode = 'P0001';
  end if;

  v_hash := encode(sha256(convert_to(p_token, 'utf8')), 'hex');

  select * into v_server
    from bridge.servers
   where id = p_server
     and token_hash = v_hash;

  if not found then
    raise exception 'BRIDGE_AUTH_FAILED' using errcode = 'P0001';
  end if;

  if not v_server.enabled then
    raise exception 'BRIDGE_SERVER_DISABLED' using errcode = 'P0001';
  end if;

  update bridge.servers set last_seen_at = now() where id = v_server.id;
  return v_server;
end
$$;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function bridge.touch_player(p_uuid uuid, p_name text)
returns bridge.players
language plpgsql
security definer
set search_path = bridge, pg_temp
as $$
declare
  v_player bridge.players;
begin
  if p_uuid is null then
    raise exception 'BRIDGE_PLAYER_REQUIRED' using errcode = 'P0001';
  end if;

  insert into bridge.players (uuid, name)
  values (p_uuid, coalesce(nullif(trim(p_name), ''), p_uuid::text))
  on conflict (uuid) do update
    set name = excluded.name,
        last_seen_at = now()
  returning * into v_player;

  return v_player;
end
$$;

create or replace function bridge.log_event(
  p_actor    uuid,
  p_server   text,
  p_action   text,
  p_outcome  text,
  p_key      text,
  p_transfer uuid,
  p_detail   jsonb
) returns void
language sql
security definer
set search_path = bridge, pg_temp
as $$
  insert into bridge.events (actor_uuid, server_id, action, outcome, claim_key, transfer_id, detail)
  values (p_actor, p_server, p_action, p_outcome, p_key, p_transfer, coalesce(p_detail, '{}'::jsonb));
$$;

-- Sliding-window rate limit. Returns true when the caller may proceed.
-- Every attempt counts, including failures, so brute forcing claim keys burns
-- the budget. Rows tagged 'rate_limited' are ignored, otherwise an attacker
-- could keep themselves locked out forever by hammering.
create or replace function bridge.rate_limit(
  p_actor          uuid,
  p_action         text,
  p_limit          integer,
  p_window_seconds integer
) returns boolean
language plpgsql
security definer
set search_path = bridge, pg_temp
as $$
declare
  v_hits integer;
begin
  select count(*) into v_hits
    from bridge.events
   where action = p_action
     and outcome <> 'rate_limited'
     and actor_uuid = p_actor
     and created_at > now() - make_interval(secs => p_window_seconds);

  return v_hits < p_limit;
end
$$;

commit;
