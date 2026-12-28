import http from 'node:http';
import https from 'node:https';
import {lookup} from 'node:dns/promises';
import {isIP} from 'node:net';
export function targetUrl(value){const u=new URL(value);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.port||u.pathname!=='/'||u.search||u.hash||isIP(u.hostname)||u.hostname.startsWith('[')||!u.hostname.includes('.'))throw Error('포트·계정·경로가 없는 공개 HTTP/HTTPS 도메인을 입력하세요.');return u.origin;}
export function publicIPv4(address){if(isIP(address)!==4)return false;const [a,b,c]=address.split('.').map(Number);return !(a===0||a===10||a===127||a>=224||(a===100&&b>=64&&b<=127)||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&(b===168||b===0||b===2))||(a===198&&(b===18||b===19||(b===51&&c===100)))||(a===203&&b===0&&c===113));}
export async function resolveTarget(origin,resolver=lookup){const host=new URL(origin).hostname;const records=await resolver(host,{family:4,all:true});if(!records.length||records.some(r=>!publicIPv4(r.address)))throw Error('공개 IPv4 주소로 연결되는 도메인만 허용됩니다.');return records[0].address;}
export function pinnedFetch(address){return (url,options)=>new Promise((resolve,reject)=>{const u=new URL(url);const request=(u.protocol==='https:'?https:http).request(u,{method:'GET',signal:options.signal,headers:options.headers,lookup:(host,opts,callback)=>{if(opts.all)callback(null,[{address,family:4}]);else callback(null,address,4);}},response=>{resolve({status:response.statusCode,body:Object.assign(response,{cancel:async()=>response.destroy()})});});request.on('error',reject);request.end();});}
