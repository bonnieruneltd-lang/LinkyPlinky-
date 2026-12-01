#!/usr/bin/env node
/**
 * Health check for a deployed bridge backend.
 *
 *   node scripts/doctor.mjs
 *
 * Verifies that the secret key works, that the `bridge` schema is exposed, that
 * every migration is applied, and which game servers are registered. Exits
 * non-zero when something needs fixing.
 */
import { resolveBackend, rpc, select, mask } from './lib/supabase.mjs';

const ZERO_UUID = '00000000-0000-4000-8000-000000000000';

const REQUIRED_FUNCTIONS = [
  ['authenticate_server', { p_server: 'doctor', p_token: 'doctor-probe-token-that-is-long-enough' }],
  ['list_transfers', { p_server: 'doctor', p_uuid: ZERO_UUID, p_limit: 1 }],
  ['claim_transfer', { p_server: 'doctor', p_claimer: ZERO_UUID, p_claimer_name: 'Doctor', p_claim_key: 'X' }],
  ['cancel_transfer', { p_server: 'doctor', p_actor: ZERO_UUID, p_claim_key: 'X' }],
  ['register_server', { p_id: 'doctor', p_display_name: 'Doctor', p_loader: 'other', p_token: 'short' }],
];

const REQUIRED_TABLES = ['servers', 'players', 'transfers', 'events'];

const problems = [];
const ok = (label, detail = '') => console.log(`  \u2714 ${label}${detail ? ` - ${detail}` : ''}`);
const bad = (label, detail = '') => {
  console.log(`  \u2718 ${label}${detail ? ` - ${detail}` : ''}`);
  problems.push(`${label}: ${detail}`);
};

function isMissingFunction(error) {
  return error?.code === 'PGRST202' || /could not find the function/i.test(error?.message ?? '');
}

let config;
try {
  config = resolveBackend();
} catch (error) {
  console.error(`error: ${error.message}`);
  console.error('Create secrets/bridge.env from secrets/bridge.env.example first.');
  process.exit(2);
}

console.log('ItemBridge doctor');
console.log(`  backend : ${config.url}`);
console.log(`  key     : ${mask(config.key)}`);
console.log(`  env file: ${config.envFile}`);
console.log('');

console.log('Connection');
let health;
try {
  health = await rpc(config, 'health', {});
  ok('secret key accepted, `bridge.health()` reachable');
} catch (error) {
  if (error.code === 'PGRST106') {
    bad('`bridge` schema is not exposed to the API',
      'Project Settings -> API -> Exposed schemas: add `bridge` (comma separated with public)');
  } else if (isMissingFunction(error)) {
    bad('migrations are not applied', 'supabase db push  (or psql -f supabase/migrations/*.sql)');
  } else if (error.code === 'PGRST301' || /jwt|unauthori[sz]ed/i.test(error.message)) {
    bad('secret key rejected', 'check SUPABASE_SERVICE_ROLE_KEY / SUPABASE_SECRET_KEY in secrets/bridge.env');
  } else {
    bad('could not reach the backend', `${error.code ?? ''} ${error.message}`.trim());
  }
}

if (health) {
  ok('health', JSON.stringify(health.stats ?? health));
}

console.log('\nTables');
for (const table of REQUIRED_TABLES) {
  try {
    await select(config, table, 'select=*&limit=1');
    ok(`bridge.${table}`);
  } catch (error) {
    bad(`bridge.${table}`, error.code === 'PGRST205' ? 'missing - run the migrations' : error.message);
  }
}

console.log('\nFunctions');
const missing = [];
for (const [fn, args] of REQUIRED_FUNCTIONS) {
  try {
    await rpc(config, fn, args);
    ok(`bridge.${fn}()`);
  } catch (error) {
    if (isMissingFunction(error)) {
      bad(`bridge.${fn}()`, 'missing - run the migrations');
      missing.push(fn);
    } else {
      // Any business error proves the function exists and is executable.
      ok(`bridge.${fn}()`, `rejected the probe (${error.code ?? error.message})`);
    }
  }
}

console.log('\nRegistered servers');
try {
  const servers = await select(config, 'servers', 'select=id,loader,enabled,last_seen_at,gift_policy,allow_gifts&order=id');
  if (!servers?.length) {
    bad('no game servers registered', 'run: node scripts/register-server.mjs --id folia-main --loader folia');
  } else {
    for (const server of servers) {
      const seen = server.last_seen_at ? new Date(server.last_seen_at).toISOString() : 'never';
      const gifts = server.allow_gifts ? `gifts: ${server.gift_policy}` : 'gifts: disabled (send)';
      ok(`${server.id} (${server.loader})`,
        `${server.enabled ? 'enabled' : 'DISABLED'}, ${gifts}, last seen ${seen}`);
    }
  }
} catch (error) {
  bad('could not list servers', error.message);
}

console.log('');
if (problems.length === 0) {
  console.log('All checks passed.');
  process.exit(0);
}
console.log(`${problems.length} problem(s) need attention:`);
for (const problem of problems) console.log(`  - ${problem}`);
process.exit(1);
