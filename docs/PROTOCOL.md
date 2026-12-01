# Protocol

Base URL: `https://<ref>.supabase.co/functions/v1/bridge`

Every request except `/health` carries:

```
X-Bridge-Server: folia-main
Authorization: Bearer brg_foliamain_<token>
```

The function hashes the token with SHA-256 and compares it to
`bridge.servers.token_hash`. Wrong token → `401 auth_failed`; a correct token for
a disabled server → `403 server_disabled`. Both are written to `bridge.events`.

## `POST /send`

```json
{
  "player":    { "uuid": "11111111-1111-4111-8111-111111111111", "name": "Alice" },
  "recipient": { "uuid": "22222222-2222-4222-8222-222222222222", "name": "Bob" },
  "note": "to my forge base",
  "ttlMinutes": 1440,
  "payload": {
    "format": 1,
    "mcVersion": "1.21.1",
    "dataVersion": 3955,
    "loader": "folia",
    "items": [
      { "slot": 0, "id": "minecraft:diamond_sword", "count": 1, "nbt": "CgA..." }
    ]
  }
}
```

`recipient`, `note` and `ttlMinutes` are optional. Response:

```json
{ "ok": true, "key": "AB12-CD34", "transferId": "…", "expiresAt": "2026-12-08T19:00:00Z",
  "itemCount": 1, "pending": 1, "requiresApproval": true }
```

`requiresApproval` is `false` when the two accounts already trust each other, so
the recipient can claim the key directly. Non-gifts are always `false`.

## `POST /claim`

```json
{ "player": { "uuid": "…", "name": "Alice" }, "key": "ab12cd34",
  "dataVersion": 3955, "allowVersionMismatch": false }
```

Response on success carries the payload that `send` stored:

```json
{ "ok": true, "key": "AB12-CD34", "itemCount": 1, "mcVersion": "1.21.1",
  "dataVersion": 3955, "payload": { "format": 1, "items": [ … ] } }
```

`dataVersion` is the claiming server's data version. If it differs from the
recorded one, the claim is refused with `version_mismatch` **and the key stays
unconsumed**; the player can retry with `allowVersionMismatch: true`
(`/bridge claim <key> --force`).

## `GET /inbox?uuid=<uuid>&limit=20`

```json
{ "ok": true, "transfers": [
  { "key": "AB12-CD34", "direction": "outgoing", "sourceServer": "folia-main",
    "itemCount": 3, "note": null, "expiresAt": "…", "expiresInSeconds": 604800 } ] }
```

`direction` is `outgoing` when the player owns the key and `incoming` when it was
gifted to them. Gifts also carry `state` (`pending`, `approved` or
`awaiting_approval`), `requiresApproval` and `counterparty` (the other account),
so a client can tell a player "Bob sent you 3 stacks, accept it with …".

## `POST /cancel`

Same body as `/claim` (minus the version fields). Only pending keys can be
cancelled, and only by the owner or the recipient.

## `POST /approve`

```json
{ "player": { "uuid": "…", "name": "Bob" }, "key": "AB12-CD34", "staff": false }
```

Approves a gift on the calling server, using **that server's** `gift_policy`:

* `staff: false` — the caller must be the recipient; refused with
  `staff_approval_required` when the policy is `require_staff`.
* `staff: true` — the server asserts a staff member is acting. It is trusted
  because the server token holder already speaks for its players, and the
  permission check belongs to that server.

`{"ok": true, "key": "AB12-CD34", "policy": "require_recipient", "approvedBy": "recipient"}`

## `POST /reject`

```json
{ "player": { "uuid": "…", "name": "Bob" }, "key": "AB12-CD34",
  "staff": false, "reason": "duped items" }
```

Allowed for staff, the recipient and the owner. The payload is purged; a
rejected key can never be claimed afterwards.

## `GET /trust?uuid=…` / `POST /untrust`

Mutual trust recorded after an approval. `trust` lists the caller's trusted
peers; `untrust` (body `{ player, otherUuid }`) revokes a pair, symmetrical in
both directions. Trust expires after the approving server's `trust_minutes`.

## `GET /players?name=Bob`

Resolves a Minecraft name to a UUID using accounts the bridge has already seen
(any server). Response: `{"ok": true, "uuid": "…", "name": "Bob",
"lastSeenAt": "…"}`. Unknown names return `404 not_found`, which keeps this from
becoming a general purpose name lookup service.

## `GET /health`

No authentication. Returns `{ "ok": true, "version": "1.0.0", "stats": { … } }`.

## Outcomes

| `error` | HTTP | Meaning | Key consumed? |
| --- | --- | --- | --- |
| `invalid_request` | 400 | body/payload failed validation | no |
| `invalid_key` | 400 | not 8 usable characters | no |
| `auth_failed` | 401 | bad per-server token | no |
| `server_disabled` | 403 | operator disabled this server | no |
| `player_blocked` | 403 | account blocked in `bridge.players` | no |
| `not_yours` | 403 | key belongs to another account (`failed_attempts` +1) | no |
| `not_found` | 404 | no such key | no |
| `quota_exceeded` | 409 | too many pending keys for this account | no |
| `already_claimed` | 409 | second redemption attempt | already gone |
| `version_mismatch` | 409 | data versions differ | **no** |
| `awaiting_approval` | 409 | the gift needs approval on this server | **no** |
| `staff_approval_required` | 403 | this server wants staff to approve | no |
| `not_recipient` | 403 | only the addressed account can accept it | no |
| `gift_disabled` | 403 | this server refuses gifts (`gift_policy = deny`) | no |
| `gifts_disabled` | 403 | the sending server forbids gifting (`allow_gifts = false`) | no |
| `already_approved` | 409 | the gift was already accepted | no |
| `rejected` | 410 | the gift was refused; payload purged | payload gone |
| `expired` | 410 | past `expires_at`; payload purged | payload gone |
| `cancelled` | 410 | owner discarded the key | payload gone |
| `too_large` | 413 | more items/bytes than allowed | no |
| `rate_limited` | 429 | 30 sends / 20 claims per 5 min per account | no |
| `empty` | 400 | nothing in the locker | no |
| `internal` | 500 | misconfiguration (see `doctor.mjs`) | no |

## Item encoding

`nbt` is **base64 of the binary NBT produced by `ItemStack.CODEC`**, which is
what both front ends use:

* Paper: `ItemStack#serializeAsBytes()` / `ItemStack#deserializeBytes(byte[])`
* Forge: `ItemStack.CODEC.encodeStart(RegistryOps.create(NbtOps.INSTANCE, access), stack)`
  then `NbtIo.write`, and the reverse for decoding.

Because the encoding is the game's own data-component format, a stack survives a
round trip exactly, and items with enchantments, custom names, containers or
attribute modifiers arrive intact — as long as both servers share a data version.

`slot` is informational (it mirrors the source slot so a future GUI can restore
positions); the destination server decides where items land.

## Limits

| Limit | Default | Where |
| --- | --- | --- |
| items per transfer | 36 | `server.max_items` (hard cap 512) |
| payload size | 256 KiB | `server.max_payload_bytes` (hard cap 4 MiB) |
| pending keys per account | 10 | `server.max_pending` |
| key lifetime | 7 days | `server.transfer_ttl_minutes` (5 min – 1 year) |
| mutual trust window | 7 days | `server.trust_minutes` (0 disables) |
| send rate | 30 / 5 min | `create_transfer` |
| claim rate | 20 / 5 min | `claim_transfer` |
