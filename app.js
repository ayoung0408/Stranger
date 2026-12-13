(function () {
'use strict';
var $ = function (s) { return document.querySelector(s); };
var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
var me = null, es = null, endedReason = null, tab = 'reports', poll = null, wes = null;

function api(p, b) {
  var o = { credentials: 'same-origin' };
  if (b !== undefined) { o.method = 'POST'; o.headers = { 'Content-Type': 'application/json' }; o.body = JSON.stringify(b); }
  return fetch(p, o).then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { d._ok = r.ok; d._s = r.status; return d; }); })
    .catch(function () { return { _ok: false, _s: 0, error: '서버에 연결하지 못했어요' }; });
}
function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
var tt; function toast(m) { var t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(tt); tt = setTimeout(function () { t.classList.remove('on'); }, 2400); }
function modal(title, text, build) {
  var s = $('#sheet'); s.innerHTML = '';
  s.appendChild(el('h2', '', title)); if (text) s.appendChild(el('p', '', text));
  build(s, function () { $('#ov').classList.remove('on'); });
  $('#ov').classList.add('on');
}
$('#ov').addEventListener('click', function (e) { if (e.target.id === 'ov') { $('#ov').classList.remove('on'); if (wes) { wes.close(); wes = null; } } });
function btn(label, cls, fn) { var b = el('button', cls, label); b.onclick = fn; return b; }

function page(n) { $$('.page').forEach(function (p) { p.classList.remove('on'); }); $('#p-' + n).classList.add('on'); }
function view(n) { ['blocked', 'start'].forEach(function (v) { $('#v-' + v).classList.toggle('hide', v !== n); }); }
function setOnline(n) { $$('.online').forEach(function (e) { e.textContent = n; }); }

/* ---------- 화면 결정 ---------- */
function setRet(n) {
  var t = '안전을 위해 관리자가 대화를 확인할 수 있고' + (n > 0 ? ', 대화 내용은 최대 ' + n + '일간 보관돼요' : ', 대화 내용은 저장되지 않아요');
  $('#retLi').textContent = t; $('#retHint').textContent = t;
}
function render() {
  if (me && me.retention !== undefined) setRet(me.retention);
  if (location.hash === '#admin') { stopPoll(); return showAdmin(); }
  stopPoll(); $('#homeErr').textContent = '';
  if (!me || !me.username) { page('home'); return view('start'); }
  if (me.status !== 'approved') { page('home'); return view('blocked'); }
  if (me.mode === 'waiting') return page('wait');
  if (me.mode === 'room' && me.room) { enterChat(); return page('chat'); }
  if (endedReason) { showDone(); return page('done'); }
  page('home'); view('start');
}
function showDone() {
  var m = { self: '대화를 종료했어요.', peer: '상대가 대화를 종료했어요.', blocked: '사용자를 차단했어요. 다시 연결되지 않아요.', admin: '관리자가 대화를 종료했어요.' };
  $('#doneMsg').textContent = m[endedReason] || '대화가 끝났어요.';
}

/* ---------- 실시간 연결 ---------- */
function connect() {
  if (es) es.close();
  es = new EventSource('/api/events');
  es.addEventListener('state', function (e) { var d = JSON.parse(e.data); me = d; setOnline(d.online); render(); });
  es.addEventListener('online', function (e) { setOnline(JSON.parse(e.data).count); });
  es.addEventListener('matched', function (e) { var d = JSON.parse(e.data); endedReason = null; me.mode = 'room'; me.room = { me: d.me, peer: d.peer, log: [] }; render(); });
  es.addEventListener('message', function (e) { var d = JSON.parse(e.data); addMsg(d.from === 'me' ? 'me' : 'them', d.text); });
  es.addEventListener('ended', function (e) { endedReason = JSON.parse(e.data).reason; me.mode = 'idle'; me.room = null; render(); });
  es.addEventListener('admin', function (e) { $('#watchBar').classList.toggle('hide', !JSON.parse(e.data).watching); });
  es.addEventListener('kicked', function () { if (es) es.close(); me = { username: 'x', status: 'suspended' }; render(); });
}
function boot() {
  // 가입 없이: 처음 방문하면 서버가 익명 손님 계정을 만들어 줘요
  api('/api/me').then(function (d) { return d._ok ? d : api('/api/guest', {}); }).then(function (d) {
    if (d._ok) { me = d; connect(); } else { $('#homeErr').textContent = d.error || '서버에 연결하지 못했어요'; }
    render();
  });
}

/* ---------- 매칭 ---------- */
$('#start').onclick = function () {
  if (!me || !me.username) { $('#homeErr').textContent = '연결 중이에요. 잠시 후 다시 눌러 주세요'; boot(); return; }
  api('/api/queue/join', {}).then(function (d) { if (!d._ok) { $('#homeErr').textContent = d.error || '시작하지 못했어요'; return; } me.mode = d.mode; if (d.room) me.room = d.room; render(); });
};
$('#cancel').onclick = function () { api('/api/queue/leave', {}).then(function () { me.mode = 'idle'; render(); }); };
$('#doneHome').onclick = function () { endedReason = null; if (location.hash) location.hash = ''; render(); };

/* ---------- 채팅 ---------- */
function addMsg(w, t) { var d = el('div', 'm ' + w, t); var box = $('#msgs'); box.appendChild(d); box.scrollTop = box.scrollHeight; }
function enterChat() {
  if ($('#msgs').getAttribute('data-nick') === me.room.me + '|' + me.room.peer && $('#p-chat').classList.contains('on')) return;
  $('#peerNick').textContent = me.room.peer;
  $('#watchBar').classList.toggle('hide', !me.room.watching);
  var box = $('#msgs'); box.innerHTML = ''; box.setAttribute('data-nick', me.room.me + '|' + me.room.peer);
  box.appendChild(el('div', 'sys', '이번 대화에서 내 이름은 ' + me.room.me + '이에요'));
  (me.room.log || []).forEach(function (m) { addMsg(m.from === 'me' ? 'me' : 'them', m.text); });
}
function send() {
  var v = $('#msgIn').value.trim(); if (!v) return; $('#msgIn').value = '';
  api('/api/room/send', { text: v }).then(function (d) { if (!d._ok) toast(d.error || '보내지 못했어요'); });
}
$('#send').onclick = send;
$('#msgIn').addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.isComposing) send(); });
$('#bEnd').onclick = function () {
  modal('대화를 종료할까요?', '종료하면 두 사람 모두 대화가 끝나요. 자동으로 다른 사람과 연결되지 않아요.', function (s, close) {
    s.appendChild(btn('대화 종료', 'btn-danger', function () { close(); api('/api/room/end', {}); }));
    s.appendChild(btn('계속 대화하기', '', close));
  });
};
$('#bBlock').onclick = function () {
  modal('이 사용자를 차단할까요?', '차단하면 이후 이 사용자와 다시 연결되지 않아요. 현재 대화도 종료돼요.', function (s, close) {
    s.appendChild(btn('차단하기', 'btn-danger', function () { close(); api('/api/room/block', {}); }));
    s.appendChild(btn('취소', '', close));
  });
};
$('#bReport').onclick = function () {
  var R = ['욕설·괴롭힘', '성적인 내용', '개인정보·연락처 요구', '스팸·홍보', '기타'];
  modal('신고하기', '신고 사유를 선택해 주세요. 최근 대화 내용이 관리자에게 전달돼요.', function (s, close) {
    R.forEach(function (r, i) { var l = el('label', 'opt'); var inp = el('input'); inp.type = 'radio'; inp.name = 'r'; inp.value = r; if (!i) inp.checked = true; l.appendChild(inp); l.appendChild(document.createTextNode(r)); s.appendChild(l); });
    s.appendChild(btn('신고 접수', 'btn-danger', function () {
      var v = s.querySelector('input:checked').value; close();
      api('/api/room/report', { reason: v }).then(function (d) { toast(d._ok ? '신고가 접수되었어요' : (d.error || '신고하지 못했어요')); });
    }));
    s.appendChild(btn('취소', '', close));
  });
};

/* ---------- 관리자 ---------- */
function stopPoll() { if (poll) { clearInterval(poll); poll = null; } }
function showAdmin() {
  page('admin');
  api('/api/admin/overview').then(function (d) {
    if (d._s === 401) { $('#alogin').classList.remove('hide'); $('#adash').classList.add('hide'); return; }
    $('#alogin').classList.add('hide'); $('#adash').classList.remove('hide'); drawAdmin(d);
    if (!poll) poll = setInterval(function () { api('/api/admin/overview').then(function (x) { if (x._ok) drawAdmin(x); }); }, 4000);
  });
}
$('#aBtn').onclick = function () {
  api('/api/admin/login', { id: $('#aid').value.trim(), password: $('#apw').value }).then(function (d) {
    if (!d._ok) { $('#aErr').textContent = d.error || '실패했어요'; return; }
    $('#apw').value = ''; $('#aErr').textContent = ''; showAdmin();
  });
};
$('#apw').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('#aBtn').click(); });
$('#aHome').onclick = function () { location.hash = ''; };
$('#aOut').onclick = function () { api('/api/admin/logout', {}).then(function () { stopPoll(); showAdmin(); }); };
$('#tabs').addEventListener('click', function (e) {
  var b = e.target.closest('[data-t]'); if (!b) return; tab = b.getAttribute('data-t');
  $$('#tabs button').forEach(function (x) { x.classList.toggle('on', x === b); }); showAdmin();
});
var statusKo = { approved: '승인', pending: '대기', suspended: '정지' };
function fmt(ts) { var d = new Date(ts); return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
function act(path, body) { api(path, body).then(function (d) { if (!d._ok) toast(d.error || '실패했어요'); showAdmin(); }); }
/* 관전·지난 대화 화면 (카톡 스타일: 첫 번째 참가자는 오른쪽, 두 번째는 왼쪽) */
var vr = null;
function closeViewer() { if (wes) { wes.close(); wes = null; } $('#viewer').classList.remove('on'); }
function openViewer(live, id) {
  vr = { last: null, day: '', right: null };
  $('#vMsgs').innerHTML = ''; $('#vTitle').textContent = '불러오는 중…'; $('#vState').textContent = live ? '실시간 관전 중' : '종료된 대화';
  $('#vEnd').classList.toggle('hide', !live);
  $('#vFoot').textContent = live ? '읽기 전용 · 관전 중이라는 알림이 이용자 화면에 표시돼요' : '읽기 전용 · 열람 기록이 남아요';
  $('#vEnd').onclick = function () { act('/api/admin/room', { id: id }); };
  $('#viewer').classList.add('on');
}
function vHead(users) { vr.right = users[0].nick; $('#vTitle').textContent = users[0].nick + ' · ' + users[1].nick; }
function vAdd(nick, t, ts) {
  var box = $('#vMsgs'), side = nick === vr.right ? 'me' : 'them', d = new Date(ts);
  var day = (d.getMonth() + 1) + '월 ' + d.getDate() + '일';
  if (day !== vr.day) { vr.day = day; vr.last = null; box.appendChild(el('div', 'sys', day)); }
  var first = vr.last !== nick; vr.last = nick;
  var row = el('div', 'vrow ' + side + (first ? ' first' : '')), line = el('div', 'vline'), col = el('div', 'vcol');
  var b = el('div', 'm ' + (side === 'me' ? 'me' : 'them'), t), tm = el('span', 'vtime', ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2));
  if (side === 'me') { line.appendChild(tm); line.appendChild(b); } else { line.appendChild(b); line.appendChild(tm); }
  if (first) col.appendChild(el('div', 'vname', nick));
  col.appendChild(line);
  if (side === 'them') row.appendChild(el('div', 'vav' + (first ? '' : ' ghost'), first ? nick.charAt(0) : ''));
  row.appendChild(col); box.appendChild(row); box.scrollTop = box.scrollHeight;
}
function viewArchive(id) {
  openViewer(false, id);
  api('/api/admin/archive?id=' + encodeURIComponent(id)).then(function (d) {
    if (!d._ok) { $('#vMsgs').appendChild(el('div', 'sys', d.error || '불러오지 못했어요')); return; }
    vHead(d.users); d.log.forEach(function (m) { vAdd(m.nick, m.t, m.ts); });
    $('#vMsgs').appendChild(el('div', 'sys', '대화가 종료된 방이에요'));
  });
}
function watchRoom(id) {
  if (wes) wes.close();
  openViewer(true, id);
  wes = new EventSource('/api/admin/watch?id=' + encodeURIComponent(id));
  wes.addEventListener('history', function (e) { var d = JSON.parse(e.data); vHead(d.users); d.log.forEach(function (m) { vAdd(m.nick, m.t, m.ts); }); });
  wes.addEventListener('message', function (e) { var m = JSON.parse(e.data); vAdd(m.nick, m.t, m.ts); });
  wes.addEventListener('ended', function () {
    $('#vMsgs').appendChild(el('div', 'sys', '대화가 종료되었어요')); $('#vMsgs').scrollTop = $('#vMsgs').scrollHeight;
    $('#vState').textContent = '종료된 대화'; $('#vEnd').classList.add('hide');
    if (wes) { wes.close(); wes = null; }
  });
}
$('#vBack').onclick = closeViewer;
function drawAdmin(d) {
  $('#stRooms').textContent = d.rooms.length; $('#stQueue').textContent = d.queue; $('#stOnline').textContent = d.online;
  var box = $('#alist'); box.innerHTML = '';
  var L = tab === 'reports' ? d.reports : tab === 'rooms' ? d.rooms : tab === 'archive' ? d.archive : d.users;
  if (!L.length) { box.appendChild(el('div', 'empty', '표시할 항목이 없어요.')); return; }
  L.forEach(function (it) {
    var r = el('div', 'row'), info = el('div'), p = el('p'), sm = el('small'), rb = el('div', 'rb');
    if (tab === 'reports') {
      p.textContent = it.reason; sm.textContent = '신고자 ' + it.reporter + ' → 대상 ' + it.target + ' · ' + fmt(it.time) + '\n' + it.log.slice(-5).map(function (l) { return l.u + ': ' + l.t; }).join('\n');
      sm.style.whiteSpace = 'pre-wrap';
      rb.appendChild(btn('대상 정지', 'btn-danger', function () { act('/api/admin/user', { username: it.target, action: 'suspend' }); act('/api/admin/report', { id: it.id }); }));
      rb.appendChild(btn('처리 완료', '', function () { act('/api/admin/report', { id: it.id }); }));
    } else if (tab === 'archive') {
      var why = { self: '이용자가 종료', blocked: '차단으로 종료', disconnect: '연결 끊김', admin: '관리자가 종료' };
      p.textContent = '방 ' + it.id.slice(0, 6) + ' · ' + fmt(it.ended); sm.textContent = it.users.join(' · ') + ' · 메시지 ' + it.count + '개 · ' + (why[it.reason] || '종료');
      rb.appendChild(btn('보기', '', function () { viewArchive(it.id); }));
    } else if (tab === 'rooms') {
      p.textContent = '방 ' + it.id.slice(0, 6); sm.textContent = it.users.join(' · ') + ' · 시작 ' + fmt(it.started) + ' · 메시지 ' + it.count + '개';
      rb.appendChild(btn('관전', '', function () { watchRoom(it.id); }));
      rb.appendChild(btn('종료', 'btn-danger', function () { act('/api/admin/room', { id: it.id }); }));
    } else {
      p.textContent = '손님 ' + it.username.slice(2); p.appendChild(el('span', 'tag', statusKo[it.status] || it.status)); sm.textContent = '첫 접속 ' + fmt(it.created);
      if (it.status === 'suspended') rb.appendChild(btn('해제', '', function () { act('/api/admin/user', { username: it.username, action: 'unsuspend' }); }));
      else if (it.status === 'approved') rb.appendChild(btn('정지', 'btn-danger', function () { act('/api/admin/user', { username: it.username, action: 'suspend' }); }));
    }
    info.appendChild(p); info.appendChild(sm); r.appendChild(info); r.appendChild(rb); box.appendChild(r);
  });
}

window.addEventListener('hashchange', render);
boot();
})();
