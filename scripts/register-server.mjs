#!/usr/bin/env node
/**
 * Mints (or rotates) the token a game server uses to talk to the bridge.
 *
 *   node scripts/register-server.mjs --id folia-main --loader folia --name "Folia Main"
 *   node scripts/register-server.mjs --id forge-main --loader forge --name "Forge Main"
 *
 * The plaintext token is printed exactly once: only its SHA-256 hash is stored
 * in the database. Re-running the command rotates the token.
 */
import { randomBytes } from 'node:crypto';
import { resolveBackend, rpc, mask } from './lib/supabase.mjs';

function parseArgs(argv) {
  const args = {
    loader: 'other', name: null, id: null, maxPending: 10, maxItems: 36, ttlMinutes: 10080,
    giftPolicy: 'require_recipient', allowGifts: true, trustMinutes: 10080, json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--id') args.id = argv[++i];
    else if (arg === '--loader') args.loader = argv[++i];
    else if (arg === '--name') args.name = argv[++i];
    else if (arg === '--max-pending') args.maxPending = Number(argv[++i]);
    else if (arg === '--max-items') args.maxItems = Number(argv[++i]);
    else if (arg === '--ttl-minutes') args.ttlMinutes = Number(argv[++i]);
    else if (arg === '--gift-policy') args.giftPolicy = argv[++i];
    else if (arg === '--trust-minutes') args.trustMinutes = Number(argv[++i]);
    else if (arg === '--no-gifts-sent') args.allowGifts = false;
    else if (arg === '--json') args.json = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
  }
  return args;
}

const GIFT_POLICIES = ['open', 'require_recipient', 'require_staff', 'deny'];

function usage() {
  console.log(`Usage: node scripts/register-server.mjs --id <id> --loader <folia|forge> [options]

Options:
  --id <id>             server id used by the plugin/mod (e.g. folia-main)
  --loader <loader>     folia | forge | other
  --name <name>         pretty name shown in the database
  --max-pending <n>     how many unclaimed keys one player may hold (default 10)
  --max-items <n>       item cap per transfer (default 36)
  --ttl-minutes <n>     default key lifetime (default 10080 = 7 days)

Gift policy (what THIS server does when another account sends items to one of
its players):
  --gift-policy open              accept automatically (default: require_recipient)
  --gift-policy require_recipient the recipient must run /bridge accept
  --gift-policy require_staff     staff must run /bridge approve
  --gift-policy deny              refuse gifts entirely
  --no-gifts-sent                 players here may not gift to other accounts
  --trust-minutes <n>             how long an accepted pair stays trusted (0 disables, default 10080 = 7 days)

Environment (or secrets/bridge.env):
  SUPABASE_URL          https://<project>.supabase.co
  SUPABASE_SECRET_KEY   service/secret key - NEVER ship this to a game server`);
}

function tokenFor(id) {
  return `brg_${id.replace(/[^a-z0-9]/g, '').slice(0, 12)}_${randomBytes(24).toString('hex')}`;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  usage();
  process.exit(0);
}
if (!args.id || !/^[a-z0-9][a-z0-9_-]{1,31}$/.test(args.id)) {
  console.error('error: --id is required and must be 2..32 chars of [a-z0-9_-]');
  process.exit(2);
}
if (!GIFT_POLICIES.includes(args.giftPolicy)) {
  console.error(`error: --gift-policy must be one of ${GIFT_POLICIES.join(', ')}`);
  process.exit(2);
}

const config = resolveBackend();
const token = tokenFor(args.id);
const displayName = args.name ?? args.id;

try {
  await rpc(config, 'register_server', {
    p_id: args.id,
    p_display_name: displayName,
    p_loader: args.loader,
    p_token: token,
    p_max_pending: args.maxPending,
    p_max_items: args.maxItems,
    p_max_bytes: 262144,
    p_ttl_minutes: args.ttlMinutes,
    p_gift_policy: args.giftPolicy,
    p_allow_gifts: args.allowGifts,
    p_trust_minutes: args.trustMinutes,
  });
} catch (error) {
  console.error(`error: could not register "${args.id}": ${error.message}`);
  if (error.code === 'PGRST106') {
    console.error('hint: expose the `bridge` schema under Project Settings -> API -> Exposed schemas.');
  }
  if (error.code === 'PGRST202' || /could not find the function/i.test(error.message)) {
    console.error('hint: run the migrations first: supabase db push (or psql -f supabase/migrations/*.sql).');
  }
  process.exit(1);
}

const endpoint = `${config.url}/functions/v1/bridge`;

if (args.json) {
  console.log(JSON.stringify({
    serverId: args.id,
    token,
    endpoint,
    giftPolicy: args.giftPolicy,
    allowGifts: args.allowGifts,
    trustMinutes: args.trustMinutes,
  }, null, 2));
  process.exit(0);
}

console.log(`
Registered "${args.id}" (${args.loader}) against ${config.url}
  gift policy : ${args.giftPolicy}${args.allowGifts ? '' : ' (this server may not send gifts)'}
  trust window: ${args.trustMinutes} minutes (0 = never trust)
  secret key  : ${mask(config.key)}

  TOKEN (copy it now, it is not recoverable): ${token}

--- Folia / Paper: plugins/ItemBridge/config.yml -----------------------------
bridge:
  endpoint: "${endpoint}"
  server-id: "${args.id}"
  token: "${token}"

--- Forge: config/itembridge-server.toml -------------------------------------
[bridge]
  endpoint = "${endpoint}"
  serverId = "${args.id}"
  token = "${token}"

Both servers must use their OWN id and token. Rotate a leaked token by running
this script again with the same --id.
`);
