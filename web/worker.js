/**
 * myriddim remote — the published phone app.
 *
 * Serves the phone UI and a tiny device registry. The desktop publishes its
 * current tunnel address here while phone control is on; the phone resolves
 * that address with the credentials it received when it paired (or with the
 * six-digit code the first time) and then talks to the desktop directly.
 *
 * The registry only stores: device id, a hash of the device secret, the
 * current public URL, and the short-lived pairing code. No library data, no
 * credentials for YouTube, nothing about what is playing.
 *
 * This Worker deliberately resolves no media itself. Audio and video only ever
 * come from the paired desktop on 127.0.0.1:5178, never from this edge, so no
 * route below can hand third-party audio bytes to a caller.
 */

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

const CODE_WINDOW_SECONDS = 600;
const CODE_LOOKUPS_PER_WINDOW = 25;
const REGISTRATION_TTL_SECONDS = 60 * 60 * 24 * 30;
const STALE_AFTER_SECONDS = 60 * 60 * 24 * 14;
const STALE_ADDRESS_SECONDS = 180;

const reply = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });

async function sha256(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

let schemaReady = null;
function ensureSchema(env) {
  if (!env.DB) return Promise.reject(new Error('database binding missing'));
  if (!schemaReady) {
    schemaReady = (async () => {
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS devices (
           device_id TEXT PRIMARY KEY,
           secret_hash TEXT NOT NULL,
           url TEXT,
           code TEXT,
           code_expires INTEGER NOT NULL DEFAULT 0,
           updated_at INTEGER NOT NULL
         )`,
      ).run();
      await env.DB.prepare('CREATE INDEX IF NOT EXISTS devices_code ON devices (code)').run();
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS code_throttle (
           ip TEXT NOT NULL,
           window_start INTEGER NOT NULL,
           hits INTEGER NOT NULL DEFAULT 0,
           PRIMARY KEY (ip, window_start)
         )`,
      ).run();
    })().catch((error) => {
      schemaReady = null;
      throw error;
    });
  }
  return schemaReady;
}

async function readJson(request) {
  try {
    const body = await request.json();
    return body && typeof body === 'object' ? body : {};
  } catch {
    return null;
  }
}

const cleanUrl = (value) => String(value || '').trim().replace(/\/+$/, '');

function validPublicUrl(value) {
  if (!value || value.length > 300) return false;
  if (!/^https:\/\/[a-z0-9][a-z0-9.-]*(\.[a-z]{2,})?(:\\d+)?$/i.test(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !['localhost', '127.0.0.1'].includes(parsed.hostname);
  } catch {
    return false;
  }
}

async function register(request, env) {
  const body = await readJson(request);
  if (!body) return reply({ error: 'Expected a JSON body' }, 400);
  const deviceId = String(body.device_id || '').trim();
  const secret = String(body.secret || '');
  const url = cleanUrl(body.url);
  const code = body.code ? String(body.code).trim() : null;
  const ttl = Math.min(Math.max(Number(body.ttl) || CODE_WINDOW_SECONDS, 60), REGISTRATION_TTL_SECONDS);
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(deviceId)) return reply({ error: 'Invalid device id' }, 400);
  if (secret.length < 16 || secret.length > 200) return reply({ error: 'Invalid device secret' }, 400);
  if (!validPublicUrl(url)) return reply({ error: 'Invalid public address' }, 400);
  if (code !== null && !/^\d{6}$/.test(code)) return reply({ error: 'Invalid pairing code' }, 400);

  await ensureSchema(env);
  const hash = await sha256(secret);
  const now = Math.floor(Date.now() / 1000);
  const existing = await env.DB.prepare('SELECT secret_hash FROM devices WHERE device_id = ?').bind(deviceId).first();
  if (existing && existing.secret_hash !== hash) {
    return reply({ error: 'This device id is already registered' }, 403);
  }
  await env.DB.prepare(
    `INSERT INTO devices (device_id, secret_hash, url, code, code_expires, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(device_id) DO UPDATE SET
       url = excluded.url,
       code = excluded.code,
       code_expires = excluded.code_expires,
       updated_at = excluded.updated_at`,
  )
    .bind(deviceId, hash, url, code, code ? now + ttl : 0, now)
    .run();
  await env.DB.prepare('DELETE FROM devices WHERE updated_at < ?').bind(now - STALE_AFTER_SECONDS).run();
  return reply({ ok: true, url, expires_at: code ? now + ttl : 0 });
}

async function unregister(request, env) {
  const body = await readJson(request);
  if (!body) return reply({ error: 'Expected a JSON body' }, 400);
  const deviceId = String(body.device_id || '').trim();
  const secret = String(body.secret || '');
  if (!deviceId || !secret) return reply({ error: 'Missing device credentials' }, 400);
  await ensureSchema(env);
  const existing = await env.DB.prepare('SELECT secret_hash FROM devices WHERE device_id = ?').bind(deviceId).first();
  if (!existing) return reply({ ok: true });
  if (existing.secret_hash !== (await sha256(secret))) return reply({ error: 'Bad secret' }, 403);
  await env.DB.prepare('DELETE FROM devices WHERE device_id = ?').bind(deviceId).run();
  return reply({ ok: true });
}

async function lookup(url, env) {
  const deviceId = String(url.searchParams.get('device_id') || '').trim();
  const secret = String(url.searchParams.get('secret') || '');
  if (!deviceId || !secret) return reply({ error: 'Missing device credentials' }, 400);
  await ensureSchema(env);
  const row = await env.DB.prepare('SELECT url, secret_hash, updated_at FROM devices WHERE device_id = ?')
    .bind(deviceId)
    .first();
  if (!row || !row.url) return reply({ error: 'This desktop has not shared an address yet' }, 404);
  if (row.secret_hash !== (await sha256(secret))) return reply({ error: 'Bad secret' }, 403);
  const now = Math.floor(Date.now() / 1000);
  const age = Math.max(0, now - row.updated_at);
  // The desktop refreshes every 25 seconds. A much older address belongs to a
  // stopped player: never send a phone to a link that cannot answer.
  if (age > STALE_ADDRESS_SECONDS) {
    return reply({ error: 'This desktop is offline', stale: true, age }, 404);
  }
  return reply({ url: row.url, age });
}

async function codeLookup(request, url, env) {
  const code = String(url.searchParams.get('code') || '').trim();
  if (!/^\d{6}$/.test(code)) return reply({ error: 'Enter the six-digit code' }, 400);
  await ensureSchema(env);
  const now = Math.floor(Date.now() / 1000);
  const ip = request.headers.get('cf-connecting-ip') || 'local';
  const windowStart = now - (now % CODE_WINDOW_SECONDS);
  const seen = await env.DB.prepare('SELECT hits FROM code_throttle WHERE ip = ? AND window_start = ?')
    .bind(ip, windowStart)
    .first();
  if ((seen?.hits || 0) >= CODE_LOOKUPS_PER_WINDOW) {
    return reply({ error: 'Too many attempts. Wait a few minutes and try again.' }, 429);
  }
  await env.DB.prepare(
    `INSERT INTO code_throttle (ip, window_start, hits) VALUES (?, ?, 1)
     ON CONFLICT(ip, window_start) DO UPDATE SET hits = hits + 1`,
  )
    .bind(ip, windowStart)
    .run();
  if (Math.random() < 0.02) {
    await env.DB.prepare('DELETE FROM code_throttle WHERE window_start < ?').bind(now - CODE_WINDOW_SECONDS * 6).run();
  }
  const row = await env.DB.prepare(
    'SELECT url, device_id, code_expires FROM devices WHERE code = ? AND code_expires > ? LIMIT 1',
  )
    .bind(code, now)
    .first();
  if (!row || !row.url) return reply({ error: 'That code is wrong or has expired' }, 404);
  return reply({ url: row.url, device_id: row.device_id, expires_in: Math.max(0, row.code_expires - now) });
}

async function registry(request, env, url) {
  const route = url.pathname.replace('/api/registry/', '').replace(/\/+$/, '');
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: JSON_HEADERS });
  if (route === 'health') return reply({ ok: true, service: 'myriddim-registry', time: Date.now() });
  if (route === 'register' && request.method === 'POST') return register(request, env);
  if (route === 'unregister' && request.method === 'POST') return unregister(request, env);
  if (route === 'lookup' && request.method === 'GET') return lookup(url, env);
  if (route === 'code' && request.method === 'GET') return codeLookup(request, url, env);
  return reply({ error: 'Not found' }, 404);
}

async function phonePage(request, url, env) {
  const asset = await env.ASSETS.fetch(new URL('/index.html', url).toString());
  const headers = new Headers(asset.headers);
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'no-referrer');
  headers.set('cache-control', 'no-cache');
  return new Response(asset.body, { status: asset.status, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      if (url.pathname.startsWith('/api/registry/')) {
        try {
          return await registry(request, env, url);
        } catch (error) {
          return reply({ error: error && error.message ? error.message : 'Registry unavailable' }, 500);
        }
      }
      // /api/yt/* and /api/sc/* used to resolve and relay audio here. They are
      // gone: this Worker never returns third-party media to any caller.
      return reply({ error: 'Not found' }, 404);
    }
    if (url.pathname === '/' || url.pathname === '/mobile') {
      return phonePage(request, url, env);
    }
    return env.ASSETS.fetch(request);
  },
};
