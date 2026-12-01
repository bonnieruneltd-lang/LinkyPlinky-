/**
 * ItemBridge :: HTTP handler.
 *
 * Deliberately framework free (standard Request/Response) so the same file runs
 * inside the Supabase edge runtime, under `deno run`, and in Node for tests.
 */

import {
  normalizeClaimKey,
  outcomeToError,
  statusFor,
  messageFor,
  validateClaimRequest,
  validateApprovalRequest,
  validatePlayer,
  validateSendRequest,
  isUuid,
  type ErrorCode,
} from './core.ts';
import type { Gateway } from './postgrest.ts';

export const BRIDGE_VERSION = '1.0.0';

const CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, x-bridge-server, x-bridge-token',
  'access-control-max-age': '86400',
};

const MAX_BODY_BYTES = 6 * 1024 * 1024;

export type HandlerDeps = {
  gateway: Gateway;
  /** injection point for tests */
  log?: (message: string, extra?: unknown) => void;
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'x-bridge-version': BRIDGE_VERSION, ...CORS },
  });
}

function errorResponse(code: ErrorCode, message?: string): Response {
  return json(statusFor(code), {
    ok: false,
    error: code,
    message: message ?? messageFor(code),
  });
}

/** Picks the route segment that follows the function name: .../bridge/<route> */
function routeOf(request: Request): { route: string; url: URL } {
  const url = new URL(request.url);
  const segments = url.pathname.split('/').filter(Boolean);
  const index = segments.lastIndexOf('bridge');
  const route = index >= 0 ? (segments[index + 1] ?? '') : (segments[segments.length - 1] ?? '');
  return { route, url };
}

function credentials(request: Request): { serverId: string; token: string } {
  const header = request.headers.get('x-bridge-server') ?? '';
  const direct = request.headers.get('x-bridge-token') ?? '';
  const auth = request.headers.get('authorization') ?? '';
  const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  return { serverId: header.trim().toLowerCase(), token: bearer || direct.trim() };
}

async function readJson(request: Request): Promise<unknown> {
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw new Error('BODY_TOO_LARGE');
  if (!text.trim()) return null;
  return JSON.parse(text);
}


export function createBridgeHandler(deps: HandlerDeps) {
  const { gateway } = deps;
  const log = deps.log ?? (() => {});

  return async function handle(request: Request): Promise<Response> {
    const { route, url } = routeOf(request);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS });
    }

    // ---- health ----------------------------------------------------------
    if (route === 'health' || route === '') {
      try {
        const stats = await gateway.health();
        return json(200, { ok: true, version: BRIDGE_VERSION, stats });
      } catch (err) {
        log('health failed', err);
        return errorResponse('internal');
      }
    }

    // ---- everything below needs a server credential ----------------------
    const { serverId, token } = credentials(request);
    if (!serverId || !token) {
      return errorResponse('auth_failed', 'Send X-Bridge-Server and Authorization: Bearer <server token>.');
    }

    try {
      await gateway.authenticateServer(serverId, token);
    } catch (err) {
      const code = (err as { code?: string }).code === 'server_disabled' ? 'server_disabled' : 'auth_failed';
      await gateway.logEvent({ actor: null, server: serverId, action: 'auth', outcome: code });
      return errorResponse(code);
    }

    try {
      switch (route) {
        case 'send':
          return await handleSend(gateway, serverId, request);
        case 'claim':
          return await handleClaim(gateway, serverId, request);
        case 'cancel':
          return await handleCancel(gateway, serverId, request);
        case 'approve':
          return await handleApprove(gateway, serverId, request);
        case 'reject':
          return await handleReject(gateway, serverId, request);
        case 'players':
          return await handlePlayerLookup(gateway, url);
        case 'trust':
          return await handleTrustList(gateway, url);
        case 'untrust':
          return await handleUntrust(gateway, serverId, request);
        case 'inbox':
          return await handleInbox(gateway, serverId, url);
        default:
          return errorResponse('invalid_request', `Unknown route "${route}".`);
      }
    } catch (err) {
      if (err instanceof Error && err.message === 'BODY_TOO_LARGE') {
        return errorResponse('too_large', 'The request body is too large.');
      }
      if (err instanceof SyntaxError) {
        return errorResponse('invalid_request', 'Body is not valid JSON.');
      }
      const message = err instanceof Error ? err.message : String(err);
      if (/PGRST106/.test(message)) {
        return errorResponse('internal', message);
      }
      log('unhandled bridge error', err);
      return errorResponse('internal');
    }
  };
}


async function handleSend(gateway: Gateway, serverId: string, request: Request): Promise<Response> {
  const parsed = validateSendRequest(await readJson(request));
  if (!parsed.ok) return errorResponse(parsed.error, parsed.message);
  const send = parsed.value;

  const result = await gateway.createTransfer({
    server: serverId,
    owner: send.owner.uuid,
    ownerName: send.owner.name,
    recipient: send.recipient?.uuid ?? null,
    recipientName: send.recipient?.name ?? null,
    payload: send.payload,
    itemCount: send.itemCount,
    bytes: send.bytes,
    note: send.note,
    mcVersion: send.payload.mcVersion ?? null,
    dataVersion: send.payload.dataVersion ?? null,
    ttlMinutes: send.ttlMinutes,
  });

  if (result.outcome !== 'created') {
    return errorResponse(outcomeToError(result.outcome));
  }
  return json(200, {
    ok: true,
    key: result.claim_key,
    transferId: result.transfer_id,
    expiresAt: result.expires_at,
    itemCount: send.itemCount,
    pending: result.pending,
    requiresApproval: result.requires_approval !== false,
  });
}

async function handleClaim(gateway: Gateway, serverId: string, request: Request): Promise<Response> {
  const parsed = validateClaimRequest(await readJson(request));
  if (!parsed.ok) return errorResponse(parsed.error, parsed.message);
  const { player, key, dataVersion, allowVersionMismatch } = parsed.value;

  const result = await gateway.claimTransfer({
    server: serverId,
    claimer: player.uuid,
    claimerName: player.name,
    key,
    dataVersion,
    allowVersionMismatch,
  });

  if (result.outcome !== 'claimed') {
    return errorResponse(outcomeToError(result.outcome));
  }

  // Defence in depth: the database already checks ownership, but a malformed
  // payload must never reach a player's inventory half-applied.
  const payload = result.payload as { items?: unknown[]; mcVersion?: string; dataVersion?: number } | null;
  if (!payload || !Array.isArray(payload.items)) {
    return errorResponse('internal', 'The stored payload was unreadable; an operator has to refund it manually.');
  }

  return json(200, {
    ok: true,
    key: normalizeClaimKey(key),
    transferId: result.transfer_id,
    itemCount: payload.items.length,
    mcVersion: payload.mcVersion ?? result.minecraft_version ?? null,
    dataVersion: payload.dataVersion ?? result.data_version ?? null,
    payload,
  });
}

async function handleCancel(gateway: Gateway, serverId: string, request: Request): Promise<Response> {
  const parsed = validateClaimRequest(await readJson(request));
  if (!parsed.ok) return errorResponse(parsed.error, parsed.message);

  const result = await gateway.cancelTransfer({
    server: serverId,
    actor: parsed.value.player.uuid,
    key: parsed.value.key,
  });
  if (result.outcome !== 'cancelled') {
    return errorResponse(outcomeToError(result.outcome));
  }
  return json(200, { ok: true, key: parsed.value.key });
}

async function handleInbox(gateway: Gateway, serverId: string, url: URL): Promise<Response> {
  const uuid = url.searchParams.get('uuid') ?? '';
  if (!isUuid(uuid)) {
    return errorResponse('invalid_request', 'Query parameter "uuid" must be a Minecraft UUID.');
  }
  const rawLimit = Number(url.searchParams.get('limit') ?? 20);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 100) : 20;

  const rows = await gateway.listTransfers({ server: serverId, uuid: uuid.toLowerCase(), limit });

  return json(200, {
    ok: true,
    transfers: rows.map((row) => ({
      key: row.claim_key,
      transferId: row.transfer_id,
      direction: row.direction,
      state: row.state,
      requiresApproval: row.requires_approval,
      counterparty: row.counterparty,
      sourceServer: row.source_server,
      itemCount: row.item_count,
      note: row.note,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      expiresInSeconds: row.expires_in_seconds,
    })),
  });
}

async function handleApprove(gateway: Gateway, serverId: string, request: Request): Promise<Response> {
  const parsed = validateApprovalRequest(await readJson(request));
  if (!parsed.ok) return errorResponse(parsed.error, parsed.message);
  const { player, key, staff } = parsed.value;

  const result = await gateway.approveTransfer({
    server: serverId,
    actor: player.uuid,
    actorName: player.name,
    key,
    staff,
  });

  if (result.outcome !== 'approved') {
    return errorResponse(outcomeToError(result.outcome));
  }
  return json(200, { ok: true, key, policy: result.policy, approvedBy: staff ? 'staff' : 'recipient' });
}

async function handleReject(gateway: Gateway, serverId: string, request: Request): Promise<Response> {
  const parsed = validateApprovalRequest(await readJson(request));
  if (!parsed.ok) return errorResponse(parsed.error, parsed.message);
  const { player, key, staff, reason } = parsed.value;

  const result = await gateway.rejectTransfer({
    server: serverId,
    actor: player.uuid,
    actorName: player.name,
    key,
    staff,
    reason,
  });

  if (result.outcome !== 'rejected') {
    return errorResponse(outcomeToError(result.outcome));
  }
  return json(200, { ok: true, key });
}

/**
 * Name -> UUID resolution for gifts. Only accounts the bridge has already seen
 * are returned, which keeps the plugin/mod away from Mojang's rate limited API
 * and stops the endpoint from being a general purpose name lookup service.
 */
async function handlePlayerLookup(gateway: Gateway, url: URL): Promise<Response> {
  const name = (url.searchParams.get('name') ?? '').trim();
  if (!/^[A-Za-z0-9_.-]{1,16}$/.test(name)) {
    return errorResponse('invalid_request', 'Query parameter "name" must be a Minecraft name.');
  }
  const rows = await gateway.resolvePlayer({ name });
  if (!rows || rows.length === 0) {
    return errorResponse('not_found', 'That account has not used the bridge yet, so it cannot be addressed.');
  }
  return json(200, {
    ok: true,
    uuid: rows[0].player_uuid,
    name: rows[0].player_name,
    lastSeenAt: rows[0].seen_at,
  });
}

/**
 * Mutual trust: a pair that has approved each other moves items both ways.
 * `GET /trust?uuid=` lists them, `POST /untrust` revokes one.
 */
async function handleTrustList(gateway: Gateway, url: URL): Promise<Response> {
  const uuid = url.searchParams.get('uuid') ?? '';
  if (!isUuid(uuid)) {
    return errorResponse('invalid_request', 'Query parameter "uuid" must be a Minecraft UUID.');
  }
  const rows = await gateway.listTrust({ uuid: uuid.toLowerCase() });
  return json(200, {
    ok: true,
    trusted: (rows ?? []).map((row) => ({
      uuid: row.other_uuid,
      name: row.other_name,
      since: row.created_at,
      expiresAt: row.expires_at,
    })),
  });
}

async function handleUntrust(gateway: Gateway, serverId: string, request: Request): Promise<Response> {
  const raw = await readJson(request);
  if (raw === null || typeof raw !== 'object') {
    return errorResponse('invalid_request', 'Body must be a JSON object.');
  }
  const body = raw as Record<string, unknown>;
  const player = validatePlayer(body.player, 'player');
  if (!player.ok) return errorResponse(player.error, player.message);

  const other = body.other as Record<string, unknown> | undefined;
  const otherUuid = typeof other?.uuid === 'string' ? other.uuid : body.otherUuid;
  if (!isUuid(otherUuid)) {
    return errorResponse('invalid_request', '"other.uuid" must be a Minecraft UUID.');
  }

  const removed = await gateway.untrust({ player: player.value.uuid, other: otherUuid.toLowerCase() });
  await gateway.logEvent({
    actor: player.value.uuid,
    server: serverId,
    action: 'untrust',
    outcome: removed ? 'allowed' : 'noop',
    detail: { other: otherUuid.toLowerCase() },
  });

  return json(200, { ok: true, removed });
}
