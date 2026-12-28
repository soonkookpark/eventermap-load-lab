import {targetUrl} from './transport.mjs';
import {setTimeout as delay} from 'node:timers/promises';
export const HISTORY_LIMIT=1200;
export const MAX_BATCH=100;
export const MAX_PACING_WINDOW_MS=100;
const MAX_TIMER=2147483647;
export function config(input) {
  const {mode='demo',path='/',rps=1,duration=10,untilStopped=false,concurrency=5,probeEnabled=true,stopOnErrors=true}=input;
  if(!['demo','live'].includes(mode)||typeof untilStopped!=='boolean'||typeof probeEnabled!=='boolean'||typeof stopOnErrors!=='boolean')throw Error('실행 모드와 종료 방식을 확인하세요.');
  if(!Number.isSafeInteger(concurrency)||concurrency<1)throw Error('동시 요청 수는 안전하게 표현 가능한 양의 정수여야 합니다.');
  if(!Number.isSafeInteger(rps)||rps<1)throw Error('초당 요청 수는 안전하게 표현 가능한 양의 정수여야 합니다.');
  if(!untilStopped&&(!Number.isSafeInteger(duration)||duration<1||!Number.isSafeInteger(duration*1000)||!Number.isSafeInteger(Date.now()+duration*1000)||!Number.isSafeInteger(rps*duration)))throw Error('실행 시간은 양의 정수여야 하며 시간·예상 요청 수가 숫자 표현 범위를 넘을 수 없습니다.');
  if(typeof path!=='string'||!path.startsWith('/')||path.startsWith('//')||path.includes('\\')||/[\s#]/.test(path)||path.length>2048)throw Error('유효한 상대 경로를 입력하세요.');
  const url=new URL(path,'https://eventermap.com');
  if(url.origin!=='https://eventermap.com'||url.username||url.password)throw Error('허용되지 않은 대상입니다.');
  const target=targetUrl(input.target||'https://eventermap.com');
  if(mode==='live'&&input.authorized!==true)throw Error('소유하거나 테스트 허가를 받은 대상임을 확인하세요.');
  return {mode,target,authorized:input.authorized===true,path:url.pathname+url.search,rps,concurrency,duration:untilStopped?null:duration,untilStopped,probeEnabled,stopOnErrors};
}
export function assessLoad(elapsed,actualRps,targetRps,skipped){
  if(elapsed<3)return {status:'observing',label:'관찰 중 · 최소 3초 필요',ratio:null};
  const ratio=actualRps/targetRps;
  return ratio>=.9?{status:'target_met',label:'목표 요청 시도율 도달 (90% 이상)',ratio}:{status:'load_unmet',label:'목표 부하 미달',ratio,reason:skipped>0?'동시 요청 한도 또는 발생기 처리 여건으로 전송 기회를 놓쳤습니다.':'발생기·타이머·실행 환경에서 목표 요청률에 도달하지 못했습니다.'};
}
const counters=()=>({sent:0,completed:0,failed:0,active:0,skipped:0,consecutive:0,meanMs:0,rows:[]});
export class Engine {
  constructor(fetcher=fetch,clock=()=>performance.now()){this.fetcher=fetcher;this.clock=clock;this.run=null;this.controllers=new Set();}
  elapsed(r){return Math.max(0,((r.monoEnded??this.clock())-r.monoStarted)/1000);}
  snapshot(){
    if(!this.run)return {state:'idle',rows:[]};
    const r=this.run,elapsed=this.elapsed(r),actualRps=elapsed>0?r.sent/elapsed:0;
    const sorted=r.rows.filter(x=>x.status!=='취소').map(x=>x.ms).sort((a,b)=>a-b);
    const p=r.probe;
    return {...r,elapsed,actualRps,assessment:assessLoad(elapsed,actualRps,r.config.rps,r.skipped),average:Math.round(r.meanMs),p95:sorted.length?sorted[Math.ceil(sorted.length*.95)-1]:0,historyLimit:HISTORY_LIMIT,droppedRows:Math.max(0,r.sent-r.active-r.rows.length),probe:{...p,average:Math.round(p.meanMs),successRate:p.completed?100*(p.completed-p.failed)/p.completed:null,cancelled:p.sent-p.completed-p.active},totalAttempts:r.sent+p.sent};
  }
  start(input){
    if(this.run?.state==='running'||this.controllers.size)throw Error('이미 실행 중입니다.');
    const c=config(input),now=this.clock();
    this.run={state:'running',config:c,started:Date.now(),monoStarted:now,...counters(),reason:'',probe:counters()};
    const r=this.run;this.lastPace=now;this.fraction=0;this.lastProbe=now;
    if(!c.untilStopped)this.scheduleEnd(r);
    this.timer=setInterval(()=>this.pace(r),10);
    this.tick(r);
    if(c.probeEnabled){this.probeTimer=setInterval(()=>this.probeTick(r),1000);this.probeTick(r,true);}
    return this.snapshot();
  }
  scheduleEnd(r){
    if(r!==this.run||r.state!=='running')return;
    const remaining=r.config.duration*1000-this.elapsed(r)*1000;
    if(remaining<=0){this.stop('설정 시간이 끝났습니다.','duration');return;}
    this.endTimer=setTimeout(()=>this.scheduleEnd(r),Math.min(MAX_TIMER,remaining));
  }
  stop(reason='사용자가 중단했습니다.',kind='manual'){
    if(this.run?.state==='running'){this.run.state='finished';this.run.reason=reason;this.run.stopKind=kind;this.run.ended=Date.now();this.run.monoEnded=this.clock();clearInterval(this.timer);clearInterval(this.probeTimer);clearTimeout(this.endTimer);for(const c of this.controllers)c.abort();}
    return this.snapshot();
  }
  ready(r){
    if(r!==this.run||r.state!=='running')return false;
    if(!r.config.untilStopped&&this.elapsed(r)>=r.config.duration){this.stop('설정 시간이 끝났습니다.','duration');return false;}
    return true;
  }
  pace(r){
    if(!this.ready(r))return;
    const now=this.clock(),elapsed=Math.max(0,now-this.lastPace);this.lastPace=now;
    // Keep only a fractional token. Dropped/blocked work never forms a catch-up queue.
    const budget=this.fraction+r.config.rps*(Math.min(elapsed,MAX_PACING_WINDOW_MS)/1000);
    const due=Math.floor(budget);this.fraction=budget-due;
    const batch=Math.min(MAX_BATCH,due);
    for(let i=0;i<batch&&r.state==='running';i++)this.tick(r);
  }
  async probeTick(r,initial=false){
    if(!r.config.probeEnabled||!this.ready(r))return;
    const now=this.clock();if(!initial&&now-this.lastProbe<1000)return;
    this.lastProbe=now;
    if(r.probe.active){r.probe.skipped++;return;}
    if(r.probe.sent>=Number.MAX_SAFE_INTEGER){this.stop('누적 요청 수가 안전한 숫자 표현 범위에 도달했습니다.');return;}
    await this.request(r,r.probe,'probe');
  }
  async tick(r){
    if(!this.ready(r))return;
    if(!r.config.untilStopped&&r.sent>=r.config.rps*r.config.duration)return;
    if(r.sent>=Number.MAX_SAFE_INTEGER||r.skipped>=Number.MAX_SAFE_INTEGER){this.stop('누적 요청 수가 안전한 숫자 표현 범위에 도달했습니다.');return;}
    if(r.active>=r.config.concurrency){r.skipped++;return;}
    await this.request(r,r,'load');
  }
  async request(r,stats,kind){
    if(r.sent>=Number.MAX_SAFE_INTEGER-r.probe.sent){this.stop('누적 요청 수가 안전한 숫자 표현 범위에 도달했습니다.');return;}
    const controller=new AbortController();this.controllers.add(controller);stats.active++;
    const id=++stats.sent,started=this.clock(),wallStarted=Date.now();let status='오류',ok=false,cancelled=false;
    const timeout=setTimeout(()=>controller.abort(new Error('요청 시간 초과')),5000);
    try{
      if(r.config.mode==='demo'){await delay(60+Math.random()*190,undefined,{signal:controller.signal});status=200;ok=true;}
      else{
        const response=await this.fetcher(r.config.target+r.config.path,{method:'GET',redirect:'manual',credentials:'omit',signal:controller.signal,headers:{'User-Agent':'EventermapLoadLab/1.0 (authorized bounded test)','X-Load-Lab-Traffic':kind}});
        status=response.status;
        if(status===429){await response.body?.cancel();if(r.config.stopOnErrors)this.stop('HTTP 429 응답으로 자동 중단했습니다.','errors');}
        else{let bytes=0;try{if(response.body)for await(const chunk of response.body){bytes+=chunk.byteLength;if(bytes>1048576)throw Error('응답 크기 제한 초과');}ok=response.status>=200&&response.status<300;}catch(e){status='본문 오류';throw e;}}
      }
    }catch(e){cancelled=r.state!=='running'&&controller.signal.aborted;status=cancelled?'취소':controller.signal.aborted?'시간 초과':status;}
    finally{
      clearTimeout(timeout);this.controllers.delete(controller);stats.active--;const ms=Math.max(0,Math.round(this.clock()-started));
      if(!cancelled){stats.completed++;stats.meanMs+=(ms-stats.meanMs)/stats.completed;if(!ok){stats.failed++;stats.consecutive++;}else stats.consecutive=0;}
      stats.rows.push({id,time:new Date(wallStarted).toISOString(),status,ms,ok});const limit=kind==='probe'?60:HISTORY_LIMIT;if(stats.rows.length>limit)stats.rows.splice(0,stats.rows.length-limit);
      if(r.config.stopOnErrors&&stats.consecutive>=5&&r.state==='running')this.stop(`${kind==='probe'?'일반 확인 요청':'부하 요청'} 연속 5회 실패로 자동 중단했습니다.`,'errors');
    }
  }
}
