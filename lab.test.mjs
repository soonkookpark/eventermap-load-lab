import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {WebSocket,WebSocketServer} from 'ws';
import {createServer} from './server.mjs';
import {LocalLab,checksum} from './lab.mjs';
import {validateMessages} from './public/validator.js';
test('synthetic visits deduplicate sessions and both rate budgets remain effective',()=>{
 let now=0;const lab=new LocalLab(()=>now),a=lab.issue().session,b=lab.issue().session;
 lab.visit(a);lab.visit(a);lab.visit(b);assert.equal(lab.stats().acceptedVisits,3);assert.equal(lab.stats().uniqueSyntheticSessions,2);
 for(let i=0;i<18;i++)lab.visit(a);assert.throws(()=>lab.visit(a),error=>error.status===429);assert.equal(lab.stats().uniqueSyntheticSessions,2);
 now=1000;for(let i=0;i<20;i++)lab.visit(a);for(let i=0;i<20;i++)lab.visit(b);const c=lab.issue().session;assert.throws(()=>lab.visit(c),error=>error.status===429);assert.equal(lab.stats().uniqueSyntheticSessions,2);
 now=2000;lab.visit(c);assert.equal(lab.stats().uniqueSyntheticSessions,3);assert.throws(()=>lab.visit('invalid'));now=1800001;assert.throws(()=>lab.visit(a),error=>error.status===401);
});
test('session issuance remains bounded across new synthetic identities',()=>{const lab=new LocalLab(()=>0);for(let i=0;i<20;i++)lab.issue();assert.throws(()=>lab.issue(),error=>error.status===429);assert.equal(lab.stats().issuedSessions,20);});
async function fixture(t){
 const server=createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${server.address().port}`;const {token}=await(await fetch(base+'/api/session')).json();const headers={origin:base,'x-csrf-token':token,'content-type':'application/json'};
 const post=async(path,body)=>{const response=await fetch(base+'/api/lab/'+path,{method:'POST',headers,body:JSON.stringify(body)});assert.equal(response.status,200);return response.json();};const {session}=await post('session',{});await post('login',{session,name:'test_player'});const url=`ws://127.0.0.1:${server.address().port}/lab/ws?session=${session}`;const sockets=[];
 const createSocket=(value=url,origin=base)=>{const ws=new WebSocket(value,{origin});sockets.push(ws);return ws;};t.after(()=>{for(const ws of sockets)ws.terminate();server.close();});return {base,url,createSocket};
}
const opened=ws=>new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});
const send=(ws,value)=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('fixture response timeout')),2000);ws.once('message',data=>{clearTimeout(timer);resolve(JSON.parse(data));});ws.send(typeof value==='string'?value:JSON.stringify(value));});
const envelope=(seq,type,payload)=>({seq,type,payload,clientTime:Date.now(),checksum:checksum(payload)});
test('real local WS protects origin/session and validates sequence/checksum/movement',async t=>{
 const f=await fixture(t);const badOrigin=f.createSocket(f.url,'http://evil.test');await assert.rejects(opened(badOrigin));const badSession=f.createSocket(f.url.replace(/session=.*/, 'session=invalid'));await assert.rejects(opened(badSession));
 const ws=f.createSocket();await opened(ws);const packet=envelope(1,'echo',{text:'test',index:1});assert.equal((await send(ws,packet)).type,'ack');assert.equal((await send(ws,packet)).code,'duplicate');assert.equal((await send(ws,envelope(3,'echo',{text:'test',index:3}))).code,'order');
 assert.equal((await send(ws,{...envelope(2,'echo',{text:'test',index:2}),checksum:'bad'})).code,'checksum');assert.equal((await send(ws,envelope(2,'move',{x:999,y:50}))).code,'movement_bounds');assert.equal((await send(ws,envelope(2,'move',{x:70,y:50}))).code,'movement_speed');
 const moved=await send(ws,envelope(2,'move',{x:51,y:50}));assert.deepEqual(moved.authoritativePosition,{x:51,y:50});assert.equal((await send(ws,'not json')).code,'schema');ws.close();
});
test('browser-compatible validator checks real WS echoes and reports RTT',async t=>{
 const f=await fixture(t);const result=await validateMessages({url:f.url,count:5,createSocket:f.createSocket});assert.equal(result.status,'completed');assert.equal(result.sent,5);assert.equal(result.acknowledged,5);assert.deepEqual(result.missing,[]);assert.equal(result.duplicates,0);assert.equal(result.checksumMismatches,0);assert.ok(result.p50>=0);assert.ok(result.p95>=result.p50);
 t.diagnostic(JSON.stringify({localWebSocket:true,sent:result.sent,acknowledged:result.acknowledged,missing:result.missing.length,p50:result.p50,p95:result.p95}));
});
test('validator cancellation stops sends and closes local socket',async t=>{
 const f=await fixture(t),controller=new AbortController();const timer=setTimeout(()=>controller.abort(),150);const result=await validateMessages({url:f.url,count:100,signal:controller.signal,createSocket:f.createSocket});clearTimeout(timer);assert.equal(result.status,'stopped');assert.ok(result.sent<100);await delay(30);const first=await(await fetch(f.base+'/api/lab/stats')).json();await delay(150);const second=await(await fetch(f.base+'/api/lab/stats')).json();assert.equal(first.acceptedMessages,second.acceptedMessages);
});
test('validator identifies malformed content, duplicates, ordering and missing timeout',async t=>{
 const wss=new WebSocketServer({host:'127.0.0.1',port:0});await new Promise(r=>wss.once('listening',r));const sockets=[];t.after(()=>{for(const ws of sockets)ws.terminate();wss.close();});let mode='corrupt';
 wss.on('connection',ws=>{sockets.push(ws);ws.on('message',raw=>{const data=JSON.parse(raw);if(mode==='drop')return;if(mode==='order'){ws.send(JSON.stringify({...data,type:'ack',seq:2}));return;}if(mode==='corrupt'){ws.send(JSON.stringify({...data,payload:{text:'altered',index:1},type:'ack'}));return;}ws.send(JSON.stringify({...data,type:'ack'}));ws.send(JSON.stringify({...data,type:'ack'}));});});
 const url=`ws://127.0.0.1:${wss.address().port}/lab/ws`;const createSocket=value=>new WebSocket(value);
 const corrupt=await validateMessages({url,count:1,createSocket});assert.equal(corrupt.payloadMismatches,1);assert.equal(corrupt.checksumMismatches,1);assert.equal(corrupt.status,'failed');
 mode='drop';const missing=await validateMessages({url,count:1,createSocket,timeoutMs:100});assert.equal(missing.timeouts,1);assert.deepEqual(missing.missing,[1]);
 mode='duplicate';const duplicate=await validateMessages({url,count:2,createSocket});assert.ok(duplicate.duplicates>=1);
 mode='order';const ordered=await validateMessages({url,count:1,createSocket});assert.equal(ordered.outOfOrder,1);
 await assert.rejects(validateMessages({url:'ws://example.com/lab/ws',count:1}),/이 PC/);await assert.rejects(validateMessages({url,count:1001}),/1–1000/);
});
