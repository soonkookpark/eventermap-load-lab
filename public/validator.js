export async function digest(payload){const bytes=new TextEncoder().encode(JSON.stringify(payload));return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(b=>b.toString(16).padStart(2,'0')).join('');}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export async function validateMessages({url,count=100,signal,onProgress=()=>{},createSocket=value=>new WebSocket(value),timeoutMs=2000}){
  const target=new URL(url);if(target.protocol!=='ws:'||target.hostname!=='127.0.0.1'||target.pathname!=='/lab/ws')throw Error('검증 대상은 이 PC의 로컬 샌드박스만 허용됩니다.');
  if(!Number.isSafeInteger(count)||count<1||count>1000)throw Error('메시지 수는 1–1000개입니다.');
  const result={status:'running',sent:0,acknowledged:0,duplicates:0,outOfOrder:0,payloadMismatches:0,checksumMismatches:0,schemaErrors:0,timeouts:0,rejections:[],missing:[],rttMs:[],p50:null,p95:null};
  const expected=new Map(),seen=new Set(),received=new Set();let pending=null,lastSequence=0,finished=false;
  const ws=createSocket(url);
  const completePending=value=>{if(pending){clearTimeout(pending.timer);const resolve=pending.resolve;pending=null;resolve(value);}};
  const abort=()=>{result.status='stopped';completePending(false);ws.close();};
  const message=async event=>{
    const arrival=performance.now();let data;
    try{data=JSON.parse(event.data);}catch{result.schemaErrors++;completePending(false);return;}
    if(data.type==='reject'){result.rejections.push({seq:data.seq,code:data.code,message:data.message});completePending(false);return;}
    if(data.type!=='ack'||!Number.isSafeInteger(data.seq)){result.schemaErrors++;completePending(false);return;}
    if(received.has(data.seq)){result.duplicates++;return;}received.add(data.seq);
    if(!expected.has(data.seq)){result.outOfOrder++;completePending(false);return;}
    const entry=expected.get(data.seq);let valid=true;
    if(data.seq!==lastSequence+1||data.seq!==pending?.seq){result.outOfOrder++;valid=false;}lastSequence=data.seq;
    if(JSON.stringify(data.payload)!==JSON.stringify(entry.payload)||data.clientTime!==entry.clientTime){result.payloadMismatches++;valid=false;}
    if(data.checksum!==entry.checksum||await digest(data.payload)!==entry.checksum){result.checksumMismatches++;valid=false;}
    if(finished)return;
    if(valid){seen.add(data.seq);result.acknowledged++;result.rttMs.push(arrival-entry.started);}
    completePending(valid);onProgress({...result});
  };
  ws.addEventListener('message',message);ws.addEventListener('close',()=>completePending(false));ws.addEventListener('error',()=>completePending(false));signal?.addEventListener('abort',abort,{once:true});
  try{
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('로컬 WebSocket 연결 시간 초과')),timeoutMs);
      const ready=()=>{clearTimeout(timer);resolve();},failed=()=>{clearTimeout(timer);reject(Error('로컬 WebSocket 연결 실패: 세션과 서버 상태를 확인하세요.'));};
      ws.addEventListener('open',ready,{once:true});ws.addEventListener('error',failed,{once:true});ws.addEventListener('close',failed,{once:true});if(signal?.aborted){abort();failed();}
    });
    for(let seq=1;seq<=count&&!signal?.aborted;seq++){
      const payload={text:`local-message-${seq}`,index:seq},entry={payload,clientTime:Date.now(),checksum:await digest(payload),started:performance.now()};
      if(signal?.aborted)break;
      expected.set(seq,entry);result.sent++;
      const ok=await new Promise(resolve=>{pending={seq,resolve,timer:setTimeout(()=>{result.timeouts++;completePending(false);},timeoutMs)};ws.send(JSON.stringify({type:'echo',seq,clientTime:entry.clientTime,payload,checksum:entry.checksum}));});
      if(!ok)break;if(seq<count)await sleep(100);
    }
    if(result.status!=='stopped')result.status=result.acknowledged===count?'completed':'failed';
  }catch(error){if(!signal?.aborted)throw error;result.status='stopped';}
  finally{finished=true;completePending(false);signal?.removeEventListener('abort',abort);ws.removeEventListener('message',message);ws.close();}
  result.missing=[...expected.keys()].filter(seq=>!seen.has(seq));const sorted=[...result.rttMs].sort((a,b)=>a-b);if(sorted.length){result.p50=sorted[Math.ceil(sorted.length*.5)-1];result.p95=sorted[Math.ceil(sorted.length*.95)-1];}
  if(result.status==='completed'&&(result.duplicates||result.outOfOrder||result.schemaErrors||result.payloadMismatches||result.checksumMismatches))result.status='failed';
  onProgress({...result});return result;
}
