# Setup

Three pieces: the database, the edge function, and the two game servers.

## 0. Requirements

* A Supabase project (any plan; this uses nothing beyond Postgres + Edge Functions).
* Node 20+ for the operator scripts.
* JDK 21 to build the plugin and the mod.
* Minecraft **1.21.1** on both servers (Folia/Paper 1.21.1 and Forge 1.21.1).

## 1. Database

```bash
supabase link --project-ref <your-ref>
supabase db push
```

`db push` applies, in order:

| File | Contents |
| --- | --- |
| `0001_bridge_init.sql` | tables `servers`, `players`, `transfers`, `events` |
| `0002_bridge_functions.sql` | claim key generator, key normaliser, server auth, rate limiter |
| `0003_bridge_create.sql` | `create_transfer` |
| `0004_bridge_claim.sql` | `claim_transfer` (atomic redemption + version gate) |
| `0005_bridge_admin.sql` | `cancel_transfer`, `list_transfers`, `expire_transfers`, `purge_transfers`, `health` |
| `0006_bridge_grants.sql` | `register_server` and the privilege lockdown |
| `0007_bridge_gifts.sql` | `awaiting_approval` / `rejected` states, approval columns, `gift_policy`, `allow_gifts` |
| `0008_bridge_gift_create.sql` | `create_transfer` honours `allow_gifts` and parks gifts as `awaiting_approval` |
| `0009_bridge_claim_policy.sql` | `claim_transfer` applies the receiving server's gift policy |
| `0010_bridge_approve.sql` | `approve_transfer` (recipient or staff) |
| `0011_bridge_reject.sql` | `reject_transfer`, `resolve_player` |
| `0012_bridge_inbox_and_grants.sql` | inbox state/counterparty, maintenance for gifts, grants |
| `0013_bridge_register_policy.sql` | `register_server` takes the gift policy |
| `0014_bridge_trust.sql` | mutual-trust table + helpers (`trust_pair`, `is_trusted`, `revoke_trust`, `list_trust`) |
| `0015_bridge_trusted_create.sql` | `create_transfer` skips approval for a trusted pair |
| `0016_bridge_trusted_claim.sql` | approval (including `open` auto-approve) records a trusted pair |
| `0017_bridge_trust_admin.sql` | trust expiry sweep, health, grants |
| `0018_bridge_register_trust.sql` | `register_server` takes `--trust-minutes` |

<details>
<summary>Without the Supabase CLI</summary>

```bash
for f in supabase/migrations/*.sql; do psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f"; done
```

</details>

### Expose the `bridge` schema

Project Settings → API → **Exposed schemas**: `public,bridge`.
The edge function talks to `bridge` with `Content-Profile: bridge`; without the
schema being exposed, every call returns `PGRST106` and `scripts/doctor.mjs`
tells you exactly that.

### Expire old keys automatically (recommended)

Enable `pg_cron` and schedule the maintenance function:

```sql
select cron.schedule('bridge-maintenance', '*/10 * * * *', $$
  select bridge.expire_transfers();
  select bridge.purge_transfers();
$$);
```

Without it, expired keys are still refused at claim time, but their payloads sit
in the table until something calls the function.

## 2. Edge function

```bash
cp secrets/bridge.env.example secrets/bridge.env
# SUPABASE_URL=https://<ref>.supabase.co
# SUPABASE_SECRET_KEY=sb_secret_...

supabase functions deploy bridge --no-verify-jwt
node scripts/doctor.mjs
```

`--no-verify-jwt` is deliberate: a Minecraft server cannot mint a Supabase JWT.
Authentication happens inside the function against
`bridge.servers.token_hash` instead.

`doctor.mjs` checks the secret key, the exposed schema, every table, every
function and lists registered servers. It exits non-zero when something is
missing.

## 3. Register the two servers

```bash
node scripts/register-server.mjs --id folia-main --loader folia --name "Folia"
node scripts/register-server.mjs --id forge-main --loader forge --name "Forge"
```

Each run prints a token once. Ids must be lowercase `[a-z0-9_-]`, 2–32 chars.
Re-running with the same `--id` **rotates** the token.

### Gift policy

`--gift-policy` decides what happens when *another* account sends items to one of
this server's players. The default is the careful one:

| Flag | Behaviour |
| --- | --- |
| `--gift-policy require_recipient` (default) | the player runs `/bridge accept <key>` |
| `--gift-policy require_staff` | one of your staff runs `/bridge approve <key>` |
| `--gift-policy open` | accepted automatically on first claim |
| `--gift-policy deny` | gifts refused outright |
| `--no-gifts-sent` | players on this server may not gift to other accounts |
| `--trust-minutes <n>` (default 10080) | how long an accepted pair stays mutually trusted; `0` disables |

Turn gifts off on both sides to be maximally strict:

```bash
node scripts/register-server.mjs --id forge-main --loader forge --gift-policy deny --no-gifts-sent
```

Change it later by re-running the command (it rotates the token too, so update the
config file) or with one statement:

```sql
update bridge.servers set gift_policy = 'require_staff' where id = 'forge-main';
```

## 4. Folia / Paper plugin

```bash
cd folia-plugin && ./gradlew build
# build/libs/ItemBridge-Folia-1.0.0.jar
```

1. Drop the jar into `plugins/`.
2. Start the server once (it writes `plugins/ItemBridge/config.yml`).
3. Fill in:

   ```yaml
   bridge:
     endpoint: "https://<ref>.supabase.co/functions/v1/bridge"
     server-id: "folia-main"
     token: "brg_foliamain_…"
   ```

4. `/bridge reload` (permission `itembridge.admin`).

`folia-supported: true` is declared in `plugin.yml`; `paper-plugin.yml` is not
used, so the plugin also runs on plain Paper and Spigot-style forks that provide
the Paper scheduler API.

## 5. Forge mod

```bash
cd forge-mod && ./gradlew build
# build/libs/itembridge-forge-1.0.0.jar
```

1. Drop the jar into `mods/`.
2. Start the server once (it writes `config/itembridge-server.toml`).
3. Fill in:

   ```toml
   [bridge]
       endpoint = "https://<ref>.supabase.co/functions/v1/bridge"
       serverId = "forge-main"
       token = "brg_forgemain_…"
   ```

4. Restart. Forge does not hot-reload server configs; `/bridge status` shows
   whether the values were picked up.

Server-side only: clients do not need the mod.

## 6. Smoke test

1. On Folia: `/bridge send`, put a stack in the locker, close it.
2. Copy the key from chat.
3. On Forge: `/bridge claim ABCD-1234`.
4. `/bridge list` should now be empty on both.

If something fails, the error code in chat maps to a row in
[PROTOCOL.md](PROTOCOL.md#outcomes).

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| `auth_failed` | token does not match `server-id`, or the server was disabled |
| `not_configured` | endpoint/server-id/token missing in the config file |
| `PGRST106` in `doctor.mjs` | `bridge` schema not exposed in Project Settings → API |
| `not_found` for a key you just made | the key was parked in a different project or by a different server id |
| Items vanish when claiming | cross-version claim: check `mcVersion`/`dataVersion`; the payload is skipped if it cannot be read |
