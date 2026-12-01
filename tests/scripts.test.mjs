import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS = join(REPO_ROOT, 'scripts');

/** A tiny PostgREST stand-in that records what the scripts send. */
function startFakePostgrest() {
  const calls = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    calls.push({ method: req.method, url: req.url, headers: req.headers, body });

    const finish = (status, payload) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(payload === undefined ? '' : JSON.stringify(payload));
    };

    if (req.url === '/rest/v1/rpc/health') {
      return finish(200, { stats: { servers: 2, pending: 0 } });
    }
    if (req.url.startsWith('/rest/v1/rpc/authenticate_server')) {
      return finish(400, { code: 'P0001', message: 'BRIDGE_AUTH_FAILED' });
    }
    if (req.url.startsWith('/rest/v1/rpc/list_transfers')) {
      return finish(200, []);
    }
    if (req.url.startsWith('/rest/v1/rpc/claim_transfer')
      || req.url.startsWith('/rest/v1/rpc/cancel_transfer')) {
      return finish(400, { code: 'P0001', message: 'BRIDGE_UNKNOWN_SERVER' });
    }
    if (req.url.startsWith('/rest/v1/rpc/register_server')) {
      if (body && typeof body.p_token === 'string' && body.p_token.length < 24) {
        return finish(400, { code: 'P0001', message: 'BRIDGE_WEAK_TOKEN' });
      }
      return finish(204);
    }
    if (req.url.startsWith('/rest/v1/servers')) {
      return finish(200, [
        { id: 'folia-main', loader: 'folia', enabled: true, last_seen_at: new Date().toISOString() },
        { id: 'forge-main', loader: 'forge', enabled: true, last_seen_at: null },
      ]);
    }
    if (req.url.startsWith('/rest/v1/')) {
      return finish(200, []);
    }
    return finish(404, { code: 'PGRST404', message: 'not found' });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        port,
        url: `http://127.0.0.1:${port}`,
        calls,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

function runScript(name, args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(SCRIPTS, name), ...args], {
      env: { ...process.env, SUPABASE_URL: '', SUPABASE_SECRET_KEY: '', ...env },
      cwd: REPO_ROOT,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

let fake;

before(async () => {
  fake = await startFakePostgrest();
});

after(async () => {
  await fake.close();
});

test('register-server mints a token and prints both config snippets', async () => {
  fake.calls.length = 0;
  const result = await runScript('register-server.mjs',
    ['--id', 'folia-main', '--loader', 'folia', '--name', 'Folia Main'],
    { SUPABASE_URL: fake.url, SUPABASE_SECRET_KEY: 'sb_secret_test_key_for_unit_tests' });

  assert.equal(result.code, 0, result.stderr);

  const call = fake.calls.find((c) => c.url === '/rest/v1/rpc/register_server');
  assert.ok(call, 'register_server must be called');
  assert.equal(call.headers['content-profile'], 'bridge', 'must target the bridge schema');
  assert.equal(call.headers.apikey, 'sb_secret_test_key_for_unit_tests');
  assert.equal(call.body.p_id, 'folia-main');
  assert.equal(call.body.p_loader, 'folia');
  assert.equal(call.body.p_display_name, 'Folia Main');
  assert.ok(call.body.p_token.length >= 24, 'token must be long enough for the DB check');
  assert.equal(call.body.p_gift_policy, 'require_recipient', 'the safe default is used when not specified');
  assert.equal(call.body.p_allow_gifts, true);
  assert.equal(call.body.p_trust_minutes, 10080, 'mutual trust defaults to the 7 day window');

  assert.match(result.stdout, /brg_foliamain_[0-9a-f]{48}/, 'token is printed once');
  assert.match(result.stdout, /plugins\/ItemBridge\/config\.yml/);
  assert.match(result.stdout, /itembridge-server\.toml/);
  assert.match(result.stdout, /functions\/v1\/bridge/);
});

test('register-server emits json when asked', async () => {
  const result = await runScript('register-server.mjs', ['--id', 'forge-main', '--loader', 'forge', '--json'],
    { SUPABASE_URL: fake.url, SUPABASE_SECRET_KEY: 'sb_secret_test_key_for_unit_tests' });
  assert.equal(result.code, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.serverId, 'forge-main');
  assert.ok(parsed.token.startsWith('brg_forgemain_'));
  assert.ok(parsed.endpoint.endsWith('/functions/v1/bridge'));
});

test('register-server accepts a gift policy and can forbid sending gifts', async () => {
  fake.calls.length = 0;
  const result = await runScript('register-server.mjs',
    ['--id', 'forge-main', '--loader', 'forge', '--gift-policy', 'require_staff', '--no-gifts-sent', '--trust-minutes', '60'],
    { SUPABASE_URL: fake.url, SUPABASE_SECRET_KEY: 'sb_secret_test_key_for_unit_tests' });

  assert.equal(result.code, 0, result.stderr);
  const call = fake.calls.find((c) => c.url === '/rest/v1/rpc/register_server');
  assert.equal(call.body.p_gift_policy, 'require_staff');
  assert.equal(call.body.p_allow_gifts, false);
  assert.equal(call.body.p_trust_minutes, 60);
  assert.match(result.stdout, /gift policy : require_staff \(this server may not send gifts\)/);
  assert.match(result.stdout, /trust window: 60 minutes/);
});

test('register-server rejects an unknown gift policy', async () => {
  const result = await runScript('register-server.mjs', ['--id', 'forge-main', '--gift-policy', 'yolo'],
    { SUPABASE_URL: fake.url, SUPABASE_SECRET_KEY: 'sb_secret_test_key_for_unit_tests' });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /--gift-policy must be one of/);
});

test('register-server refuses an invalid server id', async () => {
  const result = await runScript('register-server.mjs', ['--id', 'Not Valid!'],
    { SUPABASE_URL: fake.url, SUPABASE_SECRET_KEY: 'sb_secret_test_key_for_unit_tests' });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /--id is required/);
});

test('register-server reports an unreachable backend instead of crashing', async () => {
  const result = await runScript('register-server.mjs', ['--id', 'folia-main'],
    { SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SECRET_KEY: 'sb_secret_test_key_for_unit_tests' });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /could not register/);
});

test('doctor reports a healthy backend', async () => {
  fake.calls.length = 0;
  const result = await runScript('doctor.mjs', [],
    { SUPABASE_URL: fake.url, SUPABASE_SECRET_KEY: 'sb_secret_test_key_for_unit_tests' });

  assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /All checks passed/);
  assert.match(result.stdout, /bridge\.servers/);
  assert.match(result.stdout, /bridge\.claim_transfer\(\)/);
  assert.match(result.stdout, /folia-main \(folia\)/);
  assert.match(result.stdout, /forge-main \(forge\).*last seen never/s);

  const probed = fake.calls.filter((c) => c.url.includes('/rpc/')).map((c) => c.url);
  for (const fn of ['health', 'authenticate_server', 'list_transfers', 'claim_transfer', 'cancel_transfer', 'register_server']) {
    assert.ok(probed.some((url) => url.includes(fn)), `doctor must probe ${fn}`);
  }
});

test('doctor fails loudly when the backend is unreachable', async () => {
  const result = await runScript('doctor.mjs', [],
    { SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SECRET_KEY: 'sb_secret_test_key_for_unit_tests' });
  assert.equal(result.code, 1);
  assert.match(result.stdout, /problem\(s\) need attention/);
});

test('no script ever echoes a secret key', async () => {
  const result = await runScript('doctor.mjs', [], { SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SECRET_KEY: '' });
  // Match the *shape* of a secret key rather than any particular value, so this
  // test never has to embed a real credential.
  const secretShape = /sb_(secret|publishable)_[A-Za-z0-9_-]{16,}/;
  assert.ok(!secretShape.test(result.stdout), 'stdout must not contain a secret key');
  assert.ok(!secretShape.test(result.stderr), 'stderr must not contain a secret key');
});
