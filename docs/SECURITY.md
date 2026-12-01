# Security model

## The three kinds of credentials

| Credential | Where it lives | What it can do |
| --- | --- | --- |
| Supabase secret key (`sb_secret_…`) | edge function environment, `secrets/bridge.env` on your machine | bypasses RLS: full read/write on the `bridge` schema |
| Per-server token (`brg_<id>_<random>`) | the game server's config file | create and claim transfers; nothing else |
| Claim key (`ABCD-1234`) | chat, a player's clipboard | redeem **one** transfer, for **one** account |

The three never mix. In particular **the secret key must never reach a game
server**: a Minecraft server is one plugin-grab away from arbitrary code
execution, and with the secret key that would mean reading every player's
pending items.

## What a compromise buys an attacker

* **Stolen per-server token** — they can park transfers for any UUID and claim
  pending keys belonging to any account (impersonating players on *that* server).
  Blast radius: the bridge, not the database. Fix: rotate
  (`scripts/register-server.mjs --id <same-id>`) or disable
  (`update bridge.servers set enabled = false where id = '…'`).
* **Stolen claim key** — useless unless the attacker is the owner or the
  designated recipient. Brute force is throttled: 20 attempts / 5 min per
  account, 40 bits of key space, `failed_attempts` counters and `bridge.events`
  audit rows.
* **Stolen secret key** — full database access. Rotate it in Supabase and put the
  new value in `secrets/bridge.env`; redeploy the function.

## Database hardening

* The `bridge` schema is `revoke`d from `public`, `anon` and `authenticated`;
  only `service_role` can use it. Tests assert that `anon` cannot read the
  transfers table, call `claim_transfer` or register a server.
* RLS is enabled on every table. Policies are intentionally absent: the only
  client that ever touches these tables is the service role, which bypasses RLS.
* Every function is `security definer` with `set search_path = bridge, pg_temp`
  so a call from another schema cannot be hijacked.
* Tokens are stored as `encode(sha256(token),'hex')`; the plaintext is only ever
  printed once by `register_server`.
* Item payloads are overwritten with `{"purged":true}` the moment a transfer is
  claimed, cancelled or expired, so the database never keeps redeemable items.
* `bridge.events` records every create/claim/cancel/auth attempt with the actor
  UUID, server id, outcome and (for claims) the key, which gives you a
  post-incident timeline. It is pruned after 14 days by `purge_transfers()`.

## Abuse controls

| Control | Value | Enforced in |
| --- | --- | --- |
| sends per account | 30 / 5 min | `create_transfer` |
| claim attempts per account | 20 / 5 min (failures count) | `claim_transfer` |
| pending keys per account | `max_pending` (default 10) | `create_transfer` |
| items per transfer | `max_items` (default 36) | `create_transfer` + edge function |
| payload bytes | `max_payload_bytes` (default 256 KiB) | `create_transfer` + edge function |
| key lifetime | `transfer_ttl_minutes` (default 7 days) | `create_transfer` |

The rate limiter counts *attempts*, not successes, so hammering `claim` with
random keys burns the attacker's own budget. Rows tagged `rate_limited` are
excluded, otherwise an attacker could keep themselves locked out forever.

## Gifts between accounts

Sending items to somebody else is the one feature that can be abused without
stealing anything — unsolicited items are how duped loot, RMT payments and
"mystery box" scams travel between servers. Three independent switches exist,
all on the *receiving* side of the transaction:

| Switch | Where | Meaning |
| --- | --- | --- |
| `servers.allow_gifts` | sender's server | may players here gift at all? |
| `servers.gift_policy` | receiver's server | who has to approve, or `deny` |
| `/bridge reject` | either side | destroy a pending gift immediately |

Fine print worth knowing:

* A gift is created with `status = 'awaiting_approval'`; the payload cannot be
  read until the receiving server approves it (`claim` returns `awaiting_approval`
  and no payload).
* `require_staff` cannot be satisfied by the recipient; the approval has to come
  from a caller with `staff: true`, which the game server sets after its own
  permission check. The bridge trusts that assertion for exactly the same reason
  it trusts the UUIDs the server sends.
* `open` still records `approved_by`/`approved_by_server`, so "who let this in"
  is always answerable.
* Rejections purge the payload and are audited in `bridge.events` with the
  optional reason.
* Gifts count against the same per-account quota and rate limits as normal
  transfers, so a griefer cannot flood an inbox.
* Approval is symmetric: it establishes **mutual trust** for `trust_minutes`
  (7 days by default), so the pair can exchange items both ways afterwards.
  `/bridge untrust` and expiry both re-impose the gate, and a server can set
  `trust_minutes = 0` to keep every gift one-time.

## Duplication and loss

* **No duplication**: redemption is
  `SELECT … FOR UPDATE` followed by
  `UPDATE … WHERE status='pending' … RETURNING *`. The second concurrent claim
  matches zero rows and returns `already_claimed`.
* **No silent loss**: the payload is only purged *after* a successful claim, and
  cross-version claims are refused before consuming the key. On the game server,
  a failed `send` refunds the locker contents to the player.
* **Residual risk**: if a claim succeeds and the item data then fails to decode,
  those stacks are reported to the player and dropped from the transfer. Keeping
  claimed payloads around "just in case" would mean the database retains
  redeemable item data indefinitely, which is a bigger liability.

## If the secret key was exposed

You pasted it into a chat, an issue or a screenshot — assume it is public:

1. Supabase → Project Settings → API keys → **rotate** the secret key.
2. Update `secrets/bridge.env` and `supabase secrets set` for the function.
3. `supabase functions deploy bridge --no-verify-jwt`.
4. `node scripts/doctor.mjs` to confirm the new key works and the old one is dead.
5. Check `bridge.events` for `auth` rows you do not recognise.
