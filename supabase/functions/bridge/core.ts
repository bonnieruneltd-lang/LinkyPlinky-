/**
 * ItemBridge :: request validation and payload contract.
 *
 * This module is intentionally dependency free and side-effect free so that the
 * exact code that runs in the Supabase edge function can also be unit tested
 * under Node. Nothing here talks to the network or to the database.
 */

export const FORMAT_VERSION = 1;

/** Hard ceilings; per-server limits in the database may be lower. */
export const HARD_MAX_ITEMS = 512;
export const HARD_MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;
export const HARD_MAX_NOTE = 200;

export type ItemDto = {
  /** inventory slot on the source server, informational only */
  slot?: number;
  /** namespaced item id, e.g. "minecraft:diamond_sword" */
  id: string;
  /** 1..255 */
  count: number;
  /** base64 of the serialized item NBT/blob produced by the source server */
  nbt?: string;
};

export type TransferPayload = {
  format: number;
  mcVersion?: string;
  dataVersion?: number;
  loader?: string;
  items: ItemDto[];
};

export type PlayerRef = { uuid: string; name: string };

export type ValidationError = { ok: false; error: ErrorCode; message: string };
export type ValidationOk<T> = { ok: true; value: T };
export type Validation<T> = ValidationOk<T> | ValidationError;

export type ErrorCode =
  | 'invalid_request'
  | 'auth_failed'
  | 'server_disabled'
  | 'rate_limited'
  | 'quota_exceeded'
  | 'not_found'
  | 'already_claimed'
  | 'expired'
  | 'cancelled'
  | 'not_yours'
  | 'invalid_key'
  | 'empty'
  | 'too_large'
  | 'player_blocked'
  | 'unknown_server'
  | 'version_mismatch'
  | 'awaiting_approval'
  | 'gift_disabled'
  | 'gifts_disabled'
  | 'not_recipient'
  | 'staff_approval_required'
  | 'already_approved'
  | 'rejected'
  | 'internal';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Minecraft ids are lowercase; modded namespaces use a path style. */
const ITEM_ID_RE = /^[a-z0-9_.-]{1,64}:[a-z0-9_./-]{1,120}$/;
const NAME_RE = /^[A-Za-z0-9_.\-]{1,16}$/;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const SERVER_ID_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;

const ERRORS: Record<ErrorCode, { status: number; message: string }> = {
  invalid_request: { status: 400, message: 'The request was malformed.' },
  auth_failed:     { status: 401, message: 'This server is not authorised. Check its bridge token.' },
  server_disabled: { status: 403, message: 'This server has been disabled in the bridge.' },
  rate_limited:    { status: 429, message: 'Too many requests. Slow down and try again in a minute.' },
  quota_exceeded:  { status: 409, message: 'You already have the maximum number of pending keys. Claim or cancel some first.' },
  not_found:       { status: 404, message: 'That key does not exist.' },
  already_claimed: { status: 409, message: 'That key has already been claimed.' },
  expired:         { status: 410, message: 'That key has expired and its items were returned to the void.' },
  cancelled:       { status: 410, message: 'That key was cancelled by its owner.' },
  not_yours:       { status: 403, message: 'That key belongs to a different account.' },
  invalid_key:     { status: 400, message: 'Keys look like ABCD-1234.' },
  empty:           { status: 400, message: 'There is nothing to send.' },
  too_large:       { status: 413, message: 'That is too many items for one transfer.' },
  player_blocked:  { status: 403, message: 'This account is blocked from the bridge.' },
  unknown_server:  { status: 400, message: 'Unknown server id.' },
  version_mismatch: {
    status: 409,
    message: 'These items came from a server running a different Minecraft version. Claim with --force to take the risk, or claim from a matching server.',
  },
  awaiting_approval: {
    status: 409,
    message: 'This gift is still waiting for approval on the receiving server.',
  },
  gift_disabled:   { status: 403, message: 'This server does not accept item gifts.' },
  gifts_disabled:  { status: 403, message: 'This server does not allow sending items to other accounts.' },
  not_recipient:   { status: 403, message: 'Only the player this gift is addressed to can approve it.' },
  staff_approval_required: {
    status: 403,
    message: 'This server requires a staff member to approve gifts.',
  },
  already_approved: { status: 409, message: 'This gift has already been approved.' },
  rejected:        { status: 410, message: 'This gift was rejected by the receiving server.' },
  internal:        { status: 500, message: 'The bridge backend hit an unexpected error.' },
};

export function statusFor(code: ErrorCode): number {
  return (ERRORS[code] ?? ERRORS.internal).status;
}

export function messageFor(code: ErrorCode): string {
  return (ERRORS[code] ?? ERRORS.internal).message;
}

export function fail(error: ErrorCode, message?: string): ValidationError {
  return { ok: false, error, message: message ?? messageFor(error) };
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

export function isValidServerId(value: unknown): value is string {
  return typeof value === 'string' && SERVER_ID_RE.test(value);
}

/** Canonical XXXX-XXXX form, or null when the input cannot be a key. */
export function normalizeClaimKey(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const compact = input.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/[ILOU]/g, '0');
  if (compact.length !== 8) return null;
  return `${compact.slice(0, 4)}-${compact.slice(4)}`;
}

export function validatePlayer(input: unknown, field = 'player'): Validation<PlayerRef> {
  if (input === null || typeof input !== 'object') {
    return fail('invalid_request', `"${field}" must be an object with uuid and name.`);
  }
  const { uuid, name } = input as Record<string, unknown>;
  if (!isUuid(uuid)) return fail('invalid_request', `"${field}.uuid" must be a Minecraft UUID.`);
  if (typeof name !== 'string' || !NAME_RE.test(name)) {
    return fail('invalid_request', `"${field}.name" must be a valid Minecraft name.`);
  }
  return { ok: true, value: { uuid: uuid.toLowerCase(), name } };
}


function validateItem(input: unknown, index: number): Validation<ItemDto> {
  if (input === null || typeof input !== 'object') {
    return fail('invalid_request', `items[${index}] must be an object.`);
  }
  const raw = input as Record<string, unknown>;
  const id = raw.id;
  if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) {
    return fail('invalid_request', `items[${index}].id must look like "minecraft:diamond".`);
  }
  const count = Number(raw.count ?? 1);
  if (!Number.isInteger(count) || count < 1 || count > 255) {
    return fail('invalid_request', `items[${index}].count must be 1..255.`);
  }
  const nbt = raw.nbt ?? '';
  if (typeof nbt !== 'string' || nbt.length > 3_000_000 || (nbt !== '' && !BASE64_RE.test(nbt))) {
    return fail('invalid_request', `items[${index}].nbt must be base64.`);
  }
  const slot = raw.slot === undefined ? undefined : Number(raw.slot);
  if (slot !== undefined && (!Number.isInteger(slot) || slot < 0 || slot > 255)) {
    return fail('invalid_request', `items[${index}].slot must be 0..255.`);
  }
  const item: ItemDto = { id, count };
  if (nbt !== '') item.nbt = nbt;
  if (slot !== undefined) item.slot = slot;
  return { ok: true, value: item };
}

export type PayloadSummary = { payload: TransferPayload; itemCount: number; bytes: number };

export function validatePayload(input: unknown): Validation<PayloadSummary> {
  if (input === null || typeof input !== 'object') {
    return fail('invalid_request', '"payload" must be an object.');
  }
  const raw = input as Record<string, unknown>;
  const format = Number(raw.format ?? FORMAT_VERSION);
  if (format !== FORMAT_VERSION) {
    return fail('invalid_request', `Unsupported payload format ${format}; this bridge speaks format ${FORMAT_VERSION}.`);
  }
  if (!Array.isArray(raw.items)) {
    return fail('empty', 'No items were supplied.');
  }
  if (raw.items.length === 0) {
    return fail('empty', 'The container you are sending is empty.');
  }
  if (raw.items.length > HARD_MAX_ITEMS) {
    return fail('too_large', `At most ${HARD_MAX_ITEMS} items can travel in one transfer.`);
  }

  const items: ItemDto[] = [];
  for (let i = 0; i < raw.items.length; i++) {
    const parsed = validateItem(raw.items[i], i);
    if (!parsed.ok) return parsed;
    items.push(parsed.value);
  }

  const payload: TransferPayload = { format: FORMAT_VERSION, items };
  if (typeof raw.mcVersion === 'string' && raw.mcVersion.length <= 32) payload.mcVersion = raw.mcVersion;
  if (Number.isInteger(Number(raw.dataVersion))) payload.dataVersion = Number(raw.dataVersion);
  if (typeof raw.loader === 'string' && raw.loader.length <= 16) payload.loader = raw.loader;

  const bytes = new TextEncoder().encode(JSON.stringify(payload)).length;
  if (bytes > HARD_MAX_PAYLOAD_BYTES) {
    return fail('too_large', 'That transfer is larger than the bridge allows.');
  }
  return { ok: true, value: { payload, itemCount: items.length, bytes } };
}

export type SendRequest = {
  owner: PlayerRef;
  recipient: PlayerRef | null;
  payload: TransferPayload;
  itemCount: number;
  bytes: number;
  note: string | null;
  ttlMinutes: number | null;
};

export function validateSendRequest(body: unknown): Validation<SendRequest> {
  if (body === null || typeof body !== 'object') {
    return fail('invalid_request', 'Body must be a JSON object.');
  }
  const raw = body as Record<string, unknown>;

  const owner = validatePlayer(raw.player ?? raw.owner, 'player');
  if (!owner.ok) return owner;

  let recipient: PlayerRef | null = null;
  if (raw.recipient !== undefined && raw.recipient !== null) {
    const parsed = validatePlayer(raw.recipient, 'recipient');
    if (!parsed.ok) return parsed;
    if (parsed.value.uuid === owner.value.uuid) {
      return fail('invalid_request', 'A gift needs to be addressed to somebody else.');
    }
    recipient = parsed.value;
  }

  const payload = validatePayload(raw.payload);
  if (!payload.ok) return payload;

  let note: string | null = null;
  if (raw.note !== undefined && raw.note !== null) {
    if (typeof raw.note !== 'string' || raw.note.length > HARD_MAX_NOTE) {
      return fail('invalid_request', `"note" must be at most ${HARD_MAX_NOTE} characters.`);
    }
    note = raw.note.trim() || null;
  }

  let ttlMinutes: number | null = null;
  if (raw.ttlMinutes !== undefined && raw.ttlMinutes !== null) {
    const ttl = Number(raw.ttlMinutes);
    if (!Number.isInteger(ttl) || ttl < 5 || ttl > 525_600) {
      return fail('invalid_request', '"ttlMinutes" must be between 5 and 525600.');
    }
    ttlMinutes = ttl;
  }

  return {
    ok: true,
    value: {
      owner: owner.value,
      recipient,
      payload: payload.value.payload,
      itemCount: payload.value.itemCount,
      bytes: payload.value.bytes,
      note,
      ttlMinutes,
    },
  };
}

export type ClaimRequest = {
  player: PlayerRef;
  key: string;
  /** the caller's Minecraft data version, used to refuse mismatched item data */
  dataVersion: number | null;
  allowVersionMismatch: boolean;
};

export function validateClaimRequest(body: unknown): Validation<ClaimRequest> {
  if (body === null || typeof body !== 'object') {
    return fail('invalid_request', 'Body must be a JSON object.');
  }
  const raw = body as Record<string, unknown>;
  const player = validatePlayer(raw.player ?? raw.owner, 'player');
  if (!player.ok) return player;
  const key = normalizeClaimKey(raw.key ?? raw.claimKey);
  if (!key) return fail('invalid_key', 'Keys look like ABCD-1234.');

  let dataVersion: number | null = null;
  if (raw.dataVersion !== undefined && raw.dataVersion !== null) {
    const parsed = Number(raw.dataVersion);
    if (!Number.isInteger(parsed) || parsed < 0) {
      return fail('invalid_request', '"dataVersion" must be a non-negative integer.');
    }
    dataVersion = parsed;
  }

  return {
    ok: true,
    value: {
      player: player.value,
      key,
      dataVersion,
      allowVersionMismatch: raw.allowVersionMismatch === true || raw.force === true,
    },
  };
}

export type ApprovalRequest = {
  player: PlayerRef;
  key: string;
  /** asserted by the game server, which owns its own permission system */
  staff: boolean;
  reason: string | null;
};

/**
 * Approve/reject bodies. `staff` is only a *claim* by the calling server: it is
 * trusted because the server token holder already speaks for its players, but
 * the database still refuses staff approval where the policy demands the
 * recipient and vice versa.
 */
export function validateApprovalRequest(body: unknown): Validation<ApprovalRequest> {
  if (body === null || typeof body !== 'object') {
    return fail('invalid_request', 'Body must be a JSON object.');
  }
  const raw = body as Record<string, unknown>;
  const player = validatePlayer(raw.player ?? raw.owner, 'player');
  if (!player.ok) return player;
  const key = normalizeClaimKey(raw.key ?? raw.claimKey);
  if (!key) return fail('invalid_key', 'Keys look like ABCD-1234.');

  let reason: string | null = null;
  if (raw.reason !== undefined && raw.reason !== null) {
    if (typeof raw.reason !== 'string' || raw.reason.length > HARD_MAX_NOTE) {
      return fail('invalid_request', `"reason" must be at most ${HARD_MAX_NOTE} characters.`);
    }
    reason = raw.reason.trim() || null;
  }

  return {
    ok: true,
    value: { player: player.value, key, staff: raw.staff === true, reason },
  };
}

/** Maps a database outcome string onto the public error vocabulary. */
export function outcomeToError(outcome: string): ErrorCode {
  switch (outcome) {
    case 'not_found': return 'not_found';
    case 'already_claimed': return 'already_claimed';
    case 'expired': return 'expired';
    case 'cancelled': return 'cancelled';
    case 'not_yours': return 'not_yours';
    case 'invalid_key': return 'invalid_key';
    case 'quota_exceeded': return 'quota_exceeded';
    case 'rate_limited': return 'rate_limited';
    case 'player_blocked': return 'player_blocked';
    case 'server_disabled': return 'server_disabled';
    case 'version_mismatch': return 'version_mismatch';
    case 'awaiting_approval': return 'awaiting_approval';
    case 'gift_disabled': return 'gift_disabled';
    case 'gifts_disabled': return 'gifts_disabled';
    case 'not_recipient': return 'not_recipient';
    case 'staff_approval_required': return 'staff_approval_required';
    case 'already_approved': return 'already_approved';
    case 'rejected': return 'rejected';
    case 'empty': return 'empty';
    case 'too_large': return 'too_large';
    default: return 'internal';
  }
}

