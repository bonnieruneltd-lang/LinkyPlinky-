// Boots an in-process PostgreSQL (PGlite = real Postgres compiled to WASM),
// applies every migration, and returns the handle. This means the SQL in
// supabase/migrations is executed, not merely eyeballed.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = join(here, '..', '..');
export const MIGRATIONS_DIR = join(REPO_ROOT, 'supabase', 'migrations');

export async function createBridge() {
  const db = new PGlite();
  await db.waitReady;

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  for (const file of files) {
    try {
      await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
    } catch (err) {
      throw new Error(`migration ${file} failed: ${err.message}`);
    }
  }
  // Deterministic clock helper-free tests: everything is relative to now().
  return db;
}

/** Create a transfer and return the single result row. */
export async function createTransfer(db, opts) {
  const {
    server = 'folia-main',
    owner,
    ownerName = 'Owner',
    recipient = null,
    recipientName = null,
    payload = { format: 1, items: [{ id: 'minecraft:diamond', count: 1, nbt: '' }] },
    itemCount = payload.items.length,
    bytes = 128,
    note = null,
    mcVersion = '1.21.1',
    dataVersion = 3955,
    ttlMinutes = null,
  } = opts;

  const { rows } = await db.query(
    `select * from bridge.create_transfer($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12)`,
    [server, owner, ownerName, recipient, recipientName, JSON.stringify(payload),
     itemCount, bytes, note, mcVersion, dataVersion, ttlMinutes],
  );
  return rows[0];
}

export async function claimTransfer(db, opts) {
  const {
    server = 'forge-main', claimer, claimerName = 'Claimer', key,
    dataVersion = null, allowMismatch = false,
  } = opts;
  const { rows } = await db.query(
    `select * from bridge.claim_transfer($1,$2,$3,$4,$5,$6)`,
    [server, claimer, claimerName, key, dataVersion, allowMismatch],
  );
  return rows[0];
}

export async function approveTransfer(db, opts) {
  const { server = 'forge-main', actor, actorName = 'Actor', key, staff = false } = opts;
  const { rows } = await db.query(
    `select * from bridge.approve_transfer($1,$2,$3,$4,$5)`,
    [server, actor, actorName, key, staff],
  );
  return rows[0];
}

export async function rejectTransfer(db, opts) {
  const { server = 'forge-main', actor, actorName = 'Actor', key, staff = false, reason = null } = opts;
  const { rows } = await db.query(
    `select * from bridge.reject_transfer($1,$2,$3,$4,$5,$6)`,
    [server, actor, actorName, key, staff, reason],
  );
  return rows[0];
}

/** Runs fn inside a savepoint-free transaction so we can assert rollback-free state. */
export async function scalar(db, sql, params = []) {
  const { rows } = await db.query(sql, params);
  const first = rows[0] ?? {};
  return Object.values(first)[0];
}
