import http from 'node:http';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {Engine,config} from './engine.mjs';
import {resolveTarget,pinnedFetch} from './transport.mjs';
import {Scenario,scenarioConfig} from './scenario.mjs';
import {LocalLab} from './lab.mjs';
export const API_VERSION=7;
export function createServer(engine=new Engine()){
const token=randomBytes(32).toString('hex');let preparing=false;const scenario=new Scenario(engine);const lab=new LocalLab();
const server=http.createServer(async(req,res)=>{
 const host=`127.0.0.1:${req.socket.localPort}`;const origin=`http://${host}`;
 res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Content-Security-Policy',`default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' ws://${host}; frame-ancestors 'none'; base-uri 'none'`);
 const json=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));};
 if(req.headers.host!==host)return json(403,{error:'허용되지 않은 호스트입니다.'});
 if(req.headers.origin&&req.headers.origin!==origin)return json(403,{error:'다른 사이트의 접근은 허용하지 않습니다.'});
 try{
 if(req.method==='GET'&&req.url==='/api/session')return json(200,{token,apiVersion:API_VERSION});
 if(req.method==='GET'&&req.url==='/api/state')return json(200,scenario.snapshot());
 if(req.method==='GET'&&req.url==='/api/lab/stats')return json(200,lab.stats());
 if(req.method==='POST'){
 const supplied=Buffer.from(req.headers['x-csrf-token']||'');const expected=Buffer.from(token);
 if(req.headers.origin!==origin||supplied.length!==expected.length||!timingSafeEqual(supplied,expected))return json(403,{error:'접근 토큰을 확인하세요. 화면을 새로고침해 주세요.'});
 let data='';for await(const chunk of req){data+=chunk;if(data.length>4096)return json(413,{error:'요청이 너무 큽니다.'});}
 if(req.url==='/api/lab/session')return json(200,lab.issue());
 if(req.url==='/api/lab/visit'){const input=JSON.parse(data);return json(200,lab.visit(input.session));}
 if(req.url==='/api/lab/login'){const input=JSON.parse(data);return json(200,lab.login(input.session,input.name));}
 if(req.url==='/api/start'||req.url==='/api/scenario'){ if(preparing||scenario.running||engine.run?.state==='running'||engine.controllers.size)throw Error('이미 실행 중입니다.'); preparing=true;try{const input=JSON.parse(data);const c=req.url==='/api/scenario'?scenarioConfig(input).stages[0]:config(input);if(c.mode==='live')engine.fetcher=pinnedFetch(await resolveTarget(c.target));return json(200,req.url==='/api/scenario'?scenario.start(input):scenario.startSingle(c));}finally{preparing=false;}}
 if(req.url==='/api/stop')return json(200,scenario.stop());
 }
 const files={'/':'index.html','/app.js':'app.js','/style.css':'style.css','/lab':'lab.html','/lab.js':'lab.js','/validator.js':'validator.js'};if(req.method==='GET'&&files[req.url]){const name=files[req.url];const body=await readFile(new URL('./public/'+name,import.meta.url));res.writeHead(200,{'Content-Type':name.endsWith('js')?'text/javascript; charset=utf-8':name.endsWith('css')?'text/css; charset=utf-8':'text/html; charset=utf-8'});return res.end(body);}json(404,{error:'찾을 수 없습니다.'});
 }catch(e){json(e.status||400,{error:e.message});}
});lab.attach(server);server.on('close',()=>scenario.stop('로컬 서버가 종료되었습니다.'));return server;}
export async function listenWithFallback(server,preferredPort=4317){
 const listen=port=>new Promise((resolve,reject)=>{
  const failed=error=>{server.off('listening',ready);reject(error);};
  const ready=()=>{server.off('error',failed);resolve();};
  server.once('error',failed);server.once('listening',ready);
  try{server.listen(port,'127.0.0.1');}catch(error){server.off('error',failed);server.off('listening',ready);reject(error);}
 });
 try{await listen(preferredPort);}catch(error){if(error.code!=='EADDRINUSE'||preferredPort===0)throw error;await listen(0);}
 return `http://127.0.0.1:${server.address().port}`;
}
function openBrowser(url){
 const command=process.platform==='win32'?'rundll32.exe':process.platform==='darwin'?'open':'xdg-open';
 const args=process.platform==='win32'?['url.dll,FileProtocolHandler',url]:[url];
 const child=spawn(command,args,{stdio:'ignore',windowsHide:true});
 child.on('error',()=>console.error(`브라우저를 자동으로 열지 못했습니다. 다음 주소를 직접 열어 주세요: ${url}`));
 child.on('exit',code=>{if(code)console.error(`브라우저에서 다음 주소를 직접 열어 주세요: ${url}`);});
 child.unref();
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
 const server=createServer();
 try{const url=await listenWithFallback(server);console.log(`Eventermap Load Lab: ${url}`);if(process.argv.includes('--open'))openBrowser(url);}
 catch(error){console.error(`로컬 서버를 시작하지 못했습니다 (${error.code||error.message}). 보안 프로그램의 localhost 접근 차단 여부를 확인한 뒤 다시 실행해 주세요.`);process.exitCode=1;}
}
