import test from 'node:test';
import assert from 'node:assert/strict';
import { createBridgeHandler } from '../supabase/functions/bridge/handler.ts';

const ALICE = { uuid: '11111111-1111-4111-8111-111111111111', name: 'Alice' };
const BOB = { uuid: '22222222-2222-4222-8222-222222222222', name: 'Bob' };
const PAYLOAD = { format: 1, mcVersion: '1.21.1', dataVersion: 3955, items: [{ id: 'minecraft:diamond', count: 5, nbt: '' }] };

function fakeGateway(overrides = {}) {
  const calls = [];
  const gateway = {
    calls,
    async authenticateServer(serverId, token) {
      calls.push({ fn: 'authenticateServer', serverId, token });
      if (token !== 'good-token') {
        const err = new Error('Server token rejected.');
        err.code = 'BRIDGE_AUTH_FAILED';
        throw err;
      }
      return { id: serverId, display_name: serverId, loader: 'folia', enabled: true,
               max_pending: 10, max_items: 36, max_payload_bytes: 262144, transfer_ttl_minutes: 10080 };
    },
    async createTransfer(args) {
      calls.push({ fn: 'createTransfer', args });
      return { outcome: 'created', claim_key: 'AB12-CD34', transfer_id: '11111111-2222-4333-8444-555555555555',
               expires_at: '2030-01-01T00:00:00Z', pending: 1, requires_approval: false };
    },
    async claimTransfer(args) {
      calls.push({ fn: 'claimTransfer', args });
      return { outcome: 'claimed', transfer_id: '11111111-2222-4333-8444-555555555555', claim_key: args.key,
               payload: PAYLOAD, item_count: 1, minecraft_version: '1.21.1', data_version: 3955,
               expires_at: '2030-01-01T00:00:00Z' };
    },
    async cancelTransfer(args) {
      calls.push({ fn: 'cancelTransfer', args });
      return { outcome: 'cancelled', transfer_id: '11111111-2222-4333-8444-555555555555' };
    },
    async approveTransfer(args) {
      calls.push({ fn: 'approveTransfer', args });
      return { outcome: 'approved', transfer_id: '11111111-2222-4333-8444-555555555555',
               claim_key: args.key, policy: 'require_recipient' };
    },
    async rejectTransfer(args) {
      calls.push({ fn: 'rejectTransfer', args });
      return { outcome: 'rejected', transfer_id: '11111111-2222-4333-8444-555555555555' };
    },
    async listTrust(args) {
      calls.push({ fn: 'listTrust', args });
      return [{ other_uuid: BOB.uuid, other_name: 'Bob', created_at: '2026-01-01T00:00:00Z', expires_at: '2026-01-08T00:00:00Z' }];
    },
    async untrust(args) {
      calls.push({ fn: 'untrust', args });
      return true;
    },
    async resolvePlayer(args) {
      calls.push({ fn: 'resolvePlayer', args });
      if (args.name.toLowerCase() === 'bob') {
        return [{ player_uuid: BOB.uuid, player_name: 'Bob', seen_at: '2026-01-01T00:00:00Z' }];
      }
      return [];
    },
    async listTransfers(args) {
      calls.push({ fn: 'listTransfers', args });
      return [{ claim_key: 'AB12-CD34', transfer_id: '11111111-2222-4333-8444-555555555555',
                direction: 'incoming', state: 'awaiting_approval', requires_approval: true,
                counterparty: 'Alice', source_server: 'folia-main', item_count: 1, note: 'hi',
                created_at: '2026-01-01T00:00:00Z', expires_at: '2026-01-08T00:00:00Z',
                expires_in_seconds: 604800 }];
    },
    async logEvent(args) { calls.push({ fn: 'logEvent', args }); },
    async health() { return { servers: 2, pending: 1 }; },
    ...overrides,
  };
  return gateway;
}

function request(path, { body, token = 'good-token', server = 'folia-main', method = 'POST' } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (server) headers['x-bridge-server'] = server;
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request(`https://proj.supabase.co/functions/v1/bridge/${path}`, {
    method,
    headers,
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
}

function handler(overrides) {
  return createBridgeHandler({ gateway: fakeGateway(overrides) });
}

test('rejects requests without a server credential', async () => {
  const res = await handler()(request('send', { token: '', server: '' }));
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.error, 'auth_failed');
});

test('rejects a bad server token and records the attempt', async () => {
  const gateway = fakeGateway();
  const res = await createBridgeHandler({ gateway })(request('send', { token: 'nope' }));
  assert.equal(res.status, 401);
  const logged = gateway.calls.find((c) => c.fn === 'logEvent');
  assert.equal(logged.args.action, 'auth');
  assert.equal(logged.args.outcome, 'auth_failed');
});

test('send parks the payload and returns a claim key', async () => {
  const res = await handler()(request('send', { body: { player: ALICE, payload: PAYLOAD, note: 'to my forge base' } }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.key, 'AB12-CD34');
  assert.equal(body.itemCount, 1);
});

test('send forwards the parsed payload to the gateway', async () => {
  const gateway = fakeGateway();
  await createBridgeHandler({ gateway })(request('send', { body: { player: ALICE, payload: PAYLOAD } }));
  const call = gateway.calls.find((c) => c.fn === 'createTransfer');
  assert.equal(call.args.server, 'folia-main');
  assert.equal(call.args.owner, ALICE.uuid);
  assert.equal(call.args.itemCount, 1);
  assert.ok(call.args.bytes > 0);
});

test('send rejects malformed payloads before touching the database', async () => {
  const gateway = fakeGateway();
  const res = await createBridgeHandler({ gateway })(request('send', {
    body: { player: ALICE, payload: { format: 1, items: [{ id: 'Diamond Sword', count: 1 }] } },
  }));
  assert.equal(res.status, 400);
  assert.equal(gateway.calls.some((c) => c.fn === 'createTransfer'), false);
});

test('send surfaces quota and rate limit outcomes', async () => {
  const quota = handler({ createTransfer: async () => ({ outcome: 'quota_exceeded', claim_key: null, transfer_id: null, expires_at: null, pending: 10 }) });
  const r1 = await quota(request('send', { body: { player: ALICE, payload: PAYLOAD } }));
  assert.equal(r1.status, 409);
  assert.equal((await r1.json()).error, 'quota_exceeded');

  const limited = handler({ createTransfer: async () => ({ outcome: 'rate_limited', claim_key: null, transfer_id: null, expires_at: null, pending: 0 }) });
  const r2 = await limited(request('send', { body: { player: ALICE, payload: PAYLOAD } }));
  assert.equal(r2.status, 429);
});


test('claim hands back the item payload', async () => {
  const res = await handler()(request('claim', { body: { player: ALICE, key: 'ab12cd34' } }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.payload, PAYLOAD);
  assert.equal(body.key, 'AB12-CD34');
});

test('claim failures map to the right HTTP status', async () => {
  const cases = [
    ['not_found', 404],
    ['not_yours', 403],
    ['already_claimed', 409],
    ['expired', 410],
    ['cancelled', 410],
    ['rate_limited', 429],
  ];
  for (const [outcome, status] of cases) {
    const res = await handler({
      claimTransfer: async () => ({ outcome, transfer_id: null, claim_key: null, payload: null, item_count: null, minecraft_version: null, data_version: null, expires_at: null }),
    })(request('claim', { body: { player: ALICE, key: 'AB12-CD34' } }));
    assert.equal(res.status, status, `${outcome} should be ${status}`);
    assert.equal((await res.json()).error, outcome);
  }
});

test('claim rejects a key that cannot exist', async () => {
  const gateway = fakeGateway();
  const res = await createBridgeHandler({ gateway })(request('claim', { body: { player: ALICE, key: 'hello' } }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'invalid_key');
  assert.equal(gateway.calls.some((c) => c.fn === 'claimTransfer'), false);
});

test('gifting: a recipient is passed through', async () => {
  const gateway = fakeGateway();
  await createBridgeHandler({ gateway })(request('send', { body: { player: ALICE, recipient: BOB, payload: PAYLOAD } }));
  const call = gateway.calls.find((c) => c.fn === 'createTransfer');
  assert.equal(call.args.recipient, BOB.uuid);
  assert.equal(call.args.recipientName, 'Bob');
});

test('cannot gift to yourself', async () => {
  const res = await handler()(request('send', { body: { player: ALICE, recipient: ALICE, payload: PAYLOAD } }));
  assert.equal(res.status, 400);
});

test('inbox requires a valid uuid and lists transfers', async () => {
  const bad = await handler()(request('inbox?uuid=nope', { method: 'GET' }));
  assert.equal(bad.status, 400);

  const res = await handler()(request(`inbox?uuid=${ALICE.uuid}`, { method: 'GET' }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.transfers.length, 1);
  assert.equal(body.transfers[0].key, 'AB12-CD34');
  assert.equal(body.transfers[0].expiresInSeconds, 604800);
});

test('cancel removes a pending key', async () => {
  const res = await handler()(request('cancel', { body: { player: ALICE, key: 'AB12-CD34' } }));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ok, true);
});

test('health is public and reports bridge stats', async () => {
  const res = await handler()(request('health', { method: 'GET', token: '', server: '' }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.stats.servers, 2);
});

test('unknown routes and bad JSON are rejected cleanly', async () => {
  assert.equal((await handler()(request('teleport', { body: {} }))).status, 400);

  const raw = new Request('https://proj.supabase.co/functions/v1/bridge/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-bridge-server': 'folia-main', authorization: 'Bearer good-token' },
    body: '{not json',
  });
  assert.equal((await handler()(raw)).status, 400);
});

test('CORS preflight is answered', async () => {
  const res = await handler()(new Request('https://proj.supabase.co/functions/v1/bridge/send', { method: 'OPTIONS' }));
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
});

test('approve forwards the staff flag and echo the resulting policy', async () => {
  const gateway = fakeGateway();
  const res = await createBridgeHandler({ gateway })(request('approve', {
    body: { player: BOB, key: 'ab12cd34', staff: true },
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.policy, 'require_recipient');
  assert.equal(body.approvedBy, 'staff');

  const call = gateway.calls.find((c) => c.fn === 'approveTransfer');
  assert.equal(call.args.key, 'AB12-CD34', 'the key is normalised before it is sent');
  assert.equal(call.args.staff, true);
  assert.equal(call.args.actor, BOB.uuid);
});

test('approve defaults to non-staff when the server does not assert it', async () => {
  const gateway = fakeGateway();
  await createBridgeHandler({ gateway })(request('approve', { body: { player: BOB, key: 'AB12-CD34' } }));
  assert.equal(gateway.calls.find((c) => c.fn === 'approveTransfer').args.staff, false);
});

test('approval failures map to friendly statuses', async () => {
  const cases = [
    ['not_recipient', 403],
    ['staff_approval_required', 403],
    ['gift_disabled', 403],
    ['already_approved', 409],
    ['awaiting_approval', 409],
    ['not_found', 404],
  ];
  for (const [outcome, status] of cases) {
    const res = await handler({
      approveTransfer: async () => ({ outcome, transfer_id: null, claim_key: null, policy: null }),
    })(request('approve', { body: { player: BOB, key: 'AB12-CD34' } }));
    assert.equal(res.status, status, `${outcome} should be ${status}`);
    assert.equal((await res.json()).error, outcome);
  }
});

test('reject passes the reason and reports success', async () => {
  const gateway = fakeGateway();
  const res = await createBridgeHandler({ gateway })(request('reject', {
    body: { player: BOB, key: 'AB12-CD34', staff: true, reason: 'duped items' },
  }));
  assert.equal(res.status, 200);
  const call = gateway.calls.find((c) => c.fn === 'rejectTransfer');
  assert.equal(call.args.reason, 'duped items');
  assert.equal(call.args.staff, true);
});

test('reject refuses an over-long reason', async () => {
  const gateway = fakeGateway();
  const res = await createBridgeHandler({ gateway })(request('reject', {
    body: { player: BOB, key: 'AB12-CD34', reason: 'x'.repeat(500) },
  }));
  assert.equal(res.status, 400);
  assert.equal(gateway.calls.some((c) => c.fn === 'rejectTransfer'), false);
});

test('players lookup resolves a known account and 404s an unknown one', async () => {
  const ok = await handler()(request('players?name=Bob', { method: 'GET' }));
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.uuid, BOB.uuid);
  assert.equal(body.name, 'Bob');

  const missing = await handler()(request('players?name=Carol', { method: 'GET' }));
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error, 'not_found');

  const invalid = await handler()(request('players?name=%20bad%20name!', { method: 'GET' }));
  assert.equal(invalid.status, 400);
});

test('inbox exposes gift state so the client knows approval is pending', async () => {
  const res = await handler()(request(`inbox?uuid=${BOB.uuid}`, { method: 'GET' }));
  const body = await res.json();
  assert.equal(body.transfers[0].state, 'awaiting_approval');
  assert.equal(body.transfers[0].requiresApproval, true);
  assert.equal(body.transfers[0].counterparty, 'Alice');
});

test('claim surfaces the awaiting-approval gate', async () => {
  const res = await handler({
    claimTransfer: async () => ({ outcome: 'awaiting_approval', transfer_id: null, claim_key: 'AB12-CD34',
      payload: null, item_count: null, minecraft_version: null, data_version: null, expires_at: null }),
  })(request('claim', { body: { player: BOB, key: 'AB12-CD34' } }));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, 'awaiting_approval');
});

test('a gift from a server that forbids gifts is refused', async () => {
  const res = await handler({
    createTransfer: async () => ({ outcome: 'gifts_disabled', claim_key: null, transfer_id: null,
      expires_at: null, pending: 0 }),
  })(request('send', { body: { player: ALICE, recipient: BOB, payload: PAYLOAD } }));
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, 'gifts_disabled');
});

test('send reports whether the receiving side must approve', async () => {
  const res = await handler()(request('send', { body: { player: ALICE, payload: PAYLOAD } }));
  const body = await res.json();
  assert.equal(body.requiresApproval, false, "the gateway's requires_approval is forwarded");
});

test('trust list surfaces mutual pairs', async () => {
  const res = await handler()(request(`trust?uuid=${ALICE.uuid}`, { method: 'GET' }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.trusted.length, 1);
  assert.equal(body.trusted[0].name, 'Bob');
  assert.equal(body.trusted[0].expiresAt, '2026-01-08T00:00:00Z');
});

test('untrust revokes a mutual pair', async () => {
  const gateway = fakeGateway();
  const res = await createBridgeHandler({ gateway })(request('untrust', {
    body: { player: ALICE, otherUuid: BOB.uuid },
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.removed, true);

  const call = gateway.calls.find((c) => c.fn === 'untrust');
  assert.equal(call.args.player, ALICE.uuid);
  assert.equal(call.args.other, BOB.uuid);
});

test('untrust refuses a malformed uuid', async () => {
  const res = await handler()(request('untrust', { body: { player: ALICE, otherUuid: 'nope' } }));
  assert.equal(res.status, 400);
});
