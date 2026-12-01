// A small PostgREST stand-in that speaks to the real PGlite database.
//
// It exists so the *actual* edge-function gateway (supabase/functions/bridge/
// postgrest.ts) can be exercised against the *actual* SQL functions. Unit tests
// with a fake gateway cannot catch a mismatched parameter name such as
// `p_is_staff` vs `p_staff`; this can.
import { createServer } from 'node:http';

export const SERVICE_KEY = 'sb_secret_integration_test_key';

export function startPostgrestEmulator(db) {
  const calls = [];

  const finish = (res, status, payload) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(payload === undefined ? '' : JSON.stringify(payload));
  };

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      return finish(res, 400, { code: 'PGRST100', message: 'invalid json' });
    }
    calls.push({ method: req.method, url: req.url, headers: req.headers, body });

    // PostgREST requires the API key on every call.
    const presented = req.headers.apikey ?? (req.headers.authorization ?? '').replace(/^Bearer /i, '');
    if (presented !== SERVICE_KEY) {
      return finish(res, 401, { code: 'PGRST301', message: 'JWT could not be verified' });
    }
    if (req.headers['content-profile'] && req.headers['content-profile'] !== 'bridge') {
      return finish(res, 406, { code: 'PGRST106', message: 'The schema must be one of the following: bridge' });
    }

    const rpc = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(req.url ?? '');
    if (rpc && req.method === 'POST') {
      return callFunction(db, rpc[1], body ?? {}, res, finish);
    }

    const table = /^\/rest\/v1\/([a-z_]+)\?(.*)$/.exec(req.url ?? '');
    if (table && req.method === 'GET') {
      try {
        const { rows } = await db.query(`select * from bridge.${table[1]}`);
        return finish(res, 200, rows);
      } catch (error) {
        return finish(res, 400, { code: 'PGRST205', message: error.message });
      }
    }

    return finish(res, 404, { code: 'PGRST404', message: 'not found' });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        calls,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

async function callFunction(db, name, body, res, finish) {
  const { rows: meta } = await db.query(
    `select p.proargnames as names,
            p.prorettype = 'void'::regtype as returns_void,
            p.proretset as returns_set
       from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'bridge' and p.proname = $1`,
    [name],
  );
  if (meta.length === 0) {
    return finish(res, 404, { code: 'PGRST202', message: `Could not find the function public.${name}` });
  }
  if (meta.length > 1) {
    return finish(res, 300, { code: 'PGRST203', message: `Could not choose the best candidate function for ${name}` });
  }

  // Only send the arguments the caller actually provided, so SQL defaults apply.
  const names = meta[0].names ?? [];
  const used = names.filter((n) => Object.prototype.hasOwnProperty.call(body, n));

  const values = used.map((n) => body[n]);
  const call = used.map((n, i) => `${n} => $${i + 1}`).join(', ');
  const sql = `select * from bridge.${name}(${call})`;

  try {
    const { rows } = await db.query(sql, values);
    if (meta[0].returns_void) {
      res.writeHead(204);
      return res.end();
    }
    // PostgREST returns the bare value for scalar functions and an array for
    // set-returning ones.
    if (!meta[0].returns_set) {
      return finish(res, 200, rows.length ? Object.values(rows[0])[0] : null);
    }
    return finish(res, 200, rows);
  } catch (error) {
    const message = String(error.message ?? error);
    // PGlite surfaces the RAISE message; PostgREST wraps it in a JSON error.
    return finish(res, 400, { code: 'P0001', message, details: null, hint: null });
  }
}
