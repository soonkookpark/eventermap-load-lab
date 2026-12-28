import {validateMessages,digest} from './validator.js';
const $=id=>document.getElementById(id);let csrf='',sharedSession='',visitController=null,wsController=null,lastReport=null;
async function api(path,body,signal){const response=await fetch('/api/'+path,body===undefined?{signal}:{method:'POST',signal,headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify(body)});const value=await response.json();if(!response.ok)throw Error(value.error);return value;}
async function session(signal){if(!sharedSession)sharedSession=(await api('lab/session',{},signal)).session;return sharedSession;}
function busy(value,kind){for(const id of ['visitStart','wsStart','moveTest','visitMode','visitCount','messageCount'])$(id).disabled=value;$('visitStop').disabled=!(value&&kind==='visit');$('wsStop').disabled=!(value&&kind==='ws');}
async function stats(){const value=await api('lab/stats');$('visits').textContent=value.acceptedVisits;$('unique').textContent=value.uniqueSyntheticSessions;$('limited').textContent=value.rejectedByRateLimit;$('messages').textContent=value.acceptedMessages;}
function showError(error){if(error.name!=='AbortError')$('error').textContent=error.message;}
$('visitStart').addEventListener('click',async()=>{
  $('error').textContent='';const count=Number($('visitCount').value),fresh=$('visitMode').value==='new';if(!Number.isSafeInteger(count)||count<1||count>(fresh?20:100)){showError(Error(fresh?'새 세션 비교는 1–20회입니다.':'방문 요청은 1–100회입니다.'));return;}
  const controller=visitController=new AbortController();busy(true,'visit');let accepted=0;
  try{const baseline=await api('lab/stats');for(let i=0;i<count&&!controller.signal.aborted;i++){const token=fresh?(await api('lab/session',{},controller.signal)).session:await session(controller.signal);await api('lab/visit',{session:token},controller.signal);accepted++;$('visitResult').textContent=`${accepted}/${count}회 허용`;await new Promise(r=>setTimeout(r,100));}const after=await api('lab/stats');$('visitResult').textContent=`${controller.signal.aborted?'중단':'완료'} · 허용 ${accepted}회 · 고유 합성 세션 증가 ${after.uniqueSyntheticSessions-baseline.uniqueSyntheticSessions}개`;}catch(error){showError(error);$('visitResult').textContent=`종료 · 허용 ${accepted}/${count}회 (거절 시 재시도하지 않음)`;}finally{visitController=null;busy(false);await stats().catch(showError);}
});
$('visitStop').addEventListener('click',()=>visitController?.abort());
function showReport(value){$('acks').textContent=`${value.sent} / ${value.acknowledged}`;$('order').textContent=`${value.duplicates} / ${value.outOfOrder}`;$('content').textContent=`${value.payloadMismatches} / ${value.checksumMismatches}`;$('rtt').textContent=value.p50==null?'—':`${value.p50.toFixed(1)} / ${value.p95.toFixed(1)}`;$('wsStatus').textContent=`${value.status==='running'?'검증 중':value.status==='completed'?'완료':value.status==='stopped'?'중단':'검증 실패'} · 미확인 ${value.missing.length}개 · 시간 초과 ${value.timeouts}회 · 스키마 오류 ${value.schemaErrors}회 · 서버 거절 ${value.rejections.length}회`;$('download').disabled=!lastReport;}
$('wsStart').addEventListener('click',async()=>{
  $('error').textContent='';lastReport=null;$('download').disabled=true;const controller=wsController=new AbortController();busy(true,'ws');
  try{const token=await session(controller.signal);await api('lab/login',{session:token,name:'local_player'},controller.signal);lastReport=await validateMessages({url:`ws://${location.host}/lab/ws?session=${encodeURIComponent(token)}`,count:Number($('messageCount').value),signal:controller.signal,onProgress:showReport});showReport(lastReport);}catch(error){showError(error);}finally{wsController=null;busy(false);await stats().catch(showError);}
});
$('wsStop').addEventListener('click',()=>wsController?.abort());
$('download').addEventListener('click',()=>{if(!lastReport)return;const url=URL.createObjectURL(new Blob([JSON.stringify({scope:'localhost synthetic application-message validation',notice:'Not TCP packet capture, visitor analytics, authentication proof or durable exactly-once delivery.',...lastReport},null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='local-websocket-validation.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});
$('moveTest').addEventListener('click',async()=>{
  $('error').textContent='';busy(true);let ws;
  try{
    const token=await session();await api('lab/login',{session:token,name:'local_player'});ws=new WebSocket(`ws://${location.host}/lab/ws?session=${encodeURIComponent(token)}`);
    await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('연결 시간 초과')),2000);ws.onopen=()=>{clearTimeout(timer);resolve();};ws.onerror=()=>{clearTimeout(timer);reject(Error('로컬 연결 실패'));};});
    const send=async(seq,payload)=>{const checksum=await digest(payload);return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('응답 시간 초과')),2000);ws.onmessage=event=>{clearTimeout(timer);resolve(JSON.parse(event.data));};ws.send(JSON.stringify({type:'move',seq,clientTime:Date.now(),payload,checksum}));});};
    const valid=await send(1,{x:51,y:50}),invalid=await send(2,{x:999,y:50});$('moveResult').textContent=`정상 이동: ${valid.type==='ack'?'허용':'거절'} · 범위 밖 이동: ${invalid.type==='reject'?invalid.code:'예상과 다른 응답'}`;
  }catch(error){showError(error);}finally{ws?.close();busy(false);await stats().catch(showError);}
});
busy(true);
try{const value=await api('session');if(value.apiVersion!==7)throw Error('로컬 서버를 최신 버전으로 다시 실행하세요.');csrf=value.token;await stats();busy(false);}catch(error){showError(error);}
