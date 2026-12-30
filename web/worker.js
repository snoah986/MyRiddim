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
 * The Worker also relays audio for the published page when no computer is
 * paired: `/api/yt/*` and `/api/sc/*` resolve a known video or track id and pass
 * the bytes through without storing them. The caller never supplies a media
 * address, and SoundCloud parts must be on SoundCloud's own hosts.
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
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS yt_pending (
           id TEXT PRIMARY KEY,
           device_code TEXT NOT NULL,
           interval INTEGER NOT NULL DEFAULT 5,
           expires_at INTEGER NOT NULL,
           created_at INTEGER NOT NULL
         )`,
      ).run();
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS yt_accounts (
           id TEXT PRIMARY KEY,
           access_token TEXT NOT NULL,
           refresh_token TEXT NOT NULL DEFAULT '',
           expires_at INTEGER NOT NULL,
           name TEXT NOT NULL DEFAULT '',
           picture TEXT NOT NULL DEFAULT '',
           created_at INTEGER NOT NULL,
           updated_at INTEGER NOT NULL
         )`,
      ).run();
      // SoundCloud songs added to a YouTube playlist stay here, in Riddim only.
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS yt_playlist_extras (
           account_id TEXT NOT NULL,
           playlist_id TEXT NOT NULL,
           video_id TEXT NOT NULL,
           track TEXT NOT NULL,
           position INTEGER NOT NULL DEFAULT 0,
           created_at INTEGER NOT NULL,
           PRIMARY KEY (account_id, playlist_id, video_id)
         )`,
      ).run();
      // Browser sign-in: a pending Google redirect and its one-time handoff.
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS yt_web_pending (
           state_hash TEXT PRIMARY KEY,
           verifier TEXT NOT NULL,
           redirect_uri TEXT NOT NULL,
           handoff_hash TEXT NOT NULL,
           status TEXT NOT NULL DEFAULT 'pending',
           error TEXT NOT NULL DEFAULT '',
           token TEXT NOT NULL DEFAULT '',
           name TEXT NOT NULL DEFAULT '',
           picture TEXT NOT NULL DEFAULT '',
           expires_at INTEGER NOT NULL,
           created_at INTEGER NOT NULL
         )`,
      ).run();
      await env.DB.prepare('CREATE INDEX IF NOT EXISTS yt_web_pending_handoff ON yt_web_pending (handoff_hash)').run();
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

// --- search -----------------------------------------------------------------------
// The published page uses the Worker for YouTube and SoundCloud search when no
// computer is paired. These routes return song details only: the Worker still
// never resolves, stores or serves any audio or video bytes.
const ytUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const YT_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';
const YT_SONGS_PARAMS = 'EgWKAQIIAWoMEA4QChADEAQQCRAF';
const SC_CLIENT_TTL = 6 * 60 * 60 * 1000;
const SC_CLIENT_RETRY = 45 * 1000;
const scClient = { id: '', at: 0, failedAt: 0 };

async function fetchTimed(url, options, ms = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...(options || {}), signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function textOf(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (value.simpleText) return String(value.simpleText);
  if (Array.isArray(value.runs)) return value.runs.map((run) => String(run && run.text ? run.text : '')).join('');
  if (typeof value === 'object' && value.content) return String(value.content);
  return '';
}

function ytSongFromRenderer(video) {
  const id = String((video && video.videoId) || '');
  const title = textOf(video && video.title).trim();
  if (!id || !title) return null;
  const artist = (textOf(video.ownerText) || textOf(video.longBylineText) || textOf(video.shortBylineText)).trim();
  const thumbs = (video.thumbnail && video.thumbnail.thumbnails) || [];
  const thumbnail = (thumbs.length && thumbs[thumbs.length - 1] && thumbs[thumbs.length - 1].url)
    || `https://i.ytimg.com/vi/${encodeURIComponent(id)}/hqdefault.jpg`;
  return {
    id, videoId: id, type: 'song', source: 'youtube', stream: 'full',
    title, artist, duration: textOf(video.lengthText).trim(), thumbnail,
  };
}

function collectYtSongs(node, songs, seen, limit) {
  if (!node || typeof node !== 'object' || songs.length >= limit) return;
  if (Array.isArray(node)) {
    for (const item of node) {
      collectYtSongs(item, songs, seen, limit);
      if (songs.length >= limit) return;
    }
    return;
  }
  const video = node.videoRenderer || node.compactVideoRenderer;
  if (video && video.videoId && !seen.has(video.videoId)) {
    const song = ytSongFromRenderer(video);
    if (song) { seen.add(song.videoId); songs.push(song); }
    if (songs.length >= limit) return;
  }
  for (const key of Object.keys(node)) {
    const value = node[key];
    if (value && typeof value === 'object') collectYtSongs(value, songs, seen, limit);
    if (songs.length >= limit) return;
  }
}

function ytInitialData(html) {
  const marker = 'ytInitialData';
  let at = html.indexOf(marker);
  while (at >= 0) {
    const start = html.indexOf('{', at);
    if (start >= 0) {
      let depth = 0, inString = false, quote = '', escaped = false;
      for (let i = start; i < html.length; i += 1) {
        const ch = html[i];
        if (inString) {
          if (escaped) escaped = false;
          else if (ch === '\\') escaped = true;
          else if (ch === quote) inString = false;
          continue;
        }
        if (ch === '"' || ch === "'") { inString = true; quote = ch; continue; }
        if (ch === '{') depth += 1;
        else if (ch === '}') {
          depth -= 1;
          if (depth === 0) {
            try { return JSON.parse(html.slice(start, i + 1)); } catch { break; }
          }
        }
      }
    }
    at = html.indexOf(marker, at + marker.length);
  }
  return null;
}

// YouTube Music's own search gives real song rows (artist, album, length and
// square art), not video uploads with channel names. It is tried first; the
// plain YouTube search below still answers when it is unavailable.
const YT_MUSIC_BASE = 'https://music.youtube.com/youtubei/v1/';

function ytMusicClientVersion() {
  return '1.' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '.01.00';
}

function musicSongFromItem(node) {
  const item = node && node.musicResponsiveListItemRenderer;
  if (!item) return null;
  const colText = (col) => textOf(col && col.musicResponsiveListItemFlexColumnRenderer && col.musicResponsiveListItemFlexColumnRenderer.text);
  const cols = (item.flexColumns || []).map(colText);
  const runs = (item.flexColumns || []).map((col) => {
    const text = col && col.musicResponsiveListItemFlexColumnRenderer && col.musicResponsiveListItemFlexColumnRenderer.text;
    return (text && text.runs) || [];
  });
  let id = '';
  for (const run of runs[0] || []) {
    const candidate = run && run.navigationEndpoint && run.navigationEndpoint.watchEndpoint && run.navigationEndpoint.watchEndpoint.videoId;
    if (candidate) { id = candidate; break; }
  }
  if (!id) {
    const overlay = item.overlay && item.overlay.musicItemThumbnailOverlayRenderer;
    const play = overlay && overlay.content && overlay.content.musicPlayButtonRenderer;
    id = (play && play.playNavigationEndpoint && play.playNavigationEndpoint.watchEndpoint && play.playNavigationEndpoint.watchEndpoint.videoId) || '';
  }
  if (!id && item.playlistItemData) {
    const fallbackId = String(item.playlistItemData.videoId || '');
    if (YT_VIDEO_ID.test(fallbackId)) id = fallbackId;
  }
  if (!YT_VIDEO_ID.test(id)) return null;
  const title = String(cols[0] || '').trim();
  if (!title) return null;
  // The second column is "Song • Artist • Album • 4:56" for songs, or
  // "Video • Channel • 7.7m views • 6:28" for videos. Take the first real
  // segment: the artist (or channel), never the type word or a count.
  const typeWords = new Set(['song', 'video', 'album', 'single', 'ep', 'podcast', 'episode', 'upload', 'live']);
  const segments = String(cols[1] || '').split('•').map((part) => part.trim()).filter(Boolean);
  const nameSegments = segments.filter((part) => !typeWords.has(part.toLowerCase())
    && !/^\d{1,2}:\d{2}(?::\d{2})?$/.test(part) && !/\bviews?\b/i.test(part));
  let artist = nameSegments[0] || segments[0] || '';
  let duration = '';
  for (const col of cols.slice(1)) {
    const hit = /\b(\d{1,2}:\d{2})\b/.exec(col);
    if (hit) duration = hit[1];
  }
  const thumbs = (item.thumbnail && item.thumbnail.musicThumbnailRenderer
    && item.thumbnail.musicThumbnailRenderer.thumbnail
    && item.thumbnail.musicThumbnailRenderer.thumbnail.thumbnails) || [];
  const thumbnail = (thumbs.length && thumbs[thumbs.length - 1] && thumbs[thumbs.length - 1].url)
    || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  return { id, videoId: id, type: 'song', source: 'youtube', stream: 'full', title, artist, duration, thumbnail };
}

function collectMusicSongs(node, songs, seen, limit) {
  if (!node || typeof node !== 'object' || songs.length >= limit) return;
  if (Array.isArray(node)) {
    for (const item of node) {
      collectMusicSongs(item, songs, seen, limit);
      if (songs.length >= limit) return;
    }
    return;
  }
  if (node.musicResponsiveListItemRenderer) {
    const song = musicSongFromItem(node);
    if (song && !seen.has(song.videoId)) {
      seen.add(song.videoId);
      songs.push(song);
    }
    if (songs.length >= limit) return;
  }
  for (const key of Object.keys(node)) {
    const value = node[key];
    if (value && typeof value === 'object') collectMusicSongs(value, songs, seen, limit);
    if (songs.length >= limit) return;
  }
}

// --- search ranking ---------------------------------------------------------------
// Same rules as backend/search_rank.py: the exact song and artist come first,
// then official/album results; covers, live clips, remixes, sped-up versions,
// karaoke, instrumentals, mashups, compilations, reactions, shorts and long
// mixes are pushed down.
const RANK_DESCRIPTOR_RE = /\([^()]*\)|\[[^\]]*\]|\{[^{}]*\}/g;
const RANK_FEAT_RE = /\s*(?:[-\u2013\u2014]\s*)?\b(?:feat\.?|ft\.?|featuring)\b.*$/i;
const RANK_UPLOAD_WORDS_RE = /\b(?:official|music|video|videos|audio|visualizer|visualiser|lyrics?|lyric|m\/v|mv|hd|hq|4k|explicit|clean|remastered|remaster|version|full|live|cover|remix|sped[\s-]*up|slowed|nightcore|karaoke|instrumental|mashup|compilation|mix|extended|radio[\s-]*edit)\b/gi;
const RANK_NOISE = [
  ['cover', -55, /\b(?:cover|covered|remake)\b/],
  ['live', -45, /\b(?:live|concert|tour|unplugged|session)\b/],
  ['remix', -45, /\b(?:remix|remixed|rmx|bootleg|flip)\b/],
  ['speed', -45, /\b(?:sped[\s-]*up|speed[\s-]*up|slowed|nightcore|reverb|bass[\s-]*boosted|8d|pitched)\b/],
  ['karaoke', -55, /\b(?:karaoke|backing[\s-]*track|minus[\s-]*one|sing[\s-]*along|no[\s-]*vocals|instrumental)\b/],
  ['mix', -45, /\b(?:mashup|mega[\s-]*mix|megamix|medley|compilation|mix)\b/],
  ['reaction', -65, /\b(?:reaction|reacts?|review|breakdown|tutorial|lesson|type[\s-]*beat|how[\s-]*to)\b/],
  ['short', -40, /\b(?:shorts?|clip|snippet|teaser|preview)\b/],
  ['loop', -60, /\b(?:loop|1[\s-]*hour|[0-9]+[\s-]*hours?|extended)\b/],
  ['acoustic', -15, /\b(?:acoustic|piano|guitar|violin|lofi|lo[\s-]*fi)\b/],
  ['lyrics', -10, /\b(?:lyrics?|lyric[\s-]*video)\b/],
];
const RANK_ASKED_WORDS = new Set(['cover', 'live', 'remix', 'remixed', 'sped', 'slowed', 'nightcore',
  'karaoke', 'instrumental', 'mashup', 'compilation', 'mix', 'reaction', 'shorts', 'short', 'loop',
  'acoustic', 'piano', 'lyrics', 'lyric', '8d']);

function rankPlain(value) {
  return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/\u2019/g, "'");
}

function normalizeSearchText(value) {
  return rankPlain(value).replace(/[^a-z0-9']+/g, ' ').trim().split(/\s+/).filter(Boolean).join(' ');
}

function baseTitle(value) {
  const text = rankPlain(value).replace(RANK_DESCRIPTOR_RE, ' ').replace(RANK_FEAT_RE, ' ')
    .replace(RANK_UPLOAD_WORDS_RE, ' ');
  return text.replace(/[^a-z0-9']+/g, ' ').trim();
}

function baseArtist(value) {
  const text = rankPlain(value).replace(/\s*-\s*topic\b/g, ' ').replace(/\s*vevo\s*$/g, ' ')
    .replace(/\s*\bofficial\b\s*$/g, ' ');
  return text.replace(/[^a-z0-9'&]+/g, ' ').trim();
}

function primaryArtist(value) {
  return baseArtist(value).split(/\s*(?:,|&|\band\b|\bfeat\b|\bft\b|\bx\b|\bwith\b)\s*/)[0].trim();
}

function rankTokens(value) {
  return String(value || '').split(' ').filter(Boolean);
}

function matchRatio(wanted, available) {
  if (!wanted.length) return 0;
  let hits = 0;
  for (const token of wanted) if (available.has(token)) hits += 1;
  return hits / wanted.length;
}

function searchDurationSeconds(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 100000 ? Math.round(value / 1000) : Math.round(value);
  }
  const text = String(value || '').trim();
  if (!text) return 0;
  if (/^\d+$/.test(text)) return Number(text);
  const parts = text.split(':').map(Number);
  if (parts.some((part) => !Number.isFinite(part))) return 0;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

function songNoisePenalty(titleNorm, artistNorm, queryNorm, wanted) {
  const text = `${titleNorm} ${artistNorm}`;
  let penalty = 0;
  for (const [name, cost, pattern] of RANK_NOISE) {
    if (!pattern.test(text)) continue;
    if (pattern.test(queryNorm)) continue;
    let asked = false;
    for (const token of wanted) if (RANK_ASKED_WORDS.has(token)) { asked = true; break; }
    if (asked) continue;
    penalty += cost;
  }
  return Math.max(-90, penalty);
}

function askedVersionBonus(text, queryNorm) {
  let bonus = 0;
  for (const [, , pattern] of RANK_NOISE) {
    if (pattern.test(queryNorm) && pattern.test(text)) bonus += 100;
  }
  return bonus;
}

function songRankScore(query, item, bonus = 0) {
  const queryNorm = normalizeSearchText(query);
  const titleNorm = normalizeSearchText(item && item.title);
  const rawArtist = String((item && item.artist) || '');
  const artistNorm = normalizeSearchText(rawArtist.replace(/\s*-\s*topic\s*$/i, '').replace(/\s*vevo\s*$/i, ''));
  const titleBase = baseTitle(item && item.title);
  const artistBase = baseArtist(rawArtist);
  const titleTokens = rankTokens(titleBase || titleNorm);
  const artistTokens = rankTokens(artistBase || artistNorm);
  const queryTokens = rankTokens(queryNorm);
  const wanted = new Set(queryTokens);
  const available = new Set([...titleTokens, ...artistTokens]);
  const titleSet = new Set(titleTokens);
  const artistSet = new Set(artistTokens);
  const containsAll = (wantedSet, set) => wantedSet.size > 0 && [...wantedSet].every((token) => set.has(token));
  let score = 0;

  if (titleNorm && queryNorm === titleNorm) score += 120;
  if (titleBase && queryNorm === titleBase) score += 20;
  const joined = new Set([`${titleBase} ${artistBase}`.trim(), `${artistBase} ${titleBase}`.trim()]);
  if (joined.has(queryNorm)) score += 110;
  if (titleBase && titleBase.length >= 2 && (titleNorm.includes(queryNorm) || queryNorm.includes(titleBase))) score += 55;
  if (containsAll(wanted, available)) score += 35;
  if (containsAll(wanted, titleSet)) score += 30;
  if (containsAll(wanted, artistSet)) score += 25;
  score += matchRatio(queryTokens, available) * 25;
  score += matchRatio(queryTokens, titleSet) * 15;

  if (artistBase && queryNorm === artistBase) score += 40;
  if (artistBase && artistBase.length >= 3 && queryNorm.includes(artistBase)) score += 30;
  if (artistTokens.length && wanted.size) score += matchRatio(artistTokens, wanted) * 25;
  if (artistTokens.length && wanted.size && artistTokens.every((token) => wanted.has(token))) score += 20;
  const anyArtistHit = artistTokens.some((token) => wanted.has(token));
  if (wanted.size && artistTokens.length && !anyArtistHit && queryNorm !== titleBase) score -= 18;

  const rawTitle = String((item && item.title) || '').toLowerCase();
  const lowerArtist = rawArtist.toLowerCase();
  if (lowerArtist.includes('topic') || lowerArtist.includes('vevo') || rawTitle.includes('official') || lowerArtist.includes('official')) score += 5;

  score += songNoisePenalty(titleNorm, artistNorm, queryNorm, wanted);
  score += askedVersionBonus(`${titleNorm} ${artistNorm}`, queryNorm);

  const seconds = searchDurationSeconds(item && item.duration);
  if (seconds) {
    const requestedLong = ['mix', 'compilation', 'album', 'live', 'set', 'concert', 'podcast'].some((word) => wanted.has(word));
    if (seconds < 25) score -= 25;
    else if (seconds > 20 * 60 && !requestedLong) score -= 55;
    else if (seconds > 10 * 60 && !requestedLong) score -= 35;
  }
  return score + bonus;
}

function rankSongs(query, songs, limit = null, bonus = null) {
  const scored = [];
  (songs || []).forEach((item, index) => {
    if (!item || typeof item !== 'object') return;
    let extra = 0;
    if (bonus) { try { extra = Number(bonus(item)) || 0; } catch { extra = 0; } }
    scored.push([songRankScore(query, item, extra), index, item]);
  });
  scored.sort((a, b) => (b[0] - a[0]) || (a[1] - b[1]));
  const ranked = [];
  const seenIds = new Set();
  const seenKeys = new Set();
  for (const [, , item] of scored) {
    const id = String(item.videoId || item.id || '');
    const titleKey = baseTitle(item.title) || normalizeSearchText(item.title);
    const artistKey = primaryArtist(item.artist) || normalizeSearchText(item.artist);
    const key = titleKey ? `${titleKey}\n${artistKey}` : '';
    if (id && seenIds.has(id)) continue;
    if (key && seenKeys.has(key)) continue;
    if (id) seenIds.add(id);
    if (key) seenKeys.add(key);
    ranked.push(item);
    if (limit !== null && ranked.length >= limit) break;
  }
  return ranked;
}

async function youtubeMusicSearch(query, limit) {
  const version = ytMusicClientVersion();
  const visitor = await youtubeVisitor().catch(() => '');
  const client = { clientName: 'WEB_REMIX', clientVersion: version, hl: 'en', gl: 'GB' };
  if (visitor) client.visitorData = visitor;
  const headers = {
    'content-type': 'application/json', 'user-agent': ytUA,
    'accept-language': 'en-GB,en;q=0.9', origin: 'https://music.youtube.com', referer: 'https://music.youtube.com/',
    'x-youtube-client-name': '67', 'x-youtube-client-version': version,
    'x-goog-api-format-version': '2',
  };
  if (visitor) headers['x-goog-visitor-id'] = visitor;
  const response = await fetchTimed(`${YT_MUSIC_BASE}search?prettyPrint=false`, {
    method: 'POST', headers,
    body: JSON.stringify({ context: { client }, query, params: YT_SONGS_PARAMS }),
  }, 12000);
  if (!response.ok) throw new Error(`YouTube Music answered ${response.status}`);
  const songs = [];
  collectMusicSongs(await response.json(), songs, new Set(), limit);
  return songs;
}

// JS string escapes (\x3d, \u0026, ...) wrap the data in music.youtube.com's
// server-rendered page. Decode them, then read the JSON.
function decodeJsString(raw) {
  const simple = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', '0': '\0', '\\': '\\', "'": "'", '"': '"', '/': '/' };
  return String(raw || '').replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|.)/g, (match, esc) => {
    if (esc[0] === 'x' && esc.length === 3) return String.fromCharCode(parseInt(esc.slice(1), 16));
    if (esc[0] === 'u' && esc.length === 5) return String.fromCharCode(parseInt(esc.slice(1), 16));
    return simple[esc] !== undefined ? simple[esc] : esc;
  });
}

function ytMusicPageData(html) {
  const start = html.indexOf('const initialData = []');
  const end = start >= 0 ? html.indexOf('YTMUSIC_INITIAL_DATA', start) : -1;
  if (start >= 0) {
    const region = html.slice(start, end > start ? end : html.length);
    const pattern = /data:\s*'((?:[^'\\]|\\.)*)'/g;
    let match;
    while ((match = pattern.exec(region))) {
      const text = decodeJsString(match[1]);
      if (!text || text[0] !== '{') continue;
      let data;
      try { data = JSON.parse(text); } catch { continue; }
      if (JSON.stringify(data).includes('musicResponsiveListItemRenderer')) return data;
    }
  }
  return ytInitialData(html);
}

// The POST search endpoint refuses Cloudflare's addresses (HTTP 403), but the
// search page itself answers. The page carries the same song rows.
async function youtubeMusicSearchPage(query, limit) {
  const url = `https://music.youtube.com/search?q=${encodeURIComponent(query)}&sp=${encodeURIComponent(YT_SONGS_PARAMS)}`;
  const response = await fetchTimed(url, {
    headers: { 'user-agent': ytUA, 'accept-language': 'en-GB,en;q=0.9', cookie: 'SOCS=CAI' },
  }, 12000);
  if (!response.ok) throw new Error(`YouTube Music search page answered ${response.status}`);
  const data = ytMusicPageData(await response.text());
  if (!data) throw new Error('YouTube Music search page had no song data');
  const songs = [];
  collectMusicSongs(data, songs, new Set(), limit);
  return songs;
}

async function youtubeSearch(query, limit) {
  const seen = new Set();
  const songs = [];
  // Gather extra results, then rank them before cutting to the requested limit.
  const gatherLimit = Math.max(limit * 2, 30);
  let error = null;
  const add = (list) => {
    for (const song of list || []) {
      if (song && song.videoId && !seen.has(song.videoId)) { seen.add(song.videoId); songs.push(song); }
      if (songs.length >= gatherLimit) break;
    }
  };
  try {
    add(await youtubeMusicSearch(query, gatherLimit));
  } catch (exc) { error = exc; }
  if (!songs.length) {
    try {
      add(await youtubeMusicSearchPage(query, gatherLimit));
    } catch (exc) { error = error || exc; }
  }
  if (songs.length) return rankSongs(query, songs, limit);
  try {
    const response = await fetchTimed(`https://www.youtube.com/youtubei/v1/search?key=${YT_KEY}&prettyPrint=false`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': ytUA,
        'accept-language': 'en-GB,en;q=0.9',
        origin: 'https://www.youtube.com',
        referer: 'https://www.youtube.com/',
      },
      body: JSON.stringify({
        context: { client: { clientName: 'WEB', clientVersion: '2.20240101.00.00', hl: 'en', gl: 'GB' } },
        query,
        params: YT_SONGS_PARAMS,
      }),
    }, 12000);
    if (!response.ok) throw new Error(`YouTube answered ${response.status}`);
    collectYtSongs(await response.json(), songs, seen, gatherLimit);
  } catch (exc) {
    error = exc;
  }
  if (!songs.length) {
    try {
      const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=${encodeURIComponent(YT_SONGS_PARAMS)}`;
      const response = await fetchTimed(url, {
        headers: { 'user-agent': ytUA, 'accept-language': 'en-GB,en;q=0.9', cookie: 'CONSENT=YES+; SOCS=CAI' },
      }, 12000);
      if (!response.ok) throw new Error(`YouTube answered ${response.status}`);
      const data = ytInitialData(await response.text());
      if (data) collectYtSongs(data, songs, seen, gatherLimit);
    } catch (exc) {
      if (!songs.length) error = error || exc;
    }
  }
  if (error && !songs.length) throw error;
  return rankSongs(query, songs, limit);
}

function findScClientId(text) {
  const patterns = [
    /[?&,{]\s*client_id\s*[:=]\s*["']([0-9a-zA-Z]{32})["']/,
    /client_id["']?\s*[:=]\s*["']([0-9a-zA-Z]{32})["']/,
    /client_id=([0-9a-zA-Z]{32})/,
  ];
  for (const pattern of patterns) {
    const found = pattern.exec(text || '');
    if (found) return found[1];
  }
  return '';
}

async function soundcloudClientId(force) {
  const now = Date.now();
  if (!force && scClient.id && now - scClient.at < SC_CLIENT_TTL) return scClient.id;
  if (!force && !scClient.id && now - scClient.failedAt < SC_CLIENT_RETRY) return '';
  try {
    const page = await fetchTimed('https://soundcloud.com/', {
      headers: { 'user-agent': ytUA, 'accept-language': 'en-GB,en;q=0.9' },
    }, 12000);
    if (!page.ok) throw new Error(`SoundCloud answered ${page.status}`);
    const html = await page.text();
    let id = findScClientId(html);
    if (!id) {
      const scripts = [...html.matchAll(/<script[^>]+src="(https:\/\/[^"]+\.js)"/g)].map((match) => match[1]);
      for (const script of scripts.reverse().slice(0, 30)) {
        try {
          const asset = await fetchTimed(script, {
            headers: { 'user-agent': ytUA, 'accept-language': 'en-GB,en;q=0.9' },
          }, 12000);
          if (!asset.ok) continue;
          id = findScClientId(await asset.text());
          if (id) break;
        } catch { /* try the next script */ }
      }
    }
    if (id) { scClient.id = id; scClient.at = Date.now(); scClient.failedAt = 0; return id; }
    scClient.failedAt = Date.now();
  } catch {
    scClient.failedAt = Date.now();
  }
  return scClient.id || '';
}

function scStreamKind(raw) {
  if (!raw || raw.streamable === false) return 'none';
  const formats = (raw.media && raw.media.transcodings) || [];
  const plain = (protocol) => formats.some((item) => item && item.format
    && item.format.protocol === protocol && !String(item.format.mime_type || '').includes('encrypted'));
  if (String(raw.policy) === 'SNIP') return plain('progressive') ? 'preview' : 'none';
  if (plain('progressive')) return 'full';
  if (plain('hls')) return 'full';
  return 'none';
}

function scSongFromRaw(raw) {
  const id = String((raw && raw.id) || '');
  if (!id) return null;
  const user = raw.user || {};
  const artwork = raw.artwork_url || user.avatar_url || '';
  return {
    id, videoId: id, type: 'song', source: 'soundcloud', stream: scStreamKind(raw),
    title: String(raw.title || 'Unknown title'),
    artist: String(user.username || (raw.publisher_metadata && raw.publisher_metadata.artist) || 'Unknown artist'),
    duration: Math.max(0, Math.round(Number(raw.duration || 0) / 1000)),
    thumbnail: String(artwork).replace('-large', '-t500x500'),
    permalink: String(raw.permalink_url || ''),
  };
}

async function soundcloudSearch(query, limit) {
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const clientId = await soundcloudClientId(attempt > 0);
    if (!clientId) break;
    try {
      const apiLimit = Math.min(Math.max(limit * 2, 30), 60);
      const url = `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(query)}&limit=${apiLimit}&client_id=${encodeURIComponent(clientId)}`;
      const response = await fetchTimed(url, {
        headers: { 'user-agent': ytUA, accept: 'application/json', 'accept-language': 'en-GB,en;q=0.9' },
      }, 12000);
      if ((response.status === 401 || response.status === 403) && attempt === 0) {
        scClient.id = ''; scClient.at = 0;
        lastError = new Error(`SoundCloud answered ${response.status}`);
        continue;
      }
      if (!response.ok) throw new Error(`SoundCloud answered ${response.status}`);
      const data = await response.json();
      const songs = ((data && data.collection) || []).map(scSongFromRaw).filter(Boolean);
      return rankSongs(query, songs, limit);
    } catch (exc) {
      lastError = exc;
      break;
    }
  }
  if (lastError) throw lastError;
  throw new Error('SoundCloud is not answering right now');
}

function queryLimit(url) {
  const query = String(url.searchParams.get('q') || '').trim().slice(0, 120);
  let limit = Number(url.searchParams.get('limit') || 24);
  if (!Number.isFinite(limit)) limit = 24;
  limit = Math.min(Math.max(Math.trunc(limit), 1), 30);
  return { query, limit };
}

async function searchRoutes(request, url) {
  const { query, limit } = queryLimit(url);
  if (url.pathname === '/api/yt/search') {
    if (!query) return reply({ query: '', source: 'youtube', songs: [], results: [], tracks: [] });
    try {
      const songs = await youtubeSearch(query, limit);
      return reply({ query, source: 'youtube', songs, results: songs, tracks: songs });
    } catch {
      return reply({ error: 'YouTube search is not answering right now', retryable: true,
        query, source: 'youtube', songs: [], results: [], tracks: [] }, 503);
    }
  }
  if (url.pathname === '/api/sc/search') {
    if (!query) return reply({ query: '', source: 'soundcloud', configured: true, songs: [], results: [], tracks: [] });
    try {
      const songs = await soundcloudSearch(query, limit);
      return reply({ query, source: 'soundcloud', configured: true, songs, results: songs, tracks: songs });
    } catch {
      return reply({ error: 'SoundCloud search is not answering right now', retryable: true,
        query, source: 'soundcloud', configured: true, songs: [], results: [], tracks: [] }, 503);
    }
  }
  return reply({ error: 'Not found' }, 404);
}

// --- cloud home feed ---------------------------------------------------------------
// The published phone app has no paired computer, so its Home page uses the Worker
// for the same endless feed shape as the desktop: mix cards plus a shelf of songs
// per page. No account data or listening history is needed or stored.
const FEED_GENRE_ARTISTS = {
  'UK Real Rap': ['Nines', 'Potter Payper', 'Skrapz', 'Rimzee'],
  'UK Drill': ['Digga D', 'CB', 'Suspect', 'Loski'],
  'US Trap': ['Future', 'Young Thug', '21 Savage', 'Lil Baby'],
  'Melodic Drill': ['Central Cee', 'Headie One', 'Unknown T', 'Russ Millions'],
  'Pluggnb': ['Summrs', 'Autumn!', 'Kankan', 'Destroy Lonely'],
  'Afroswing': ['J Hus', 'NSG', 'Kojo Funds', 'Not3s'],
  'R&B': ['SZA', 'Brent Faiyaz', 'The Weeknd', 'Victoria Monet'],
  'Wave': ['Night Lovell', 'Bones', 'Xavier Wulf', 'Ramirez'],
};
const FEED_GENRES = Object.keys(FEED_GENRE_ARTISTS);
const FEED_VARIANTS = [
  { query: '{genre} hits', title: '{genre} hits' },
  { query: 'new {genre} songs', title: 'New {genre}' },
  { query: '{genre} underground', title: '{genre} deep cuts' },
];
const FEED_MIX_TITLES = ['Mixes for you', 'More mixes', 'Blends and stations', 'Mix it up'];
const FEED_PAGES = 40;
const FEED_TTL = 5 * 60 * 1000;
const homeFeedCache = new Map();

function feedSeconds(text) {
  const parts = String(text || '').split(':').map(Number);
  if (!parts.length || parts.some((part) => !Number.isFinite(part))) return 0;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

function feedTracks(songs, limit = 16) {
  const seen = new Set();
  const tracks = [];
  for (const song of songs || []) {
    const id = String((song && (song.videoId || song.id)) || '');
    const title = String((song && song.title) || '').trim();
    if (!YT_VIDEO_ID.test(id) || !title || seen.has(id)) continue;
    // Long DJ compilations are not a song for a feed shelf or a mix queue.
    if (feedSeconds(song.duration) > 20 * 60) continue;
    seen.add(id);
    tracks.push({ ...song, id, videoId: id, title, type: 'song', source: 'youtube', stream: 'full' });
    if (tracks.length >= limit) break;
  }
  return tracks;
}

function feedMixCards(page) {
  const genre = FEED_GENRES[page % FEED_GENRES.length];
  const pool = FEED_GENRE_ARTISTS[genre].map((name) => ({ name }));
  const cards = [];
  for (const [a, b] of [[0, 1], [2, 3], [0, 2], [1, 3], [4, 5]]) {
    if (b < pool.length) {
      const names = [pool[a].name, pool[b].name];
      cards.push({ id: `blend-${page}-${a}-${b}`, type: 'artists', artists: names,
        title: `${names[0]} + ${names[1]}`, subtitle: 'Artist blend', thumbnail: null });
    }
  }
  if (pool.length >= 3) {
    const names = pool.slice(0, 3).map((artist) => artist.name);
    cards.splice(1, 0, { id: `trio-${page}`, type: 'artists', artists: names,
      title: `${names[0]}, ${names[1]} & ${names[2]}`, subtitle: 'Three-way blend', thumbnail: null });
  }
  for (const offset of [0, 1]) {
    const mixGenre = FEED_GENRES[(page * 2 + offset) % FEED_GENRES.length];
    cards.push({ id: `genre-${page}-${offset}`, type: 'genre', genre: mixGenre,
      title: `${mixGenre} Mix`, subtitle: FEED_GENRE_ARTISTS[mixGenre].slice(0, 3).join(', '), thumbnail: null });
  }
  return cards.slice(0, 10);
}

async function buildHomeFeedPage(page) {
  const sections = [{
    id: `mixes-${page}`, kind: 'mixes',
    title: FEED_MIX_TITLES[page % FEED_MIX_TITLES.length], items: feedMixCards(page),
  }];
  const genre = FEED_GENRES[page % FEED_GENRES.length];
  const variant = FEED_VARIANTS[Math.floor(page / FEED_GENRES.length) % FEED_VARIANTS.length];
  const tracks = feedTracks(await youtubeSearch(variant.query.replace('{genre}', genre), 16), 16);
  if (tracks.length) {
    sections.push({ id: `genre-${page}`, kind: 'tracks',
      title: variant.title.replace('{genre}', genre), items: tracks });
  }
  return { page, has_more: page + 1 < FEED_PAGES, signed_in: false, sections };
}

async function publicHomeFeedReply(page) {
  const cached = homeFeedCache.get(page);
  if (cached && Date.now() - cached.at < FEED_TTL) return reply(cached.data);
  try {
    const data = await buildHomeFeedPage(page);
    homeFeedCache.set(page, { at: Date.now(), data });
    if (homeFeedCache.size > FEED_PAGES * 2) {
      for (const [key] of [...homeFeedCache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, FEED_PAGES)) homeFeedCache.delete(key);
    }
    return reply(data);
  } catch {
    if (cached) return reply(cached.data);
    return reply({ error: 'The feed is not answering right now', retryable: true,
      page, has_more: true, signed_in: false, sections: [] }, 503);
  }
}

async function homeFeedRoute(request, url, env) {
  const raw = url.searchParams.get('page');
  const page = raw === null || raw === '' ? 0 : Number(raw);
  if (!Number.isInteger(page) || page < 0) return reply({ error: 'page must be an integer', sections: [] }, 400);
  if (page >= Math.max(FEED_PAGES, YTM_FEED_PAGES)) return reply({ page, has_more: false, signed_in: false, sections: [] });
  const account = await accountRow(request, env).catch(() => null);
  if (account) {
    try {
      const sections = await ytmPersonalizedFeedPage(env, account, page);
      if (sections.length) {
        return reply({ page, has_more: page + 1 < Math.max(FEED_PAGES, YTM_FEED_PAGES), signed_in: true, sections });
      }
    } catch (error) {
      if (error && error.accountExpired) {
        return reply({ error: error.message, code: 'account_expired', sections: [] }, 401);
      }
      /* the public feed below still answers */
    }
    if (page < FEED_PAGES) return await publicHomeFeedReply(page);
    return reply({ page, has_more: false, signed_in: true, sections: [] });
  }
  if (page >= FEED_PAGES) return reply({ page, has_more: false, signed_in: false, sections: [] });
  return await publicHomeFeedReply(page);
}

async function mixCompileRoute(request) {
  const body = await readJson(request);
  const raw = body && Array.isArray(body.artists) ? body.artists : null;
  if (!raw) return reply({ error: 'artists must be an array', tracks: [] }, 400);
  const names = [];
  for (const item of raw.slice(0, 10)) {
    const name = String((item && typeof item === 'object' ? (item.name || item.title) : item) || '').trim().slice(0, 80);
    if (name && !names.some((seen) => seen.toLowerCase() === name.toLowerCase())) names.push(name);
  }
  if (names.length < 2 || names.length > 5) return reply({ error: 'Choose between 2 and 5 artists', tracks: [] }, 400);
  try {
    const pools = await Promise.all(names.map((name) => youtubeSearch(`${name} top tracks`, 8).catch(() => [])));
    const seen = new Set();
    const round = [];
    const most = Math.max(0, ...pools.map((pool) => pool.length));
    for (let i = 0; i < most && round.length < 30; i += 1) {
      for (const pool of pools) {
        const song = pool[i];
        const id = song && (song.videoId || song.id);
        if (id && !seen.has(id)) { seen.add(id); round.push(song); if (round.length >= 30) break; }
      }
    }
    const tracks = feedTracks(round, 30);
    if (!tracks.length) return reply({ error: 'No songs found for that mix', tracks: [] }, 404);
    return reply({ artists: names, tracks });
  } catch {
    return reply({ error: 'The mix is not answering right now', retryable: true, tracks: [] }, 503);
  }
}

async function homeRecommendationsRoute(url) {
  const genre = String(url.searchParams.get('genre') || '').trim();
  if (!FEED_GENRE_ARTISTS[genre]) return reply({ error: 'Unknown genre', tracks: [] }, 400);
  try {
    const tracks = feedTracks(await youtubeSearch(`${genre} hits`, 24), 24);
    return reply({ genre, seeds: FEED_GENRE_ARTISTS[genre], tracks });
  } catch {
    return reply({ error: 'Music is not answering right now', retryable: true, tracks: [] }, 503);
  }
}

// --- direct YouTube account (phone sign-in without a computer) ---------------------
// The published phone app signs in to the user's YouTube account with Google's
// device flow: the Worker shows a short code, the user types it at
// google.com/device, and the Worker collects the token. The OAuth client id
// and secret are Worker secrets (YT_OAUTH_CLIENT_ID, YT_OAUTH_CLIENT_SECRET).
// Each phone gets its own random account token; D1 stores only the SHA-256 of
// that token, with the account's refresh token, so the phone can read its
// playlists, Liked Music, history and home shelves from YouTube Music.
const YT_SCOPE = 'https://www.googleapis.com/auth/youtube';
const OAUTH_DEVICE_URL = 'https://oauth2.googleapis.com/device/code';
const OAUTH_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const PLAYLIST_ID_RE = /^[A-Za-z0-9_-]{2,120}$/;
const SET_VIDEO_ID_RE = /^[A-Za-z0-9_-]{4,80}$/;
const YTM_HOME_TTL = 3 * 60 * 1000;
const YTM_HOME_PER_PAGE = 3;
const YTM_FEED_PAGES = 60;
const ytmHomeState = new Map();
const ytmMembershipCache = new Map();

function randomToken(bytes = 24) {
  const data = new Uint8Array(bytes);
  crypto.getRandomValues(data);
  return [...data].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function oauthClient(env) {
  const id = String((env && env.YT_OAUTH_CLIENT_ID) || '').trim();
  const secret = String((env && env.YT_OAUTH_CLIENT_SECRET) || '').trim();
  return id && secret ? { id, secret } : null;
}

function accountExpired() {
  return Object.assign(new Error('YouTube account sign-in expired. Connect again.'), { accountExpired: true });
}

async function youtubeProfile(accessToken) {
  try {
    const response = await fetchTimed('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', {
      headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
    }, 8000);
    if (!response.ok) return {};
    const data = await response.json().catch(() => ({}));
    const snippet = data && data.items && data.items[0] && data.items[0].snippet;
    if (!snippet) return {};
    const thumbs = snippet.thumbnails || {};
    const picture = (thumbs.medium || thumbs.high || thumbs.default || {}).url || '';
    return { name: String(snippet.title || ''), picture };
  } catch { return {}; }
}

async function ytAuthStart(request, env) {
  if (request.method !== 'POST') return reply({ error: 'Use POST' }, 405);
  const client = oauthClient(env);
  if (!client) {
    return reply({ configured: false, error: 'Direct YouTube sign-in is not set up on this server yet.' }, 503);
  }
  await ensureSchema(env);
  let response;
  try {
    response = await fetchTimed(OAUTH_DEVICE_URL, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: client.id, scope: YT_SCOPE }).toString(),
    }, 12000);
  } catch {
    return reply({ configured: true, error: 'Google is not answering right now. Try again.' }, 503);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.device_code) {
    const issue = String(data.error || '');
    const error = issue === 'unauthorized_client' || issue === 'invalid_client'
      ? 'Google refused the sign-in client. Check the OAuth client is the “TVs and limited input devices” type.'
      : 'Google did not start the sign-in. Try again.';
    return reply({ configured: true, error }, 502);
  }
  const session = randomToken(18);
  const now = Math.floor(Date.now() / 1000);
  const expiresIn = Math.min(Math.max(Number(data.expires_in) || 600, 60), 1800);
  const interval = Math.min(Math.max(Number(data.interval) || 5, 5), 30);
  await env.DB.prepare('INSERT INTO yt_pending (id, device_code, interval, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(await sha256(session), String(data.device_code), interval, now + expiresIn, now).run();
  await env.DB.prepare('DELETE FROM yt_pending WHERE expires_at < ?').bind(now - 60).run();
  return reply({
    session, user_code: data.user_code,
    verification_url: data.verification_url || data.verification_uri || 'https://www.google.com/device',
    interval, expires_in: expiresIn,
  });
}

async function ytAuthPoll(url, env) {
  const session = String(url.searchParams.get('session') || '').trim();
  const client = oauthClient(env);
  if (!session || !client) return reply({ status: 'error', error: 'Sign-in is not set up.' }, 400);
  await ensureSchema(env);
  const key = await sha256(session);
  const row = await env.DB.prepare('SELECT device_code, interval, expires_at FROM yt_pending WHERE id = ?').bind(key).first();
  if (!row) return reply({ status: 'expired' });
  const now = Math.floor(Date.now() / 1000);
  if (row.expires_at <= now) {
    await env.DB.prepare('DELETE FROM yt_pending WHERE id = ?').bind(key).run();
    return reply({ status: 'expired' });
  }
  const response = await fetchTimed(OAUTH_TOKEN_URL, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: client.id, client_secret: client.secret, device_code: row.device_code,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    }).toString(),
  }, 12000).catch(() => null);
  if (!response) return reply({ status: 'pending' });
  const data = await response.json().catch(() => ({}));
  if (response.ok && data.access_token) {
    const token = randomToken(24);
    const profile = await youtubeProfile(String(data.access_token));
    await env.DB.prepare('DELETE FROM yt_pending WHERE id = ?').bind(key).run();
    await env.DB.prepare(
      `INSERT INTO yt_accounts (id, access_token, refresh_token, expires_at, name, picture, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      await sha256(token), String(data.access_token), String(data.refresh_token || ''),
      now + (Number(data.expires_in) || 3500), profile.name || '', profile.picture || '', now, now,
    ).run();
    await env.DB.prepare('DELETE FROM yt_accounts WHERE updated_at < ?').bind(now - 180 * 24 * 60 * 60).run();
    return reply({ status: 'done', token, account: { name: profile.name || '', picture: profile.picture || '' } });
  }
  const issue = String(data.error || '');
  if (issue === 'authorization_pending') return reply({ status: 'pending' });
  if (issue === 'slow_down') {
    const interval = Math.min(30, Math.max(5, (Number(row.interval) || 5) + 5));
    await env.DB.prepare('UPDATE yt_pending SET interval = ? WHERE id = ?').bind(interval, key).run();
    return reply({ status: 'pending', interval });
  }
  if (issue === 'access_denied') {
    await env.DB.prepare('DELETE FROM yt_pending WHERE id = ?').bind(key).run();
    return reply({ status: 'denied' });
  }
  if (issue === 'expired_token') {
    await env.DB.prepare('DELETE FROM yt_pending WHERE id = ?').bind(key).run();
    return reply({ status: 'expired' });
  }
  return reply({ status: 'error', error: 'Google did not finish the sign-in. Try again.' }, 502);
}

// --- browser sign-in: open Google in the phone browser, like the desktop app ---
function base64Url(bytes) {
  let binary = '';
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function htmlPage(title, message, origin) {
  const safeTitle = String(title).replace(/[<>&]/g, '');
  const safeMessage = String(message).replace(/[<>&]/g, '');
  const back = origin ? `https://${origin}` : '';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeTitle}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0e;color:#f2f2f5;font:16px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;text-align:center;padding:24px}main{max-width:360px}h1{font-size:24px;margin:0 0 10px}p{color:#a9a9b4;margin:0 0 22px}a{display:inline-block;padding:14px 26px;border-radius:999px;background:#6ea8ff;color:#07080c;font-weight:700;text-decoration:none}</style></head>
<body><main><h1>${safeTitle}</h1><p>${safeMessage}</p>${back ? `<a href="${back}/">Go back to Riddim</a>` : ''}</main>
<script>setTimeout(function(){try{window.close()}catch(e){}},400);</script></body></html>`;
  return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

async function ytAuthWebStart(request, env) {
  if (request.method !== 'POST') return reply({ error: 'Use POST' }, 405);
  const client = oauthClient(env);
  if (!client) {
    return reply({ configured: false, error: 'Direct YouTube sign-in is not set up on this server yet.' }, 503);
  }
  const body = (await readJson(request)) || {};
  const handoff = String(body.handoff || '').trim();
  if (!/^[a-f0-9]{32,96}$/.test(handoff)) return reply({ error: 'Could not start YouTube sign-in.' }, 400);
  await ensureSchema(env);
  const redirectUri = new URL(request.url).origin + '/api/yt/auth/callback';
  const state = randomToken(24);
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = base64Url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    `INSERT INTO yt_web_pending (state_hash, verifier, redirect_uri, handoff_hash, status, expires_at, created_at)
     VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
  ).bind(await sha256(state), verifier, redirectUri, await sha256(handoff), now + 900, now).run();
  await env.DB.prepare('DELETE FROM yt_web_pending WHERE expires_at < ?').bind(now - 600).run();
  const auth = new URL(OAUTH_AUTH_URL);
  auth.searchParams.set('client_id', client.id);
  auth.searchParams.set('redirect_uri', redirectUri);
  auth.searchParams.set('response_type', 'code');
  auth.searchParams.set('scope', YT_SCOPE);
  auth.searchParams.set('access_type', 'offline');
  auth.searchParams.set('prompt', 'consent');
  auth.searchParams.set('state', state);
  auth.searchParams.set('code_challenge', challenge);
  auth.searchParams.set('code_challenge_method', 'S256');
  return reply({ configured: true, url: auth.toString(), redirect_uri: redirectUri, expires_in: 900 });
}

async function ytAuthCallback(request, env, url) {
  const state = String(url.searchParams.get('state') || '').trim();
  const code = String(url.searchParams.get('code') || '').trim();
  const denied = String(url.searchParams.get('error') || '').trim();
  if (!state) return htmlPage('YouTube sign-in', 'This sign-in link is not valid. Open Riddim and tap Connect YouTube account again.', '');
  let row = null;
  try {
    await ensureSchema(env);
    row = await env.DB.prepare('SELECT * FROM yt_web_pending WHERE state_hash = ?').bind(await sha256(state)).first();
  } catch { /* database unavailable */ }
  if (!row) return htmlPage('YouTube sign-in', 'This sign-in link has expired. Open Riddim and tap Connect YouTube account again.', '');
  let origin = '';
  try { origin = new URL(row.redirect_uri).host; } catch { /* ignore */ }
  const now = Math.floor(Date.now() / 1000);
  const fail = async (message) => {
    await env.DB.prepare("UPDATE yt_web_pending SET status = 'error', error = ? WHERE state_hash = ?")
      .bind(message, row.state_hash).run().catch(() => {});
    return htmlPage('YouTube sign-in did not finish', message, origin);
  };
  if (denied) {
    return fail(denied === 'access_denied' ? 'Sign-in was cancelled. Open Riddim and try again.' : 'Google could not finish the sign-in. Open Riddim and try again.');
  }
  if (!code) return fail('Google did not send a sign-in code. Open Riddim and try again.');
  if (row.expires_at <= now || row.status !== 'pending') return fail('This sign-in link has expired. Open Riddim and tap Connect YouTube account again.');
  const client = oauthClient(env);
  if (!client) return fail('Sign-in is not set up on this server yet.');
  const response = await fetchTimed(OAUTH_TOKEN_URL, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: client.id, client_secret: client.secret, code,
      code_verifier: row.verifier, redirect_uri: row.redirect_uri, grant_type: 'authorization_code',
    }).toString(),
  }, 12000).catch(() => null);
  const data = response ? await response.json().catch(() => ({})) : {};
  if (!response || !response.ok || !data.access_token) {
    const issue = String(data.error || '');
    const message = issue === 'redirect_uri_mismatch'
      ? 'Google refused the reply address. Add ' + row.redirect_uri + ' as an allowed reply address in the Google client.'
      : issue === 'invalid_client' || issue === 'unauthorized_client'
        ? 'Google refused the sign-in client. Check the client ID and secret on this server.'
        : 'Google did not finish the sign-in. Open Riddim and try again.';
    return fail(message);
  }
  const token = randomToken(24);
  const profile = await youtubeProfile(String(data.access_token));
  await env.DB.prepare(
    `INSERT INTO yt_accounts (id, access_token, refresh_token, expires_at, name, picture, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    await sha256(token), String(data.access_token), String(data.refresh_token || ''),
    now + (Number(data.expires_in) || 3500), profile.name || '', profile.picture || '', now, now,
  ).run();
  await env.DB.prepare('DELETE FROM yt_accounts WHERE updated_at < ?').bind(now - 180 * 24 * 60 * 60).run();
  await env.DB.prepare("UPDATE yt_web_pending SET status = 'done', token = ?, name = ?, picture = ?, error = '' WHERE state_hash = ?")
    .bind(token, profile.name || '', profile.picture || '', row.state_hash).run();
  return htmlPage('Connected to YouTube', 'Riddim is connected to your YouTube account. Go back to Riddim to continue.', origin);
}

async function ytAuthWebPoll(url, env) {
  const handoff = String(url.searchParams.get('handoff') || '').trim();
  if (!/^[a-f0-9]{32,96}$/.test(handoff)) return reply({ status: 'error', error: 'Could not finish YouTube sign-in.' }, 400);
  await ensureSchema(env);
  const key = await sha256(handoff);
  const row = await env.DB.prepare('SELECT status, error, token, name, picture, expires_at FROM yt_web_pending WHERE handoff_hash = ? ORDER BY created_at DESC LIMIT 1').bind(key).first();
  if (!row) return reply({ status: 'expired' });
  const now = Math.floor(Date.now() / 1000);
  if (row.status === 'done' && row.token) {
    await env.DB.prepare('DELETE FROM yt_web_pending WHERE handoff_hash = ?').bind(key).run();
    return reply({ status: 'done', token: row.token, account: { name: row.name || '', picture: row.picture || '' } });
  }
  if (row.status === 'error') {
    await env.DB.prepare('DELETE FROM yt_web_pending WHERE handoff_hash = ?').bind(key).run();
    return reply({ status: 'error', error: row.error || 'Could not finish YouTube sign-in.' });
  }
  if (row.expires_at <= now) {
    await env.DB.prepare('DELETE FROM yt_web_pending WHERE handoff_hash = ?').bind(key).run();
    return reply({ status: 'expired' });
  }
  return reply({ status: 'pending' });
}

// --- SoundCloud songs kept in Riddim inside a YouTube playlist ---
const SC_EXTRA_ID = /^[A-Za-z0-9_-]{1,64}$/;
function cleanExtraTrack(body) {
  const t = body && typeof body.track === 'object' && body.track ? body.track : (body || {});
  const videoId = String(body.video_id || t.videoId || t.id || '').trim();
  if (!SC_EXTRA_ID.test(videoId)) return null;
  const urlOk = (value, max) => (/^https:\/\//.test(String(value || '')) ? String(value).slice(0, max) : '');
  return {
    id: videoId, videoId, type: 'song', source: 'soundcloud',
    stream: ['full', 'preview', 'none'].includes(t.stream) ? t.stream : 'full',
    title: cleanText(t.title).slice(0, 200) || 'Unknown title',
    artist: cleanText(t.artist).slice(0, 120),
    duration: Math.max(0, Math.round(Number(t.duration) || 0)),
    thumbnail: urlOk(t.thumbnail || t.art, 500),
    permalink: urlOk(t.permalink, 300),
    riddimOnly: true,
  };
}

async function playlistExtras(env, accountId, playlistId) {
  const result = await env.DB.prepare(
    'SELECT track FROM yt_playlist_extras WHERE account_id = ? AND playlist_id = ? ORDER BY position ASC, created_at ASC',
  ).bind(accountId, playlistId).all();
  const out = [];
  for (const row of (result && result.results) || []) {
    try { const track = JSON.parse(row.track); if (track && track.videoId) out.push({ ...track, riddimOnly: true, source: 'soundcloud' }); } catch { /* skip bad row */ }
  }
  return out;
}

async function extraPositions(env, accountId, playlistId) {
  const result = await env.DB.prepare(
    'SELECT video_id, position FROM yt_playlist_extras WHERE account_id = ? AND playlist_id = ? ORDER BY position ASC, created_at ASC',
  ).bind(accountId, playlistId).all();
  return ((result && result.results) || []).map((row) => row.video_id);
}

async function accountRow(request, env) {
  const token = String(request.headers.get('x-riddim-account') || '').trim();
  if (!/^[a-f0-9]{32,96}$/.test(token)) return null;
  await ensureSchema(env);
  const row = await env.DB.prepare(
    'SELECT id, access_token, refresh_token, expires_at, name, picture, updated_at FROM yt_accounts WHERE id = ?',
  ).bind(await sha256(token)).first();
  return row || null;
}

async function accountAccess(env, row) {
  const now = Math.floor(Date.now() / 1000);
  if (row.access_token && Number(row.expires_at) - now > 90) return row.access_token;
  const client = oauthClient(env);
  if (!client || !row.refresh_token) {
    await env.DB.prepare('DELETE FROM yt_accounts WHERE id = ?').bind(row.id).run();
    throw accountExpired();
  }
  const response = await fetchTimed(OAUTH_TOKEN_URL, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: client.id, client_secret: client.secret,
      grant_type: 'refresh_token', refresh_token: row.refresh_token,
    }).toString(),
  }, 12000);
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    await env.DB.prepare('DELETE FROM yt_accounts WHERE id = ?').bind(row.id).run();
    throw accountExpired();
  }
  const expires = now + (Number(data.expires_in) || 3500);
  const refresh = String(data.refresh_token || row.refresh_token || '');
  await env.DB.prepare('UPDATE yt_accounts SET access_token = ?, refresh_token = ?, expires_at = ?, updated_at = ? WHERE id = ?')
    .bind(String(data.access_token), refresh, expires, now, row.id).run();
  row.access_token = String(data.access_token);
  row.expires_at = expires;
  return row.access_token;
}

async function ytAuthMe(request, env) {
  const row = await accountRow(request, env).catch(() => null);
  if (!row) return reply({ signed_in: false });
  return reply({ signed_in: true, name: row.name || '', picture: row.picture || '' });
}

async function ytAuthLogout(request, env) {
  const token = String(request.headers.get('x-riddim-account') || '').trim();
  if (token) {
    await ensureSchema(env);
    await env.DB.prepare('DELETE FROM yt_accounts WHERE id = ?').bind(await sha256(token)).run();
  }
  return reply({ ok: true });
}

async function ytmAccountPost(env, row, endpoint, body) {
  const token = await accountAccess(env, row);
  const version = ytMusicClientVersion();
  const visitor = await youtubeVisitor().catch(() => '');
  const client = { clientName: 'WEB_REMIX', clientVersion: version, hl: 'en', gl: 'GB' };
  if (visitor) client.visitorData = visitor;
  const headers = {
    'content-type': 'application/json', 'user-agent': ytUA,
    'accept-language': 'en-GB,en;q=0.9',
    origin: 'https://music.youtube.com', referer: 'https://music.youtube.com/', 'x-origin': 'https://music.youtube.com',
    authorization: `Bearer ${token}`,
    'x-goog-request-time': String(Math.floor(Date.now() / 1000)),
    'x-goog-api-format-version': '2',
    'x-youtube-client-name': '67', 'x-youtube-client-version': version,
  };
  if (visitor) headers['x-goog-visitor-id'] = visitor;
  const response = await fetchTimed(`${YT_MUSIC_BASE}${endpoint}?prettyPrint=false`, {
    method: 'POST', headers,
    body: JSON.stringify({ context: { client, user: {} }, ...(body || {}) }),
  }, 16000);
  if (response.status === 401) {
    await env.DB.prepare('DELETE FROM yt_accounts WHERE id = ?').bind(row.id).run();
    throw accountExpired();
  }
  if (!response.ok) throw new Error(`YouTube Music answered ${response.status}`);
  return await response.json();
}

function ytmAccountBrowse(env, row, body) {
  return ytmAccountPost(env, row, 'browse', body);
}

function walkObjects(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walkObjects(item, visit);
    return;
  }
  visit(node);
  for (const key of Object.keys(node)) {
    const value = node[key];
    if (value && typeof value === 'object') walkObjects(value, visit);
  }
}

function lastThumbUrl(thumbnails) {
  const list = Array.isArray(thumbnails) ? thumbnails : [];
  const last = list[list.length - 1];
  return last && last.url ? String(last.url) : '';
}

function nextContinuation(data) {
  let token = '';
  walkObjects(data, (node) => {
    if (token) return;
    const item = node.continuationItemRenderer;
    if (!item) return;
    const command = item.button && item.button.buttonRenderer && item.button.buttonRenderer.command;
    const fromButton = command && command.continuationCommand && command.continuationCommand.token;
    const endpoint = item.continuationEndpoint;
    const fromEndpoint = endpoint && endpoint.continuationCommand && endpoint.continuationCommand.token;
    if (fromButton) token = String(fromButton);
    else if (fromEndpoint) token = String(fromEndpoint);
  });
  if (!token) {
    walkObjects(data, (node) => {
      const command = !token && node.continuationCommand;
      if (command && command.token) token = String(command.token);
    });
  }
  return token;
}

function playlistTrack(renderer) {
  if (!renderer || !renderer.musicResponsiveListItemRenderer) return null;
  const r = renderer.musicResponsiveListItemRenderer;
  const song = musicSongFromItem(renderer);
  if (!song) return null;
  let setVideoId = '';
  walkObjects(r, (node) => {
    if (setVideoId) return;
    const edit = node.playlistEditEndpoint;
    if (!edit || !Array.isArray(edit.actions)) return;
    for (const action of edit.actions) {
      if (action && action.setVideoId && (!action.removedVideoId || action.removedVideoId === song.videoId)) {
        setVideoId = String(action.setVideoId);
        return;
      }
    }
  });
  if (!setVideoId && r.playlistItemData && r.playlistItemData.setVideoId) setVideoId = String(r.playlistItemData.setVideoId);
  if (setVideoId) song.setVideoId = setVideoId;
  return song;
}

function twoRowCard(renderer) {
  if (!renderer || !renderer.musicTwoRowItemRenderer) return null;
  const r = renderer.musicTwoRowItemRenderer;
  const title = textOf(r.title).trim();
  const subtitle = textOf(r.subtitle).trim();
  const thumb = r.thumbnailRenderer && r.thumbnailRenderer.musicThumbnailRenderer;
  const thumbnail = lastThumbUrl(thumb && thumb.thumbnail && thumb.thumbnail.thumbnails) || '';
  const navigation = r.navigationEndpoint || {};
  const browseId = String(navigation.browseEndpoint && navigation.browseEndpoint.browseId || '');
  const watchPlaylist = String(navigation.watchEndpoint && navigation.watchEndpoint.playlistId || '');
  let type = 'playlist';
  let id = '';
  if (/^UC/.test(browseId)) { type = 'artist'; id = browseId; }
  else if (/^MPRE/.test(browseId)) { type = 'album'; id = browseId; }
  else if (/^VL/.test(browseId)) { id = browseId.slice(2); }
  else if (browseId) { id = browseId; }
  else if (watchPlaylist) { id = watchPlaylist; }
  if (!title || !id) return null;
  return { id, type, title, subtitle, thumbnail: thumbnail || null };
}

function ytmHomeShelves(data) {
  const shelves = [];
  walkObjects(data, (node) => {
    const carousel = node.musicCarouselShelfRenderer;
    const shelf = node.musicShelfRenderer;
    const renderer = carousel || shelf;
    if (!renderer) return;
    let title = '';
    if (carousel) {
      const header = renderer.header && renderer.header.musicCarouselShelfBasicHeaderRenderer;
      if (header) title = textOf(header.title).trim();
    } else {
      title = textOf(renderer.title).trim();
      if (!title && renderer.header) title = textOf(renderer.header).trim();
    }
    title = title.slice(0, 80);
    if (!title) return;
    const items = [];
    const seen = new Set();
    for (const content of renderer.contents || []) {
      if (!content || typeof content !== 'object') continue;
      let item = null;
      if (content.musicResponsiveListItemRenderer) item = playlistTrack(content);
      else if (content.musicTwoRowItemRenderer) item = twoRowCard(content);
      if (!item) continue;
      const key = item.type + ':' + item.id;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ ...item, subtitle: item.artist || item.subtitle || '' });
      if (items.length >= 16) break;
    }
    if (!items.length) return;
    const allSongs = items.every((item) => item.type === 'song');
    shelves.push({ title, kind: allSongs ? 'tracks' : 'cards', items });
  });
  return shelves;
}

function shelfSectionId(shelf) {
  const first = shelf.items && shelf.items[0];
  const seed = String(shelf.title || '') + '|' + String((first && (first.id || first.videoId)) || '');
  let hash = 5381;
  for (let i = 0; i < seed.length; i += 1) hash = ((hash * 33) ^ seed.charCodeAt(i)) >>> 0;
  return 'ytm-' + hash.toString(36);
}

async function ytmPersonalizedFeedPage(env, row, page) {
  const now = Date.now();
  let state = ytmHomeState.get(row.id);
  if (!state || (page === 0 && now - state.at > YTM_HOME_TTL)) {
    const data = await ytmAccountBrowse(env, row, { browseId: 'FEmusic_home' });
    state = { at: now, shelves: ytmHomeShelves(data), continuation: nextContinuation(data) };
    ytmHomeState.set(row.id, state);
    if (ytmHomeState.size > 200) {
      for (const [key] of [...ytmHomeState.entries()].slice(0, 100)) ytmHomeState.delete(key);
    }
  }
  const need = (page + 1) * YTM_HOME_PER_PAGE;
  let guard = 0;
  while (state.shelves.length < need && state.continuation && guard < 6) {
    guard += 1;
    const data = await ytmAccountBrowse(env, row, { continuation: state.continuation });
    const more = ytmHomeShelves(data);
    const token = nextContinuation(data);
    const known = new Set(state.shelves.map((shelf) => shelf.title.toLowerCase()));
    for (const shelf of more) {
      const key = shelf.title.toLowerCase();
      if (known.has(key)) continue;
      known.add(key);
      state.shelves.push(shelf);
    }
    if (!token || token === state.continuation) {
      state.continuation = '';
      break;
    }
    state.continuation = token;
  }
  const picked = state.shelves.slice(page * YTM_HOME_PER_PAGE, need);
  return picked.map((shelf) => ({
    id: shelfSectionId(shelf), kind: shelf.kind, title: shelf.title, items: shelf.items,
  }));
}

function cleanPlaylistId(value) {
  let id = String(value || '').trim();
  if (id.startsWith('VL')) id = id.slice(2);
  return PLAYLIST_ID_RE.test(id) ? id : '';
}

async function ytmLibraryPlaylists(env, row) {
  const chunks = [];
  let data = await ytmAccountBrowse(env, row, { browseId: 'FEmusic_liked_playlists' });
  chunks.push(data);
  let token = nextContinuation(data);
  for (let page = 0; token && page < 4; page += 1) {
    data = await ytmAccountBrowse(env, row, { continuation: token });
    chunks.push(data);
    token = nextContinuation(data);
  }
  const seen = new Set();
  const out = [];
  for (const chunk of chunks) {
    walkObjects(chunk, (node) => {
      if (!node.musicTwoRowItemRenderer) return;
      const card = twoRowCard(node);
      if (!card || card.type !== 'playlist') return;
      const id = cleanPlaylistId(card.id);
      // "New playlist" is the create button, not a playlist.
      if (!id || id === 'WL' || seen.has(id)) return;
      seen.add(id);
      const countMatch = /(\d[\d,]*)\s*(?:song|track)/i.exec(card.subtitle || '');
      const auto = /auto playlist/i.test(card.subtitle || '');
      out.push({
        id, title: card.title,
        count: countMatch ? Number(countMatch[1].replace(/,/g, '')) : 0,
        thumbnail: card.thumbnail || null,
        owned: id !== 'LM' && !auto && !/^(RD|OLAK)/.test(id),
      });
    });
  }
  try {
    const counts = await env.DB.prepare(
      'SELECT playlist_id, COUNT(*) AS n FROM yt_playlist_extras WHERE account_id = ? GROUP BY playlist_id',
    ).bind(row.id).all();
    const extraCount = new Map(((counts && counts.results) || []).map((item) => [item.playlist_id, Number(item.n) || 0]));
    for (const item of out) {
      const extra = extraCount.get(item.id) || 0;
      if (extra) item.count = (Number(item.count) || 0) + extra;
    }
  } catch { /* counts are optional */ }
  return out;
}

async function ytmPlaylistDetail(env, row, rawId) {
  const id = cleanPlaylistId(rawId);
  if (!id) throw Object.assign(new Error('Invalid playlist id'), { badRequest: true });
  const chunks = [];
  let data = await ytmAccountBrowse(env, row, { browseId: 'VL' + id });
  chunks.push(data);
  let token = nextContinuation(data);
  for (let page = 0; token && page < 8; page += 1) {
    data = await ytmAccountBrowse(env, row, { continuation: token });
    chunks.push(data);
    token = nextContinuation(data);
  }
  let title = '';
  let editable = false;
  const tracks = [];
  const seen = new Set();
  for (const chunk of chunks) {
    walkObjects(chunk, (node) => {
      if (node.musicEditablePlaylistDetailHeaderRenderer) editable = true;
      if (!title && node.musicDetailHeaderRenderer) title = textOf(node.musicDetailHeaderRenderer.title).trim();
      if (!node.musicResponsiveListItemRenderer) return;
      const track = playlistTrack(node);
      if (!track || !track.videoId) return;
      const key = track.videoId + '|' + (track.setVideoId || '');
      if (seen.has(key)) return;
      seen.add(key);
      tracks.push(track);
    });
  }
  const extras = await playlistExtras(env, row.id, id).catch(() => []);
  const known = new Set(tracks.map((track) => track.videoId));
  const all = tracks.slice(0, 500);
  for (const extra of extras) if (!known.has(extra.videoId)) all.push(extra);
  return {
    id, title: title || (id === 'LM' ? 'Liked Music' : 'Playlist'),
    tracks: all, owned: editable && id !== 'LM',
  };
}

async function ytmRecentTracks(env, row) {
  const data = await ytmAccountBrowse(env, row, { browseId: 'FEmusic_history' });
  const tracks = [];
  const seen = new Set();
  walkObjects(data, (node) => {
    if (!node.musicResponsiveListItemRenderer) return;
    const track = playlistTrack(node);
    if (!track || !track.videoId) return;
    const key = track.videoId + '|' + (track.setVideoId || '');
    if (seen.has(key)) return;
    seen.add(key);
    tracks.push(track);
  });
  return tracks.slice(0, 40);
}

async function accountOrReply(request, env) {
  let row = null;
  try { row = await accountRow(request, env); } catch { /* database unavailable */ }
  if (!row) return { error: reply({ error: 'Connect your YouTube account first.', code: 'account_required' }, 401) };
  return { row };
}

function accountErrorReply(error) {
  if (error && error.accountExpired) return reply({ error: error.message, code: 'account_expired' }, 401);
  if (error && error.badRequest) return reply({ error: error.message }, 400);
  return reply({ error: 'YouTube account data is not answering right now.', retryable: true }, 503);
}

async function accountPlaylistsRoute(request, env) {
  const { row, error } = await accountOrReply(request, env);
  if (error) return error;
  try { return reply(await ytmLibraryPlaylists(env, row)); }
  catch (exc) { return accountErrorReply(exc); }
}

async function accountPlaylistRoute(request, env, rawId) {
  const { row, error } = await accountOrReply(request, env);
  if (error) return error;
  try { return reply(await ytmPlaylistDetail(env, row, decodeURIComponent(rawId))); }
  catch (exc) { return accountErrorReply(exc); }
}

async function accountRecentRoute(request, env) {
  const { row, error } = await accountOrReply(request, env);
  if (error) return error;
  try { return reply({ tracks: await ytmRecentTracks(env, row) }); }
  catch (exc) { return accountErrorReply(exc); }
}

async function accountMembershipRoute(request, env, url) {
  const { row, error } = await accountOrReply(request, env);
  if (error) return error;
  const videoId = String(url.searchParams.get('video_id') || '').trim();
  if (url.searchParams.get('source') === 'soundcloud') {
    if (!SC_EXTRA_ID.test(videoId)) return reply({ error: 'Invalid track id' }, 400);
    try {
      const result = await env.DB.prepare(
        'SELECT playlist_id FROM yt_playlist_extras WHERE account_id = ? AND video_id = ?',
      ).bind(row.id, videoId).all();
      const membership = {};
      for (const item of (result && result.results) || []) membership[item.playlist_id] = true;
      return reply({ membership });
    } catch (exc) { return accountErrorReply(exc); }
  }
  if (!YT_VIDEO_ID.test(videoId)) return reply({ error: 'Invalid video id' }, 400);
  const cacheKey = row.id + '|' + videoId;
  const cached = ytmMembershipCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) return reply({ membership: cached.membership });
  try {
    const playlists = (await ytmLibraryPlaylists(env, row))
      .filter((playlist) => playlist.owned && playlist.id !== 'LM').slice(0, 24);
    const membership = {};
    for (let index = 0; index < playlists.length; index += 4) {
      const batch = playlists.slice(index, index + 4);
      const results = await Promise.all(batch.map((playlist) => ytmPlaylistDetail(env, row, playlist.id)
        .then((detail) => [playlist.id, detail.tracks.some((track) => track.videoId === videoId)])
        .catch(() => [playlist.id, false])));
      for (const [id, has] of results) membership[id] = has;
    }
    if (ytmMembershipCache.size > 200) {
      for (const [key] of [...ytmMembershipCache.entries()].slice(0, 100)) ytmMembershipCache.delete(key);
    }
    ytmMembershipCache.set(cacheKey, { at: Date.now(), membership });
    return reply({ membership });
  } catch (exc) { return accountErrorReply(exc); }
}

async function accountPlaylistActionRoute(request, env, url) {
  const { row, error } = await accountOrReply(request, env);
  if (error) return error;
  const body = await readJson(request);
  if (!body) return reply({ error: 'Expected a JSON body' }, 400);
  try {
    if (url.pathname === '/api/playlist/create') {
      const title = cleanText(body.title).slice(0, 120);
      if (!title) return reply({ error: 'Playlist name is required' }, 400);
      const data = await ytmAccountPost(env, row, 'playlist/create', {
        title, description: cleanText(body.description).slice(0, 400), privacyStatus: 'PRIVATE',
      });
      const id = String(data && data.playlistId || '');
      if (!id) return reply({ error: 'YouTube Music did not make the playlist' }, 502);
      return reply({ ok: true, id }, 201);
    }
    const playlistId = cleanPlaylistId(body.playlist_id);
    const videoId = String(body.video_id || '').trim();
    const source = String(body.source || (body.track && body.track.source) || 'youtube').toLowerCase();
    if (!playlistId) return reply({ error: 'Invalid playlist id' }, 400);
    if (source === 'soundcloud') {
      // These songs stay in Riddim. They are never sent to YouTube.
      if (playlistId === 'LM') return reply({ error: 'SoundCloud songs cannot go in Liked Music.' }, 400);
      const now = Math.floor(Date.now() / 1000);
      if (url.pathname === '/api/playlist/add-track') {
        const track = cleanExtraTrack(body);
        if (!track) return reply({ error: 'Invalid track' }, 400);
        const exists = await env.DB.prepare(
          'SELECT 1 AS one FROM yt_playlist_extras WHERE account_id = ? AND playlist_id = ? AND video_id = ?',
        ).bind(row.id, playlistId, track.videoId).first();
        if (exists) return reply({ error: 'That song is already in this playlist', duplicate: true }, 409);
        const order = await extraPositions(env, row.id, playlistId);
        await env.DB.prepare(
          'INSERT INTO yt_playlist_extras (account_id, playlist_id, video_id, track, position, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        ).bind(row.id, playlistId, track.videoId, JSON.stringify(track), order.length, now).run();
        return reply({ ok: true, riddimOnly: true });
      }
      if (url.pathname === '/api/playlist/remove-track') {
        await env.DB.prepare(
          'DELETE FROM yt_playlist_extras WHERE account_id = ? AND playlist_id = ? AND video_id = ?',
        ).bind(row.id, playlistId, videoId).run();
        return reply({ ok: true, riddimOnly: true });
      }
      if (url.pathname === '/api/playlist/move-track') {
        if (!SC_EXTRA_ID.test(videoId)) return reply({ error: 'Invalid track id' }, 400);
        const order = await extraPositions(env, row.id, playlistId);
        if (!order.includes(videoId)) return reply({ error: 'Track not found in playlist' }, 404);
        const next = order.filter((id) => id !== videoId);
        const beforeId = String(body.before_video_id || '').trim();
        const at = beforeId && next.includes(beforeId) ? next.indexOf(beforeId) : next.length;
        next.splice(at, 0, videoId);
        for (let index = 0; index < next.length; index += 1) {
          await env.DB.prepare(
            'UPDATE yt_playlist_extras SET position = ? WHERE account_id = ? AND playlist_id = ? AND video_id = ?',
          ).bind(index, row.id, playlistId, next[index]).run();
        }
        return reply({ ok: true, riddimOnly: true });
      }
      return reply({ error: 'Not found' }, 404);
    }
    if (url.pathname === '/api/playlist/add-track') {
      if (!YT_VIDEO_ID.test(videoId)) return reply({ error: 'Invalid video id' }, 400);
      const data = await ytmAccountPost(env, row, 'browse/edit_playlist', {
        playlistId, actions: [{ action: 'ACTION_ADD_VIDEO', addedVideoId: videoId }],
      });
      const status = String(data && data.status || '');
      if (status && !/SUCCEEDED/.test(status)) {
        return reply({ error: 'That song is already in this playlist', duplicate: true }, 409);
      }
      const added = ((data && data.playlistEditResults) || [])[0] || {};
      const result = added.playlistEditVideoAddedResultData || {};
      return reply({ ok: true, setVideoId: result.setVideoId || null });
    }
    const detail = await ytmPlaylistDetail(env, row, playlistId);
    const byVideo = (vid) => (detail.tracks.find((track) => track.videoId === vid && track.setVideoId) || {}).setVideoId || '';
    const givenSet = String(body.set_video_id || '').trim();
    const setVideoId = SET_VIDEO_ID_RE.test(givenSet) ? givenSet : byVideo(videoId);
    if (!setVideoId) return reply({ error: 'Track not found in playlist' }, 404);
    if (url.pathname === '/api/playlist/remove-track') {
      const data = await ytmAccountPost(env, row, 'browse/edit_playlist', {
        playlistId, actions: [{ action: 'ACTION_REMOVE_VIDEO', setVideoId, removedVideoId: videoId }],
      });
      const status = String(data && data.status || '');
      if (status && !/SUCCEEDED/.test(status)) return reply({ error: 'YouTube Music did not remove that song' }, 502);
      return reply({ ok: true });
    }
    if (url.pathname === '/api/playlist/move-track') {
      const beforeId = String(body.before_video_id || '').trim();
      const givenBefore = String(body.before_set_video_id || '').trim();
      let beforeSet = '';
      if (beforeId) {
        beforeSet = SET_VIDEO_ID_RE.test(givenBefore) && givenBefore !== setVideoId
          ? givenBefore
          : (detail.tracks.find((track) => track.videoId === beforeId && track.setVideoId && track.setVideoId !== setVideoId) || {}).setVideoId || '';
      }
      const action = { action: 'ACTION_MOVE_VIDEO_BEFORE', setVideoId };
      if (beforeSet) action.movedSetVideoIdSuccessor = beforeSet;
      const data = await ytmAccountPost(env, row, 'browse/edit_playlist', { playlistId, actions: [action] });
      return reply({ ok: true, status: String(data && data.status || '') });
    }
    return reply({ error: 'Not found' }, 404);
  } catch (exc) { return accountErrorReply(exc); }
}

// --- cloud lyrics ------------------------------------------------------------------
// The published phone app has no computer for lyrics, so the Worker reads the
// same public catalogues (LRCLIB, NetEase YRC/LRC) and returns the same line and
// word shape as the desktop. Nothing is stored beyond a short memory cache.
const cleanText = (value) => String(value || '').replace(/\s+/g, ' ').trim();
const LYRICS_TTL = 10 * 60 * 1000;
const lyricsCache = new Map();
const LRC_STAMP = /\[(\d+):(\d+(?:\.\d+)?)\]/g;
const YRC_LINE = /^\[(\d+),(\d+)\](.*)$/;
const YRC_WORD = /\((-?\d+),(\d+),\d+\)([^(]+)/g;
const YRC_JOIN = /^[A-Za-z\u00c0-\u024f\u0400-\u04ff'\u2019-]$/;
const YRC_PUNCT = /^[^\w\s]$/;
const LYRICS_CREDIT = /^\s*(?:作词|作曲|编曲|制作人|混音|母带|录音|监制|词|曲|arranger|composer|lyricist|producer|written by|mixed by|mastered by)\s*[:：]/i;
const NETEASE_HEADERS = { 'user-agent': 'Mozilla/5.0', referer: 'https://music.163.com/', cookie: 'appver=2.0.2' };
const r3 = (value) => Math.round(Number(value) * 1000) / 1000;

function lyricMatchText(value) {
  return cleanText(value).toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\b(?:feat|ft|featuring|with|remaster(?:ed)?|live|version)\b/g, ' ')
    .replace(/[^\w]+/g, ' ')
    .trim();
}

function lyricSimilarity(left, right) {
  const a = lyricMatchText(left);
  const b = lyricMatchText(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const wordsA = new Set(a.split(' '));
  const wordsB = new Set(b.split(' '));
  let shared = 0;
  for (const word of wordsA) if (wordsB.has(word)) shared += 1;
  const union = new Set([...wordsA, ...wordsB]).size;
  const overlap = union ? shared / union : 0;
  return a.includes(b) || b.includes(a) ? Math.max(overlap, 0.8) : overlap;
}

function parseLrc(text) {
  const lines = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const stamps = [...raw.matchAll(LRC_STAMP)];
    if (!stamps.length) continue;
    const body = raw.replace(/\[[^\]]*\]/g, '').trim();
    if (!body) continue;
    for (const match of stamps) {
      const time = Number(match[1]) * 60 + Number(match[2]);
      if (Number.isFinite(time)) lines.push({ time: r3(time), text: body });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
}

function joinTimedTokens(tokens) {
  const words = [];
  let current = null;
  let previousRaw = '';
  for (const [rawValue, start, end] of tokens) {
    const raw = String(rawValue || '');
    const text = raw.trim();
    if (!text) { current = null; previousRaw = raw; continue; }
    const glued = current && previousRaw
      && !/\s$/.test(previousRaw) && !/^\s/.test(raw)
      && ((YRC_JOIN.test(previousRaw.slice(-1)) && YRC_JOIN.test(raw[0])) || YRC_PUNCT.test(raw[0]));
    const part = { text, start: r3(start), end: r3(Math.max(start, end)) };
    if (glued) {
      if (!current.parts) current.parts = [{ text: current.text, start: current.start, end: current.end }];
      current.parts.push(part);
      current.text += text;
      current.end = part.end;
    } else {
      current = { ...part };
      words.push(current);
    }
    if (/\s$/.test(raw)) current = null;
    previousRaw = raw;
  }
  return words;
}

function parseYrc(yrc) {
  const lines = [];
  for (const rawLine of String(yrc || '').split(/\r?\n/)) {
    const match = YRC_LINE.exec(rawLine.trim());
    if (!match) continue;
    const lineStartMs = Number(match[1]);
    const lineDurationMs = Number(match[2]);
    const lineStart = lineStartMs / 1000;
    const lineDuration = lineDurationMs / 1000;
    const rawTokens = [];
    let wordMatch;
    YRC_WORD.lastIndex = 0;
    while ((wordMatch = YRC_WORD.exec(match[3]))) {
      rawTokens.push([wordMatch[3], Math.max(0, Number(wordMatch[1])), Math.max(0, Number(wordMatch[2]))]);
    }
    // Newer NetEase YRC payloads time tokens from the song start; older ones
    // time them from the line start. Mark the absolute kind when the first
    // offset is at or past the line start, or an end passes the line length.
    const absolute = rawTokens.length > 0 && lineStartMs > 0 && (
      rawTokens[0][1] >= lineStartMs
      || Math.max(...rawTokens.map((entry) => entry[1] + entry[2])) > lineDurationMs + 100
    );
    const tokens = rawTokens.map(([text, offsetMs, durationMs]) => {
      const start = (absolute ? offsetMs : lineStartMs + offsetMs) / 1000;
      return [text, start, start + durationMs / 1000];
    });
    const words = joinTimedTokens(tokens);
    if (!words.length) continue;
    const text = words.map((word) => word.text).join(' ').trim();
    if (LYRICS_CREDIT.test(text)) continue;
    lines.push({
      start: r3(lineStart), end: r3(lineStart + lineDuration), text,
      words,
    });
  }
  return lines;
}

function syllableCount(word) {
  const token = String(word || '').replace(/[^\w']/g, '');
  if (!token) return 0;
  const groups = (token.match(/[aeiouy]+/gi) || []).length;
  if (groups) {
    let count = groups;
    if (/e$/i.test(token) && count > 1 && !/(le|ye)$/i.test(token)) count -= 1;
    return Math.max(1, count);
  }
  return Math.max(1, Math.round(token.length / 3));
}

function cadenceLines(lrcLines, duration) {
  if (!Array.isArray(lrcLines) || !lrcLines.length) return [];
  const source = [];
  for (let index = 0; index < Math.min(lrcLines.length, 400); index += 1) {
    const item = lrcLines[index];
    const start = Number(item && (item.time ?? item.start));
    const text = cleanText(item && item.text);
    if (!Number.isFinite(start) || !text) continue;
    source.push({ start: Math.max(0, start), text });
  }
  if (!source.length) return [];
  const windows = source.map((row, index) => {
    let end = index + 1 < source.length ? source[index + 1].start : (Number(duration) || row.start + 4);
    end = Math.max(row.start + 0.35, end);
    const words = row.text.split(/\s+/).filter(Boolean).map((word) => ({ word, count: syllableCount(word) }));
    const syllables = words.reduce((sum, entry) => sum + entry.count, 0) || 1;
    return { ...row, end, words, syllables };
  });
  const rates = windows.map((row) => row.syllables / Math.max(0.35, row.end - row.start)).sort((a, b) => a - b);
  const typical = rates[Math.min(rates.length - 1, Math.floor(rates.length * 0.75))] || 3;
  return windows.map((row, index) => {
    let end = row.end;
    const next = index + 1 < windows.length ? windows[index + 1].start : null;
    const sung = row.syllables / Math.max(0.8, typical * 0.55) + 0.4;
    if (end - row.start > Math.max(2.5, sung)) end = row.start + Math.max(1.0, sung);
    const span = Math.max(0.35, end - row.start);
    const lineRate = row.syllables / span;
    const density = Math.max(0.65, Math.min(1.25, lineRate / Math.max(1, typical)));
    const usableStart = row.start + Math.min(0.08, span * 0.02);
    const usableSpan = Math.max(0.2, span - (usableStart - row.start));
    let cursor = usableStart;
    const words = row.words.map(({ word, count }) => {
      const wordSpan = usableSpan * (count / row.syllables);
      const wordEnd = Math.min(end, cursor + wordSpan * Math.min(1, density));
      const timed = { text: word, start: r3(cursor), end: r3(Math.max(cursor + 0.04, wordEnd)) };
      cursor = wordEnd;
      return timed;
    });
    return {
      start: r3(row.start), end: r3(end), text: row.text, words,
      gapAfter: r3(Math.max(0, (next ?? end) - end)),
    };
  });
}

async function lrclibRecords(title, artist) {
  const queries = artist
    ? [{ track_name: title, artist_name: artist }, { q: `${artist} ${title}` }]
    : [{ q: title }];
  const out = [];
  const seen = new Set();
  for (const query of queries) {
    try {
      const url = 'https://lrclib.net/api/search?' + new URLSearchParams(query).toString();
      const response = await fetchTimed(url, { headers: { 'user-agent': 'myriddim/1.0' } }, 8000);
      if (!response.ok) continue;
      const data = await response.json();
      for (const entry of Array.isArray(data) ? data : []) {
        if (!entry || !entry.trackName) continue;
        const key = [entry.trackName, entry.artistName, entry.duration, entry.albumName].join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(entry);
      }
    } catch { /* try the next query */ }
  }
  return out;
}

function rankLyricRecords(records, title, artist, seconds) {
  const ranked = [];
  for (const record of records || []) {
    const titleScore = lyricSimilarity(title, record.trackName);
    if (titleScore < 0.6) continue;
    const artistScore = artist ? lyricSimilarity(artist, record.artistName) : 1;
    if (artist && artistScore < 0.45) continue;
    const recordSeconds = Number(record.duration) || 0;
    let delta = null;
    if (seconds && recordSeconds) {
      delta = seconds - recordSeconds;
      if (delta < -25 || delta > 240) continue;
    }
    let score = titleScore * 4 + artistScore * 2 + (record.syncedLyrics || record.synced ? 1.5 : 0);
    if (delta !== null) score -= Math.min(Math.abs(delta), 180) / 20;
    else if (seconds && !recordSeconds) score -= 1.2;
    ranked.push({ record, score });
  }
  ranked.sort((a, b) => b.score - a.score);
  return ranked.map((entry) => entry.record);
}

async function neteaseSearch(title, artist) {
  try {
    const url = 'https://music.163.com/api/cloudsearch/pc?' + new URLSearchParams({
      s: `${artist} ${title}`.trim(), type: '1', limit: '6', offset: '0',
    }).toString();
    const response = await fetchTimed(url, { headers: NETEASE_HEADERS }, 8000);
    if (!response.ok) return [];
    const body = await response.json().catch(() => null);
    return (body && body.result && body.result.songs) || [];
  } catch { return []; }
}

function neteaseArtist(song) {
  return ((song && (song.ar || song.artists)) || []).map((artist) => artist && artist.name).filter(Boolean).join(', ');
}

function neteaseMatches(title, artist, song) {
  if (!song || !song.id || lyricSimilarity(title, song.name) < 0.8) return false;
  const name = neteaseArtist(song);
  return !(artist && name) || lyricSimilarity(artist, name) >= 0.6;
}

async function neteaseLyric(song) {
  try {
    const url = 'https://music.163.com/api/song/lyric?' + new URLSearchParams({
      id: String(song.id), lv: '1', kv: '1', tv: '-1', yv: '1',
    }).toString();
    const response = await fetchTimed(url, { headers: NETEASE_HEADERS }, 8000);
    if (!response.ok) return null;
    return await response.json().catch(() => null);
  } catch { return null; }
}

function lyricsCached(key, build) {
  const hit = lyricsCache.get(key);
  if (hit && Date.now() - hit.at < LYRICS_TTL) return Promise.resolve(hit.data);
  return build().then((data) => {
    if (lyricsCache.size > 200) {
      for (const [oldKey] of [...lyricsCache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 60)) lyricsCache.delete(oldKey);
    }
    lyricsCache.set(key, { at: Date.now(), data });
    return data;
  });
}

async function cloudLineLyrics(title, artist, seconds) {
  const key = `line:${title}|${artist}|${Math.round(seconds || 0)}`;
  return await lyricsCached(key, async () => {
    try {
      const ranked = rankLyricRecords(await lrclibRecords(title, artist), title, artist, seconds);
      for (const record of ranked) {
        if (!record.syncedLyrics) continue;
        const lines = parseLrc(record.syncedLyrics);
        if (lines.length) {
          return { source: 'lrclib', synced: true, lines, duration: Number(record.duration) || null };
        }
      }
      const plain = ranked.find((record) => record.plainLyrics);
      if (plain) return { source: 'lrclib', synced: false, lines: [], text: plain.plainLyrics, duration: Number(plain.duration) || null };
    } catch { /* fall through to NetEase */ }
    try {
      for (const song of await neteaseSearch(title, artist)) {
        if (!neteaseMatches(title, artist, song)) continue;
        const payload = await neteaseLyric(song);
        const body = payload && payload.lrc && payload.lrc.lyric;
        const lines = parseLrc(body);
        const kept = lines.filter((line) => !LYRICS_CREDIT.test(line.text));
        if (kept.length) return { source: 'netease', synced: true, lines: kept, duration: song.dt ? r3(Number(song.dt) / 1000) : null };
      }
    } catch { /* nothing found */ }
    return null;
  });
}

function withMediaDelta(payload, seconds) {
  if (!payload || !seconds || !payload.duration) return payload;
  const delta = Math.round((Number(seconds) - Number(payload.duration)) * 100) / 100;
  return Number.isFinite(delta) ? { ...payload, duration_delta: delta } : payload;
}

async function cloudKaraokeLyrics(title, artist, seconds) {
  const key = `kar:${title}|${artist}|${Math.round(seconds || 0)}`;
  return await lyricsCached(key, async () => {
    try {
      for (const song of await neteaseSearch(title, artist)) {
        if (!neteaseMatches(title, artist, song)) continue;
        const payload = await neteaseLyric(song);
        const yrc = payload && payload.yrc && payload.yrc.lyric;
        const lines = parseYrc(yrc);
        if (lines.length) {
          return { source: 'netease_yrc', precise: true, lines, duration: song.dt ? r3(Number(song.dt) / 1000) : null };
        }
      }
    } catch { /* fall through */ }
    const base = await cloudLineLyrics(title, artist, seconds);
    if (base && base.synced && base.lines && base.lines.length) {
      return { source: 'cadence', precise: false, lines: cadenceLines(base.lines, seconds || base.duration), duration: base.duration };
    }
    return { source: 'none', precise: false, lines: [] };
  });
}

async function lyricsRoute(url) {
  const title = cleanText(url.searchParams.get('title') || '').slice(0, 200);
  const artist = cleanText(url.searchParams.get('artist') || '').slice(0, 200);
  const seconds = Number(url.searchParams.get('duration') || '') || 0;
  if (!title) return reply({ synced: false, text: '', lines: [] });
  const base = await cloudLineLyrics(title, artist, seconds);
  if (!base) return reply({ synced: false, text: '', lines: [] });
  if (base.synced) {
    return reply(withMediaDelta({ synced: true, lines: base.lines, source: base.source, duration: base.duration }, seconds));
  }
  return reply({ synced: false, text: base.text || '', lines: [], source: base.source, duration: base.duration });
}

async function karaokeLyricsRoute(url) {
  const title = cleanText(url.searchParams.get('title') || '').slice(0, 200);
  const artist = cleanText(url.searchParams.get('artist') || '').slice(0, 200);
  const seconds = Number(url.searchParams.get('duration') || '') || 0;
  if (!title) return reply({ source: 'none', precise: false, lines: [] });
  const data = await cloudKaraokeLyrics(title, artist, seconds);
  return reply(withMediaDelta(data, seconds));
}

// --- cloud artist discovery --------------------------------------------------------
const FEED_ARTIST_LIST = [...new Set(Object.values(FEED_GENRE_ARTISTS).flat())];

function discoverArtistsRoute() {
  return reply({ artists: FEED_ARTIST_LIST.map((name) => ({ id: null, name, thumbnail: null })) });
}

async function artistSearchRoute(url) {
  const query = cleanText(url.searchParams.get('q') || '').slice(0, 120);
  if (!query) return reply({ results: [] });
  try {
    const songs = await youtubeSearch(query, 15);
    const seen = new Set();
    const results = [];
    for (const song of songs) {
      const name = String(song.artist || '').split(/,|&|\s(?:ft|feat)\.?\s/i)[0]
        .replace(/\s*-\s*Topic$/i, '').trim();
      const key = name.toLowerCase();
      if (!name || key === 'topic' || key === 'auto-generated' || seen.has(key)) continue;
      seen.add(key);
      results.push({ type: 'artist', title: name, id: null, thumbnail: null });
      if (results.length >= 6) break;
    }
    return reply({ results });
  } catch { return reply({ results: [] }); }
}

async function radioMixRoute(seed) {
  if (!YT_VIDEO_ID.test(seed)) return reply({ error: 'Invalid video id', tracks: [] }, 400);
  let title = '';
  let artist = '';
  try {
    const url = `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${seed}`)}&format=json`;
    const response = await fetchTimed(url, {}, 8000);
    if (response.ok) {
      const data = await response.json();
      title = cleanText(data.title || '');
      artist = cleanText(data.author_name || '').replace(/\s*-\s*Topic$/i, '');
    }
  } catch { /* search a broad seed below */ }
  const queries = artist ? [`${artist} songs`, `${artist} ${title}`.trim()] : [title || 'songs'];
  for (const query of queries) {
    try {
      const songs = await youtubeSearch(query, 20);
      const tracks = feedTracks(songs.filter((song) => song.videoId !== seed), 20);
      if (tracks.length) return reply({ seed, tracks });
    } catch { /* try the next query */ }
  }
  return reply({ error: 'The mix is not answering right now', retryable: true, tracks: [] }, 503);
}

// --- audio relay ------------------------------------------------------------------
// The published page plays songs without a paired computer through these routes.
// They resolve a stream address, then relay the bytes. Nothing is stored, and the
// caller cannot supply a media address: YouTube video ids and SoundCloud track ids
// are checked, and SoundCloud part addresses must be on SoundCloud's own hosts.
const YT_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const SC_TRACK_ID = /^\d{1,20}$/;
const YT_AUDIO_TTL = 20 * 60 * 1000;
const SC_STREAM_TTL = 10 * 60 * 1000;
const AUDIO_MAX_PARTS = 400;
const AUDIO_MAX_BYTES = 40 * 1024 * 1024;
const ytAudioCache = new Map();
const ytVisitor = { data: '', at: 0 };
const scStreamCache = new Map();
const VISIONOS_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';

async function youtubeVisitor(force = false) {
  const now = Date.now();
  if (!force && ytVisitor.data && now - ytVisitor.at < 30 * 60 * 1000) return ytVisitor.data;
  if (force) { ytVisitor.data = ''; ytVisitor.at = 0; }
  try {
    const response = await fetchTimed('https://www.youtube.com/', {
      headers: { 'user-agent': ytUA, 'accept-language': 'en-GB,en;q=0.9', cookie: 'CONSENT=YES+; SOCS=CAI' },
    }, 12000);
    if (response.ok) {
      const html = await response.text();
      const found = /"visitorData":"([^"]+)"/.exec(html);
      if (found && found[1]) { ytVisitor.data = found[1]; ytVisitor.at = now; return ytVisitor.data; }
    }
  } catch { /* the next request tries again */ }
  return ytVisitor.data || '';
}

// YouTube clients that return direct audio URLs without a sign-in token.
// Visitor data is what keeps the visionOS client out of the bot check; the
// iOS client is the fallback when visionOS still refuses.
const YT_AUDIO_CLIENTS = [
  {
    id: '101', clientName: 'VISIONOS', clientVersion: '1.02',
    deviceMake: 'Apple', deviceModel: 'RealityDevice17,1', userAgent: VISIONOS_UA,
    osName: 'visionOS', osVersion: '26.5.23O471', hl: 'en', gl: 'GB',
  },
  {
    id: '5', clientName: 'IOS', clientVersion: '20.10.4',
    deviceMake: 'Apple', deviceModel: 'iPhone16,2',
    userAgent: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
    osName: 'iPhone', osVersion: '18.3.2.22D82', hl: 'en', gl: 'GB',
  },
];

async function youtubePlayer(clientDef, visitor, videoId) {
  const client = {
    clientName: clientDef.clientName, clientVersion: clientDef.clientVersion,
    deviceMake: clientDef.deviceMake, deviceModel: clientDef.deviceModel,
    userAgent: clientDef.userAgent, osName: clientDef.osName, osVersion: clientDef.osVersion,
    hl: clientDef.hl, gl: clientDef.gl,
  };
  if (visitor) client.visitorData = visitor;
  const headers = {
    'content-type': 'application/json', 'user-agent': ytUA,
    'accept-language': 'en-GB,en;q=0.9', origin: 'https://www.youtube.com', referer: 'https://www.youtube.com/',
    'x-youtube-client-name': clientDef.id, 'x-youtube-client-version': clientDef.clientVersion,
  };
  if (visitor) headers['x-goog-visitor-id'] = visitor;
  let response;
  try {
    response = await fetchTimed(`https://www.youtube.com/youtubei/v1/player?key=${YT_KEY}&prettyPrint=false`, {
      method: 'POST', headers,
      body: JSON.stringify({ context: { client }, videoId, contentCheckOk: true, racyCheckOk: true }),
    }, 12000);
  } catch {
    return { retryable: true };
  }
  if (!response.ok) return { retryable: response.status >= 500 || response.status === 429 };
  const data = await response.json().catch(() => null);
  const status = data && data.playabilityStatus && data.playabilityStatus.status;
  if (status !== 'OK') {
    // Signed-out bot checks are temporary; age, private and removed videos are not.
    const permanent = ['AGE_CHECK_REQUIRED', 'AGE_VERIFICATION_REQUIRED', 'PRIVATE', 'VIDEO_UNAVAILABLE',
      'UNPLAYABLE', 'ERROR', 'LIVE_STREAM_OFFLINE'].includes(status);
    return permanent ? { notFound: true } : { retryable: true };
  }
  const streaming = data.streamingData || {};
  const all = [].concat(streaming.adaptiveFormats || [], streaming.formats || []);
  const formats = all.filter((item) => item && item.url && /^audio\//i.test(String(item.mimeType || '')));
  if (!formats.length) return { retryable: true };
  const mp4 = formats.filter((item) => /^audio\/mp4/i.test(String(item.mimeType || '')));
  const pool = (mp4.length ? mp4 : formats)
    .slice()
    .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
  const pick = pool[0];
  return {
    entry: {
      url: pick.url,
      mime: (String(pick.mimeType || 'audio/mp4').split(';')[0] || 'audio/mp4').trim(),
      at: Date.now(),
    },
  };
}

async function youtubeAudio(videoId) {
  const cached = ytAudioCache.get(videoId);
  if (cached && Date.now() - cached.at < YT_AUDIO_TTL) return cached;
  // YouTube's bot check sticks to the Worker's outbound address for the whole
  // request, so retrying inside this call does not help. Try both clients and
  // a fresh visitor id first; if it still refuses, report a temporary failure
  // so the route can jump to another Worker instance.
  let visitor = await youtubeVisitor();
  let sawRetryable = false, sawNotFound = false;
  const attempts = [
    [YT_AUDIO_CLIENTS[0], false],
    [YT_AUDIO_CLIENTS[0], true],
    [YT_AUDIO_CLIENTS[1], false],
  ];
  for (const [client, refresh] of attempts) {
    if (refresh) visitor = await youtubeVisitor(true);
    const result = await youtubePlayer(client, visitor, videoId);
    if (result.entry) {
      const entry = result.entry;
      if (ytAudioCache.size > 200) {
        for (const [key] of [...ytAudioCache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 50)) {
          ytAudioCache.delete(key);
        }
      }
      ytAudioCache.set(videoId, entry);
      return entry;
    }
    if (result.notFound) sawNotFound = true; else sawRetryable = true;
  }
  if (sawRetryable || !sawNotFound) {
    throw Object.assign(new Error('YouTube is not answering right now'), { retryable: true });
  }
  throw Object.assign(new Error('This video is not available'), { notFound: true });
}

function audioResponse(upstream, mime) {
  const headers = new Headers();
  headers.set('content-type', upstream.headers.get('content-type') || mime || 'application/octet-stream');
  headers.set('cache-control', 'no-store');
  headers.set('x-content-type-options', 'nosniff');
  for (const name of ['content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag']) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (!headers.has('accept-ranges')) headers.set('accept-ranges', 'bytes');
  return new Response(upstream.body, { status: upstream.status, headers });
}

async function youtubeAudioRoute(request, videoId) {
  if (!YT_VIDEO_ID.test(videoId)) return reply({ error: 'Invalid video id' }, 400);
  const range = request.headers.get('range');
  const run = async () => {
    const entry = await youtubeAudio(videoId);
    const headers = { accept: '*/*', 'user-agent': ytUA };
    if (range) headers.range = range;
    return { entry, upstream: await fetchTimed(entry.url, { headers }, 20000) };
  };
  try {
    let { entry, upstream } = await run();
    if (upstream.status === 403 || upstream.status === 410) {
      // The signed address expired early: resolve the video once more.
      ytAudioCache.delete(videoId);
      ({ entry, upstream } = await run());
    }
    if (!upstream.ok && upstream.status !== 206) {
      // A refused or expired media address is usually tied to this Worker
      // instance. Throw so the catch below can hop to another instance; the
      // page retries with a backoff instead of the element looping on 5xx.
      throw Object.assign(new Error(`YouTube audio answered ${upstream.status}`), { retryable: true });
    }
    return audioResponse(upstream, entry.mime);
  } catch (error) {
    const notFound = !!(error && error.notFound);
    // YouTube's bot check can stick to one Worker instance. A redirect to
    // another standard HTTPS port gives the audio element a new connection,
    // which usually lands on an instance that YouTube will answer.
    const hops = ['8443', '2053', '2083', '2087', '2096'];
    const url = new URL(request.url);
    const hop = Math.max(0, Math.min(hops.length, Number(url.searchParams.get('hop') || 0)));
    if (!notFound && (url.pathname.startsWith('/api/yt/audio/') || url.pathname.startsWith('/api/yt/file/')) && hop < hops.length) {
      const next = `https://${url.hostname}:${hops[hop]}${url.pathname}?hop=${hop + 1}`;
      return new Response(null, { status: 302, headers: { location: next, 'cache-control': 'no-store' } });
    }
    return reply({ error: notFound ? 'This song is not available' : 'Audio is not answering right now', retryable: !notFound }, 404);
  }
}

function scPick(raw) {
  const formats = ((raw && raw.media && raw.media.transcodings) || []);
  const usable = [];
  for (const item of formats) {
    const shape = (item && item.format) || {};
    const protocol = String(shape.protocol || '');
    const mime = String(shape.mime_type || '');
    if (protocol !== 'progressive' && protocol !== 'hls') continue;
    if (mime.includes('encrypted') || !item.url) continue;
    const rank = protocol === 'progressive' ? 0 : (mime.includes('mpeg') ? 1 : 2);
    usable.push({ rank, item });
  }
  usable.sort((a, b) => a.rank - b.rank);
  return usable.map((entry) => entry.item);
}

async function scJson(url, extra, attempt = 0) {
  const clientId = await soundcloudClientId(attempt > 0);
  if (!clientId) throw new Error('SoundCloud is not answering right now');
  const target = new URL(url);
  target.searchParams.set('client_id', clientId);
  if (extra) for (const [key, value] of Object.entries(extra)) if (value) target.searchParams.set(key, value);
  const response = await fetchTimed(target.toString(), {
    headers: { 'user-agent': ytUA, accept: 'application/json', 'accept-language': 'en-GB,en;q=0.9' },
  }, 12000);
  if ((response.status === 401 || response.status === 403) && attempt === 0) {
    scClient.id = ''; scClient.at = 0;
    return await scJson(url, extra, 1);
  }
  if (!response.ok) throw new Error(`SoundCloud answered ${response.status}`);
  return await response.json();
}

function cacheScStream(trackId, entry) {
  if (scStreamCache.size > 100) {
    for (const [key] of [...scStreamCache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 25)) {
      scStreamCache.delete(key);
    }
  }
  scStreamCache.set(trackId, entry);
  return entry;
}

async function soundCloudStream(trackId) {
  const cached = scStreamCache.get(trackId);
  if (cached && Date.now() - cached.at < SC_STREAM_TTL) return cached;
  const raw = await scJson(`https://api-v2.soundcloud.com/tracks/${trackId}`);
  const candidates = scPick(raw);
  if (!candidates.length) throw Object.assign(new Error('Not available on SoundCloud'), { notFound: true });
  let lastError = null;
  for (const item of candidates) {
    try {
      const resolved = await scJson(item.url, raw.track_authorization ? { track_authorization: raw.track_authorization } : null);
      const mediaUrl = resolved && resolved.url;
      if (!mediaUrl) continue;
      const shape = item.format || {};
      if (String(shape.protocol || '') === 'progressive') {
        return cacheScStream(trackId, { mode: 'one', url: mediaUrl, mime: 'audio/mpeg', at: Date.now() });
      }
      const playlist = await fetchTimed(mediaUrl, { headers: { 'user-agent': ytUA } }, 15000);
      if (!playlist.ok) throw new Error(`SoundCloud playlist answered ${playlist.status}`);
      const text = await playlist.text();
      const init = /#EXT-X-MAP:URI="([^"]+)"/.exec(text);
      const parts = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
      if (!parts.length || parts.length + (init ? 1 : 0) > AUDIO_MAX_PARTS) {
        throw new Error('SoundCloud stream is too long');
      }
      const base = new URL(mediaUrl);
      const urls = (init ? [init[1]] : []).concat(parts).map((part) => new URL(part, base).toString());
      const mime = String(shape.mime_type || '').includes('mpeg') ? 'audio/mpeg' : 'audio/mp4';
      return cacheScStream(trackId, { mode: 'parts', parts: urls, mime, at: Date.now() });
    } catch (exc) {
      lastError = exc;
    }
  }
  throw lastError || new Error('Not available on SoundCloud');
}

async function soundCloudInfo(trackId) {
  if (!SC_TRACK_ID.test(trackId)) return reply({ error: 'Invalid track id' }, 400);
  try {
    const stream = await soundCloudStream(trackId);
    if (stream.mode === 'parts') return reply({ id: trackId, mode: 'parts', mime: stream.mime, parts: stream.parts });
    return reply({ id: trackId, mode: 'one', mime: stream.mime });
  } catch (error) {
    const notFound = !!(error && error.notFound);
    return reply({ error: notFound ? 'Not available on SoundCloud' : 'SoundCloud is not answering right now', retryable: !notFound }, notFound ? 404 : 502);
  }
}

async function soundCloudAudioRoute(request, trackId) {
  if (!SC_TRACK_ID.test(trackId)) return reply({ error: 'Invalid track id' }, 400);
  try {
    const stream = await soundCloudStream(trackId);
    if (stream.mode !== 'one') return reply({ error: 'Use the part list for this song' }, 409);
    const range = request.headers.get('range');
    const headers = { 'user-agent': ytUA, accept: '*/*' };
    if (range) headers.range = range;
    const upstream = await fetchTimed(stream.url, { headers }, 20000);
    if (!upstream.ok && upstream.status !== 206) {
      const retryable = upstream.status === 429 || upstream.status >= 500;
      return reply({ error: 'This song is not available right now', retryable }, retryable ? 502 : 404);
    }
    return audioResponse(upstream, stream.mime);
  } catch (error) {
    const notFound = !!(error && error.notFound);
    return reply({ error: notFound ? 'Not available on SoundCloud' : 'SoundCloud is not answering right now', retryable: !notFound }, notFound ? 404 : 502);
  }
}

function soundCloudHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'soundcloud.cloud' || host.endsWith('.soundcloud.cloud')
    || host === 'sndcdn.com' || host.endsWith('.sndcdn.com');
}

async function soundCloudPartRoute(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return reply({ error: 'Bad part address' }, 400); }
  if (parsed.protocol !== 'https:' || !soundCloudHost(parsed.hostname)) {
    return reply({ error: 'Bad part address' }, 400);
  }
  const upstream = await fetchTimed(parsed.toString(), { headers: { 'user-agent': ytUA, accept: '*/*' } }, 20000);
  if (!upstream.ok) return reply({ error: 'SoundCloud part failed', retryable: true }, 502);
  const size = Number(upstream.headers.get('content-length') || 0);
  if (size > 8 * 1024 * 1024) return reply({ error: 'SoundCloud part is too big' }, 502);
  const headers = new Headers();
  headers.set('content-type', upstream.headers.get('content-type') || 'application/octet-stream');
  headers.set('cache-control', 'no-store');
  return new Response(upstream.body, { status: 200, headers });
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
      if (url.pathname === '/api/yt/auth/start') return await ytAuthStart(request, env);
      if (url.pathname === '/api/yt/auth/poll') return await ytAuthPoll(url, env);
      if (url.pathname === '/api/yt/auth/web' && request.method === 'POST') return await ytAuthWebStart(request, env);
      if (url.pathname === '/api/yt/auth/callback' && request.method === 'GET') return await ytAuthCallback(request, env, url);
      if (url.pathname === '/api/yt/auth/web/poll' && request.method === 'GET') return await ytAuthWebPoll(url, env);
      if (url.pathname === '/api/yt/auth/me') return await ytAuthMe(request, env);
      if (url.pathname === '/api/yt/auth/logout') return await ytAuthLogout(request, env);
      if (request.method === 'GET' && url.pathname === '/api/home/feed') return await homeFeedRoute(request, url, env);
      if (request.method === 'GET' && url.pathname === '/api/home/recommendations') return await homeRecommendationsRoute(url);
      if (request.method === 'GET' && url.pathname === '/api/playlists') return await accountPlaylistsRoute(request, env);
      if (request.method === 'GET' && url.pathname === '/api/playlists/recent') return reply({ playlists: [] });
      if (request.method === 'GET' && url.pathname === '/api/playlist/membership') return await accountMembershipRoute(request, env, url);
      if (request.method === 'POST' && ['/api/playlist/create', '/api/playlist/add-track', '/api/playlist/remove-track', '/api/playlist/move-track'].includes(url.pathname)) {
        return await accountPlaylistActionRoute(request, env, url);
      }
      if (request.method === 'GET' && url.pathname.startsWith('/api/playlist/')) {
        return await accountPlaylistRoute(request, env, url.pathname.slice('/api/playlist/'.length));
      }
      if (request.method === 'GET' && url.pathname === '/api/stats/recent-history') return await accountRecentRoute(request, env);
      if (request.method === 'POST' && url.pathname === '/api/mix/compile') return await mixCompileRoute(request);
      if (request.method === 'GET' && url.pathname.startsWith('/api/mix/')) {
        return await radioMixRoute(decodeURIComponent(url.pathname.slice('/api/mix/'.length)).replace(/\/+$/, ''));
      }
      if (request.method === 'GET' && url.pathname === '/api/lyrics') return await lyricsRoute(url);
      if (request.method === 'GET' && url.pathname === '/api/karaoke-lyrics') return await karaokeLyricsRoute(url);
      if (request.method === 'GET' && url.pathname === '/api/discover/artists') return discoverArtistsRoute();
      if (request.method === 'GET' && url.pathname === '/api/search') {
        if (url.searchParams.get('filter') === 'artists') return await artistSearchRoute(url);
        try {
          return await searchRoutes(request, new URL(request.url.replace('/api/search', '/api/yt/search')));
        } catch {
          return reply({ error: 'Search is not answering right now', retryable: true }, 503);
        }
      }
      if (request.method === 'GET' && (url.pathname === '/api/yt/search' || url.pathname === '/api/sc/search')) {
        try {
          return await searchRoutes(request, url);
        } catch {
          return reply({ error: 'Search is not answering right now', retryable: true }, 503);
        }
      }
      if (request.method === 'GET' || request.method === 'HEAD') {
        try {
          if (url.pathname.startsWith('/api/yt/audio/') || url.pathname.startsWith('/api/yt/file/')) {
            const at = url.pathname.startsWith('/api/yt/audio/') ? '/api/yt/audio/'.length : '/api/yt/file/'.length;
            return await youtubeAudioRoute(request, decodeURIComponent(url.pathname.slice(at)));
          }
          if (url.pathname.startsWith('/api/sc/info/')) {
            return await soundCloudInfo(decodeURIComponent(url.pathname.slice('/api/sc/info/'.length)));
          }
          if (url.pathname.startsWith('/api/sc/audio/')) {
            return await soundCloudAudioRoute(request, decodeURIComponent(url.pathname.slice('/api/sc/audio/'.length)));
          }
          if (url.pathname === '/api/sc/part') {
            return await soundCloudPartRoute(url.searchParams.get('u') || '');
          }
        } catch (error) {
          const notFound = !!(error && error.notFound);
          return reply({ error: notFound ? 'This song is not available' : 'Audio is not answering right now', retryable: !notFound }, 404);
        }
      }
      // No other /api/yt/* or /api/sc/* path exists. The calls above only resolve
      // a known video or track id; the caller never supplies a media address.
      return reply({ error: 'Not found' }, 404);
    }
    if (url.pathname === '/' || url.pathname === '/mobile') {
      return phonePage(request, url, env);
    }
    return env.ASSETS.fetch(request);
  },
};
