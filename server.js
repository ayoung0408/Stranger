'use strict';
// STRANGER 서버 — 외부 패키지 없이 Node.js 18+ 만으로 동작합니다.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
// 끝난 대화를 관리자가 볼 수 있게 보관하는 기간(일). 0이면 보관하지 않아요. 이용자 화면에도 이 기간이 안내돼요.
const LOG_DAYS = process.env.LOG_DAYS !== undefined ? Math.max(0, Number(process.env.LOG_DAYS) || 0) : 7;
const ADMIN_ID = process.env.ADMIN_ID || 'admin';
let ADMIN_PW = process.env.ADMIN_PASSWORD;
if (!ADMIN_PW) {
  ADMIN_PW = crypto.randomBytes(9).toString('base64url');
  console.log('[STRANGER] ADMIN_PASSWORD 환경변수가 없어 임시 관리자 비밀번호를 만들었어요:', ADMIN_PW);
}

/* ---------- 저장소 (users / blocks / reports 만 파일에 저장) ---------- */
const DATA_DIR = process.env.DATA_DIR || __dirname;
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) {}
const DATA = path.join(DATA_DIR, 'data.json');
let db = { users: {}, blocks: [], reports: [], banIps: {}, audit: [], archive: [] };
try { db = Object.assign(db, JSON.parse(fs.readFileSync(DATA, 'utf8'))); } catch (e) {}
if (!db.salt) db.salt = crypto.randomBytes(8).toString('hex');
let saveTimer;
function save() { clearTimeout(saveTimer); saveTimer = setTimeout(() => fs.writeFile(DATA, JSON.stringify(db), { mode: 0o600 }, () => {}), 200); }
function purgeArchive() { const old = Date.now() - LOG_DAYS * 864e5, n = db.archive.length; db.archive = db.archive.filter(a => a.ended > old); if (db.archive.length !== n) save(); }
purgeArchive(); setInterval(purgeArchive, 3600000).unref();
const ipOf = u => (db.users[u] || {}).ip;
// 차단: 상대의 손님 ID, 그리고 상대와 같은 접속 환경(IP 해시)과도 다시 연결되지 않음
const isBlocked = (a, b) => db.blocks.some(x => (x[0] === a && (x[1] === b || (x[2] && x[2] === ipOf(b)))) || (x[0] === b && (x[1] === a || (x[2] && x[2] === ipOf(a)))));

/* ---------- 실시간 상태 (메모리) ---------- */
const queue = [];                 // 대기 중인 username
const rooms = new Map();          // roomId -> room
const userRoom = new Map();       // username -> roomId  (방 접근 권한은 오직 이 매핑으로만 결정)
const streams = new Map();        // username -> Set<res>
const offTimers = new Map();
const sessions = new Map();       // 회원 세션
const adminSessions = new Map();  // 관리자 세션
const hits = new Map();           // 요청 제한
const sendTimes = new Map();      // 메시지 도배 제한

const ADJ = ['조용한', '빠른', '느긋한', '엉뚱한', '푸른', '따뜻한', '수줍은', '반짝이는', '든든한', '졸린', '용감한', '말랑한'];
const NOUN = ['고래', '여우', '구름', '수달', '별', '오리', '호랑이', '달', '바람', '고양이', '토끼', '파도'];
const pick = a => a[crypto.randomInt(a.length)];
const nick = () => pick(ADJ) + ' ' + pick(NOUN) + ' ' + crypto.randomInt(10, 100);

/* ---------- 유틸 ---------- */
function json(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); }
function cookies(req) { const o = {}; (req.headers.cookie || '').split(';').forEach(c => { const i = c.indexOf('='); if (i > 0) o[c.slice(0, i).trim()] = c.slice(i + 1).trim(); }); return o; }
function setCookie(req, res, name, val, age) {
  const secure = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie', name + '=' + val + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + age + (secure ? '; Secure' : ''));
}
function ip(req) { return (TRUST_PROXY && (req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress; }
function limited(req, key, max, ms) {
  const k = key + ':' + ip(req), now = Date.now(), h = hits.get(k);
  if (!h || now > h.t) { hits.set(k, { n: 1, t: now + ms }); return false; }
  return ++h.n > max;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (now > v.t) hits.delete(k); for (const [k, v] of sessions) if (now > v.exp) sessions.delete(k); for (const [k, v] of adminSessions) if (now > v) adminSessions.delete(k); }, 60000).unref();
function readBody(req) {
  return new Promise((ok, no) => {
    let s = '';
    req.on('data', c => { s += c; if (s.length > 4096) { no(new Error('too big')); req.destroy(); } });
    req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch (e) { no(e); } });
    req.on('error', no);
  });
}
const sha = v => crypto.createHash('sha256').update(String(v)).digest('hex');
const ipHash = req => sha(ip(req) + '|' + db.salt).slice(0, 16);
const safeEq = (a, b) => { const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest(); return crypto.timingSafeEqual(x, y); };
function getUser(req) { const s = sessions.get(sha(cookies(req).sid || '')); if (s && s.exp > Date.now() && db.users[s.user]) return s.user; return null; }
function getAdmin(req) { const t = cookies(req).adm; return !!(t && adminSessions.get(t) > Date.now()); }

for (const [u, v] of Object.entries(db.users)) if (v.tok) sessions.set(v.tok, { user: u, exp: (v.seen || Date.now()) + 30 * 864e5 });
setInterval(() => { const old = Date.now() - 30 * 864e5; let ch = false; for (const [u, v] of Object.entries(db.users)) if ((v.seen || 0) < old && !streams.has(u)) { delete db.users[u]; ch = true; } for (const k of Object.keys(db.banIps)) if (db.banIps[k] < Date.now()) { delete db.banIps[k]; ch = true; } if (ch) save(); }, 3600000).unref();

/* ---------- 실시간 푸시 (SSE) ---------- */
function push(user, event, data) { const set = streams.get(user); if (set) for (const r of set) r.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'); }
const online = () => [...streams.keys()].filter(u => db.users[u] && db.users[u].status === 'approved').length;
function broadcastOnline() { const n = online(); for (const u of streams.keys()) push(u, 'online', { count: n }); }
setInterval(() => { for (const set of streams.values()) for (const r of set) r.write(':hb\n\n'); for (const rm of rooms.values()) if (rm.watchers) for (const w of rm.watchers) w.write(':hb\n\n'); }, 25000).unref();

function roomView(user) {
  const room = rooms.get(userRoom.get(user)); if (!room) return null;
  return { watching: !!(room.watchers && room.watchers.size), me: room.nick[user], peer: room.nick[room.users.find(u => u !== user)], log: room.log.map(m => ({ from: m.u === user ? 'me' : 'peer', text: m.t, ts: m.ts })) };
}
function stateOf(user) {
  const u = db.users[user];
  const mode = userRoom.has(user) ? 'room' : queue.includes(user) ? 'waiting' : 'idle';
  return { username: user, status: u.status, mode, room: mode === 'room' ? roomView(user) : null, online: online(), retention: LOG_DAYS };
}

/* ---------- 매칭 / 방 ---------- */
function removeFromQueue(u) { const i = queue.indexOf(u); if (i >= 0) queue.splice(i, 1); }
function createRoom(a, b) {
  const id = crypto.randomBytes(12).toString('hex');
  let na = nick(), nb = nick(); while (nb === na) nb = nick();
  const room = { id, users: [a, b], nick: { [a]: na, [b]: nb }, started: Date.now(), log: [], all: [], count: 0 };
  rooms.set(id, room); userRoom.set(a, id); userRoom.set(b, id);
  push(a, 'matched', { me: na, peer: nb }); push(b, 'matched', { me: nb, peer: na });
}
function tryMatch(u) {
  const i = queue.findIndex(v => v !== u && !isBlocked(u, v));
  if (i < 0) return;
  const v = queue.splice(i, 1)[0]; removeFromQueue(u); createRoom(u, v);
}
// 한쪽이 끝내면 두 사람 모두 종료. 어느 쪽도 자동으로 다시 대기열에 들어가지 않아요.
function endRoom(room, reason, by) {
  if (!rooms.delete(room.id)) return;
  if (room.watchers) for (const w of room.watchers) { w.write('event: ended\ndata: {}\n\n'); w.end(); }
  if (LOG_DAYS > 0 && room.all.length) { db.archive.push({ id: room.id.slice(0, 8), users: room.users, nick: room.nick, started: room.started, ended: Date.now(), reason, by, log: room.all }); if (db.archive.length > 1000) db.archive.shift(); save(); }
  for (const u of room.users) { userRoom.delete(u); push(u, 'ended', { reason: by === u ? reason : (reason === 'blocked' ? 'peer' : reason === 'self' ? 'peer' : reason) }); }
}
function dropUser(u) { removeFromQueue(u); const r = rooms.get(userRoom.get(u)); if (r) endRoom(r, 'self', u); }
function kick(u) { dropUser(u); const set = streams.get(u); if (set) { push(u, 'kicked', {}); for (const r of set) r.end(); } }

/* ---------- 정적 파일 ---------- */
// public 폴더가 있으면 거기서, 없으면(파일을 폴더 없이 올린 경우) 서버 파일과 같은 위치에서 찾아요
const staticPath = n => { const a = path.join(__dirname, 'public', n); return fs.existsSync(a) ? a : path.join(__dirname, n); };
const STATIC = { '/': ['index.html', 'text/html; charset=utf-8'], '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'], '/icon-192.png': ['icon-192.png', 'image/png'], '/icon-512.png': ['icon-512.png', 'image/png'], '/apple-touch-icon.png': ['apple-touch-icon.png', 'image/png'], '/app.css': ['app.css', 'text/css; charset=utf-8'], '/app.js': ['app.js', 'application/javascript; charset=utf-8'] };

const server = http.createServer(async (req, res) => {
  try {
    const p = new URL(req.url, 'http://x').pathname;
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    if (p === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok v2'); }
    if (req.method === 'GET' && STATIC[p]) {
      return fs.readFile(staticPath(STATIC[p][0]), (e, d) => { if (e) { console.error('[STRANGER] 파일 읽기 실패:', staticPath(STATIC[p][0]), e.code); return json(res, 500, { error: '파일을 읽지 못했어요' }); } res.writeHead(200, { 'Content-Type': STATIC[p][1] }); res.end(d); });
    }
    if (!p.startsWith('/api/')) return json(res, 404, { error: '없는 페이지예요' });

    let body = {};
    if (req.method === 'POST') {
      const o = req.headers.origin;
      if (o && new URL(o).host !== req.headers.host) return json(res, 403, { error: '허용되지 않은 요청이에요' });
      if (!(req.headers['content-type'] || '').startsWith('application/json')) return json(res, 415, { error: '잘못된 요청이에요' });
      body = await readBody(req);
    }
    const user = getUser(req), isAdmin = getAdmin(req);
    const member = () => (user && db.users[user].status === 'approved') ? user : null;
    const key = req.method + ' ' + p;

    /* --- 손님 (가입 없음: 브라우저마다 익명 손님 계정이 자동으로 만들어져요) --- */
    if (key === 'POST /api/guest') {
      if (user) return json(res, 200, stateOf(user));
      const h = ipHash(req);
      if ((db.banIps[h] || 0) > Date.now()) return json(res, 403, { error: '이용할 수 없어요' });
      if (limited(req, 'guest', 20, 3600000)) return json(res, 429, { error: '잠시 후 다시 시도해 주세요' });
      const u = 'g_' + crypto.randomBytes(5).toString('hex'), t = crypto.randomBytes(32).toString('base64url');
      db.users[u] = { status: 'approved', ip: h, tok: sha(t), created: Date.now(), seen: Date.now() }; save();
      sessions.set(sha(t), { user: u, exp: Date.now() + 30 * 864e5 });
      setCookie(req, res, 'sid', t, 30 * 86400); return json(res, 200, stateOf(u));
    }
    if (key === 'GET /api/me') return user ? json(res, 200, stateOf(user)) : json(res, 401, { error: '로그인이 필요해요' });

    if (key === 'GET /api/events') {
      if (!user) return json(res, 401, { error: '로그인이 필요해요' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' });
      db.users[user].seen = Date.now(); save();
      clearTimeout(offTimers.get(user));
      if (!streams.has(user)) streams.set(user, new Set());
      streams.get(user).add(res);
      push(user, 'state', stateOf(user)); broadcastOnline();
      req.on('close', () => {
        const set = streams.get(user); if (!set) return; set.delete(res);
        if (set.size) return;
        streams.delete(user); broadcastOnline();
        offTimers.set(user, setTimeout(() => { if (!streams.has(user)) dropUser(user); }, 20000)); // 20초 동안 돌아오지 않으면 정리
      });
      return;
    }

    /* --- 매칭 / 채팅 (방은 서버가 사용자에 묶어둔 것만 접근 가능, 클라이언트는 방 ID를 보내지 않음) --- */
    if (key === 'POST /api/queue/join') {
      const m = member(); if (!m) return json(res, 403, { error: '이용할 수 없는 계정이에요' });
      if (!userRoom.has(m) && !queue.includes(m)) { queue.push(m); tryMatch(m); }
      return json(res, 200, stateOf(m));
    }
    if (key === 'POST /api/queue/leave') { if (user) removeFromQueue(user); return json(res, 200, user ? stateOf(user) : {}); }

    if (p.startsWith('/api/room/')) {
      const m = member(); if (!m) return json(res, 403, { error: '승인된 회원만 이용할 수 있어요' });
      const room = rooms.get(userRoom.get(m)); if (!room) return json(res, 409, { error: '진행 중인 대화가 없어요' });
      const peer = room.users.find(u => u !== m);
      if (key === 'POST /api/room/send') {
        const text = String(body.text || '').trim().slice(0, 500); if (!text) return json(res, 400, { error: '내용을 입력해 주세요' });
        const now = Date.now(), t = (sendTimes.get(m) || []).filter(x => now - x < 5000);
        if (t.length >= 8) return json(res, 429, { error: '너무 빨리 보내고 있어요' });
        t.push(now); sendTimes.set(m, t);
        const msg = { u: m, t: text, ts: now }; room.log.push(msg); if (room.log.length > 50) room.log.shift(); room.all.push(msg); if (room.all.length > 500) room.all.shift(); room.count++;
        push(m, 'message', { from: 'me', text, ts: now }); push(peer, 'message', { from: 'peer', text, ts: now });
        if (room.watchers) for (const w of room.watchers) w.write('event: message\ndata: ' + JSON.stringify({ nick: room.nick[m], t: text, ts: now }) + '\n\n');
        return json(res, 200, { ok: true });
      }
      if (key === 'POST /api/room/end') { endRoom(room, 'self', m); return json(res, 200, { ok: true }); }
      if (key === 'POST /api/room/report') {
        const reason = ['욕설·괴롭힘', '성적인 내용', '개인정보·연락처 요구', '스팸·홍보', '기타'].includes(body.reason) ? body.reason : '기타';
        db.reports.push({ id: crypto.randomBytes(6).toString('hex'), reporter: m, target: peer, reason, time: Date.now(), open: true, log: room.log.slice(-20) }); save();
        return json(res, 200, { ok: true });
      }
      if (key === 'POST /api/room/block') { db.blocks.push([m, peer, ipOf(peer)]); save(); endRoom(room, 'blocked', m); return json(res, 200, { ok: true }); }
    }

    /* --- 관리자 --- */
    if (key === 'POST /api/admin/login') {
      if (limited(req, 'admin', 5, 600000)) return json(res, 429, { error: '잠시 후 다시 시도해 주세요' });
      if (!(safeEq(body.id, ADMIN_ID) & safeEq(body.password, ADMIN_PW))) return json(res, 401, { error: '관리자 정보가 올바르지 않아요' });
      const t = crypto.randomBytes(32).toString('base64url'); adminSessions.set(t, Date.now() + 2 * 3600e3);
      setCookie(req, res, 'adm', t, 7200); return json(res, 200, { ok: true });
    }
    if (p.startsWith('/api/admin/')) {
      if (!isAdmin) return json(res, 401, { error: '관리자 로그인이 필요해요' });
      if (key === 'POST /api/admin/logout') { adminSessions.delete(cookies(req).adm); setCookie(req, res, 'adm', '', 0); return json(res, 200, { ok: true }); }
      // 관리자 관전(읽기 전용): 관전 중에는 두 이용자 화면에 "관리자가 확인 중" 알림이 뜨고, 열람 기록이 남아요.
      if (key === 'GET /api/admin/watch') {
        const room = rooms.get(new URL(req.url, 'http://x').searchParams.get('id'));
        if (!room) return json(res, 404, { error: '이미 끝난 방이에요' });
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' });
        if (!room.watchers) room.watchers = new Set();
        room.watchers.add(res);
        db.audit.push({ t: Date.now(), room: room.id.slice(0, 6), users: room.users }); if (db.audit.length > 500) db.audit.shift(); save();
        res.write('event: history\ndata: ' + JSON.stringify({ users: room.users.map(u => ({ id: u, nick: room.nick[u] })), log: room.log.map(m => ({ nick: room.nick[m.u], t: m.t, ts: m.ts })) }) + '\n\n');
        if (room.watchers.size === 1) for (const u of room.users) push(u, 'admin', { watching: true });
        req.on('close', () => { room.watchers.delete(res); if (!room.watchers.size && rooms.has(room.id)) for (const u of room.users) push(u, 'admin', { watching: false }); });
        return;
      }
      if (key === 'GET /api/admin/archive') {
        const a = db.archive.find(x => x.id === new URL(req.url, 'http://x').searchParams.get('id'));
        if (!a) return json(res, 404, { error: '보관 기간이 지났거나 없는 방이에요' });
        db.audit.push({ t: Date.now(), room: a.id, users: a.users, kind: 'archive' }); save();
        return json(res, 200, { users: a.users.map(u => ({ id: u, nick: a.nick[u] })), ended: a.ended, log: a.log.map(m => ({ nick: a.nick[m.u], t: m.t, ts: m.ts })) });
      }
      if (key === 'GET /api/admin/overview') {
        const users = Object.entries(db.users).map(([username, v]) => ({ username, status: v.status, created: v.created }));
        return json(res, 200, {
          online: online(), queue: queue.length, users,
          reports: db.reports.filter(r => r.open).map(r => ({ id: r.id, reporter: r.reporter, target: r.target, reason: r.reason, time: r.time, log: r.log.map(l => ({ u: l.u, t: l.t })) })),
          archive: db.archive.slice(-100).reverse().map(a => ({ id: a.id, users: a.users, ended: a.ended, reason: a.reason, count: a.log.length })), // 내용 없이 목록만
          rooms: [...rooms.values()].map(r => ({ id: r.id, users: r.users, started: r.started, count: r.count })) // 대화 내용은 포함하지 않음
        });
      }
      if (key === 'POST /api/admin/user') {
        const rec = db.users[body.username]; if (!rec) return json(res, 404, { error: '없는 회원이에요' });
        const a = body.action;
        if (a === 'unsuspend') { rec.status = 'approved'; delete db.banIps[rec.ip]; }
        else if (a === 'suspend') { rec.status = 'suspended'; db.banIps[rec.ip] = Date.now() + 864e5; kick(body.username); } // 24시간 동안 같은 접속 환경의 새 손님 생성도 막음
        else return json(res, 400, { error: '알 수 없는 동작이에요' });
        save(); return json(res, 200, { ok: true });
      }
      if (key === 'POST /api/admin/room') { const r = rooms.get(body.id); if (r) endRoom(r, 'admin', null); return json(res, 200, { ok: true }); }
      if (key === 'POST /api/admin/report') { const r = db.reports.find(x => x.id === body.id); if (r) { r.open = false; save(); } return json(res, 200, { ok: true }); }
    }
    return json(res, 404, { error: '없는 요청이에요' });
  } catch (e) {
    if (!res.headersSent) json(res, 400, { error: '요청을 처리하지 못했어요' });
  }
});

if (require.main === module) server.listen(PORT, () => console.log('[STRANGER] http://localhost:' + PORT));
module.exports = { server, ADMIN_PW, ADMIN_ID };
