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

const server = http.createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200); res.end('ok'); return; }
  if (req.url === '/version') {
    // diagnostics: which game file is being served, and which game files are on the server
    let list = []; try { list = fs.readdirSync(__dirname).filter((f) => /^game.*\.html$/i.test(f)); } catch (_) {}
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('serving: ' + path.basename(pickIndex()) + '\nfiles: ' + list.join(', ') + '\n'); return;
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
