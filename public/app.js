const $=id=>document.getElementById(id);let token='',state={rows:[]},busy=false;
const EXPECTED_API_VERSION=7;
async function syncSession(){const session=await api('session');if(session.apiVersion!==EXPECTED_API_VERSION){token='';throw Error('이 화면과 실행 중인 서버의 버전이 다릅니다. 기존 Load Lab 서버 창을 닫고 start.cmd를 다시 실행한 뒤 새로 열린 주소를 사용하세요.');}token=session.token;}
async function api(path,body){const response=await fetch('/api/'+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':token},body:JSON.stringify(body)});const data=await response.json();if(!response.ok)throw Error(data.error);return data;}
function readStages(){const lines=$('stages').value.trim().split(/\r?\n/);if(lines.length<1||lines.length>20)throw Error('단계는 1–20개로 입력하세요.');return lines.map((line,i)=>{const parts=line.split(',').map(v=>Number(v.trim()));if(parts.length!==3||parts.some(v=>!Number.isSafeInteger(v)||v<1))throw Error(`${i+1}단계: 양의 정수 3개를 쉼표로 구분하세요.`);return {rps:parts[0],duration:parts[1],concurrency:parts[2]};});}
function estimate(){
  const indefinite=$('untilStopped').checked;
  const scenarioMode=$('scenarioEnabled').checked;
  $('stageEditor').hidden=!scenarioMode;
  $('duration').disabled=scenarioMode||indefinite||state.state==='running'||state.active>0;
  const count=Number($('rps').value)*Number($('duration').value);
  const concurrency=Number($('concurrency').value).toLocaleString();
  $('estimate').textContent=indefinite?`직접 중단할 때까지 실행 · 동시 진행 최대 ${concurrency}회`:Number.isSafeInteger(count)?`목표 최대 ${count.toLocaleString()}회 요청 · 동시 진행 최대 ${concurrency}회`:'시간·요청 수가 안전한 숫자 범위인지 확인하세요.';
  if($('probeEnabled').checked)$('estimate').textContent+=' · 확인 요청 최대 초당 1회 별도';
  if(scenarioMode){try{const stages=readStages();$('estimate').textContent=`${stages.length}단계 · 총 ${stages.reduce((sum,s)=>sum+s.duration,0)}초 · 같은 대상·경로${$('probeEnabled').checked?' · 확인 요청 별도':''}`;}catch(error){$('estimate').textContent=error.message;}}
  $('modeNote').textContent=$('mode').value==='demo'?'화면을 확인하기 위한 모의 데이터입니다.':'실제 서버로 GET 요청을 보냅니다. 낮은 부하부터 시작하세요.';
}
['mode','rps','duration','untilStopped','concurrency','probeEnabled','stopOnErrors','scenarioEnabled','stages'].forEach(id=>$(id).addEventListener('input',()=>{estimate();render(state);}));estimate();
function render(s){
  state=s;const plan=s.scenario,scenarioMode=$('scenarioEnabled').checked,planRunning=plan?.status==='running'||plan?.status==='stopping';const running=s.state==='running'||planRunning,pending=s.active>0||s.probe?.active>0;
  ['mode','target','authorized','path','rps','duration','untilStopped','concurrency','probeEnabled','stopOnErrors','scenarioEnabled','stages'].forEach(id=>$(id).disabled=running||pending);
  ['rps','concurrency','untilStopped'].forEach(id=>$(id).disabled=running||pending||scenarioMode);
  $('duration').disabled=running||pending||scenarioMode||$('untilStopped').checked;
  $('stageEditor').hidden=!scenarioMode;
  $('start').disabled=running||pending||busy||!token;$('stop').disabled=!running;$('export').disabled=!s.rows?.length;
  $('status').textContent=running?(planRunning?`${plan.currentIndex+1}/${plan.stages.length}단계`:(s.config.mode==='demo'?'데모 실행 중':'실제 요청 중')):s.state==='finished'?'실행 완료':'대기 중';
  $('reason').textContent=running?`${s.config.mode==='demo'?'모의 데이터':'실제 측정'} · ${planRunning?'현재 단계 ':''}${Math.floor(s.elapsed)}초 경과${s.config.untilStopped?' · 직접 중단할 때까지':` / ${s.config.duration}초`}`:plan?.reason||s.reason||'설정을 확인한 뒤 테스트를 시작하세요.';
  $('scenarioReport').hidden=!plan;
  if(plan){$('scenarioStatus').textContent=plan.status==='completed'?'전체 완료':planRunning?'진행 중':'중단';$('stageRows').replaceChildren(...plan.results.map(stage=>{const tr=document.createElement('tr');[stage.stage,`${stage.config.rps} / ${stage.actualAttemptRps.toFixed(2)}`,`${stage.completed} / ${stage.failed}`,`${stage.probe.attempted}회`].forEach(value=>{const td=document.createElement('td');td.textContent=value;tr.append(td);});return tr;}));}
  $('bar').style.width=s.config?(s.config.untilStopped?'0%':Math.min(100,s.elapsed/s.config.duration*100)+'%'):'0%';
  $('rate').textContent=s.config?`${s.config.mode==='demo'?'모의 실행':'HTTP 요청'} · 목표 ${s.config.rps.toLocaleString()}회/초 · 평균 시도 ${(s.actualRps||0).toFixed(2)}회/초`:'목표·평균 요청 시도 속도가 여기에 표시됩니다.';
  $('assessment').textContent=s.assessment?`${s.config.mode==='demo'?'모의 판정 · ':''}${s.assessment.label}${s.assessment.reason?' · '+s.assessment.reason:''}`:'목표 도달 여부는 최소 3초 관찰 후 표시합니다.';
  $('assessment').classList.toggle('unmet',s.assessment?.status==='load_unmet');
  const probe=s.probe||{};
  $('probeSent').textContent=probe.sent||0;$('probeActive').textContent=`진행 중 ${probe.active||0}회 · 취소 ${probe.cancelled||0}회`;
  $('probeSuccess').textContent=probe.successRate==null?'—':probe.successRate.toFixed(1)+'%';$('probeLatency').textContent=probe.completed?probe.average:'—';$('totalAttempts').textContent=s.totalAttempts||0;
  $('probeNote').textContent=s.config?(s.config.probeEnabled?`${s.config.mode==='demo'?'모의 데이터':'실제 HTTP 응답'} · 성공률은 서버의 전체 업무 처리 성공이나 실제 방문자 수를 뜻하지 않습니다.`:'일반 요청 확인이 꺼져 있습니다.'):'데모 모드에서는 모의 데이터입니다.';
  $('completed').textContent=s.completed||0;$('sent').textContent=`시도 ${s.sent||0}회 · 취소 ${Math.max(0,(s.sent||0)-(s.completed||0)-(s.active||0))}회`;$('avg').textContent=s.completed?s.average:'—';$('p95').textContent=s.completed?s.p95:'—';$('errors').textContent=s.completed?(100*s.failed/s.completed).toFixed(1)+'%':'0%';$('active').textContent=`진행 중 ${s.active||0}회 · 건너뜀 ${s.skipped||0}회`;
  const rows=s.rows||[];
  if(rows.length){$('rows').replaceChildren(...rows.slice(-60).reverse().map(row=>{const tr=document.createElement('tr');[row.id,new Date(row.time).toLocaleTimeString('ko-KR'),row.status,row.ms+' ms'].forEach((v,i)=>{const td=document.createElement('td');td.textContent=v;if(i===2)td.className=row.ok?'good':'bad';tr.append(td);});return tr;}));}
  else{const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=4;td.className='empty';td.textContent='아직 요청 기록이 없습니다.';tr.append(td);$('rows').replaceChildren(tr);}
  const points=rows.slice(-60),max=Math.max(300,...points.map(r=>r.ms));$('line').setAttribute('points',points.map((r,i)=>`${points.length===1?400:i*800/(points.length-1)},${170-r.ms/max*150}`).join(' '));
  $('chartCaption').textContent=points.length?`${s.config.mode==='demo'?'데모 · 모의 응답 시간':'실제 HTTP 응답 시간'} / 세로축 최대 ${max} ms · 기록 보관 ${rows.length}/${s.historyLimit}개`:'측정 결과가 여기에 표시됩니다.';
}
$('form').addEventListener('submit',async e=>{e.preventDefault();busy=true;$('error').textContent='';render(state);try{await syncSession();const payload={mode:$('mode').value,target:$('target').value,authorized:$('authorized').checked,path:$('path').value,rps:Number($('rps').value),duration:Number($('duration').value),untilStopped:$('untilStopped').checked,concurrency:Number($('concurrency').value),stopOnErrors:$('stopOnErrors').checked,probeEnabled:$('probeEnabled').checked};if($('scenarioEnabled').checked)payload.stages=readStages();render(await api($('scenarioEnabled').checked?'scenario':'start',payload));}catch(e){$('error').textContent=e.message;}finally{busy=false;render(state);}});
$('stop').addEventListener('click',async()=>{try{render(await api('stop',{}));}catch(e){$('error').textContent=e.message;}});
$('export').addEventListener('click',()=>{const url=URL.createObjectURL(new Blob([JSON.stringify(state,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=`eventermap-${state.config.mode}-${state.started}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});
async function poll(){try{render(await api('state'));}catch(e){$('error').textContent='로컬 서버에 연결할 수 없습니다. 서버 실행 상태를 확인하세요.';}setTimeout(poll,500);}
render(state);
try{await syncSession();poll();}catch(e){$('error').textContent=e.message;render(state);}
