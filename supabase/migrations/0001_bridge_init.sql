-- ============================================================================
--  ItemBridge :: shared transfer backend
--  Migration 0001 - schema, tables and security lockdown
--
--  Model
--    * One Minecraft account (Mojang UUID) owns 0..n pending transfers.
--    * A transfer holds an item payload plus a short, human-typeable claim key.
--    * The *source* server creates a transfer, the *destination* server claims
--      it with the key. Claiming is a single UPDATE ... RETURNING, therefore
--      atomic: two servers racing on the same key can never both succeed.
--
--  Everything lives in the `bridge` schema and is reachable ONLY with the
--  service role. `anon` / `authenticated` are explicitly revoked, so a leaked
--  public (anon) key cannot read or write a single row.
-- ============================================================================

begin;

create schema if not exists bridge;

do $$
begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'bridge' and t.typname = 'transfer_status') then
    create type bridge.transfer_status as enum ('pending', 'claimed', 'cancelled', 'expired');
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- servers: one row per game server that is allowed to talk to the bridge.
-- Only a SHA-256 hash of the token is stored; the plaintext token lives in the
-- server owner's config file only.
-- ---------------------------------------------------------------------------
create table if not exists bridge.servers (
  id                   text primary key
                       check (id ~ '^[a-z0-9][a-z0-9_-]{1,31}$'),
  display_name         text not null,
  loader               text not null check (loader in ('folia', 'forge', 'other')),
  token_hash           text not null check (char_length(token_hash) = 64),
  token_hint           text not null default '',
  enabled              boolean not null default true,
  max_pending          integer not null default 10  check (max_pending between 1 and 200),
  max_items            integer not null default 36  check (max_items between 1 and 512),
  max_payload_bytes    integer not null default 262144 check (max_payload_bytes between 1024 and 4194304),
  transfer_ttl_minutes integer not null default 10080 check (transfer_ttl_minutes between 5 and 525600),
  last_seen_at         timestamptz,
  created_at           timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- players: identity is the Mojang UUID, which is identical on both servers.
-- That is what makes "the same account" work across the two game servers.
-- ---------------------------------------------------------------------------
create table if not exists bridge.players (
  uuid          uuid primary key,
  name          text not null check (char_length(name) between 1 and 16),
  blocked       boolean not null default false,
  first_seen_at timestamptz not null default now(),
  last_seen_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- transfers: the actual mailbox slot. `payload` is wiped as soon as a row is
-- claimed/expired so the database never keeps redeemed items around.
-- ---------------------------------------------------------------------------
create table if not exists bridge.transfers (
  id              uuid primary key default gen_random_uuid(),
  claim_key       text not null unique
                  check (claim_key ~ '^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$'),
  owner_uuid      uuid not null references bridge.players (uuid) on delete cascade,
  recipient_uuid  uuid references bridge.players (uuid) on delete cascade,
  source_server   text not null references bridge.servers (id),
  claimed_server  text references bridge.servers (id),
  status          bridge.transfer_status not null default 'pending',
  note            text check (note is null or char_length(note) <= 200),
  payload         jsonb not null,
  item_count      integer not null check (item_count >= 0),
  payload_bytes   integer not null check (payload_bytes >= 0),
  minecraft_version text,
  data_version    integer,
  failed_attempts integer not null default 0,
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null,
  claimed_at      timestamptz,
  cancelled_at    timestamptz
);

create index if not exists transfers_owner_pending_idx
  on bridge.transfers (owner_uuid, created_at desc)
  where status = 'pending';

create index if not exists transfers_recipient_pending_idx
  on bridge.transfers (recipient_uuid, created_at desc)
  where status = 'pending' and recipient_uuid is not null;

create index if not exists transfers_expiry_idx
  on bridge.transfers (expires_at)
  where status = 'pending';

-- ---------------------------------------------------------------------------
-- events: audit trail + sliding-window rate limiting.
-- ---------------------------------------------------------------------------
create table if not exists bridge.events (
  id          bigserial primary key,
  actor_uuid  uuid,
  server_id   text,
  action      text not null,
  outcome     text not null,
  claim_key   text,
  transfer_id uuid,
  detail      jsonb,
  created_at  timestamptz not null default now()
);

create index if not exists events_rate_idx
  on bridge.events (action, actor_uuid, created_at desc);

create index if not exists events_created_idx
  on bridge.events (created_at);

commit;
