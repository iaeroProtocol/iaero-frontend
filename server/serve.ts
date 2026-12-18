// Staged same-origin production adapter. Starting it does not publish anything.
import {createServer} from 'node:http';
import {readFile,stat} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {baseApiMiddleware} from './base-rpc.ts';
import {assertClientDeployment,configuredBaseReads,publicOrigin,clientAddressResolver} from './access-policy.ts';
import {touch} from '../src/restored/lib/rift/rate-limit.ts';
import {CONTENT_SECURITY_POLICY,API_CONTENT_SECURITY_POLICY,PERMISSIONS_POLICY,HSTS_HEADER} from '../worker/security-headers.ts';
const origin=publicOrigin(process.env.IAERO_PUBLIC_ORIGIN??''),historyOrigin=publicOrigin(process.env.SHARED_HISTORY_ORIGIN??'');
if(historyOrigin===origin)throw Error('The shared-history origin must be a separate service.');
configuredBaseReads(process.env.BASE_READ_RPC_URLS??'');
const root=resolve('dist');assertClientDeployment(JSON.parse(await readFile(resolve(root,'frontend-config.json'),'utf8')));
const clientAddress=clientAddressResolver(process.env.IAERO_TRUSTED_PROXY_IPS??'[]');
const api=baseApiMiddleware({publicOrigin:origin,collect:false,clientAddress}),mime:Record<string,string>={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.ico':'image/x-icon'};
const historyPaths=new Set(['/api/protocol-yield','/api/protocol-yield/summary','/api/protocol-yield/history','/api/protocol-yield/health','/api/legacy-history']),limits=new Map<string,{until:number;count:number}>();
const httpsOrigin=origin.startsWith('https://');
const server=createServer(async(req,res)=>{try{
 const url=new URL(req.url??'/','http://internal'),isApi=url.pathname.startsWith('/api/');
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
 res.setHeader('Permissions-Policy',PERMISSIONS_POLICY);res.setHeader('Content-Security-Policy',isApi?API_CONTENT_SECURITY_POLICY:CONTENT_SECURITY_POLICY);
 if(httpsOrigin)res.setHeader('Strict-Transport-Security',HSTS_HEADER);
 if(isApi){
  const host=req.headers.host??'',fetchSite=typeof req.headers['sec-fetch-site']==='string'?req.headers['sec-fetch-site'].toLowerCase():undefined;
  if(host!==new URL(origin).host||req.headers.origin&&req.headers.origin!==origin||fetchSite&&fetchSite!=='same-origin'&&fetchSite!=='none'){res.writeHead(403).end();return;}
  const key=clientAddress(req),now=Date.now(),prior=limits.get(key),bucket=!prior||prior.until<=now?{until:now+60000,count:0}:prior;
  bucket.count=Math.min(bucket.count+1,1201);touch(limits,key,bucket,5000);
  if(bucket.count>1200){res.writeHead(429,{'Retry-After':'60'}).end();return;}
  if(historyPaths.has(url.pathname)){
   if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405).end();return;}
   const reply=await fetch(new URL(url.pathname+url.search,historyOrigin),{method:req.method,signal:AbortSignal.timeout(20000),redirect:'manual'});
   if(reply.status>=300&&reply.status<400){await reply.body?.cancel();res.writeHead(502,{'Content-Type':'application/json','Cache-Control':'no-store'}).end('{"error":"History service unavailable."}');return;}
   if(req.method==='HEAD'){await reply.body?.cancel();res.writeHead(reply.status,{'Content-Type':'application/json','Cache-Control':reply.headers.get('cache-control')??'no-store'}).end();return;}
   const reader=reply.body?.getReader();let text='';
   if(reader){const decoder=new TextDecoder();let size=0;try{for(;;){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.byteLength;if(size>2_000_000){await reader.cancel();res.writeHead(502,{'Content-Type':'application/json','Cache-Control':'no-store'}).end('{"error":"History response too large."}');return;}text+=decoder.decode(chunk.value,{stream:true});}text+=decoder.decode();}finally{reader.releaseLock();}}
   else text=await reply.text();
   res.writeHead(reply.status,{'Content-Type':'application/json','Cache-Control':reply.headers.get('cache-control')??'no-store'}).end(text);return;
  }
  await api(req,res,()=>{res.writeHead(404,{'Content-Type':'application/json'}).end('{"error":"Not found"}');});return;
 }
 if(!['GET','HEAD'].includes(req.method??'')){res.writeHead(405).end();return;}
 let decoded:string;try{decoded=decodeURIComponent(url.pathname);}catch{res.writeHead(400).end();return;}
 let path=resolve(root,'.'+decoded);if(path!==root&&!path.startsWith(root+'/')||path.endsWith('.map')||decoded.includes('/.')){res.writeHead(404).end();return;}
 try{if(!(await stat(path)).isFile())path=resolve(root,'index.html');}catch{if(extname(path)){res.writeHead(404).end();return;}path=resolve(root,'index.html');}
 const body=await readFile(path);res.writeHead(200,{'Content-Type':mime[extname(path)]??'application/octet-stream','Cache-Control':path.includes('/assets/')?'public, max-age=31536000, immutable':'no-cache'});res.end(req.method==='HEAD'?undefined:body);
 }catch{if(!res.headersSent)res.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end('{"error":"Service temporarily unavailable. Retry later."}');}});
server.requestTimeout=30000;server.headersTimeout=15000;const port=Number(process.env.PORT??4320);if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid service port.');
server.listen(port,process.env.IAERO_LISTEN_HOST??'127.0.0.1',()=>console.log('Staged frontend adapter listening; no publication performed.'));
