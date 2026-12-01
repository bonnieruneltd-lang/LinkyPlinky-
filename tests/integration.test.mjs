import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createBridge } from './lib/bridge.mjs';
import { startPostgrestEmulator, SERVICE_KEY } from './lib/postgrest-emulator.mjs';
import { createBridgeHandler } from '../supabase/functions/bridge/handler.ts';
import { createPostgrestGateway } from '../supabase/functions/bridge/postgrest.ts';

// Full stack: HTTP request -> edge function handler -> PostgREST client ->
// PostgreSQL functions -> response. This is the layer where a renamed SQL
// parameter or a changed return shape actually breaks.

const ALICE = { uuid: '11111111-1111-4111-8111-111111111111', name: 'Alice' };
const BOB = { uuid: '22222222-2222-4222-8222-222222222222', name: 'Bob' };
const STAFF = { uuid: '44444444-4444-4444-8444-444444444444', name: 'Steward' };

const FOLIA_TOKEN = 'tok_folia_aaaaaaaaaaaaaaaaaaaaaaaa';
const FORGE_TOKEN = 'tok_forge_bbbbbbbbbbbbbbbbbbbbbbbb';
const STRICT_TOKEN = 'tok_strict_cccccccccccccccccccccccc';

const PAYLOAD = {
  format: 1,
  mcVersion: '1.21.1',
  dataVersion: 3955,
  loader: 'folia',
  items: [
    { slot: 0, id: 'minecraft:diamond_sword', count: 1, nbt: 'CgA=' },
    { slot: 1, id: 'minecraft:golden_apple', count: 7 },
  ],
};

let db;
let emulator;
let handler;

function call(route, { body, token = FOLIA_TOKEN, server = 'folia-main', method = 'POST' } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (server) headers['x-bridge-server'] = server;
  if (token) headers.authorization = `Bearer ${token}`;
  return handler(new Request(`${emulator.url}/functions/v1/bridge/${route}`, {
    method,
    headers,
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  }));
}

before(async () => {
  db = await createBridge();
  await db.query(`select bridge.register_server('folia-main','Folia','folia',$1)`, [FOLIA_TOKEN]);
  await db.query(`select bridge.register_server('forge-main','Forge','forge',$1)`, [FORGE_TOKEN]);
  await db.query(`select bridge.register_server('strict','Strict','forge',$1, 10, 36, 262144, 10080, 'require_staff')`,
    [STRICT_TOKEN]);

  emulator = await startPostgrestEmulator(db);
  handler = createBridgeHandler({
    gateway: createPostgrestGateway({ url: emulator.url, key: SERVICE_KEY }),
    log: () => {},
  });
});

beforeEach(async () => {
  await db.exec(`truncate bridge.transfers, bridge.events, bridge.players, bridge.trust restart identity cascade;`);
  await db.exec(`update bridge.servers set enabled = true, allow_gifts = true;`);
  await db.exec(`insert into bridge.players (uuid, name) values
      ('11111111-1111-4111-8111-111111111111', 'Alice'),
      ('22222222-2222-4222-8222-222222222222', 'Bob'),
      ('44444444-4444-4444-8444-444444444444', 'Steward')
      on conflict (uuid) do nothing;`);
});

after(async () => {
  await emulator.close();
  await db.close();
});

test('health works through the real client and the real database', async () => {
  const res = await call('health', { method: 'GET', token: '', server: '' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.stats.servers, 3);
});

test('a bad server token is rejected end to end', async () => {
  const res = await call('send', { token: 'not-the-token', body: { player: ALICE, payload: PAYLOAD } });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, 'auth_failed');

  const audit = await db.query(`select count(*)::int as n from bridge.events where action='auth' and outcome='auth_failed'`);
  assert.ok(audit.rows[0].n >= 1, 'the failure is audited');
});

test('self transfer: send, then claim the payload back', async () => {
  const sent = await call('send', { body: { player: ALICE, payload: PAYLOAD } });
  assert.equal(sent.status, 200);
  const { key } = await sent.json();
  assert.match(key, /^[0-9A-Z]{4}-[0-9A-Z]{4}$/);

  const claimed = await call('claim', { server: 'forge-main', token: FORGE_TOKEN, body: { player: ALICE, key, dataVersion: 3955 } });
  assert.equal(claimed.status, 200);
  const body = await claimed.json();
  assert.equal(body.itemCount, 2);
  assert.deepEqual(body.payload.items, PAYLOAD.items);
});


test('a gift needs the recipient acceptance before it can be claimed', async () => {
  const sent = await call('send', { body: { player: ALICE, recipient: BOB, payload: PAYLOAD, note: 'enjoy' } });
  assert.equal(sent.status, 200);
  const { key } = await sent.json();

  const blocked = await call('claim', { server: 'forge-main', token: FORGE_TOKEN, body: { player: BOB, key } });
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).error, 'awaiting_approval');

  const inbox = await call(`inbox?uuid=${BOB.uuid}`, { method: 'GET', server: 'forge-main', token: FORGE_TOKEN });
  const inboxBody = await inbox.json();
  assert.equal(inboxBody.transfers.length, 1);
  assert.equal(inboxBody.transfers[0].state, 'awaiting_approval');
  assert.equal(inboxBody.transfers[0].counterparty, 'Alice');
  assert.equal(inboxBody.transfers[0].requiresApproval, true);

  const approved = await call('approve', { server: 'forge-main', token: FORGE_TOKEN, body: { player: BOB, key } });
  assert.equal(approved.status, 200);
  assert.equal((await approved.json()).policy, 'require_recipient');

  const claimed = await call('claim', { server: 'forge-main', token: FORGE_TOKEN, body: { player: BOB, key, dataVersion: 3955 } });
  assert.equal(claimed.status, 200);
  const body = await claimed.json();
  assert.deepEqual(body.payload.items, PAYLOAD.items);

  const again = await call('claim', { server: 'forge-main', token: FORGE_TOKEN, body: { player: BOB, key } });
  assert.equal(again.status, 409);
  assert.equal((await again.json()).error, 'already_claimed');
});

test('name lookup resolves the recipient for the gift command', async () => {
  const res = await call('players?name=bob', { method: 'GET' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.uuid, BOB.uuid);
  assert.equal(body.name, 'Bob');

  const missing = await call('players?name=Nobody', { method: 'GET' });
  assert.equal(missing.status, 404);
});

test('a require_staff server refuses the recipient but accepts staff', async () => {
  const sent = await call('send', { body: { player: ALICE, recipient: BOB, payload: PAYLOAD } });
  const { key } = await sent.json();

  const byRecipient = await call('approve', { server: 'strict', token: STRICT_TOKEN, body: { player: BOB, key } });
  assert.equal(byRecipient.status, 403);
  assert.equal((await byRecipient.json()).error, 'staff_approval_required');

  const byStaff = await call('approve', {
    server: 'strict', token: STRICT_TOKEN, body: { player: STAFF, key, staff: true },
  });
  assert.equal(byStaff.status, 200);

  const claimed = await call('claim', { server: 'strict', token: STRICT_TOKEN, body: { player: BOB, key, dataVersion: 3955 } });
  assert.equal(claimed.status, 200);

test('rejecting a gift destroys it end to end', async () => {
  const sent = await call('send', { body: { player: ALICE, recipient: BOB, payload: PAYLOAD } });
  const { key } = await sent.json();

  const rejected = await call('reject', {
    server: 'forge-main', token: FORGE_TOKEN, body: { player: BOB, key, reason: 'not now' },
  });
  assert.equal(rejected.status, 200);

  const claimed = await call('claim', { server: 'forge-main', token: FORGE_TOKEN, body: { player: BOB, key } });
  assert.equal(claimed.status, 410);
  assert.equal((await claimed.json()).error, 'rejected');

  const row = await db.query(`select payload, rejection_reason from bridge.transfers where claim_key=$1`, [key]);
  assert.deepEqual(row.rows[0].payload, { purged: true });
  assert.equal(row.rows[0].rejection_reason, 'not now');
});

test('a third account cannot approve or claim somebody else gift', async () => {
  const sent = await call('send', { body: { player: ALICE, recipient: BOB, payload: PAYLOAD } });
  const { key } = await sent.json();

  const approve = await call('approve', { server: 'forge-main', token: FORGE_TOKEN, body: { player: STAFF, key } });
  assert.equal(approve.status, 403);
  assert.equal((await approve.json()).error, 'not_recipient');

  const claim = await call('claim', { server: 'forge-main', token: FORGE_TOKEN, body: { player: STAFF, key } });
  assert.equal(claim.status, 403);
});

test('gifts from a server that forbids them are refused end to end', async () => {
  await db.query(`update bridge.servers set allow_gifts = false where id = 'folia-main'`);
  try {
    const res = await call('send', { body: { player: ALICE, recipient: BOB, payload: PAYLOAD } });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error, 'gifts_disabled');
  } finally {
    await db.query(`update bridge.servers set allow_gifts = true where id = 'folia-main'`);
  }
});

test('one acceptance makes the pair mutually transferable in both directions', async () => {
  // Alice gifts Bob; Bob accepts on the forge server.
  const sent = await call('send', { body: { player: ALICE, recipient: BOB, payload: PAYLOAD } });
  const { key, requiresApproval } = await sent.json();
  assert.equal(requiresApproval, true, 'the first gift needs acceptance');

  const accepted = await call('approve', { server: 'forge-main', token: FORGE_TOKEN, body: { player: BOB, key } });
  assert.equal(accepted.status, 200);

  // Reverse direction: Bob gifts Alice and Alice claims with NO accept step.
  const back = await call('send', { server: 'forge-main', token: FORGE_TOKEN, body: { player: BOB, recipient: ALICE, payload: PAYLOAD } });
  assert.equal(back.status, 200);
  const { key: backKey, requiresApproval: backNeeds } = await back.json();
  assert.equal(backNeeds, false, 'mutual trust skips the reverse approval');

  const claimed = await call('claim', { server: 'folia-main', token: FOLIA_TOKEN, body: { player: ALICE, key: backKey, dataVersion: 3955 } });
  assert.equal(claimed.status, 200, 'the reverse claim succeeds with no approval in between');
  assert.equal((await claimed.json()).itemCount, 2);

  // Revoking returns the pair to the approval gate.
  const untrust = await call('untrust', { server: 'folia-main', token: FOLIA_TOKEN, body: { player: ALICE, otherUuid: BOB.uuid } });
  assert.equal(untrust.status, 200);

  const gated = await call('send', { body: { player: ALICE, recipient: BOB, payload: PAYLOAD } });
  assert.equal((await gated.json()).requiresApproval, true, 'after untrust, approval is required again');
});

});
