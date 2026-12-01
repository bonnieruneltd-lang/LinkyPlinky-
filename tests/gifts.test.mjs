import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  createBridge, createTransfer, claimTransfer, approveTransfer, rejectTransfer,
} from './lib/bridge.mjs';

const ALICE = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const MALLORY = '33333333-3333-4333-8333-333333333333';
const STAFF = '44444444-4444-4444-8444-444444444444';

let db;

before(async () => {
  db = await createBridge();
  await db.query(`select bridge.register_server('folia-main','Folia','folia','tok_folia_aaaaaaaaaaaaaaaaaaaa')`);
  await db.query(`select bridge.register_server('forge-main','Forge','forge','tok_forge_bbbbbbbbbbbbbbbbbbbb')`);
  await db.query(`select bridge.register_server('open-srv','Open','forge','tok_open_ccccccccccccccccccccc')`);
  await db.query(`select bridge.register_server('staff-srv','Staff','forge','tok_staff_dddddddddddddddddddd')`);
  await db.query(`select bridge.register_server('deny-srv','Deny','forge','tok_deny_eeeeeeeeeeeeeeeeeeeeee')`);
  await db.query(`select bridge.register_server('nogift-srv','NoGifts','folia','tok_nogift_ffffffffffffffffff')`);
  await db.query(`update bridge.servers set gift_policy='open' where id='open-srv'`);
  await db.query(`update bridge.servers set gift_policy='require_staff' where id='staff-srv'`);
  await db.query(`update bridge.servers set gift_policy='deny' where id='deny-srv'`);
  await db.query(`update bridge.servers set allow_gifts=false where id='nogift-srv'`);
});

beforeEach(async () => {
  await db.exec(`truncate bridge.transfers, bridge.events, bridge.players restart identity cascade;`);
});

after(async () => { await db.close?.(); });

const gift = (overrides = {}) => createTransfer(db, {
  owner: ALICE, ownerName: 'Alice', recipient: BOB, recipientName: 'Bob', ...overrides,
});

test('a gift lands in awaiting_approval instead of being immediately claimable', async () => {
  const created = await gift();
  assert.equal(created.outcome, 'created');

  const row = await db.query(`select status, requires_approval, recipient_uuid from bridge.transfers where id=$1`,
    [created.transfer_id]);
  assert.equal(row.rows[0].status, 'awaiting_approval');
  assert.equal(row.rows[0].requires_approval, true);
  assert.equal(row.rows[0].recipient_uuid, BOB);

  const early = await claimTransfer(db, { claimer: BOB, key: created.claim_key });
  assert.equal(early.outcome, 'awaiting_approval');
  assert.equal(early.payload, null, 'the payload must not leak before approval');
});

test('the recipient approving a gift makes it claimable, once', async () => {
  const created = await gift();

  const approved = await approveTransfer(db, { actor: BOB, actorName: 'Bob', key: created.claim_key });
  assert.equal(approved.outcome, 'approved');
  assert.equal(approved.policy, 'require_recipient');

  const claimed = await claimTransfer(db, { claimer: BOB, claimerName: 'Bob', key: created.claim_key });
  assert.equal(claimed.outcome, 'claimed');

  const again = await claimTransfer(db, { claimer: BOB, claimerName: 'Bob', key: created.claim_key });
  assert.equal(again.outcome, 'already_claimed');
});

test('only the addressed account may approve on a require_recipient server', async () => {
  const created = await gift();
  const stranger = await approveTransfer(db, { actor: MALLORY, key: created.claim_key });
  assert.equal(stranger.outcome, 'not_recipient');

  const stillBlocked = await claimTransfer(db, { claimer: BOB, key: created.claim_key });
  assert.equal(stillBlocked.outcome, 'awaiting_approval');
});

test('staff can approve on behalf of the recipient', async () => {
  const created = await gift();
  const approved = await approveTransfer(db, { actor: STAFF, key: created.claim_key, staff: true });
  assert.equal(approved.outcome, 'approved');

  const audit = await db.query(`select approved_by, approved_by_server from bridge.transfers where id=$1`,
    [created.transfer_id]);
  assert.equal(audit.rows[0].approved_by, STAFF);
  assert.equal(audit.rows[0].approved_by_server, 'forge-main');
});


test('a require_staff server refuses recipient self-approval', async () => {
  const created = await gift();

  const selfApprove = await approveTransfer(db, { server: 'staff-srv', actor: BOB, key: created.claim_key });
  assert.equal(selfApprove.outcome, 'staff_approval_required');
  assert.equal(selfApprove.policy, 'require_staff');

  const byStaff = await approveTransfer(db, { server: 'staff-srv', actor: STAFF, key: created.claim_key, staff: true });
  assert.equal(byStaff.outcome, 'approved');

  const claimed = await claimTransfer(db, { server: 'staff-srv', claimer: BOB, key: created.claim_key });
  assert.equal(claimed.outcome, 'claimed');
});

test('approving twice is reported, not silently repeated', async () => {
  const created = await gift();
  await approveTransfer(db, { actor: BOB, key: created.claim_key });
  const again = await approveTransfer(db, { actor: BOB, key: created.claim_key });
  assert.equal(again.outcome, 'already_approved');
});

test('an open server auto-approves on claim and records who did it', async () => {
  const created = await gift();

  const claimed = await claimTransfer(db, { server: 'open-srv', claimer: BOB, key: created.claim_key });
  assert.equal(claimed.outcome, 'claimed');

  const audit = await db.query(`select approved_at, approved_by_server from bridge.transfers where id=$1`,
    [created.transfer_id]);
  assert.ok(audit.rows[0].approved_at);
  assert.equal(audit.rows[0].approved_by_server, 'open-srv');

  const event = await db.query(`select outcome from bridge.events where action='approve' and claim_key=$1`,
    [created.claim_key]);
  assert.equal(event.rows[0].outcome, 'auto');
});

test('a server that refuses gifts blocks both approval and claiming', async () => {
  const created = await gift();

  const approve = await approveTransfer(db, { server: 'deny-srv', actor: BOB, key: created.claim_key });
  assert.equal(approve.outcome, 'gift_disabled');

  const claim = await claimTransfer(db, { server: 'deny-srv', claimer: BOB, key: created.claim_key });
  assert.equal(claim.outcome, 'gift_disabled');

  const stillPending = await db.query(`select status, payload from bridge.transfers where id=$1`, [created.transfer_id]);
  assert.equal(stillPending.rows[0].status, 'awaiting_approval');
  assert.ok(stillPending.rows[0].payload.items, 'the payload survives a refused gift');
});

test('a server may forbid sending to other accounts', async () => {
  const blocked = await gift({ server: 'nogift-srv' });
  assert.equal(blocked.outcome, 'gifts_disabled');

  const ownItem = await createTransfer(db, { server: 'nogift-srv', owner: ALICE });
  assert.equal(ownItem.outcome, 'created', 'sending to yourself is not a gift');
});


test('the recipient can reject a gift, and the payload is purged', async () => {
  const created = await gift();
  const rejected = await rejectTransfer(db, { actor: BOB, actorName: 'Bob', key: created.claim_key,
    reason: 'do not want it' });
  assert.equal(rejected.outcome, 'rejected');

  const row = await db.query(`select status, payload, rejection_reason from bridge.transfers where id=$1`,
    [created.transfer_id]);
  assert.equal(row.rows[0].status, 'rejected');
  assert.deepEqual(row.rows[0].payload, { purged: true });
  assert.equal(row.rows[0].rejection_reason, 'do not want it');

  const claimed = await claimTransfer(db, { claimer: BOB, key: created.claim_key });
  assert.equal(claimed.outcome, 'rejected');
});

test('staff and the sender can also reject; strangers cannot', async () => {
  const created = await gift();

  const stranger = await rejectTransfer(db, { actor: MALLORY, key: created.claim_key });
  assert.equal(stranger.outcome, 'not_yours');

  const staff = await rejectTransfer(db, { actor: STAFF, key: created.claim_key, staff: true });
  assert.equal(staff.outcome, 'rejected');

  const second = await gift();
  const ownerRejects = await rejectTransfer(db, { server: 'folia-main', actor: ALICE, key: second.claim_key });
  assert.equal(ownerRejects.outcome, 'rejected');
});

test('the inbox tells the recipient who sent it and that approval is pending', async () => {
  const created = await gift();

  const inbox = await db.query(`select * from bridge.list_transfers('forge-main', $1)`, [BOB]);
  assert.equal(inbox.rows.length, 1);
  assert.equal(inbox.rows[0].direction, 'incoming');
  assert.equal(inbox.rows[0].state, 'awaiting_approval');
  assert.equal(inbox.rows[0].requires_approval, true);
  assert.equal(inbox.rows[0].counterparty, 'Alice');

  await approveTransfer(db, { actor: BOB, actorName: 'Bob', key: created.claim_key });
  const after = await db.query(`select state from bridge.list_transfers('forge-main', $1)`, [BOB]);
  assert.equal(after.rows[0].state, 'approved');

  const sender = await db.query(`select direction, counterparty, state from bridge.list_transfers('folia-main', $1)`, [ALICE]);
  assert.equal(sender.rows[0].direction, 'outgoing');
  assert.equal(sender.rows[0].counterparty, 'Bob');
  assert.equal(sender.rows[0].state, 'approved');
});

test('unapproved gifts expire like any other key', async () => {
  const created = await gift();
  await db.query(`update bridge.transfers set expires_at = now() - interval '1 minute' where id=$1`,
    [created.transfer_id]);

  const expired = await db.query(`select bridge.expire_transfers() as n`);
  assert.equal(expired.rows[0].n, 1);

  const row = await db.query(`select status, payload from bridge.transfers where id=$1`, [created.transfer_id]);
  assert.equal(row.rows[0].status, 'expired');
  assert.deepEqual(row.rows[0].payload, { purged: true });
});

test('gift targets resolve by name against known accounts', async () => {
  await gift();

  const found = await db.query(`select * from bridge.resolve_player('bob')`);
  assert.equal(found.rows.length, 1);
  assert.equal(found.rows[0].player_uuid, BOB);

  const unknown = await db.query(`select * from bridge.resolve_player('Carol')`);
  assert.equal(unknown.rows.length, 0);

  await db.query(`update bridge.players set blocked = true where uuid = $1`, [BOB]);
  const blocked = await db.query(`select * from bridge.resolve_player('Bob')`);
  assert.equal(blocked.rows.length, 0, 'blocked accounts cannot receive gifts');
});
