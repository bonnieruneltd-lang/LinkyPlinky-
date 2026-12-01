/**
 * ItemBridge :: edge function entry point (Deno / Supabase Edge Runtime).
 *
 *   supabase functions deploy bridge --no-verify-jwt
 *
 * The function is deployed with JWT verification disabled on purpose: game
 * servers cannot mint Supabase JWTs. Instead every request carries the
 * per-server bridge token, which is checked against a SHA-256 hash in the
 * database before anything else happens, and the Supabase secret key never
 * leaves this process.
 */
import { createBridgeHandler } from './handler.ts';
import { createPostgrestGateway } from './postgrest.ts';

type Handler = (request: Request) => Promise<Response>;

let cached: Handler | null = null;

function getHandler(): Handler {
  if (!cached) {
    cached = createBridgeHandler({
      gateway: createPostgrestGateway(),
      log: (message, extra) => console.error('[bridge]', message, extra ?? ''),
    });
  }
  return cached;
}

const serve = (globalThis as {
  Deno?: { serve: (handler: (request: Request) => Promise<Response>) => unknown };
}).Deno?.serve;

if (serve) {
  serve(async (request: Request) => {
    try {
      return await getHandler()(request);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[bridge] startup failure:', message);
      return new Response(
        JSON.stringify({ ok: false, error: 'internal', message: `Bridge is not configured: ${message}` }),
        { status: 500, headers: { 'content-type': 'application/json' } },
      );
    }
  });
} else {
  console.error('[bridge] Deno.serve is unavailable; this entry point expects the Supabase Edge Runtime.');
}

export { createBridgeHandler };
