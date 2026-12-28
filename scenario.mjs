import {config} from './engine.mjs';
export const MAX_STAGES=20;
export function scenarioConfig(input){
  if(!Array.isArray(input.stages)||input.stages.length<1||input.stages.length>MAX_STAGES)throw Error(`단계는 1–${MAX_STAGES}개로 설정하세요.`);
  const stages=input.stages.map((stage,index)=>{
    if(!stage||typeof stage!=='object'||Array.isArray(stage))throw Error(`${index+1}단계 설정을 확인하세요.`);
    for(const key of ['rps','duration','concurrency'])if(!Object.hasOwn(stage,key))throw Error(`${index+1}단계의 요청률·시간·동시 요청 수를 모두 입력하세요.`);
    return config({...input,rps:stage.rps,duration:stage.duration,concurrency:stage.concurrency,untilStopped:false});
  });
  let totalSeconds=0,totalPlanned=0;
  for(const stage of stages){totalSeconds+=stage.duration;totalPlanned+=stage.rps*stage.duration;if(!Number.isSafeInteger(totalSeconds*1000+Date.now())||!Number.isSafeInteger(totalPlanned))throw Error('전체 단계의 시간·요청 수가 안전한 숫자 범위를 넘습니다.');}
  return {stages,totalSeconds,totalPlanned};
}
function stageResult(snapshot,index){
  const {config,started,ended,elapsed,sent,completed,failed,active,skipped,average,p95,assessment,actualRps,reason,stopKind,probe}=snapshot;
  return {stage:index+1,config,started,ended,elapsed,attempted:sent,completed,successful:completed-failed,failed,cancelled:sent-completed-active,skipped,averageMs:average,p95RecentMs:p95,actualAttemptRps:actualRps,assessment,reason,stopKind,probe:{attempted:probe.sent,completed:probe.completed,successful:probe.completed-probe.failed,failed:probe.failed,cancelled:probe.cancelled,averageMs:probe.average,successRate:probe.successRate},totalAttempts:sent+probe.sent};
}
export class Scenario {
  constructor(engine){this.engine=engine;this.report=null;this.timer=null;}
  get running(){return this.report?.status==='running'||this.report?.status==='stopping';}
  snapshot(){return {...this.engine.snapshot(),scenario:this.report};}
  startSingle(input){if(this.running)throw Error('단계별 테스트가 실행 중입니다.');const result=this.engine.start(input);this.report=null;return {...result,scenario:null};}
  start(input){
    if(this.running||this.engine.run?.state==='running'||this.engine.controllers.size)throw Error('이미 실행 중입니다.');
    const plan=scenarioConfig(input);
    this.report={status:'running',started:Date.now(),currentIndex:0,stages:plan.stages,totalSeconds:plan.totalSeconds,totalPlannedLoadAttempts:plan.totalPlanned,results:[],notice:'요청 시도 수이며 서버 수신 횟수가 아닙니다. 대상 접속 로그와 대조하세요. 일반 확인 요청은 별도 집계됩니다.'};
    this.engine.start(plan.stages[0]);this.schedule();return this.snapshot();
  }
  schedule(){this.timer=setTimeout(()=>this.advance(),50);}
  advance(){
    clearTimeout(this.timer);
    if(!this.running)return;
    const s=this.engine.snapshot();
    if(s.state==='running'||this.engine.controllers.size){this.schedule();return;}
    const report=this.report;
    report.results.push(stageResult(s,report.currentIndex));
    if(report.status==='stopping'||s.stopKind!=='duration'){
      report.status='stopped';report.reason=report.stopReason||s.reason;report.ended=Date.now();return;
    }
    if(report.currentIndex+1>=report.stages.length){report.status='completed';report.reason='모든 단계가 끝났습니다.';report.ended=Date.now();return;}
    report.currentIndex++;
    try{this.engine.start(report.stages[report.currentIndex]);this.schedule();}
    catch(error){report.status='stopped';report.reason=error.message;report.ended=Date.now();}
  }
  stop(reason='사용자가 중단했습니다.'){
    if(this.running){this.report.status='stopping';this.report.stopReason=reason;}
    this.engine.stop(reason);
    return this.snapshot();
  }
}
