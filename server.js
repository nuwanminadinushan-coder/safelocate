// SafeLocate — consent-based location sharing server
// Zero dependencies: run with `node server.js` (Node 18+).
// Exact GPS is only ever received from the person's own browser, after they
// open a share link and grant the device's location permission.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
// Only these static files are ever served; server source is never exposed.
const STATIC = new Set(['app.js', 'share.js', 'numberinfo.js', 'styles.css', 'icon.svg', 'manifest.webmanifest']);
const MAX_BODY = 8 * 1024;
const MAX_PATH_POINTS = 500;
const MIN_MINUTES = 5;
const MAX_MINUTES = 8 * 60;

/** @type {Map<string, object>} sessions keyed by id */
const sessions = new Map();
const byShare = new Map(); // shareToken -> id
const byView = new Map();  // viewToken  -> id

const token = () => crypto.randomBytes(18).toString('base64url');
const now = () => Date.now();

// ---------- helpers ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

const CSP = [
  "default-src 'self'",
  "script-src 'self' https://cdn.jsdelivr.net https://unpkg.com",
  "style-src 'self' 'unsafe-inline' https://unpkg.com https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: https://server.arcgisonline.com https://*.tile.openstreetmap.org https://unpkg.com",
  "connect-src 'self' https://cdn.jsdelivr.net https://nominatim.openstreetmap.org",
  "frame-ancestors 'none'",
  "base-uri 'none'",
].join('; ');

function baseHeaders(extra = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'geolocation=(self), camera=(), microphone=()',
    'Content-Security-Policy': CSP,
    'Cache-Control': 'no-store',
    ...extra,
  };
}

function json(res, status, data) {
  res.writeHead(status, baseHeaders({ 'Content-Type': 'application/json; charset=utf-8' }));
  res.end(JSON.stringify(data));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('Body too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

const cleanText = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// Simple per-IP rate limit for write endpoints (token bucket)
const buckets = new Map();
function rateLimited(req, cost = 1, capacity = 60, refillPerSec = 1) {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const t = now() / 1000;
  const b = buckets.get(ip) || { tokens: capacity, t };
  b.tokens = Math.min(capacity, b.tokens + (t - b.t) * refillPerSec);
  b.t = t;
  if (b.tokens < cost) { buckets.set(ip, b); return true; }
  b.tokens -= cost;
  buckets.set(ip, b);
  return false;
}

// ---------- session model ----------
function publicShareInfo(s) {
  return {
    requester: s.requester,
    note: s.note,
    status: s.status,
    expiresAt: s.expiresAt,
  };
}

function viewerSnapshot(s) {
  return {
    status: s.status,
    requester: s.requester,
    note: s.note,
    contactLabel: s.contactLabel,
    createdAt: s.createdAt,
    expiresAt: s.expiresAt,
    last: s.last,
    path: s.path,
  };
}

function broadcast(s, event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of s.clients) res.write(payload);
}

function endSession(s, status) {
  s.status = status;
  s.last = null;   // forget location as soon as sharing ends
  s.path = [];
  broadcast(s, 'status', viewerSnapshot(s));
}

function destroySession(s) {
  for (const res of s.clients) { try { res.end(); } catch {} }
  s.clients.clear();
  sessions.delete(s.id);
  byShare.delete(s.shareToken);
  byView.delete(s.viewToken);
}

// Sweep: expire active sessions, delete old ones entirely after 1h
setInterval(() => {
  const t = now();
  for (const s of sessions.values()) {
    if ((s.status === 'pending' || s.status === 'sharing') && t > s.expiresAt) endSession(s, 'expired');
    if (t > s.expiresAt + 60 * 60 * 1000) destroySession(s);
  }
  for (const [ip, b] of buckets) if (t / 1000 - b.t > 600) buckets.delete(ip);
}, 30 * 1000).unref();

// ---------- API ----------
async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const method = req.method;

  // POST /api/sessions — requester creates a share request
  if (method === 'POST' && parts.length === 2 && parts[1] === 'sessions') {
    if (rateLimited(req, 5)) return json(res, 429, { error: 'Too many requests. Try again shortly.' });
    const body = await readJson(req);
    const requester = cleanText(body.requester, 60);
    if (!requester) return json(res, 400, { error: 'Please enter your name so the person knows who is asking.' });
    const minutes = Math.min(MAX_MINUTES, Math.max(MIN_MINUTES, Math.round(Number(body.minutes) || 60)));
    const s = {
      id: token(),
      shareToken: token(),
      viewToken: token(),
      requester,
      note: cleanText(body.note, 200),
      contactLabel: cleanText(body.contactLabel, 40),
      createdAt: now(),
      expiresAt: now() + minutes * 60 * 1000,
      status: 'pending',
      last: null,
      path: [],
      clients: new Set(),
    };
    sessions.set(s.id, s);
    byShare.set(s.shareToken, s.id);
    byView.set(s.viewToken, s.id);
    return json(res, 201, { shareToken: s.shareToken, viewToken: s.viewToken, expiresAt: s.expiresAt });
  }

  // /api/share/:token[/location|/stop] — used by the person sharing
  if (parts[1] === 'share' && parts[2]) {
    const s = sessions.get(byShare.get(parts[2]));
    if (!s) return json(res, 404, { error: 'This link is invalid or has been removed.' });
    if ((s.status === 'pending' || s.status === 'sharing') && now() > s.expiresAt) endSession(s, 'expired');

    if (method === 'GET' && parts.length === 3) return json(res, 200, publicShareInfo(s));

    if (method === 'POST' && parts[3] === 'location') {
      if (rateLimited(req, 1, 120, 2)) return json(res, 429, { error: 'Updates too frequent.' });
      if (s.status !== 'pending' && s.status !== 'sharing') return json(res, 410, { error: 'Sharing has ended.', status: s.status });
      const b = await readJson(req);
      if (!isNum(b.lat) || !isNum(b.lng) || Math.abs(b.lat) > 90 || Math.abs(b.lng) > 180) {
        return json(res, 400, { error: 'Invalid coordinates.' });
      }
      const point = {
        lat: +b.lat.toFixed(6),
        lng: +b.lng.toFixed(6),
        accuracy: isNum(b.accuracy) ? Math.round(b.accuracy) : null,
        heading: isNum(b.heading) ? Math.round(b.heading) : null,
        speed: isNum(b.speed) ? +b.speed.toFixed(1) : null,
        ts: now(),
      };
      s.status = 'sharing';
      s.last = point;
      s.path.push([point.lat, point.lng]);
      if (s.path.length > MAX_PATH_POINTS) s.path.shift();
      broadcast(s, 'location', { status: s.status, last: point });
      return json(res, 200, { ok: true, expiresAt: s.expiresAt });
    }

    if (method === 'POST' && parts[3] === 'stop') {
      if (s.status === 'pending' || s.status === 'sharing') endSession(s, 'stopped');
      return json(res, 200, { ok: true, status: s.status });
    }
    return json(res, 405, { error: 'Method not allowed' });
  }

  // /api/view/:token[/events] — used by the requester
  if (parts[1] === 'view' && parts[2]) {
    const s = sessions.get(byView.get(parts[2]));
    if (!s) return json(res, 404, { error: 'Session not found or expired.' });
    if ((s.status === 'pending' || s.status === 'sharing') && now() > s.expiresAt) endSession(s, 'expired');

    if (method === 'GET' && parts.length === 3) return json(res, 200, viewerSnapshot(s));

    if (method === 'GET' && parts[3] === 'events') {
      res.writeHead(200, baseHeaders({
        'Content-Type': 'text/event-stream; charset=utf-8',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      }));
      res.write(`retry: 3000\nevent: status\ndata: ${JSON.stringify(viewerSnapshot(s))}\n\n`);
      s.clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 25000);
      req.on('close', () => { clearInterval(ping); s.clients.delete(res); });
      return;
    }

    if (method === 'DELETE' && parts.length === 3) {
      if (s.status === 'pending' || s.status === 'sharing') endSession(s, 'cancelled');
      destroySession(s);
      return json(res, 200, { ok: true });
    }
    return json(res, 405, { error: 'Method not allowed' });
  }

  return json(res, 404, { error: 'Not found' });
}

// ---------- static ----------
function serveFile(res, file, status = 200) {
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, baseHeaders({ 'Content-Type': 'text/plain' })); return res.end('Not found'); }
    const type = MIME[path.extname(file)] || 'application/octet-stream';
    const cache = path.extname(file) === '.html' ? 'no-store' : 'public, max-age=3600';
    res.writeHead(status, baseHeaders({ 'Content-Type': type, 'Cache-Control': cache }));
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (url.pathname === '/health') return json(res, 200, { ok: true });
    if (url.pathname === '/' ) return serveFile(res, path.join(ROOT, 'index.html'));
    if (url.pathname.startsWith('/s/')) return serveFile(res, path.join(ROOT, 'share.html'));
    if (url.pathname === '/privacy') return serveFile(res, path.join(ROOT, 'privacy.html'));
    const name = url.pathname.slice(1);
    if (STATIC.has(name)) return serveFile(res, path.join(ROOT, name));
    return json(res, 404, { error: 'Not found' });
  } catch (e) {
    if (!res.headersSent) json(res, e.status || 500, { error: e.status ? e.message : 'Server error' });
  }
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`SafeLocate running on http://localhost:${PORT}`));
}
module.exports = { server, sessions };
