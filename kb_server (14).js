// Kucheh-Bagh online server. No packages needed: only Node.js (version 18 or newer).
// It serves the game page and relays player positions and chat over WebSocket.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
let pageCache = null;

const PORT = process.env.PORT || 3000;
// Serves the highest-numbered game page (game3.html, game4.html ...), or game.html if there is none.
function pickIndex() {
  let best = path.join(__dirname, 'game.html'), bestN = 0;
  try {
    for (const f of fs.readdirSync(__dirname)) {
      const m = /^game(\d+)\.html$/.exec(f);
      if (m && Number(m[1]) > bestN) { bestN = Number(m[1]); best = path.join(__dirname, f); }
    }
  } catch (_) {}
  return best;
}
const MAX_PLAYERS = 60;
const reports = [];   // last reports from the city hall, also printed in the logs and saved in reports.jsonl
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
// Admin code comes from the ADMIN_CODE setting on the hosting site (never written in this file).
const ADMIN_HASH = process.env.ADMIN_CODE ? crypto.createHash('sha256').update(String(process.env.ADMIN_CODE)).digest() : null;
function isAdminCode(code) {
  if (!ADMIN_HASH || typeof code !== 'string') return false;
  return crypto.timingSafeEqual(ADMIN_HASH, crypto.createHash('sha256').update(code).digest());
}

// Customs-manager code: comes from the CUSTOMS_CODE setting on the hosting site (never written in this file).
const CUST_HASH = process.env.CUSTOMS_CODE ? crypto.createHash('sha256').update(String(process.env.CUSTOMS_CODE)).digest() : null;
// Traffic-police commander code: comes from the POLICE_CODE setting on the hosting site (never written in this file).
const POL_HASH = process.env.POLICE_CODE ? crypto.createHash('sha256').update(String(process.env.POLICE_CODE)).digest() : null;
function isPoliceCode(code) {
  if (!POL_HASH || typeof code !== 'string') return false;
  return crypto.timingSafeEqual(POL_HASH, crypto.createHash('sha256').update(code).digest());
}
// Special-forces commander code: SPECIAL_CODE setting on the hosting site (never written in this file).
const SF_HASH = process.env.SPECIAL_CODE ? crypto.createHash('sha256').update(String(process.env.SPECIAL_CODE)).digest() : null;
function isSfCode(code) {
  if (!SF_HASH || typeof code !== 'string') return false;
  return crypto.timingSafeEqual(SF_HASH, crypto.createHash('sha256').update(code).digest());
}
let lightMode = 0;   // city traffic lights: 0 automatic, 1 flashing amber, 2 all red (set by the police commander or the leader)
const flags = (p) => ({ a: p.admin ? 1 : 0, c: p.customs ? 1 : 0, pl: p.police ? 1 : 0, sf: p.sf ? 1 : 0 });
function isCustCode(code) {
  if (!CUST_HASH || typeof code !== 'string') return false;
  return crypto.timingSafeEqual(CUST_HASH, crypto.createHash('sha256').update(code).digest());
}

// Money code: comes from the MONEY_CODE setting on the hosting site (never written in this file). Whoever types it gets endless money on their own phone.
const MONEY_HASH = process.env.MONEY_CODE ? crypto.createHash('sha256').update(String(process.env.MONEY_CODE)).digest() : null;
function isMoneyCode(code) {
  if (!MONEY_HASH || typeof code !== 'string') return false;
  return crypto.timingSafeEqual(MONEY_HASH, crypto.createHash('sha256').update(code).digest());
}
let budgetCard = '';   // the leader's budget bank number: every purchase is paid into it

// kb_server version 2026-12-13-accounts (server accounts + cloud save; optional Upstash Redis for permanent storage)
const PWA_ICON = { '192': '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', '512': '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' };
const PWA_MANIFEST = JSON.stringify({ name: 'کوچه‌باغ', short_name: 'کوچه‌باغ', description: 'بازی نقش‌آفرینی سه‌بعدی آنلاین شهر کوچه‌باغ', lang: 'fa', dir: 'rtl', start_url: '/', scope: '/', display: 'fullscreen', display_override: ['fullscreen', 'standalone'], orientation: 'any', background_color: '#10171f', theme_color: '#10171f',
  icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }] });
const PWA_SW = "self.addEventListener('install',function(){self.skipWaiting();});self.addEventListener('activate',function(e){e.waitUntil(self.clients.claim());});self.addEventListener('fetch',function(e){var r=e.request;if(r.method!=='GET'||r.mode!=='navigate')return;e.respondWith(fetch(r).then(function(res){var c=res.clone();caches.open('kb-shell').then(function(ch){ch.put('/',c);});return res;}).catch(function(){return caches.match('/').then(function(m){return m||new Response('اتصال اینترنت برقرار نیست',{status:503,headers:{'Content-Type':'text/plain; charset=utf-8'}});});}));});";

// ---- key/value store: Upstash Redis (permanent, free) when UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN are set, otherwise kv.json next to this file (resets on Render restarts)
const UPS_URL = (process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/$/, ''), UPS_TOK = process.env.UPSTASH_REDIS_REST_TOKEN || '';
const KV_FILE = path.join(__dirname, 'kv.json'); let kvMem = {}; try { kvMem = JSON.parse(fs.readFileSync(KV_FILE, 'utf8')) || {}; } catch (_) { kvMem = {}; }
let kvT = null; function kvFlush() { clearTimeout(kvT); kvT = setTimeout(() => { try { fs.writeFile(KV_FILE, JSON.stringify(kvMem), () => {}); } catch (_) {} }, 1000); }
async function upsCmd(cmd) { const r = await fetch(UPS_URL, { method: 'POST', headers: { Authorization: 'Bearer ' + UPS_TOK, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) }); const j = await r.json(); if (j.error) throw new Error(j.error); return j.result; }
async function kvGet(k) { if (UPS_URL) { const v = await upsCmd(['GET', k]); return v == null ? null : v; } return Object.prototype.hasOwnProperty.call(kvMem, k) ? kvMem[k] : null; }
async function kvSet(k, v) { if (UPS_URL) { await upsCmd(['SET', k, v]); return; } kvMem[k] = v; kvFlush(); }
async function kvSetNX(k, v) { if (UPS_URL) { return (await upsCmd(['SET', k, v, 'NX'])) === 'OK'; } if (Object.prototype.hasOwnProperty.call(kvMem, k)) return false; kvMem[k] = v; kvFlush(); return true; }
// houses survive restarts too when Upstash is on
if (UPS_URL) kvGet('props').then((v) => { if (v) { try { const p = JSON.parse(v); if (p && typeof p === 'object') props = Object.assign(p, props); } catch (_) {} } }).catch((e) => console.log('props load failed', e.message));
const _saveProps = saveProps; saveProps = function () { _saveProps(); if (UPS_URL) { clearTimeout(saveProps.t); saveProps.t = setTimeout(() => { kvSet('props', JSON.stringify(props)).catch(() => {}); }, 1500); } };

// ---- accounts
const nameNorm = (t) => String(t).normalize('NFKC').replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/[ۀة]/g, 'ه').replace(/[ً-ٰٟ​-‏‪-‮⁦-⁩﻿]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const passNorm = (t) => String(t).normalize('NFKC').replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[​-‏﻿]/g, '').trim();
const scryptP = (pass, salt) => new Promise((ok, no) => crypto.scrypt(passNorm(pass), salt, 32, { N: 16384 }, (e, k) => (e ? no(e) : ok(k))));
const rlMap = new Map(); function rateOk(key, max, ms) { const n = Date.now(), a = (rlMap.get(key) || []).filter((t) => n - t < ms); if (a.length >= max) { rlMap.set(key, a); return false; } a.push(n); rlMap.set(key, a); return true; }
setInterval(() => { const n = Date.now(); for (const [k, a] of rlMap) if (!a.some((t) => n - t < 600000)) rlMap.delete(k); }, 300000).unref();
const tokHash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
function readJson(req, max) { return new Promise((ok, no) => { let n = 0; const ch = []; req.on('data', (c) => { n += c.length; if (n > max) { no(new Error('big')); req.destroy(); return; } ch.push(c); }); req.on('end', () => { try { ok(JSON.parse(Buffer.concat(ch).toString('utf8'))); } catch (e) { no(e); } }); req.on('error', no); }); }
const sendJ = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
async function newNum() { for (let i = 0; i < 30; i++) { const n = String(10000000 + crypto.randomInt(90000000)); if (await kvSetNX('num:' + n, '1')) return n; } throw new Error('num'); }
async function makeAcct(name, pass, g, opt) {
  const key = 'acct:' + nameNorm(name); const salt = crypto.randomBytes(16), hash = await scryptP(pass, salt), tok = crypto.randomBytes(24).toString('hex');
  const id = (opt && opt.id) || 'u' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex'); let num = opt && opt.num;
  if (num) await kvSetNX('num:' + num, id); else num = await newNum();
  const rec = { id: id, name: name, g: g, num: num, salt: salt.toString('hex'), hash: hash.toString('hex'), toks: [tokHash(tok)], t: Date.now() };
  if (!(await kvSetNX(key, JSON.stringify(rec)))) return null;
  return { rec: rec, tok: tok };
}
async function apiAcct(req, res) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(), u = req.url.split('?')[0];
  let b; try { b = await readJson(req, u === '/api/save' ? 400000 : 4000); } catch (_) { return sendJ(res, 400, { e: 'bad' }); }
  try {
    const bad = (v, n) => typeof v !== 'string' || !v.length || v.length > n;
    if (u === '/api/reg' || u === '/api/claim') {
      if (!rateOk('reg:' + ip, 12, 3600000)) return sendJ(res, 429, { e: 'rate' });
      if (bad(b.name, 14) || bad(b.pass, 40) || (b.g !== 'm' && b.g !== 'f') || !nameNorm(b.name)) return sendJ(res, 400, { e: 'bad' });
      const opt = u === '/api/claim' && /^u[a-z0-9]{3,30}$|^a0$/.test(String(b.id || '')) && /^\d{8}$/.test(String(b.num || '')) ? { id: b.id, num: b.num } : null;
      const r = await makeAcct(b.name.trim().slice(0, 14).replace(/ي/g, 'ی').replace(/ك/g, 'ک'), b.pass, b.g, opt); if (!r) return sendJ(res, 409, { e: 'name' });
      if (u === '/api/claim' && typeof b.save === 'string' && b.save.length < 300000) await kvSet('save:' + r.rec.id, b.save);
      return sendJ(res, 200, { id: r.rec.id, name: r.rec.name, g: r.rec.g, num: r.rec.num, tok: r.tok });
    }
    if (u === '/api/login') {
      if (bad(b.name, 40) || bad(b.pass, 80)) return sendJ(res, 400, { e: 'bad' });
      const nk = 'login:' + ip + ':' + nameNorm(b.name); if (!rateOk(nk, 10, 300000)) return sendJ(res, 429, { e: 'rate' });
      const raw = await kvGet('acct:' + nameNorm(b.name)); if (!raw) return sendJ(res, 404, { e: 'noname' });
      const rec = JSON.parse(raw), h = await scryptP(b.pass, Buffer.from(rec.salt, 'hex'));
      if (!crypto.timingSafeEqual(h, Buffer.from(rec.hash, 'hex'))) return sendJ(res, 401, { e: 'pass' });
      const tok = crypto.randomBytes(24).toString('hex'); rec.toks = (rec.toks || []).concat(tokHash(tok)).slice(-10); await kvSet('acct:' + nameNorm(b.name), JSON.stringify(rec));
      const save = await kvGet('save:' + rec.id);
      return sendJ(res, 200, { id: rec.id, name: rec.name, g: rec.g, num: rec.num, tok: tok, save: save });
    }
    if (u === '/api/save') {
      if (bad(b.id, 40) || bad(b.tok, 80) || typeof b.save !== 'string' || b.save.length > 300000 || !b.name) return sendJ(res, 400, { e: 'bad' });
      if (!rateOk('save:' + b.id, 40, 600000)) return sendJ(res, 429, { e: 'rate' });
      const raw = await kvGet('acct:' + nameNorm(b.name)); if (!raw) return sendJ(res, 404, { e: 'noname' });
      const rec = JSON.parse(raw); if (rec.id !== b.id || !(rec.toks || []).includes(tokHash(b.tok))) return sendJ(res, 401, { e: 'tok' });
      await kvSet('save:' + rec.id, b.save); return sendJ(res, 200, { ok: 1 });
    }
    return sendJ(res, 404, { e: 'nf' });
  } catch (e) { console.log('api error', e.message); return sendJ(res, 500, { e: 'server' }); }
}
const server = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url.startsWith('/api/')) { apiAcct(req, res); return; }
  if (req.url === '/manifest.json') { res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'no-cache' }); res.end(PWA_MANIFEST); return; }
  if (req.url === '/sw.js') { res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' }); res.end(PWA_SW); return; }
  if (req.url === '/icon-192.png' || req.url === '/icon-512.png') { const b = Buffer.from(PWA_ICON[req.url.slice(6, 9)], 'base64'); res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400', 'Content-Length': b.length }); res.end(b); return; }
  if (req.url === '/health') { res.writeHead(200); res.end('ok'); return; }
  if (req.url === '/version') {
    // diagnostics: which game file is being served, and which game files are on the server
    let list = []; try { list = fs.readdirSync(__dirname).filter((f) => /^game.*\.html$/i.test(f)); } catch (_) {}
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('serving: ' + path.basename(pickIndex()) + '\nserver: accounts-2026-12-13\ndb: ' + (UPS_URL ? 'upstash (permanent)' : 'file (temporary - add Upstash)') + '\nfiles: ' + list.join(', ') + '\n'); return;
  }
  if (req.url === '/' || req.url.startsWith('/?') || req.url === '/index.html') {
    // The page is compressed once (brotli / gzip) and kept in memory, so every visit downloads about a third of the size.
    const file = pickIndex();
    let st; try { st = fs.statSync(file); } catch (_) { res.writeHead(500); res.end('game page not found'); return; }
    if (!pageCache || pageCache.file !== file || pageCache.mtime !== st.mtimeMs) {
      const raw = fs.readFileSync(file);
      pageCache = { file: file, mtime: st.mtimeMs, raw: raw, gz: zlib.gzipSync(raw, { level: 9 }),
        br: zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }),
        etag: '"' + crypto.createHash('md5').update(raw).digest('hex') + '"' };
    }
    const c = pageCache, ae = String(req.headers['accept-encoding'] || '');
    const h = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'ETag': c.etag, 'Vary': 'Accept-Encoding' };
    if (req.headers['if-none-match'] === c.etag) { res.writeHead(304, h); res.end(); return; }
    let body = c.raw;
    if (/\bbr\b/.test(ae)) { h['Content-Encoding'] = 'br'; body = c.br; }
    else if (/\bgzip\b/.test(ae)) { h['Content-Encoding'] = 'gzip'; body = c.gz; }
    h['Content-Length'] = body.length;
    res.writeHead(200, h); res.end(body);
    return;
  }
  res.writeHead(404); res.end('not found');
});

/* ---------- minimal WebSocket (text frames only) ---------- */
const players = new Map(); // id -> { socket, state, lastMsg }
let nextId = 1;

function frame(text) {
  const payload = Buffer.from(text, 'utf8');
  const n = payload.length;
  let head;
  if (n < 126) head = Buffer.from([0x81, n]);
  else if (n < 65536) { head = Buffer.alloc(4); head[0] = 0x81; head[1] = 126; head.writeUInt16BE(n, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([head, payload]);
}
function send(sock, obj) {
  if (sock.destroyed || !sock.writable) return;
  try { sock.write(frame(JSON.stringify(obj))); } catch (_) {}
}
function broadcast(obj, exceptId) {
  const f = frame(JSON.stringify(obj));
  for (const [id, p] of players) {
    if (id === exceptId || p.socket.destroyed || !p.socket.writable) continue;
    try { p.socket.write(f); } catch (_) {}
  }
}

// Reads frames from a buffer. Returns { messages: [string], rest: Buffer, close: bool, pong: [Buffer] }
function parseFrames(buf) {
  const out = { messages: [], rest: buf, close: false, pings: [] };
  let off = 0;
  while (buf.length - off >= 2) {
    const b0 = buf[off], b1 = buf[off + 1];
    const fin = (b0 & 0x80) !== 0, op = b0 & 0x0f, masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f, pos = off + 2;
    if (len === 126) { if (buf.length - pos < 2) break; len = buf.readUInt16BE(pos); pos += 2; }
    else if (len === 127) { if (buf.length - pos < 8) break; len = Number(buf.readBigUInt64BE(pos)); pos += 8; }
    if (len > 16384) { out.close = true; break; }
    let mask = null;
    if (masked) { if (buf.length - pos < 4) break; mask = buf.slice(pos, pos + 4); pos += 4; }
    if (buf.length - pos < len) break;
    const data = Buffer.from(buf.slice(pos, pos + len));
    if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
    off = pos + len;
    if (op === 0x8) { out.close = true; break; }
    if (op === 0x9) out.pings.push(data);
    else if ((op === 0x1 || op === 0x0) && fin) out.messages.push(data.toString('utf8'));
  }
  out.rest = buf.slice(off);
  return out;
}

// ---- houses (kept in props.json next to this file; on Render's free plan the file may reset when the server restarts)
const PROPS_FILE = path.join(__dirname, 'props.json'); let props = {}; try { props = JSON.parse(fs.readFileSync(PROPS_FILE, 'utf8')) || {}; } catch (_) { props = {}; }
let propsT = null; function saveProps() { clearTimeout(propsT); propsT = setTimeout(() => { try { fs.writeFile(PROPS_FILE, JSON.stringify(props), () => {}); } catch (_) {} }, 800); }
function propsLive() { const t = Date.now(); for (const q of Object.keys(props)) if (props[q].m === 'r' && props[q].u <= t) { delete props[q]; saveProps(); } return props; }
const num = (v, lim) => (typeof v === 'number' && isFinite(v)) ? Math.max(-lim, Math.min(lim, v)) : 0;
function cleanState(m) {
  const car = (typeof m.cx === 'number' && isFinite(m.cx) && typeof m.cz === 'number' && isFinite(m.cz)) ? { cx: num(m.cx, 420), cz: num(m.cz, 420), cr: num(m.cr, 10), cd: m.cd === 1 ? 1 : 0, cm: m.cm === 1 ? 1 : 0, cs: num(m.cs, 1), cl: m.cl === 1 ? 1 : 0 } : {};
  return Object.assign(car, {
    x: num(m.x, 420), z: num(m.z, 420), r: num(m.r, 10),
    n: typeof m.n === 'string' ? m.n.replace(/[\u0000-\u001f]/g, ' ').slice(0, 14) : '',
    t: (Number.isInteger(m.t) && m.t >= 0 && m.t <= 0xffffff) ? m.t : 0x1d2a47,
    k: (Number.isInteger(m.k) && m.k >= 10000 && m.k <= 99999) ? m.k : 0,
    g: m.g === 'f' ? 'f' : 'm'
  }, (typeof m.rd === 'string' && m.rd.length < 12) ? { rd: m.rd } : {}, m.bg === 1 ? { bg: 1 } : {}, (Number.isInteger(m.ps) && m.ps >= 1 && m.ps <= 19) ? { ps: m.ps } : {}, m.dn === 1 ? { dn: 1 } : {}, (m.lv === 1 || m.lv === 2) ? { lv: m.lv } : {}, m.dc === 1 ? { dc: 1 } : {});
}

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key || (req.headers.upgrade || '').toLowerCase() !== 'websocket' || players.size >= MAX_PLAYERS) { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  socket.setNoDelay(true);

  const id = String(nextId++);
  const player = { socket, state: null, lastMsg: 0, lastChat: 0, admin: false, customs: false, police: false, sf: false, vWin: 0, vN: 0, lastCs: 0, csTries: 0, lastMs: 0, msTries: 0, lastTry: 0, tries: 0, lastNote: 0, lastRep: 0 };
  players.set(id, player);
  const others = [];
  for (const [pid, p] of players) if (pid !== id && p.state) others.push(Object.assign({ id: pid }, p.state, flags(p)));
  send(socket, { y: 'hello', id, players: others, bg: budgetCard, tl: lightMode });

  let buf = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    if (buf.length > 65536) { socket.destroy(); return; }
    const r = parseFrames(buf); buf = r.rest;
    r.pings.forEach((d) => { try { socket.write(Buffer.concat([Buffer.from([0x8a, d.length]), d])); } catch (_) {} });
    r.messages.forEach((txt) => {
      let m; try { m = JSON.parse(txt); } catch (_) { return; }
      if (!m || typeof m !== 'object') return;
      const now = Date.now();
      if (m.y === 'p') {
        if (now - player.lastMsg < 30) return; // at most about 30 updates per second
        player.lastMsg = now;
        player.state = cleanState(m);
        if (!player.admin && player.state.bg) delete player.state.bg;
        broadcast(Object.assign({ y: 'p', id }, player.state, flags(player)), id);
      } else if (m.y === 'a') {
        // admin login attempt: at most one try per second, ten tries per connection
        if (now - player.lastTry < 1000 || player.tries >= 10) { send(socket, { y: 'admin', ok: false }); return; }
        player.lastTry = now; player.tries++;
        player.admin = isAdminCode(m.code);
        send(socket, { y: 'admin', ok: player.admin });
        if (player.admin && player.state) broadcast(Object.assign({ y: 'p', id }, player.state, Object.assign(flags(player), { a: 1 })), id);
      } else if (m.y === 'v') {
        // voice-chat signalling: pass a small message to one other player (at most 80 per second)
        if (now - player.vWin > 1000) { player.vWin = now; player.vN = 0; }
        if (++player.vN > 80 || !m.d || JSON.stringify(m.d).length > 6000) return;
        for (const [pid, p] of players) if (String(pid) === String(m.to) && pid !== id) { send(p.socket, { y: 'v', from: id, d: m.d }); break; }
      } else if (m.y === 'pr') {
        // houses: who owns / rents which one. Rent runs out by the server clock, whether the renter is online or not.
        if (now - (player.lastPr || 0) < 250) return; player.lastPr = now;
        const P = propsLive();
        if (m.a === 'list') { send(socket, { y: 'pr', a: 'list', p: P, t: now }); }
        else if (/^home-[-0-9,]{1,20}-[0-3]$/.test(String(m.id || '')) && /^[0-9]{8}$/.test(String(m.num || ''))) {
          const hid = String(m.id), num = String(m.num), cur = P[hid];
          if (m.a === 'buy') {
            const rent = m.mode === 'r', days = Math.max(1, Math.min(30, (m.days | 0) || 1));
            if (cur && !(rent && cur.o === num && cur.m === 'r')) { send(socket, { y: 'pr', a: 'no', id: hid, why: 'taken' }); return; }
            if (!cur && Object.keys(P).filter((q) => P[q].o === num).length >= 4) { send(socket, { y: 'pr', a: 'no', id: hid, why: 'limit' }); return; }
            const rec = { o: num, n: String(m.name || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 14), m: rent ? 'r' : 'o', u: rent ? Math.max((cur && cur.u) || 0, now) + days * 86400000 : 0 };
            P[hid] = rec; saveProps();
            send(socket, { y: 'pr', a: 'ok', id: hid, r: rec, days: rent ? days : 0, t: now }); broadcast({ y: 'pr', a: 'upd', id: hid, r: rec, t: now }, id);
          } else if (m.a === 'rel' && cur && cur.o === num) {
            delete P[hid]; saveProps(); send(socket, { y: 'pr', a: 'rel', id: hid, t: now }); broadcast({ y: 'pr', a: 'upd', id: hid, r: null, t: now }, id);
          }
        }
      } else if (m.y === 'pl') {
        // police-commander login: shares the customs try limits
        if (now - player.lastCs < 1000 || player.csTries >= 10) { send(socket, { y: 'pl', ok: false }); return; }
        player.lastCs = now; player.csTries++;
        if (!POL_HASH) { send(socket, { y: 'pl', ok: false, why: 'unset' }); return; }
        player.police = isPoliceCode(m.code);
        send(socket, { y: 'pl', ok: player.police });
        if (player.state) broadcast(Object.assign({ y: 'p', id }, player.state, flags(player)), id);
      } else if (m.y === 'sf') {
        if (now - player.lastCs < 1000 || player.csTries >= 10) { send(socket, { y: 'sf', ok: false }); return; }
        player.lastCs = now; player.csTries++;
        if (!SF_HASH) { send(socket, { y: 'sf', ok: false, why: 'unset' }); return; }
        player.sf = isSfCode(m.code);
        send(socket, { y: 'sf', ok: player.sf });
        if (player.state) broadcast(Object.assign({ y: 'p', id }, player.state, flags(player)), id);
      } else if (m.y === 'sa') {
        if ((!player.sf && !player.admin) || now - (player.lastSa || 0) < 3000) return;
        player.lastSa = now;
        const t = typeof m.t === 'string' ? m.t.replace(/[\u0000-\u001f<>]/g, '').slice(0, 80) : '';
        if (t) broadcast({ y: 'sa', t, by: id });
      } else if (m.y === 'tl') {
        if ((!player.police && !player.admin) || now - (player.lastTl || 0) < 500) return;
        player.lastTl = now; lightMode = (m.mode === 1 || m.mode === 2) ? m.mode : 0;
        broadcast({ y: 'tl', mode: lightMode, by: id });
      } else if (m.y === 'cs') {
        // customs-manager login: one try per second, ten tries per connection
        if (now - player.lastCs < 1000 || player.csTries >= 10) { send(socket, { y: 'cs', ok: false }); return; }
        player.lastCs = now; player.csTries++;
        if (!CUST_HASH) { send(socket, { y: 'cs', ok: false, why: 'unset' }); return; }
        player.customs = isCustCode(m.code);
        send(socket, { y: 'cs', ok: player.customs });
        if (player.state) broadcast(Object.assign({ y: 'p', id }, player.state, flags(player)), id);
      } else if (m.y === 'ms') {
        // money-code login: one try per second, ten tries per connection
        if (now - player.lastMs < 1000 || player.msTries >= 10) { send(socket, { y: 'ms', ok: false }); return; }
        player.lastMs = now; player.msTries++;
        if (m.code === '-') { send(socket, { y: 'ms', ok: false }); return; }
        if (!MONEY_HASH) { send(socket, { y: 'ms', ok: false, why: 'unset' }); return; }
        send(socket, { y: 'ms', ok: isMoneyCode(m.code) });
      } else if (m.y === 'bgs') {
        // budget card: leader only, exactly eight digits (or empty to switch it off)
        if (!player.admin || typeof m.card !== 'string' || !/^(\d{8})?$/.test(m.card)) return;
        budgetCard = m.card; broadcast({ y: 'bg', card: budgetCard });
      } else if (m.y === 'n') {
        // announcement to everyone: admin only
        if (!player.admin || typeof m.text !== 'string' || now - player.lastNote < 1500) return;
        player.lastNote = now;
        const text = m.text.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120);
        if (text) broadcast({ y: 'n', text });
      } else if (m.y === 'r') {
        // city hall: a report or a bug report from a player (one per 20 seconds)
        if (now - player.lastRep < 20000) { send(socket, { y: 'r', ok: false, why: 'wait' }); return; }
        const clean = (v, n) => String(v === undefined ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
        const text = clean(m.t, 500);
        if (text.length < 3) { send(socket, { y: 'r', ok: false, why: 'short' }); return; }
        player.lastRep = now;
        const rec = { at: new Date().toISOString(), k: m.k === 'bug' ? 'bug' : 'report', n: clean(m.n, 14), t: text, i: clean(m.i, 120) };
        reports.push(rec); if (reports.length > 200) reports.shift();
        console.log('REPORT ' + JSON.stringify(rec));
        try { fs.appendFile(path.join(__dirname, 'reports.jsonl'), JSON.stringify(rec) + '\n', () => {}); } catch (_) {}
        send(socket, { y: 'r', ok: true });
      } else if (m.y === 'rl') {
        if (player.admin) send(socket, { y: 'rl', items: reports.slice(-5) });
      } else if (m.y === 'c' && typeof m.m === 'string' && m.m.indexOf('#ct') === 0) {
        // customs messages: a queue ticket from anyone, but document transfers and queue calls only from a customs manager or the leader
        const kind = m.m.slice(0, 5);
        if (kind !== '#ctq|' && kind !== '#ctr|' && kind !== '#cts|' && kind !== '#ctc|') return;
        if (kind !== '#ctq|' && kind !== '#ctr|' && !player.customs && !player.admin) return;
        if (now - player.lastChat < 300) return;
        player.lastChat = now;
        const text = m.m.replace(/[\u0000-\u001f]/g, ' ').slice(0, 80);
        broadcast({ y: 'c', id, m: text });
      } else if (m.y === 'c' && typeof m.m === 'string' && m.m.indexOf('#py') === 0) {
        // pyramid gate: a request from anyone, an answer only from the leader
        const kind = m.m.slice(0, 5);
        if (kind !== '#pyq|' && kind !== '#pyr|') return;
        if (kind === '#pyr|' && !player.admin) return;
        if (now - player.lastChat < 300) return;
        player.lastChat = now;
        broadcast({ y: 'c', id, m: m.m.replace(/[\u0000-\u001f]/g, ' ').slice(0, 60) });
      } else if (m.y === 'c' && typeof m.m === 'string') {
        if (now - player.lastChat < 700) return;
        player.lastChat = now;
        const text = m.m.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 60);
        if (text) broadcast({ y: 'c', id, m: text });
      }
    });
    if (r.close) socket.end();
  });
  const bye = () => { if (players.delete(id)) broadcast({ y: 'l', id }); };
  socket.on('close', bye); socket.on('end', bye); socket.on('error', () => { bye(); socket.destroy(); });
});

// keep connections alive behind hosting proxies
setInterval(() => {
  for (const p of players.values()) { try { p.socket.write(Buffer.from([0x89, 0x00])); } catch (_) {} }
}, 25000);

server.listen(PORT, () => console.log('Kucheh-Bagh is running on port ' + PORT));
