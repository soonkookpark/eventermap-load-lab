import http from 'node:http';
import {targetUrl,publicIPv4,resolveTarget,pinnedFetch} from './transport.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {Engine,config,HISTORY_LIMIT,assessLoad,MAX_BATCH} from './engine.mjs';
import {createServer,listenWithFallback} from './server.mjs';
import {Scenario,scenarioConfig,MAX_STAGES} from './scenario.mjs';
test('occupied preferred port falls back and protects the actual origin',async t=>{
 const occupied=http.createServer();await new Promise(resolve=>occupied.listen(0,'127.0.0.1',resolve));
 const preferred=occupied.address().port;const engine=new Engine(()=>{throw Error('External requests forbidden');});const server=createServer(engine);
 t.after(()=>{engine.stop();server.close();occupied.close();});
 const base=await listenWithFallback(server,preferred);assert.notEqual(server.address().port,preferred);assert.equal(base,`http://127.0.0.1:${server.address().port}`);
 assert.equal((await fetch(base)).status,200);
 const session=await(await fetch(base+'/api/session')).json();assert.equal(session.apiVersion,7);const token=session.token;
 const headers={origin:base,'x-csrf-token':token,'content-type':'application/json'};
 assert.equal((await fetch(base+'/api/start',{method:'POST',headers,body:JSON.stringify({mode:'demo',duration:1})})).status,200);
 assert.equal((await fetch(base+'/api/stop',{method:'POST',headers:{...headers,origin:`http://127.0.0.1:${preferred}`},body:'{}'})).status,403);
 assert.equal((await fetch(base+'/api/stop',{method:'POST',headers,body:'{}'})).status,200);
 assert.equal(await new Promise(resolve=>http.get(base,{headers:{host:`127.0.0.1:${preferred}`}},response=>{response.resume();resolve(response.statusCode);})),403);
});
test('non-conflict listen failures propagate instead of retrying',async()=>{
 const server=createServer();await assert.rejects(listenWithFallback(server,-1),{code:'ERR_SOCKET_BAD_PORT'});assert.equal(server.listening,false);
});
test('configurable domains reject private literals, credentials and ports',async()=>{assert.equal(targetUrl('https://example.com'),'https://example.com');for(const u of ['http://127.0.0.1','http://[::1]','http://[::ffff:127.0.0.1]','http://user:pass@example.com','http://example.com:8080','ftp://example.com','http://localhost','https://example.com/foo'])assert.throws(()=>targetUrl(u));for(const ip of ['127.0.0.1','10.0.0.1','172.16.0.1','192.168.0.1','169.254.169.254','100.64.0.1','0.0.0.0','224.0.0.1','::1','::ffff:8.8.8.8'])assert.equal(publicIPv4(ip),false);assert.equal(await resolveTarget('https://example.com',async()=>[{address:'8.8.8.8',family:4}]),'8.8.8.8');await assert.rejects(resolveTarget('https://example.com',async()=>[{address:'8.8.8.8'},{address:'127.0.0.1'}]));assert.throws(()=>config({mode:'live'}));});
test('reject external targets, invalid paths and out-of-bound rates',()=>{for(const path of ['https://evil.test','//evil.test','/\\evil.test','/\nfoo'])assert.throws(()=>config({path}));for(const c of [{rps:0},{rps:1.5},{duration:0},{duration:Infinity},{rps:Infinity},{rps:NaN},{rps:Number.MAX_SAFE_INTEGER+1},{duration:Number.MAX_SAFE_INTEGER},{rps:Number.MAX_SAFE_INTEGER,duration:2},{untilStopped:'yes'},{mode:'other'}])assert.throws(()=>config(c));assert.equal(config({path:'/events?q=1'}).path,'/events?q=1');});
test('demo never fetches, completes and freezes elapsed',async()=>{const e=new Engine(()=>{throw Error('Network forbidden');});e.start({probeEnabled:false,mode:'demo',rps:1,duration:1});assert.throws(()=>e.start({probeEnabled:false,}));await delay(1100);const s=e.snapshot();assert.equal(s.sent,1);assert.equal(s.completed,1);assert.equal(s.failed,0);assert.equal(s.state,'finished');await delay(40);assert.equal(e.snapshot().elapsed,s.elapsed);});
test('stop cancels pending requests; max concurrency five',async()=>{let calls=0;const e=new Engine((url,options)=>{calls++;assert.equal(url,'https://eventermap.com/');assert.equal(options.redirect,'manual');return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true}));});e.start({probeEnabled:false,mode:'live',authorized:true,rps:10,duration:2});await delay(650);assert.equal(calls,5);assert.equal(e.snapshot().active,5);assert.ok(e.snapshot().skipped>=1);e.stop();await delay(20);assert.equal(e.snapshot().active,0);assert.equal(e.snapshot().failed,0);const count=calls;await delay(150);assert.equal(calls,count);});
test('429 stops immediately and does not follow redirects',async()=>{const e=new Engine(async()=>new Response('',{status:429}));e.start({probeEnabled:false,mode:'live',authorized:true,rps:10,duration:1});await delay(30);assert.equal(e.snapshot().state,'finished');assert.match(e.snapshot().reason,/429/);assert.equal(e.snapshot().sent,1);});
test('five consecutive failures stop run',async()=>{const e=new Engine(async()=>new Response('',{status:503}));e.start({probeEnabled:false,mode:'live',authorized:true,rps:10,duration:2});await delay(600);assert.equal(e.snapshot().sent,5);assert.equal(e.snapshot().failed,5);assert.equal(e.snapshot().state,'finished');});
test('oversized responses fail without reading unlimited data',async()=>{const e=new Engine(async()=>new Response(new Uint8Array(1048577)));e.start({probeEnabled:false,mode:'live',authorized:true,rps:1,duration:1});await delay(30);assert.equal(e.snapshot().failed,1);e.stop();});
test('HTTP host, origin and token protections; local API demo',async t=>{const engine=new Engine(()=>{throw Error('Network forbidden');});const server=createServer(engine);await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{engine.stop();server.close();});const base=`http://127.0.0.1:${server.address().port}`;assert.equal(await new Promise(resolve=>{http.get(base,{headers:{host:'evil.test'}},res=>{res.resume();resolve(res.statusCode);});}),403);assert.equal((await fetch(base+'/api/session',{headers:{origin:'https://evil.test'}})).status,403);const session=await(await fetch(base+'/api/session')).json();assert.equal(session.apiVersion,7);const token=session.token;assert.equal((await fetch(base+'/api/start',{method:'POST',body:'{}'})).status,403);assert.equal((await fetch(base+'/api/start',{method:'POST',headers:{origin:base,'x-csrf-token':'bad'},body:'{}'})).status,403);const headers={origin:base,'x-csrf-token':token,'content-type':'application/json'};assert.equal((await fetch(base+'/api/start',{method:'POST',headers,body:JSON.stringify({mode:'demo',rps:1,duration:1})})).status,200);assert.equal((await fetch(base+'/api/stop',{method:'POST',headers,body:'{}'})).status,200);assert.match(await(await fetch(base)).text(),/type="module"/);});

test('rates and durations above former caps and long timers work',async()=>{
  assert.equal(config({rps:2000,duration:3600}).rps,2000);
  const e=new Engine(()=>{throw Error('Network forbidden');});
  e.start({probeEnabled:false,mode:'demo',rps:11,duration:3000000});
  await delay(20);assert.equal(e.snapshot().state,'running');assert.ok(e.endTimer._idleTimeout>1);e.stop();await delay(10);
});
test('until-stopped mode has finite metrics and cancels outstanding work',async()=>{
  const e=new Engine((url,options)=>new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true})));
  e.start({probeEnabled:false,mode:'live',authorized:true,rps:20,untilStopped:true});
  await delay(300);assert.equal(e.snapshot().state,'running');assert.equal(e.snapshot().config.duration,null);assert.equal(e.endTimer,undefined);assert.ok(Number.isFinite(e.snapshot().elapsed));assert.ok(Number.isFinite(e.snapshot().actualRps));assert.equal(e.snapshot().active,5);
  e.stop();await delay(10);assert.equal(e.snapshot().active,0);assert.equal(e.snapshot().failed,0);assert.equal(e.snapshot().state,'finished');
});
test('indefinite history is bounded while counters retain total and overflow stops',async()=>{
  const e=new Engine(async()=>new Response('',{status:200}));
  e.start({probeEnabled:false,mode:'live',authorized:true,rps:1,untilStopped:true});clearInterval(e.timer);await delay(0);
  for(let i=0;i<HISTORY_LIMIT+10;i++)await e.tick(e.run);
  const s=e.snapshot();assert.equal(s.rows.length,HISTORY_LIMIT);assert.equal(s.completed,HISTORY_LIMIT+11);assert.equal(s.droppedRows,11);assert.ok(Number.isFinite(s.average));assert.ok(s.rows[0].id>1);
  e.run.sent=Number.MAX_SAFE_INTEGER;await e.tick(e.run);assert.equal(e.snapshot().state,'finished');assert.match(e.snapshot().reason,/숫자 표현/);
});

test('configured concurrency above five is honored without queueing',async()=>{
  for(const concurrency of [0,-1,1.5,Infinity,Number.MAX_SAFE_INTEGER+1])assert.throws(()=>config({concurrency}));
  assert.equal(config({concurrency:10000}).concurrency,10000);
  const e=new Engine((url,options)=>new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true})));
  e.start({probeEnabled:false,mode:'live',authorized:true,rps:100,untilStopped:true,concurrency:8});
  await delay(140);assert.equal(e.snapshot().active,8);assert.equal(e.snapshot().sent,8);assert.ok(e.snapshot().skipped>0);
  e.stop();await delay(10);assert.equal(e.snapshot().active,0);assert.equal(e.snapshot().state,'finished');
});

test('real HTTP fixture reconciles attempts, receipt logs and full-body results',async t=>{
  let receipts=0,serverErrors=0;
  const receiver=http.createServer((req,res)=>{receipts++;const bad=receipts%4===0;if(bad)serverErrors++;res.writeHead(bad?503:200);res.write('headers received;');setTimeout(()=>res.end('body finished'),25);});
  await new Promise(r=>receiver.listen(0,'127.0.0.1',r));
  const native=pinnedFetch('127.0.0.1');
  const engine=new Engine((url,options)=>native(`http://fixture.test:${receiver.address().port}${new URL(url).pathname}`,options));
  t.after(()=>{engine.stop();receiver.close();});
  engine.start({probeEnabled:false,mode:'live',target:'http://fixture.test',authorized:true,rps:10,duration:2,concurrency:5});
  await delay(2100);const s=engine.snapshot();
  assert.equal(s.sent,receipts);assert.equal(s.completed,receipts);assert.equal(s.failed,serverErrors);assert.equal(s.active,0);assert.ok(s.rows.every(row=>row.ms>=20));
  assert.equal(s.actualRps,s.sent/s.elapsed);
  t.diagnostic(JSON.stringify({fixture:'local real HTTP delayed body',attempted:s.sent,received:receipts,completed:s.completed,errors:s.failed,active:s.active,elapsed:s.elapsed,actualAttemptRps:s.actualRps,meanFullBodyMs:s.average}));
});
test('high target rate measures actual native HTTP receipts without asserting requested rate',async t=>{
  let receipts=0;const receiver=http.createServer((req,res)=>{receipts++;res.end('ok');});await new Promise(r=>receiver.listen(0,'127.0.0.1',r));
  const native=pinnedFetch('127.0.0.1');const engine=new Engine((url,options)=>native(`http://fixture.test:${receiver.address().port}/`,options));t.after(()=>{engine.stop();receiver.close();});
  engine.start({probeEnabled:false,mode:'live',target:'http://fixture.test',authorized:true,rps:300,duration:3,concurrency:100});await delay(3100);const s=engine.snapshot();
  assert.ok(receipts>0);assert.ok(receipts<=s.sent);assert.equal(s.active,0);assert.ok(s.completed<=receipts);assert.equal(s.failed,0);
  t.diagnostic(JSON.stringify({fixture:'local real HTTP immediate body',targetRps:300,attempted:s.sent,received:receipts,completed:s.completed,cancelled:s.sent-s.completed,skipped:s.skipped,actualAttemptRps:s.actualRps,receiverRps:receipts/s.elapsed,meanFullBodyMs:s.average}));
});

test('monotonic pacing batches are bounded and do not accumulate catch-up work',async()=>{
  let now=0,calls=0;const e=new Engine((url,options)=>{calls++;return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));},()=>now);
  e.start({mode:'live',authorized:true,rps:300,concurrency:1000,untilStopped:true,probeEnabled:false});clearInterval(e.timer);
  assert.equal(calls,1);now=20;e.pace(e.run);assert.equal(calls,7);
  now=5020;e.pace(e.run);assert.equal(calls,37);e.pace(e.run);assert.equal(calls,37);
  now=5030;e.pace(e.run);assert.equal(calls,40);
  e.run.config.rps=100000;now=5040;const before=calls;e.pace(e.run);assert.equal(calls-before,MAX_BATCH);e.pace(e.run);assert.equal(calls-before,MAX_BATCH);
  e.stop();await delay(0);assert.equal(e.snapshot().active,0);
});
test('blocked pacing drops work without queuing and respects configured concurrency',async()=>{
  let now=0;const e=new Engine((url,options)=>new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true})),()=>now);
  e.start({mode:'live',authorized:true,rps:300,concurrency:3,untilStopped:true,probeEnabled:false});clearInterval(e.timer);now=100;e.pace(e.run);
  assert.equal(e.snapshot().active,3);assert.equal(e.snapshot().sent,3);assert.equal(e.snapshot().skipped,28);
  e.stop();await delay(0);assert.equal(e.snapshot().active,0);assert.equal(e.snapshot().sent,3);
});
test('load classification waits for observation window and distinguishes unmet target',()=>{
 assert.equal(assessLoad(2.99,100,300,0).status,'observing');assert.equal(assessLoad(3,260,300,0).status,'load_unmet');assert.equal(assessLoad(3,270,300,0).status,'target_met');assert.match(assessLoad(3,100,300,4).reason,/동시 요청/);
});
test('probe has independent metrics, one in-flight maximum, and stops with load',async()=>{
 let now=0;const e=new Engine(async(url,options)=>new Response('',{status:options.headers['X-Load-Lab-Traffic']==='probe'?503:200}),()=>now);
 e.start({mode:'live',authorized:true,rps:1,untilStopped:true,probeEnabled:true});clearInterval(e.timer);clearInterval(e.probeTimer);await delay(0);
 let s=e.snapshot();assert.equal(s.sent,1);assert.equal(s.failed,0);assert.equal(s.probe.sent,1);assert.equal(s.probe.failed,1);assert.equal(s.probe.successRate,0);assert.equal(s.totalAttempts,2);
 now=999;await e.probeTick(e.run);assert.equal(e.snapshot().probe.sent,1);now=1000;await e.probeTick(e.run);assert.equal(e.snapshot().probe.sent,2);e.stop();
 const pending=new Engine((url,options)=>new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true})),()=>now);
 pending.start({mode:'live',authorized:true,rps:1,untilStopped:true,probeEnabled:true});clearInterval(pending.timer);clearInterval(pending.probeTimer);now+=1000;await pending.probeTick(pending.run);
 assert.equal(pending.snapshot().probe.active,1);assert.equal(pending.snapshot().probe.sent,1);assert.equal(pending.snapshot().probe.skipped,1);pending.stop();await delay(0);assert.equal(pending.snapshot().probe.active,0);assert.equal(pending.snapshot().probe.cancelled,1);assert.equal(pending.snapshot().active,0);
});
test('native local HTTP receiver distinguishes probe traffic from load',async t=>{
 const receipts={load:0,probe:0};const receiver=http.createServer((req,res)=>{const kind=req.headers['x-load-lab-traffic'];receipts[kind]++;res.end('ok');});await new Promise(r=>receiver.listen(0,'127.0.0.1',r));
 const native=pinnedFetch('127.0.0.1');const engine=new Engine((url,options)=>native(`http://fixture.test:${receiver.address().port}/`,options));t.after(()=>{engine.stop();receiver.close();});
 engine.start({mode:'live',target:'http://fixture.test',authorized:true,rps:10,duration:3,concurrency:5,probeEnabled:true});await delay(3100);const s=engine.snapshot();
 assert.equal(s.sent,receipts.load);assert.equal(s.probe.sent,receipts.probe);assert.ok(s.probe.sent>=2&&s.probe.sent<=3);assert.equal(s.probe.successRate,100);assert.equal(s.probe.active,0);assert.equal(s.totalAttempts,receipts.load+receipts.probe);
 t.diagnostic(JSON.stringify({fixture:'separate native probe',loadReceived:receipts.load,probeReceived:receipts.probe,probeSuccessRate:s.probe.successRate,probeMeanMs:s.probe.average,assessment:s.assessment.status}));
});

test('error auto-stop defaults on and validates boolean configuration',()=>{
 assert.equal(config({}).stopOnErrors,true);for(const stopOnErrors of ['false',0,null])assert.throws(()=>config({stopOnErrors}));
});
test('disabled error stop records 429 and repeated failures then permits manual stop',async()=>{
 for(const status of [429,503]){
  const e=new Engine(async()=>new Response('',{status}));e.start({mode:'live',authorized:true,rps:1,untilStopped:true,probeEnabled:false,stopOnErrors:false});clearInterval(e.timer);await delay(0);
  for(let i=0;i<6;i++)await e.tick(e.run);
  const s=e.snapshot();assert.equal(s.state,'running');assert.equal(s.sent,7);assert.equal(s.failed,7);assert.equal(s.rows[0].status,status);e.stop();assert.equal(e.snapshot().state,'finished');
 }
});
test('disabled error stop still honors duration and probe failure counting',async()=>{
 let now=0;const e=new Engine(async()=>new Response('',{status:429}),()=>now);
 e.start({mode:'live',authorized:true,rps:1,duration:10,probeEnabled:true,stopOnErrors:false});clearInterval(e.timer);clearInterval(e.probeTimer);await delay(0);
 for(let i=0;i<5;i++){now+=1000;await e.probeTick(e.run);}
 assert.equal(e.snapshot().state,'running');assert.equal(e.snapshot().probe.failed,6);now=10000;e.pace(e.run);assert.equal(e.snapshot().state,'finished');assert.match(e.snapshot().reason,/시간/);
});

test('scenario validates every stage before starting and keeps a single authorized origin/path',()=>{
 const stage={rps:1,duration:1,concurrency:1};
 for(const stages of [[],Array(MAX_STAGES+1).fill(stage),[{...stage,duration:0}],[stage,{rps:1,duration:1}],[stage,{...stage,rps:Infinity}]])assert.throws(()=>scenarioConfig({stages}));
 const plan=scenarioConfig({target:'https://example.com',path:'/test?q=1',stages:[{...stage,target:'http://evil.test',path:'//evil.test'}]});assert.equal(plan.stages[0].target,'https://example.com');assert.equal(plan.stages[0].path,'/test?q=1');assert.equal(plan.stages[0].untilStopped,false);
 assert.throws(()=>scenarioConfig({mode:'live',stages:[stage]}));
});
test('stage transition drains both traffic types before next stage and manual stop cancels remainder',async()=>{
 let now=0,active=0,peak=0;
 const e=new Engine((url,options)=>{active++;peak=Math.max(peak,active);return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>setTimeout(()=>{active--;reject(Error('aborted'));},20),{once:true}));},()=>now);
 const scenario=new Scenario(e);scenario.start({mode:'live',authorized:true,probeEnabled:true,stages:[{rps:1,duration:1,concurrency:1},{rps:2,duration:1,concurrency:1}]});
 assert.equal(active,2);assert.throws(()=>scenario.startSingle({mode:'demo'}));now=1000;e.pace(e.run);scenario.advance();assert.equal(scenario.report.currentIndex,0);
 await delay(30);scenario.advance();assert.equal(scenario.report.currentIndex,1);assert.equal(active,2);assert.equal(peak,2);assert.equal(scenario.report.results[0].cancelled,1);assert.equal(scenario.report.results[0].probe.cancelled,1);
 scenario.stop();await delay(30);scenario.advance();assert.equal(active,0);assert.equal(scenario.report.status,'stopped');assert.equal(scenario.report.results.length,2);assert.match(scenario.report.reason,/사용자/);
});
test('error stop ends scenario without starting later stages',async()=>{
 let calls=0;const e=new Engine(async()=>{calls++;return new Response('',{status:429});});const scenario=new Scenario(e);
 scenario.start({mode:'live',authorized:true,probeEnabled:false,stages:[{rps:1,duration:1,concurrency:1},{rps:1,duration:1,concurrency:1}]});await delay(10);scenario.advance();assert.equal(calls,1);assert.equal(scenario.report.status,'stopped');assert.equal(scenario.report.results.length,1);assert.equal(scenario.report.results[0].stopKind,'errors');
});
test('staged native local HTTP run exports per-stage report and remains separate from single run',async t=>{
 const receipts={load:0,probe:0};const receiver=http.createServer((req,res)=>{receipts[req.headers['x-load-lab-traffic']]++;res.end('ok');});await new Promise(r=>receiver.listen(0,'127.0.0.1',r));
 const native=pinnedFetch('127.0.0.1');const e=new Engine((url,options)=>native(`http://fixture.test:${receiver.address().port}/`,options));const scenario=new Scenario(e);t.after(()=>{scenario.stop();receiver.close();});
 scenario.start({mode:'live',target:'http://fixture.test',authorized:true,probeEnabled:true,stages:[{rps:5,duration:1,concurrency:3},{rps:10,duration:1,concurrency:3}]});
 for(let i=0;i<60&&scenario.running;i++)await delay(50);
 const report=scenario.snapshot().scenario;assert.equal(report.status,'completed');assert.equal(report.results.length,2);assert.deepEqual(report.results.map(r=>r.config.rps),[5,10]);assert.equal(report.results.reduce((sum,r)=>sum+r.attempted,0),receipts.load);assert.equal(report.results.reduce((sum,r)=>sum+r.probe.attempted,0),receipts.probe);assert.ok(report.results.every(r=>r.failed===0));assert.ok(report.results.every(r=>r.assessment.status==='observing'));
 const exported=JSON.parse(JSON.stringify(scenario.snapshot()));assert.equal(exported.scenario.results.length,2);assert.match(exported.scenario.notice,/서버 수신/);
 t.diagnostic(JSON.stringify({fixture:'two-stage native HTTP',stages:report.results.map(r=>({targetRps:r.config.rps,actualAttemptRps:r.actualAttemptRps,attempted:r.attempted,completed:r.completed,errors:r.failed,probeAttempts:r.probe.attempted})),received:receipts}));
 scenario.startSingle({mode:'demo',duration:1,probeEnabled:false});assert.equal(scenario.snapshot().scenario,null);scenario.stop();
});
test('scenario API validates stages and manual stop cancels the plan',async t=>{
 const e=new Engine(()=>{throw Error('No external requests');});const server=createServer(e);await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{e.stop();server.close();});const base=`http://127.0.0.1:${server.address().port}`;const session=await(await fetch(base+'/api/session')).json();const headers={origin:base,'x-csrf-token':session.token,'content-type':'application/json'};
 assert.equal((await fetch(base+'/api/scenario',{method:'POST',headers,body:JSON.stringify({mode:'demo',stages:[{rps:1,duration:0,concurrency:1}]})})).status,400);assert.equal(e.snapshot().state,'idle');
 const response=await fetch(base+'/api/scenario',{method:'POST',headers,body:JSON.stringify({mode:'demo',stages:[{rps:1,duration:1,concurrency:1},{rps:5,duration:1,concurrency:1}]})});assert.equal(response.status,200);assert.equal((await response.json()).scenario.stages.length,2);
 await fetch(base+'/api/stop',{method:'POST',headers,body:'{}'});await delay(100);const state=await(await fetch(base+'/api/state')).json();assert.equal(state.scenario.status,'stopped');assert.equal(state.scenario.results.length,1);assert.equal(state.active,0);assert.equal(state.probe.active,0);
});
