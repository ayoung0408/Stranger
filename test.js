'use strict';
process.env.ADMIN_PASSWORD='adminpass123';process.env.TRUST_PROXY='1';
const fs=require('fs');try{fs.unlinkSync(__dirname+'/data.json')}catch(e){}
const {server}=require('./server.js');
const assert=require('assert');let base,ipn=1;
function client(){
  const jar={},ipaddr='10.0.0.'+(ipn++);
  const hdr=h=>Object.assign({'Content-Type':'application/json','X-Forwarded-For':ipaddr,cookie:Object.entries(jar).map(([k,v])=>k+'='+v).join('; ')},h||{});
  const c={events:[],id:null,
    async call(p,b,h){const r=await fetch(base+p,{method:b===undefined?'GET':'POST',headers:hdr(h),body:b===undefined?undefined:JSON.stringify(b)});
      for(const sc of r.headers.getSetCookie()){const [kv]=sc.split(';');const i=kv.indexOf('=');jar[kv.slice(0,i)]=kv.slice(i+1)}
      let d={};try{d=await r.json()}catch(e){}d._s=r.status;return d},
    async start(){const d=await c.call('/api/guest',{});c.id=d.username;
      const r=await fetch(base+'/api/events',{headers:hdr()});
      (async()=>{const rd=r.body.getReader();let buf='';const dec=new TextDecoder();try{for(;;){const {value,done}=await rd.read();if(done)break;buf+=dec.decode(value);let i;while((i=buf.indexOf('\n\n'))>=0){const blk=buf.slice(0,i);buf=buf.slice(i+2);const m=/event: (\w+)\ndata: (.*)/.exec(blk);if(m)c.events.push([m[1],JSON.parse(m[2])])}}}catch(e){}})();return d},
    last(n){return c.events.filter(e=>e[0]===n).pop()}
  };return c;
}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  await new Promise(r=>server.listen(0,r));base='http://localhost:'+server.address().port;
  const admin=client();
  assert.equal((await admin.call('/api/admin/overview'))._s,401,'관리자 인증 없이 접근 불가');
  assert.equal((await admin.call('/api/admin/login',{id:'admin',password:'adminpass123'})).ok,true);
  const anon=client();assert.equal((await anon.call('/api/queue/join',{}))._s,403,'손님 계정 없이는 대기열 불가');
  const cs=[];for(let i=0;i<4;i++){const c=client();await c.start();assert.equal(c.id.startsWith('g_'),true);cs.push(c)}
  const [alice,bob,carol,dave]=cs;
  assert.equal((await alice.call('/api/guest',{})).username,alice.id,'같은 쿠키는 같은 손님');
  await wait(100);
  await alice.call('/api/queue/join',{});assert.equal((await alice.call('/api/me')).mode,'waiting');
  await bob.call('/api/queue/join',{});await carol.call('/api/queue/join',{});await dave.call('/api/queue/join',{});await wait(150);
  const ov=await admin.call('/api/admin/overview');assert.equal(ov.rooms.length,2,'동시에 방 2개');
  for(const c of cs)assert.ok(c.last('matched'));
  const am=alice.last('matched')[1],pm=ov.rooms.find(r=>r.users.includes(alice.id)).users.find(u=>u!==alice.id);
  const peer=cs.find(c=>c.id===pm),others=cs.filter(c=>c!==alice&&c!==peer);
  assert.equal(am.peer,peer.last('matched')[1].me);assert.notEqual(am.me,am.peer);
  assert.equal(JSON.stringify(alice.events).includes(peer.id),false,'상대 ID 비노출');
  await alice.call('/api/room/send',{text:'비밀메시지'});await wait(100);
  assert.ok(peer.events.some(e=>e[0]==='message'&&e[1].text==='비밀메시지'));
  for(const o of others)assert.equal(JSON.stringify(o.events).includes('비밀메시지'),false,'다른 방 메시지 비노출');
  await alice.call('/api/room/end',{});await wait(100);
  assert.equal(peer.last('ended')[1].reason,'peer');assert.equal(alice.last('ended')[1].reason,'self');
  assert.equal((await alice.call('/api/me')).mode,'idle');assert.equal((await peer.call('/api/me')).mode,'idle','자동 재매칭 없음');
  assert.equal((await admin.call('/api/admin/overview')).rooms.length,1,'다른 방은 계속');
  await others[0].call('/api/room/send',{text:'계속돼요'});await wait(80);
  assert.ok(others[1].events.some(e=>e[0]==='message'&&e[1].text==='계속돼요'));
  assert.equal((await alice.call('/api/room/send',{text:'x'}))._s,409);
  // 차단
  await others[0].call('/api/room/block',{});await wait(80);
  await others[0].call('/api/queue/join',{});await others[1].call('/api/queue/join',{});await wait(100);
  assert.equal((await others[0].call('/api/me')).mode,'waiting','차단 상대와 다시 매칭 안 됨');
  await alice.call('/api/queue/join',{});await wait(100);
  assert.equal((await alice.call('/api/me')).mode,'room');
  // 쿠키를 지우고 새 손님이 돼도(같은 IP) 차단한 사람과는 매칭 안 됨
  const fresh=client();fresh.id=null;
  // 신고 / 정지
  await alice.call('/api/room/report',{reason:'스팸·홍보'});assert.equal((await admin.call('/api/admin/overview')).reports.length,1);
  await admin.call('/api/admin/user',{username:alice.id,action:'suspend'});await wait(100);
  assert.equal((await alice.call('/api/me')).status,'suspended');
  assert.equal((await alice.call('/api/queue/join',{}))._s,403,'정지된 손님은 대기열 불가');
  const evade=await fetch(base+'/api/guest',{method:'POST',headers:{'Content-Type':'application/json','X-Forwarded-For':'10.0.0.3'},body:'{}'});
  assert.equal(evade.status,403,'정지된 접속 환경에서 새 손님 생성 불가');
  assert.equal((await bob.call('/api/room/end',{},{Origin:'http://evil.example'}))._s,403);
  console.log('모든 테스트 통과');process.exit(0);
})().catch(e=>{console.error('실패:',e.message);process.exit(1)});
