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
  "itemCount": 1, "pending": 1 }
```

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
gifted to them.

## `POST /cancel`

Same body as `/claim` (minus the version fields). Only pending keys can be
cancelled, and only by the owner or the recipient.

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
| send rate | 30 / 5 min | `create_transfer` |
| claim rate | 20 / 5 min | `claim_transfer` |
