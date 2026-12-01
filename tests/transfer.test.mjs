import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createBridge, createTransfer, claimTransfer, approveTransfer, scalar } from './lib/bridge.mjs';

const ALICE = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const MALLORY = '33333333-3333-4333-8333-333333333333';

let db;

before(async () => {
  db = await createBridge();
  await db.query(`select bridge.register_server('folia-main','Folia Main','folia','tok_folia_aaaaaaaaaaaaaaaaaaaa')`);
  await db.query(`select bridge.register_server('forge-main','Forge Main','forge','tok_forge_bbbbbbbbbbbbbbbbbbbb')`);
  await db.query(`select bridge.register_server('tiny','Tiny','other','tok_tiny_cccccccccccccccccccc', 1)`);
});

beforeEach(async () => {
  await db.exec(`truncate bridge.transfers, bridge.events, bridge.players restart identity cascade;`);
});

after(async () => { await db.close?.(); });

test('create_transfer mints a canonical, well-formed claim key', async () => {
  const r = await createTransfer(db, { owner: ALICE, ownerName: 'Alice', bytes: 900 });
  assert.equal(r.outcome, 'created');
  assert.match(r.claim_key, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.equal(r.pending, 1);
  assert.ok(new Date(r.expires_at).getTime() > Date.now());

  const row = await db.query(`select * from bridge.transfers where id = $1`, [r.transfer_id]);
  assert.equal(row.rows[0].status, 'pending');
  assert.equal(row.rows[0].owner_uuid, ALICE);
  assert.equal(row.rows[0].source_server, 'folia-main');
  assert.equal(row.rows[0].payload_bytes, 900);
});

test('claim keys never collide across many transfers', async () => {
  const keys = new Set();
  for (let i = 0; i < 150; i++) {
    // a fresh account each round so the per-player rate limiter stays out of the way
    const r = await createTransfer(db, { owner: crypto.randomUUID() });
    assert.equal(r.outcome, 'created');
    assert.ok(!keys.has(r.claim_key), `duplicate key ${r.claim_key}`);
    keys.add(r.claim_key);
    await db.query(`update bridge.transfers set status='claimed' where id=$1`, [r.transfer_id]);
  }
  assert.equal(keys.size, 150);
});

test('owner claims the exact payload that was parked; payload is purged afterwards', async () => {
  const payload = {
    format: 1,
    mcVersion: '1.21.1',
    dataVersion: 3955,
    items: [
      { slot: 0, id: 'minecraft:diamond_sword', count: 1, nbt: 'CgA=' },
      { slot: 1, id: 'minecraft:golden_apple', count: 12, nbt: '' },
    ],
  };
  const created = await createTransfer(db, { owner: ALICE, payload, itemCount: 2, bytes: payload.items.length * 40 });

  const claimed = await claimTransfer(db, { claimer: ALICE, key: created.claim_key });
  assert.equal(claimed.outcome, 'claimed');
  assert.deepEqual(claimed.payload, payload);
  assert.equal(claimed.item_count, 2);
  assert.equal(claimed.minecraft_version, '1.21.1');

  const stored = await db.query(`select status, claimed_server, claimed_at, payload from bridge.transfers where id=$1`, [created.transfer_id]);
  assert.equal(stored.rows[0].status, 'claimed');
  assert.equal(stored.rows[0].claimed_server, 'forge-main');
  assert.ok(stored.rows[0].claimed_at);
  assert.deepEqual(stored.rows[0].payload, { purged: true });
});

test('a key can only ever be claimed once', async () => {
  const created = await createTransfer(db, { owner: ALICE });
  const first = await claimTransfer(db, { claimer: ALICE, key: created.claim_key });
  assert.equal(first.outcome, 'claimed');

  const second = await claimTransfer(db, { claimer: ALICE, key: created.claim_key });
  assert.equal(second.outcome, 'already_claimed');
  assert.equal(second.payload, null);
});

test('another account cannot claim someone else\'s key, and the attempt is counted', async () => {
  const created = await createTransfer(db, { owner: ALICE });
  const stolen = await claimTransfer(db, { claimer: MALLORY, key: created.claim_key });
  assert.equal(stolen.outcome, 'not_yours');

  const row = await db.query(`select failed_attempts, status from bridge.transfers where id=$1`, [created.transfer_id]);
  assert.equal(row.rows[0].failed_attempts, 1);
  assert.equal(row.rows[0].status, 'pending');

  const real = await claimTransfer(db, { claimer: ALICE, key: created.claim_key });
  assert.equal(real.outcome, 'claimed');
});

test('a designated recipient must accept a gift before claiming it', async () => {
  const created = await createTransfer(db, { owner: ALICE, recipient: BOB, recipientName: 'Bob' });

  const early = await claimTransfer(db, { claimer: BOB, claimerName: 'Bob', key: created.claim_key });
  assert.equal(early.outcome, 'awaiting_approval', 'gifts are gated by the receiving server');

  const approved = await approveTransfer(db, { actor: BOB, actorName: 'Bob', key: created.claim_key });
  assert.equal(approved.outcome, 'approved');

  const got = await claimTransfer(db, { claimer: BOB, claimerName: 'Bob', key: created.claim_key });
  assert.equal(got.outcome, 'claimed');
  assert.equal(got.item_count, 1);
});


test('keys are forgiving about case, spaces and look-alike characters', async () => {
  const created = await createTransfer(db, { owner: ALICE });
  const sloppy = created.claim_key.toLowerCase().replace('-', ' ');
  const claimed = await claimTransfer(db, { claimer: ALICE, key: `  ${sloppy} ` });
  assert.equal(claimed.outcome, 'claimed');
});

test('malformed and unknown keys are rejected', async () => {
  assert.equal((await claimTransfer(db, { claimer: ALICE, key: 'nope' })).outcome, 'invalid_key');
  assert.equal((await claimTransfer(db, { claimer: ALICE, key: '' })).outcome, 'invalid_key');
  assert.equal((await claimTransfer(db, { claimer: ALICE, key: 'ZZZZ-ZZZZ' })).outcome, 'not_found');
});

test('cancelled transfers cannot be claimed and free their payload', async () => {
  const created = await createTransfer(db, { owner: ALICE });
  const { rows } = await db.query(`select * from bridge.cancel_transfer('folia-main', $1, $2)`, [ALICE, created.claim_key]);
  assert.equal(rows[0].outcome, 'cancelled');

  const claimed = await claimTransfer(db, { claimer: ALICE, key: created.claim_key });
  assert.equal(claimed.outcome, 'cancelled');

  const purged = await db.query(`select payload, cancelled_at from bridge.transfers where id=$1`, [created.transfer_id]);
  assert.deepEqual(purged.rows[0].payload, { purged: true });
  assert.ok(purged.rows[0].cancelled_at);
});

test('expired transfers are rejected, flipped to expired and their payload dropped', async () => {
  const created = await createTransfer(db, { owner: ALICE });
  await db.query(`update bridge.transfers set expires_at = now() - interval '1 minute' where id=$1`, [created.transfer_id]);

  const claimed = await claimTransfer(db, { claimer: ALICE, key: created.claim_key });
  assert.equal(claimed.outcome, 'expired');

  const row = await db.query(`select status, payload from bridge.transfers where id=$1`, [created.transfer_id]);
  assert.equal(row.rows[0].status, 'expired');
  assert.deepEqual(row.rows[0].payload, { purged: true });
});

test('pending quota is enforced per account', async () => {
  const first = await createTransfer(db, { server: 'tiny', owner: ALICE });
  assert.equal(first.outcome, 'created');
  const second = await createTransfer(db, { server: 'tiny', owner: ALICE });
  assert.equal(second.outcome, 'quota_exceeded');
  assert.equal(second.pending, 1);
});

test('empty and oversized payloads are refused', async () => {
  assert.equal((await createTransfer(db, { owner: ALICE, payload: { format: 1, items: [] }, itemCount: 0 })).outcome, 'empty');
  assert.equal((await createTransfer(db, { owner: ALICE, itemCount: 99 })).outcome, 'too_large');
  assert.equal((await createTransfer(db, { owner: ALICE, bytes: 999999 })).outcome, 'too_large');
});

test('inbox lists outgoing and incoming keys with a TTL countdown', async () => {
  const out = await createTransfer(db, { owner: ALICE, recipient: BOB, recipientName: 'Bob' });
  const incoming = await db.query(`select * from bridge.list_transfers('forge-main', $1)`, [BOB]);
  assert.equal(incoming.rows.length, 1);
  assert.equal(incoming.rows[0].direction, 'incoming');
  assert.equal(incoming.rows[0].claim_key, out.claim_key);
  assert.ok(incoming.rows[0].expires_in_seconds > 0);

  const outgoing = await db.query(`select * from bridge.list_transfers('folia-main', $1)`, [ALICE]);
  assert.equal(outgoing.rows[0].direction, 'outgoing');

  await approveTransfer(db, { actor: BOB, actorName: 'Bob', key: out.claim_key });
  await claimTransfer(db, { claimer: BOB, key: out.claim_key });
  const after = await db.query(`select * from bridge.list_transfers('forge-main', $1)`, [BOB]);
  assert.equal(after.rows.length, 0);
});

test('item data recorded on a different Minecraft version is never consumed silently', async () => {
  const created = await createTransfer(db, { owner: ALICE, dataVersion: 3955 });

  const refused = await claimTransfer(db, { claimer: ALICE, key: created.claim_key, dataVersion: 4189 });
  assert.equal(refused.outcome, 'version_mismatch');
  assert.equal(refused.data_version, 3955);

  const stillPending = await db.query(`select status, payload from bridge.transfers where id=$1`, [created.transfer_id]);
  assert.equal(stillPending.rows[0].status, 'pending');
  assert.ok(stillPending.rows[0].payload.items, 'payload must survive a refused claim');

  const matching = await claimTransfer(db, { claimer: ALICE, key: created.claim_key, dataVersion: 3955 });
  assert.equal(matching.outcome, 'claimed');
});

test('a player can force a cross-version claim, knowing the risk', async () => {
  const created = await createTransfer(db, { owner: ALICE, dataVersion: 3955 });
  const forced = await claimTransfer(db, { claimer: ALICE, key: created.claim_key, dataVersion: 4189, allowMismatch: true });
  assert.equal(forced.outcome, 'claimed');
});

test('maintenance jobs expire stale keys and prune history', async () => {
  const a = await createTransfer(db, { owner: ALICE });
  const b = await createTransfer(db, { owner: ALICE });
  await db.query(`update bridge.transfers set expires_at = now() - interval '5 minutes' where id = any($1)`, [[a.transfer_id, b.transfer_id]]);

  const expired = await db.query(`select bridge.expire_transfers() as n`);
  assert.equal(expired.rows[0].n, 2);
  assert.equal(await scalar(db, `select count(*)::int from bridge.transfers where status='expired' and payload->>'purged' = 'true'`), 2);

  await db.query(`update bridge.transfers set created_at = now() - interval '60 days'`);
  const pruned = await db.query(`select bridge.purge_transfers(30) as n`);
  assert.equal(pruned.rows[0].n, 2);
  assert.equal(await scalar(db, `select count(*)::int from bridge.transfers`), 0);
});
