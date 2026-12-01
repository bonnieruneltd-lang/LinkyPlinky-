import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  createBridge, createTransfer, claimTransfer, approveTransfer,
} from './lib/bridge.mjs';

const ALICE = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const CAROL = '33333333-3333-4333-8333-333333333333';

let db;

before(async () => {
  db = await createBridge();
  await db.query(`select bridge.register_server('folia-main','Folia','folia','tok_folia_aaaaaaaaaaaaaaaaaaaa')`);
  await db.query(`select bridge.register_server('forge-main','Forge','forge','tok_forge_bbbbbbbbbbbbbbbbbbbb')`);
  await db.query(`select bridge.register_server('no-trust','NoTrust','forge','tok_notrust_cccccccccccccccc')`);
  await db.query(`update bridge.servers set trust_minutes = 0 where id = 'no-trust'`);
});

beforeEach(async () => {
  await db.exec(`truncate bridge.transfers, bridge.events, bridge.players, bridge.trust restart identity cascade;`);
});

after(async () => { await db.close?.(); });

const giftFrom = (owner, recipient) => createTransfer(db, {
  owner, ownerName: 'Owner', recipient, recipientName: 'Recipient', server: 'folia-main',
});

test('the first gift in either direction needs approval', async () => {
  const ab = await giftFrom(ALICE, BOB);
  assert.equal(ab.requires_approval, true);
  assert.equal((await claimTransfer(db, { claimer: BOB, key: ab.claim_key })).outcome, 'awaiting_approval');
});

test('one acceptance establishes trust and unlocks both directions', async () => {
  const first = await giftFrom(ALICE, BOB);
  await approveTransfer(db, { server: 'forge-main', actor: BOB, actorName: 'Bob', key: first.claim_key });

  // A -> B again: no approval needed.
  const again = await giftFrom(ALICE, BOB);
  assert.equal(again.requires_approval, false, 'repeat gifts in the same direction skip approval');
  assert.equal((await claimTransfer(db, { claimer: BOB, key: again.claim_key })).outcome, 'claimed');

  // B -> A (the reverse, out of a different server): no approval needed.
  const back = await createTransfer(db, {
    server: 'forge-main', owner: BOB, ownerName: 'Bob', recipient: ALICE, recipientName: 'Alice',
  });
  assert.equal(back.requires_approval, false, 'the reverse direction is trusted too');
  assert.equal((await claimTransfer(db, { server: 'folia-main', claimer: ALICE, key: back.claim_key })).outcome, 'claimed');
});

test('a third account is not covered by someone else\'s trust', async () => {
  const first = await giftFrom(ALICE, BOB);
  await approveTransfer(db, { server: 'forge-main', actor: BOB, key: first.claim_key });

  const toCarol = await createTransfer(db, {
    owner: ALICE, ownerName: 'Alice', recipient: CAROL, recipientName: 'Carol', server: 'folia-main',
  });
  assert.equal(toCarol.requires_approval, true);
});

test('mutual trust is scoped to the pair and stored once', async () => {
  const first = await giftFrom(ALICE, BOB);
  await approveTransfer(db, { server: 'forge-main', actor: BOB, key: first.claim_key });

  const rows = await db.query(`select player_a, player_b from bridge.trust`);
  assert.equal(rows.rows.length, 1);
  assert.equal(rows.rows[0].player_a, ALICE, 'smaller uuid is stored first');
  assert.equal(rows.rows[0].player_b, BOB);

  const listed = await db.query(`select other_uuid, other_name from bridge.list_trust($1)`, [ALICE]);
  assert.equal(listed.rows.length, 1);
  assert.equal(listed.rows[0].other_uuid, BOB);
});

test('trust expires and re-gates the pair', async () => {
  const first = await giftFrom(ALICE, BOB);
  await approveTransfer(db, { server: 'forge-main', actor: BOB, key: first.claim_key });

  await db.query(`update bridge.trust set expires_at = now() - interval '1 minute'`);
  const gated = await giftFrom(ALICE, BOB);
  assert.equal(gated.requires_approval, true, 'expired trust must not skip the gate');
});

test('revoking trust re-gates both directions', async () => {
  const first = await giftFrom(ALICE, BOB);
  await approveTransfer(db, { server: 'forge-main', actor: BOB, key: first.claim_key });

  const revoked = await db.query(`select bridge.revoke_trust($1, $2) as removed`, [ALICE, BOB]);
  assert.equal(revoked.rows[0].removed, true);

  const back = await giftFrom(ALICE, BOB);
  assert.equal(back.requires_approval, true);

  const gone = await db.query(`select bridge.revoke_trust($1, $2) as removed`, [ALICE, BOB]);
  assert.equal(gone.rows[0].removed, false, 'second revoke is a no-op');
});

test('a server with trust disabled never records a pair', async () => {
  const first = await giftFrom(ALICE, BOB);
  // approving from a server whose trust_minutes = 0
  await approveTransfer(db, { server: 'no-trust', actor: BOB, key: first.claim_key });

  const trust = await db.query(`select count(*)::int as n from bridge.trust`);
  assert.equal(trust.rows[0].n, 0);

  const again = await giftFrom(ALICE, BOB);
  assert.equal(again.requires_approval, true);
});

test('self transfers never require approval', async () => {
  const own = await createTransfer(db, { owner: ALICE, server: 'folia-main' });
  assert.equal(own.requires_approval, false);
});

test('expired trust rows are swept up', async () => {
  const first = await giftFrom(ALICE, BOB);
  await approveTransfer(db, { server: 'forge-main', actor: BOB, key: first.claim_key });
  await db.query(`update bridge.trust set expires_at = now() - interval '1 minute'`);

  await db.query(`select bridge.expire_transfers()`);
  const left = await db.query(`select count(*)::int as n from bridge.trust`);
  assert.equal(left.rows[0].n, 0);
});