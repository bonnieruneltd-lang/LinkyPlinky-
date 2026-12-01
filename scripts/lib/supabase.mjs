// Shared helpers for the operator scripts: env loading and a tiny PostgREST
// caller. Kept dependency-free so it runs anywhere Node is installed.
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Parses KEY=VALUE lines, ignoring comments and blank lines. */
export function parseEnvFile(path) {
  const out = {};
  if (!path || !existsSync(path)) return out;
  for (const rawLine of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/**
 * Resolves the backend URL and secret key from, in order:
 *   1. explicit overrides
 *   2. process.env
 *   3. secrets/bridge.env
 */
export function resolveBackend(overrides = {}) {
  const file = overrides.envFile ?? resolve(REPO_ROOT, 'secrets', 'bridge.env');
  const fromFile = parseEnvFile(file);

  const url = overrides.url ?? process.env.SUPABASE_URL ?? fromFile.SUPABASE_URL ?? process.env.BRIDGE_SUPABASE_URL ?? fromFile.BRIDGE_SUPABASE_URL;
  const key = overrides.key
    ?? process.env.SUPABASE_SERVICE_ROLE_KEY
    ?? process.env.SUPABASE_SECRET_KEY
    ?? fromFile.SUPABASE_SERVICE_ROLE_KEY
    ?? fromFile.SUPABASE_SECRET_KEY
    ?? fromFile.SUPABASE_SECRET_KEY;

  if (!url) {
    throw new Error(`SUPABASE_URL is not set (checked the environment and ${file}).`);
  }
  if (!key) {
    throw new Error(`A Supabase secret key is not set (checked the environment and ${file}).`);
  }
  return { url: url.replace(/\/+$/, ''), key, envFile: file };
}

/** Calls a function in the `bridge` schema. */
export async function rpc(config, fn, params = {}) {
  const response = await fetch(`${config.url}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      apikey: config.key,
      authorization: `Bearer ${config.key}`,
      'accept-profile': 'bridge',
      'content-profile': 'bridge',
    },
    body: JSON.stringify(params),
  });

  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }

  if (!response.ok) {
    const code = body?.code ?? `HTTP_${response.status}`;
    const error = new Error(body?.message ?? `request failed with ${response.status}`);
    error.code = code;
    error.hint = body?.hint;
    throw error;
  }
  return body;
}

/** Reads a table in the `bridge` schema (used by the doctor). */
export async function select(config, table, query = 'select=*&limit=1') {
  const response = await fetch(`${config.url}/rest/v1/${table}?${query}`, {
    headers: {
      apikey: config.key,
      authorization: `Bearer ${config.key}`,
      'accept-profile': 'bridge',
    },
  });
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!response.ok) {
    const error = new Error(body?.message ?? `request failed with ${response.status}`);
    error.code = body?.code ?? `HTTP_${response.status}`;
    throw error;
  }
  return body;
}

export function mask(secret) {
  if (!secret) return '(unset)';
  if (secret.length <= 12) return '***';
  return `${secret.slice(0, 7)}…${secret.slice(-4)}`;
}
