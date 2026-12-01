import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createBridge, createTransfer, claimTransfer } from './lib/bridge.mjs';

const ALICE = '11111111-1111-4111-8111-111111111111';
const FOLIA_TOKEN = 'tok_folia_aaaaaaaaaaaaaaaaaaaa';
const FORGE_TOKEN = 'tok_forge_bbbbbbbbbbbbbbbbbbbb';

let db;

before(async () => {
  db = await createBridge();
  await db.query(`select bridge.register_server('folia-main','Folia Main','folia',$1)`, [FOLIA_TOKEN]);
  await db.query(`select bridge.register_server('forge-main','Forge Main','forge',$1)`, [FORGE_TOKEN]);
});

beforeEach(async () => {
  await db.exec(`truncate bridge.transfers, bridge.events, bridge.players restart identity cascade;
                 update bridge.servers set enabled = true;`);
});

after(async () => { await db.close?.(); });

test('server tokens are stored only as a SHA-256 hash', async () => {
  const { rows } = await db.query(`select token_hash, token_hint from bridge.servers where id = 'folia-main'`);
  assert.equal(rows[0].token_hash.length, 64);
  assert.notEqual(rows[0].token_hash, FOLIA_TOKEN);
  assert.ok(!rows[0].token_hash.includes('tok_'));
  assert.equal(rows[0].token_hint, FOLIA_TOKEN.slice(-4));
});

test('authenticate_server accepts the right token and rejects everything else', async () => {
  const ok = await db.query(`select * from bridge.authenticate_server('folia-main', $1)`, [FOLIA_TOKEN]);
  assert.equal(ok.rows[0].id, 'folia-main');

  await assert.rejects(
    db.query(`select * from bridge.authenticate_server('folia-main', 'wrong-token')`),
    /BRIDGE_AUTH_FAILED/,
  );
  await assert.rejects(
    db.query(`select * from bridge.authenticate_server('forge-main', $1)`, [FOLIA_TOKEN]),
    /BRIDGE_AUTH_FAILED/,
  );
  await assert.rejects(
    db.query(`select * from bridge.authenticate_server(null, null)`),
    /BRIDGE_MISSING_CREDENTIALS/,
  );

  // A rejected call must not leak the server row.
  const leaked = await db.query(`select count(*)::int as n from bridge.servers`);
  assert.equal(leaked.rows[0].n, 2);
});

test('a disabled server cannot create or claim', async () => {
  const created = await createTransfer(db, { owner: ALICE });
  assert.equal(created.outcome, 'created');

  await db.query(`update bridge.servers set enabled = false where id in ('folia-main','forge-main')`);

  assert.equal((await createTransfer(db, { owner: ALICE })).outcome, 'server_disabled');
  assert.equal((await claimTransfer(db, { claimer: ALICE, key: created.claim_key })).outcome, 'server_disabled');

  const untouched = await db.query(`select status from bridge.transfers where id=$1`, [created.transfer_id]);
  assert.equal(untouched.rows[0].status, 'pending');
});

test('blocked players can neither park items nor redeem keys', async () => {
  const created = await createTransfer(db, { owner: ALICE });
  await db.query(`update bridge.players set blocked = true where uuid = $1`, [ALICE]);

  assert.equal((await createTransfer(db, { owner: ALICE })).outcome, 'player_blocked');
  assert.equal((await claimTransfer(db, { claimer: ALICE, key: created.claim_key })).outcome, 'player_blocked');
});

test('creating transfers is rate limited per account', async () => {
  let allowed = 0;
  let limited = 0;
  for (let i = 0; i < 40; i++) {
    const r = await createTransfer(db, { owner: ALICE });
    if (r.outcome === 'created') allowed++;
    else if (r.outcome === 'rate_limited') limited++;
    await db.query(`update bridge.transfers set status='claimed' where owner_uuid = $1`, [ALICE]);
  }
  assert.equal(allowed, 30);
  assert.equal(limited, 10);
});

test('brute forcing claim keys is rate limited', async () => {
  let limited = 0;
  for (let i = 0; i < 30; i++) {
    const r = await claimTransfer(db, { claimer: ALICE, key: 'ZZZZ-ZZZZ' });
    if (r.outcome === 'rate_limited') limited++;
  }
  assert.ok(limited > 0, 'expected the claim limiter to kick in');
});

test('anon / authenticated roles have no access to the bridge schema', async () => {
  await createTransfer(db, { owner: ALICE });

  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role};`);
    try {
      await assert.rejects(
        db.query(`select * from bridge.transfers`),
        /permission denied/,
        `${role} must not read transfers`,
      );
      await assert.rejects(
        db.query(`select bridge.claim_transfer('forge-main', $1, 'x', 'ZZZZ-ZZZZ')`, [ALICE]),
        /permission denied/,
        `${role} must not call claim_transfer`,
      );
      await assert.rejects(
        db.query(`insert into bridge.servers (id, display_name, loader, token_hash) values ('evil','x','other', repeat('a',64))`),
        /permission denied/,
        `${role} must not register servers`,
      );
    } finally {
      await db.exec(`reset role;`);
    }
  }
});

test('service_role keeps full access', async () => {
  await db.exec(`set role service_role;`);
  try {
    const { rows } = await db.query(`select count(*)::int as n from bridge.transfers`);
    assert.equal(rows[0].n, 0);
  } finally {
    await db.exec(`reset role;`);
  }
});

test('health() reports a usable summary', async () => {
  await createTransfer(db, { owner: ALICE });
  const { rows } = await db.query(`select bridge.health() as h`);
  assert.equal(rows[0].h.servers, 2);
  assert.equal(rows[0].h.pending, 1);
});
