# ItemBridge

Move items between **two Minecraft servers on the same account** — one running
**Folia** (or Paper), one running **Forge** — using short **claim keys** and a
**claim system** backed by Supabase.

```
 Folia server                        Supabase                         Forge server
+---------------+            +------------------------+            +---------------+
| /bridge send  |  1. park   |  bridge.transfers      |  3. claim  | /bridge claim |
|  (locker GUI) | ---------> |  claim_key: ABCD-1234  | <--------- |   ABCD-1234   |
|               |   items    |  owner_uuid: <mojang>  |  payload   |               |
+---------------+            |  payload (then wiped)  |            +---------------+
                             +------------------------+
                                     ^        edge function `bridge`
                                     |        (holds the Supabase secret key)
                                     +---- per-server token per game server
```

* The **account** is the Mojang UUID, which is identical on both servers — that is
  what makes "the same account" work.
* A transfer is parked with a **claim key** (`ABCD-1234`, 40 bits, Crockford
  base32). The key is bound to the owner's UUID, so nobody else can redeem it
  unless the owner explicitly gifts it.
* Claiming is a single `UPDATE ... RETURNING` inside a `SELECT ... FOR UPDATE`, so two
  servers racing on the same key can never both succeed, and the item payload is
  wiped from the database the moment it is handed out.
* The mod and the plugin are **server side only**. Vanilla clients can join.

## What is in this repo

| Path | What it is | Verified by |
| --- | --- | --- |
| `supabase/migrations/*.sql` | schema, atomic claim function, quotas, rate limits, RLS lockdown | 48 tests on real PostgreSQL (PGlite) |
| `supabase/functions/bridge/` | Deno edge function: validation, auth, routing | 25 tests with an injected gateway |
| `core/` | shared Java library (JSON, wire format, HTTP client) used by both front ends | 85 checks, plain `javac` |
| `folia-plugin/` | Folia/Paper plugin (`/bridge`, locker GUI, Folia schedulers) | `./gradlew build` against paper-api 1.21.1 |
| `forge-mod/` | Forge 1.21.1 mod (server side, `/bridge`, locker menu) | `./gradlew build` against Forge 52.1.21 |
| `scripts/` | `register-server.mjs` (mint server tokens), `doctor.mjs` (backend health) | 9 tests against a fake PostgREST |
| `tests/integration.test.mjs` | HTTP -> edge handler -> PostgREST client -> PostgreSQL functions | 9 end-to-end tests on a PostgREST emulator |
| `docs/` | setup, protocol and security notes | — |

## Quick start

1. **Database** — apply the migrations and deploy the function:

   ```bash
   supabase link --project-ref <your-ref>
   supabase db push                              # applies supabase/migrations
   supabase functions deploy bridge --no-verify-jwt
   ```

   Then add `bridge` to **Project Settings -> API -> Exposed schemas**
   (`public,bridge`). Without it the edge function cannot call its RPCs.

2. **Secrets** — put the service key in `secrets/bridge.env` (git-ignored):

   ```bash
   cp secrets/bridge.env.example secrets/bridge.env
   # edit SUPABASE_URL and SUPABASE_SECRET_KEY
   node scripts/doctor.mjs        # verifies everything above
   ```

3. **Register both servers** — each gets its *own* token:

   ```bash
   node scripts/register-server.mjs --id folia-main --loader folia --name "Folia"
   node scripts/register-server.mjs --id forge-main --loader forge --name "Forge"
   ```

4. **Install the plugin** — build `folia-plugin/build/libs/ItemBridge-Folia-*.jar`,
   drop it in `plugins/`, start once, then fill in
   `plugins/ItemBridge/config.yml` with `endpoint`, `server-id`, `token` and run
   `/bridge reload`.

5. **Install the mod** — build the jar and drop it in `mods/` on the Forge server,
   then fill in `config/itembridge-server.toml` with the same three values and
   restart.

6. Play: `/bridge send` on one server, `/bridge claim ABCD-1234` on the other.

Full detail: [docs/SETUP.md](docs/SETUP.md).


## Commands

| Command | Runs on | What it does |
| --- | --- | --- |
| `/bridge send` | both | opens the locker; whatever is inside is parked when you close it |
| `/bridge gift <player> [note]` | both | opens the locker addressed to another account |
| `/bridge claim <key>` | both | redeems a key into your inventory (leftovers are dropped at your feet) |
| `/bridge claim <key> --force` | both | allows a cross-version claim |
| `/bridge accept <key>` | both | accepts a gift addressed to you (what `require_recipient` waits for) |
| `/bridge approve <key>` | staff | staff approval for a `require_staff` server |
| `/bridge reject <key> [reason]` | both | refuses a gift; the items are destroyed |
| `/bridge untrust <player>` | both | revoke mutual trust; the pair needs approval again |
| `/bridge list` | both | pending keys, their state, who they are for and the countdown |
| `/bridge cancel <key>` | both | discards a pending key |
| `/bridge status` | Folia (`itembridge.admin`) / Forge (permission 2) | backend health and configured server id |

## Sending to another account

`/bridge gift Bob` parks items addressed to Bob's UUID. The items are **not**
claimable until the receiving server is satisfied:

| `gift_policy` of the receiving server | What has to happen |
| --- | --- |
| `require_recipient` (default) | Bob runs `/bridge accept <key>`, then claims |
| `require_staff` | one of your staff runs `/bridge approve <key>` |
| `open` | the first claim wins; the approval is recorded as automatic |
| `deny` | gifts are refused; keys stay pending on the sender's side |

Sending servers can opt out entirely with `allow_gifts = false`
(`--no-gifts-sent` when registering), and either side can `reject` a gift, which
purges the payload. Gift targets resolve against accounts the bridge has already
seen, so no Mojang API call is involved.

### Mutual, not one-way

Approval is about the **pair**, not the direction. The moment Bob accepts a gift
from Alice they become mutually trusted for `trust_minutes` (default 7 days):
transfers then flow **both ways** with no further approval, which is exactly what
"mutually transferable between both" means. `/bridge untrust <player>` revokes
it, and expiry puts the gate back automatically. A server can opt out of the
mechanism entirely with `--trust-minutes 0`.

Transfer rules, enforced by the database:

* Only the owner can claim, unless the transfer was addressed to a recipient.
* Rate limits: 30 parked transfers / 5 min and 20 claim attempts / 5 min per account.
* Pending quota: 10 unclaimed keys per account by default (`max_pending` per server).
* Keys expire (7 days by default) and the payload is purged on expiry.

## Compatibility

Both ends are built against **Minecraft 1.21.1** and carry items as the
data-component NBT blob the game itself produces, so a round trip is
byte-perfect. Cross-version claims are refused *before* the key is consumed
(the `version_mismatch` outcome) because item data is not portable between
versions; `--force` overrides that, and items that still cannot be read are
reported rather than silently dropped.

## Security in one paragraph

The Supabase secret key bypasses row-level security, so it exists only in the
edge function environment and in `secrets/bridge.env` on your own machine. Game
servers authenticate with a per-server token whose SHA-256 hash is stored in
`bridge.servers`; a compromised Minecraft server can create and claim transfers
for the players it serves, and nothing else. Everything in the `bridge` schema is
`revoke`d from `anon` and `authenticated`, all functions are `security definer`
with a pinned `search_path`, and every attempt lands in `bridge.events`.
Details and rotation steps: [docs/SECURITY.md](docs/SECURITY.md).

## Running the tests

```bash
cd tests && npm install       # one dependency: PGlite (real Postgres in WASM)
npm test                      # SQL, gifts, edge function, end-to-end and scripts
npm run typecheck             # type-checks the edge function with tsc --noEmit

cd ../core && ./gradlew selfTest           # core checks, no network
cd ../folia-plugin && ./gradlew build      # compiles against paper-api 1.21.1
cd ../forge-mod && ./gradlew build         # compiles against Forge 1.21.1
```

## Limitations

* Both servers must run the same Minecraft version for lossless transfers.
* The bridge stores item blobs, not refunds: once a key is claimed the payload is
  gone. If a claim arrives where the data cannot be decoded, the affected stacks
  are reported and skipped (keeping claimed payloads forever is a much bigger
  privacy and quota problem).
* Folia and Forge cannot share a jar, so there are two thin front ends over one
  shared `core/` and one backend.

## Licence

MIT — see [LICENSE](LICENSE).
