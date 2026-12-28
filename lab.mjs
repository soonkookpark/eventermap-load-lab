import {randomBytes,createHash} from 'node:crypto';
import {WebSocketServer} from 'ws';
export const checksum=payload=>createHash('sha256').update(JSON.stringify(payload)).digest('hex');
export class LocalLab {
  constructor(clock=()=>Date.now()){
    this.clock=clock;this.sessions=new Map();this.windows=new Map();this.visits=0;this.uniqueSessions=0;this.rejected=0;this.acceptedMessages=0;this.sockets=new Set();
  }
  budget(key,max,windowMs){const now=this.clock();let value=this.windows.get(key);if(!value||now-value.started>=windowMs){value={started:now,count:0};this.windows.set(key,value);}value.count++;return value.count<=max;}
  issue(){
    const now=this.clock();for(const [key,value]of this.sessions)if(now-value.created>1800000){this.sessions.delete(key);this.windows.delete(key);}
    if(!this.budget('issue',20,60000)||this.sessions.size>=100)throw Object.assign(Error('로컬 합성 세션 발급 제한: 분당 20개, 보관 최대 100개'),{status:429});
    const token=randomBytes(32).toString('hex');this.sessions.set(token,{created:now,visited:false,loggedIn:false,x:50,y:50,connections:0});return {session:token,expiresInSeconds:1800};
  }
  session(token){const value=this.sessions.get(token);if(!value||this.clock()-value.created>1800000)throw Object.assign(Error('유효한 로컬 세션이 필요합니다.'),{status:401});return value;}
  allow(token){this.session(token);const global=this.budget('aggregate',40,1000),personal=this.budget(token,20,1000);if(!global||!personal){this.rejected++;throw Object.assign(Error(global?'세션별 제한 (초당 20회)':'전체 제한 (초당 40회)'),{status:429});}}
  visit(token){const s=this.session(token);this.allow(token);const alreadyCounted=s.visited;this.visits++;if(!alreadyCounted){s.visited=true;this.uniqueSessions++;}return {uniqueSyntheticSessions:this.uniqueSessions,acceptedVisits:this.visits,sessionAlreadyCounted:alreadyCounted};}
  login(token,name){const s=this.session(token);this.allow(token);if(typeof name!=='string'||!/^[a-zA-Z0-9_-]{1,24}$/.test(name))throw Object.assign(Error('테스트 이름은 영문·숫자·_- 1–24자입니다.'),{status:400});s.loggedIn=true;s.name=name;return {simulatedLogin:true,name};}
  stats(){return {acceptedVisits:this.visits,uniqueSyntheticSessions:this.uniqueSessions,issuedSessions:this.sessions.size,rejectedByRateLimit:this.rejected,acceptedMessages:this.acceptedMessages,limits:{sessionPerSecond:20,aggregatePerSecond:40,newSessionsPerMinute:20,maxStoredSessions:100},notice:'로컬 메모리의 합성 테스트 수치입니다. 실제 사이트 방문자 수가 아닙니다.'};}
  attach(server){
    const wss=new WebSocketServer({noServer:true,maxPayload:4096,perMessageDeflate:false});
    server.on('upgrade',(req,socket,head)=>{
      const host=`127.0.0.1:${req.socket.localPort}`;const deny=()=>{socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');socket.destroy();};
      try{if(req.headers.host!==host||req.headers.origin!==`http://${host}`)return deny();const url=new URL(req.url,`http://${host}`);if(url.pathname!=='/lab/ws')return deny();const token=url.searchParams.get('session');const session=this.session(token);if(!session.loggedIn||session.connections>=1||this.sockets.size>=10)return deny();
        wss.handleUpgrade(req,socket,head,ws=>{session.connections++;this.sockets.add(ws);let expected=1;
          ws.on('close',()=>{session.connections--;this.sockets.delete(ws);});ws.on('error',()=>{});
          ws.on('message',(bytes,binary)=>{
            let data;const reject=(code,message)=>{if(ws.readyState===1)ws.send(JSON.stringify({type:'reject',seq:Number.isSafeInteger(data?.seq)?data.seq:null,code,message}));};
            try{
              this.allow(token);if(binary)return reject('schema','텍스트 JSON 메시지만 허용합니다.');
              try{data=JSON.parse(bytes.toString());}catch{return reject('schema','유효한 JSON이 아닙니다.');}
              if(!data||!['echo','move'].includes(data.type)||!Number.isSafeInteger(data.seq)||data.seq<1||data.seq>1000||!Number.isSafeInteger(data.clientTime)||typeof data.checksum!=='string'||!data.payload||typeof data.payload!=='object'||Array.isArray(data.payload))return reject('schema','메시지 스키마가 유효하지 않습니다.');
              if(data.seq<expected)return reject('duplicate','이미 처리된 순번입니다.');if(data.seq>expected)return reject('order','예상 순번과 다릅니다.');
              if(data.checksum!==checksum(data.payload))return reject('checksum','내용 체크섬이 일치하지 않습니다.');
              if(data.type==='echo'&&(typeof data.payload.text!=='string'||data.payload.text.length>256||!Number.isSafeInteger(data.payload.index)))return reject('schema','echo 내용이 유효하지 않습니다.');
              if(data.type==='move'){
                const {x,y}=data.payload;if(!Number.isInteger(x)||!Number.isInteger(y)||x<0||x>100||y<0||y>100)return reject('movement_bounds','위치는 0–100 정수 범위여야 합니다.');
                if(Math.hypot(x-session.x,y-session.y)>10)return reject('movement_speed','한 번에 10칸보다 멀리 이동할 수 없습니다.');session.x=x;session.y=y;
              }
              expected++;this.acceptedMessages++;ws.send(JSON.stringify({type:'ack',seq:data.seq,clientTime:data.clientTime,payload:data.payload,checksum:data.checksum,serverTime:this.clock(),...(data.type==='move'?{authoritativePosition:{x:session.x,y:session.y}}:{})}));
            }catch(error){reject(error.status===429?'rate_limited':error.status===401?'session_expired':'server_error',error.message);}
          });
        });
      }catch{deny();}
    });
    server.on('close',()=>{for(const ws of this.sockets)ws.terminate();wss.close();});
    return this;
  }
}
