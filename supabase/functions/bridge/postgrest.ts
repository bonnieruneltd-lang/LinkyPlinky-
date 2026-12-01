/**
 * ItemBridge :: minimal PostgREST client.
 *
 * Every call goes through the `bridge` schema with the service credential,
 * which lives only inside the edge function environment. Game servers never
 * see this key: they authenticate with their own per-server token.
 *
 * Note: the error class is declared before the type aliases on purpose. Files
 * that begin with `export type ...` are ambiguous to syntax-detection based
 * runtimes (strip-only TypeScript in Node), which would otherwise treat this as
 * CommonJS.
 */

export class GatewayError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export type ServerRow = {
  id: string;
  display_name: string;
  loader: string;
  enabled: boolean;
  max_pending: number;
  max_items: number;
  max_payload_bytes: number;
  transfer_ttl_minutes: number;
};

export type CreateResult = {
  outcome: string;
  claim_key: string | null;
  transfer_id: string | null;
  expires_at: string | null;
  pending: number;
  /** false when the two accounts already trust each other */
  requires_approval: boolean;
};

export type TrustRow = { other_uuid: string; other_name: string; created_at: string; expires_at: string };

export type ClaimResult = {
  outcome: string;
  transfer_id: string | null;
  claim_key: string | null;
  payload: unknown;
  item_count: number | null;
  minecraft_version: string | null;
  data_version: number | null;
  expires_at: string | null;
};

export type InboxRow = {
  claim_key: string;
  transfer_id: string;
  direction: 'outgoing' | 'incoming';
  state: 'pending' | 'approved' | 'awaiting_approval';
  requires_approval: boolean;
  counterparty: string;
  source_server: string;
  item_count: number;
  note: string | null;
  created_at: string;
  expires_at: string;
  expires_in_seconds: number;
};

export type PlayerLookup = { player_uuid: string; player_name: string; seen_at: string };


export type Gateway = {
  authenticateServer(serverId: string, token: string): Promise<ServerRow>;
  createTransfer(args: {
    server: string; owner: string; ownerName: string;
    recipient: string | null; recipientName: string | null;
    payload: unknown; itemCount: number; bytes: number;
    note: string | null; mcVersion: string | null; dataVersion: number | null;
    ttlMinutes: number | null;
  }): Promise<CreateResult>;
  claimTransfer(args: {
    server: string; claimer: string; claimerName: string; key: string;
    dataVersion: number | null; allowVersionMismatch: boolean;
  }): Promise<ClaimResult>;
  cancelTransfer(args: {
    server: string; actor: string; key: string;
  }): Promise<{ outcome: string; transfer_id: string | null }>;
  approveTransfer(args: {
    server: string; actor: string; actorName: string; key: string; staff: boolean;
  }): Promise<{ outcome: string; transfer_id: string | null; claim_key: string | null; policy: string | null }>;
  rejectTransfer(args: {
    server: string; actor: string; actorName: string; key: string; staff: boolean; reason: string | null;
  }): Promise<{ outcome: string; transfer_id: string | null }>;
  resolvePlayer(args: { name: string }): Promise<PlayerLookup[]>;
  untrust(args: { player: string; other: string }): Promise<boolean>;
  listTrust(args: { uuid: string }): Promise<TrustRow[]>;
  listTransfers(args: { server: string; uuid: string; limit: number }): Promise<InboxRow[]>;
  logEvent(args: {
    actor: string | null; server: string; action: string; outcome: string;
    key?: string | null; transferId?: string | null; detail?: unknown;
  }): Promise<void>;
  health(): Promise<unknown>;
};

function readEnv(name: string): string | undefined {
  const deno = (globalThis as { Deno?: { env: { get(key: string): string | undefined } } }).Deno;
  if (deno?.env) return deno.env.get(name);
  const proc = (globalThis as { process?: { env: Record<string, string | undefined> } }).process;
  return proc?.env?.[name];
}

export function resolveConfig(overrides?: { url?: string; key?: string }): { url: string; key: string } {
  const url = overrides?.url ?? readEnv('SUPABASE_URL') ?? readEnv('BRIDGE_SUPABASE_URL');
  const key = overrides?.key
    ?? readEnv('SUPABASE_SERVICE_ROLE_KEY')
    ?? readEnv('SUPABASE_SECRET_KEY')
    ?? readEnv('BRIDGE_SUPABASE_SECRET_KEY');

  if (!url) throw new Error('SUPABASE_URL is not configured for the bridge function.');
  if (!key) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured for the bridge function.');
  return { url: url.replace(/\/+$/, ''), key };
}


export function createPostgrestGateway(config = resolveConfig()): Gateway {
  async function rpc<T>(fn: string, params: Record<string, unknown>): Promise<T> {
    const response = await fetch(`${config.url}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        apikey: config.key,
        authorization: `Bearer ${config.key}`,
        'accept-profile': 'bridge',
        'content-profile': 'bridge',
      },
      body: JSON.stringify(params),
    });

    const text = await response.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }

    if (!response.ok) {
      const err = body as { code?: string; message?: string } | null;
      const message = err?.message ?? `bridge rpc ${fn} failed with HTTP ${response.status}`;
      if (err?.code === 'PGRST106') {
        throw new GatewayError(
          'PGRST106',
          'The `bridge` schema is not exposed to the API. Add it under Project Settings -> API -> Exposed schemas.',
        );
      }
      throw new GatewayError(err?.code ?? `HTTP_${response.status}`, message);
    }
    return body as T;
  }

  return {
    async authenticateServer(serverId, token) {
      try {
        const rows = await rpc<ServerRow[]>('authenticate_server', { p_server: serverId, p_token: token });
        if (!rows?.length) throw new GatewayError('BRIDGE_AUTH_FAILED', 'Server token rejected.');
        return rows[0];
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (/BRIDGE_AUTH_FAILED|BRIDGE_MISSING_CREDENTIALS/.test(message)) {
          throw new GatewayError('BRIDGE_AUTH_FAILED', 'Server token rejected.');
        }
        if (/BRIDGE_SERVER_DISABLED/.test(message)) {
          throw new GatewayError('server_disabled', 'This server has been disabled in the bridge.');
        }
        throw err;
      }
    },

    async createTransfer(args) {
      const rows = await rpc<CreateResult[]>('create_transfer', {
        p_server: args.server,
        p_owner: args.owner,
        p_owner_name: args.ownerName,
        p_recipient: args.recipient,
        p_recipient_name: args.recipientName,
        p_payload: args.payload,
        p_item_count: args.itemCount,
        p_payload_bytes: args.bytes,
        p_note: args.note,
        p_mc_version: args.mcVersion,
        p_data_version: args.dataVersion,
        p_ttl_minutes: args.ttlMinutes,
      });
      return rows[0];
    },

    async claimTransfer(args) {
      const rows = await rpc<ClaimResult[]>('claim_transfer', {
        p_server: args.server,
        p_claimer: args.claimer,
        p_claimer_name: args.claimerName,
        p_claim_key: args.key,
        p_data_version: args.dataVersion,
        p_allow_mismatch: args.allowVersionMismatch,
      });
      return rows[0];
    },

    async cancelTransfer(args) {
      const rows = await rpc<{ outcome: string; transfer_id: string | null }[]>('cancel_transfer', {
        p_server: args.server,
        p_actor: args.actor,
        p_claim_key: args.key,
      });
      return rows[0];
    },

    async approveTransfer(args) {
      const rows = await rpc<{ outcome: string; transfer_id: string | null; claim_key: string | null; policy: string | null }[]>(
        'approve_transfer',
        {
          p_server: args.server,
          p_actor: args.actor,
          p_actor_name: args.actorName,
          p_claim_key: args.key,
          p_is_staff: args.staff,
        },
      );
      return rows[0];
    },

    async rejectTransfer(args) {
      const rows = await rpc<{ outcome: string; transfer_id: string | null }[]>('reject_transfer', {
        p_server: args.server,
        p_actor: args.actor,
        p_actor_name: args.actorName,
        p_claim_key: args.key,
        p_is_staff: args.staff,
        p_reason: args.reason,
      });
      return rows[0];
    },

    async resolvePlayer(args) {
      return rpc<PlayerLookup[]>('resolve_player', { p_name: args.name });
    },

    async untrust(args) {
      return rpc<boolean>('revoke_trust', { p_actor: args.player, p_other: args.other });
    },

    async listTrust(args) {
      return rpc<TrustRow[]>('list_trust', { p_uuid: args.uuid });
    },

    async listTransfers(args) {
      return rpc<InboxRow[]>('list_transfers', {
        p_server: args.server,
        p_uuid: args.uuid,
        p_limit: args.limit,
      });
    },

    async logEvent(args) {
      try {
        await rpc<null>('log_event', {
          p_actor: args.actor,
          p_server: args.server,
          p_action: args.action,
          p_outcome: args.outcome,
          p_key: args.key ?? null,
          p_transfer: args.transferId ?? null,
          p_detail: args.detail ?? null,
        });
      } catch {
        // auditing must never break a transfer
      }
    },

    async health() {
      return rpc<unknown>('health', {});
    },
  };
}
