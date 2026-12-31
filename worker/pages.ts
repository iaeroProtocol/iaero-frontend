// Cloudflare Pages advanced mode: frontend APIs use read-only bindings. The
// scheduled recorder is deployed separately, against the same persistent D1.
import history from './index.ts';
import type {YieldDB} from './d1-store.ts';
import {createAppReadApi,appJson,readApiPaths,isolateReadCaches,isolatePacing,type AppReadEnv} from './app-api.ts';
import {yieldPosition} from '../server/yield-engine.ts';
import {createBootstrapCache} from './bootstrap-cache.ts';
import {GET as holdings} from '../server/rift-holdings.ts';
import {rateKey,touch} from '../src/restored/lib/rift/rate-limit.ts';
import {applySecurityHeaders,HSTS_HEADER} from './security-headers.ts';

export type PagesEnv=AppReadEnv&{ASSETS:{fetch:(request:Request)=>Promise<Response>};YIELD_DB:YieldDB;COLLECTOR_ENABLED?:string;APP_ALLOWED_ORIGINS?:string};
const historyPaths=new Set(['/api/protocol-yield','/api/protocol-yield/summary','/api/protocol-yield/history','/api/protocol-yield/health','/api/legacy-history']);
// [AUDIT 2026-11-17 B-H1, B-M2] The four relays to the retained October deployment
// (/api/0x/quote, /api/stats, /api/prices/token and the /api/spam-report POST) are
// removed: no current page calls them, and /api/0x/quote forwarded every query
// parameter to 0x with the production key. They now answer 404 like any unknown
// route. The recorder's quote fallback uses the validated /api/sweep/quote.
export function configuredAppOrigins(raw:string){
 try{const values=JSON.parse(raw);if(!Array.isArray(values)||!values.length||values.length>16)throw Error();return new Set(values.map(v=>{const u=new URL(v),h=u.hostname.toLowerCase().replace(/\.$/,'');if(u.protocol!=='https:'||u.username||u.password||u.pathname!=='/'||u.search||u.hash||h==='localhost'||h.endsWith('.localhost')||/^(127|0|10)\./.test(h)||/^192\.168\./.test(h)||/^169\.254\./.test(h)||/^172\.(1[6-9]|2[0-9]|3[01])\./.test(h)||h.startsWith('['))throw Error();return u.origin;}));}catch{throw Error('Public application origins are not configured.');}
}
// Cloudflare supplies cf-connecting-ip at its ingress. X-Forwarded-For and
// client-supplied copies on a plain/local Request never establish identity.
export function pagesCaller(request:Request){
 const ip=(request as Request&{cf?:unknown}).cf?request.headers.get('cf-connecting-ip'):null;
 if(!ip||ip.length>64||!/^([\da-f:]+|(?:\d{1,3}\.){3}\d{1,3})$/i.test(ip))return 'unknown';
 return rateKey(ip);
}
// Hashed /assets/* files only (owner incident, 17 Nov 2026): a request for a file this deployment does not have
// must never get the SPA's index.html. During a deploy an edge still on the previous deployment answered the new
// module URLs with index.html (200 text/html) under the immutable /assets/* cache header; Cloudflare kept it and
// Chrome showed a blank page. A miss is now a plain 404 that nothing caches, so a refresh recovers. A real asset
// keeps its year-long immutable caching (content-hashed names) whether or not _headers reaches this response.
function notFound(https=false):Response{
 const headers=new Headers({'content-type':'text/plain; charset=utf-8','cache-control':'no-store'});
 applySecurityHeaders(headers,{https,api:true});
 return new Response('Not found',{status:404,headers});
}
export function hashedAsset(res:Response,https=false):Response{
 const type=(res.headers.get('content-type')??'').toLowerCase();
 if(res.status===404||type.startsWith('text/html')){void res.body?.cancel().catch(()=>{});return notFound(https);}
 if(res.status!==200&&res.status!==206&&res.status!==304)return res;
 const out=new Response(res.status===304?null:res.body,res);
 out.headers.delete('access-control-allow-origin');
 if(res.status!==304)out.headers.set('cache-control','public, max-age=31536000, immutable');
 out.headers.set('x-content-type-options','nosniff');
 out.headers.set('x-frame-options','DENY');out.headers.set('referrer-policy','strict-origin-when-cross-origin');
 if(https)out.headers.set('strict-transport-security',HSTS_HEADER);
 return out;
}
// [AUDIT 2026-11-17 D extra] Any other path whose last segment has a file
// extension (/favicon.ico, /fonts/missing.woff2, /apple-touch-icon.png, ...)
// is a missing file when Pages answers it with the SPA page: a 404 nobody
// caches. _routes.json (scripts/build-pages.mjs) sends only such paths here:
// every real file outside /assets is excluded there, so it is served exactly
// as before. A real file that does reach this function passes unchanged.
// .html paths keep the page (index.html is the only HTML file).
export function staticFile(path:string,res:Response,https=false):Response{
 const type=(res.headers.get('content-type')??'').toLowerCase();
 if(res.status===404||(res.status===200||res.status===206)&&type.startsWith('text/html')&&!/\.html?$/i.test(path)){void res.body?.cancel().catch(()=>{});return notFound(https);}
 return res;
}
export const hasFileExtension=(path:string)=>/\.[^/]*$/.test(path.slice(path.lastIndexOf('/')+1));
// Apex (iaero.finance) serves the dedicated "What is iAERO?" landing page at /
// and /index.html; www.iaero.finance canonicalizes to https://iaero.finance/.
// App deep links on the apex (e.g. /portfolio, /earn) still 301 to app.iaero.finance
// with the same path and query. /api/* and /assets/* are never redirected.
// Not exported: workerd accepts only handlers (functions, objects with fetch) as named exports of the main module.
const APEX_HOST='iaero.finance',WWW_APEX_HOST='www.iaero.finance',APEX_ORIGIN='https://iaero.finance',APP_ORIGIN='https://app.iaero.finance';
const isRootPage=(pathname:string)=>pathname==='/'||pathname==='/index.html';
const isLandingPath=(pathname:string)=>pathname==='/landing'||pathname==='/landing.html';
async function fetchLandingAsset(request:Request,url:URL,env:PagesEnv):Promise<Response>{
 const init:RequestInit={method:request.method,headers:request.headers};
 const res=await env.ASSETS.fetch(new Request(new URL('/landing.html',url),init));
 // Cloudflare Pages Pretty URLs redirects /landing.html -> /landing (308);
 // follow one same-origin asset redirect internally so / serves 200 directly.
 if(res.status===301||res.status===302||res.status===307||res.status===308){
  const loc=res.headers.get('location');
  if(loc){
   const target=new URL(loc,url);
   if(target.origin===url.origin){
    void res.body?.cancel().catch(()=>{});
    return env.ASSETS.fetch(new Request(target,init));
   }
  }
 }
 return res;
}
export function apexRedirect(request:Request,url:URL):Response|undefined{
 const apex=url.hostname===APEX_HOST,www=url.hostname===WWW_APEX_HOST;
 if(!apex&&!www||request.method!=='GET'&&request.method!=='HEAD'||url.pathname.startsWith('/api/')||url.pathname.startsWith('/assets/'))return undefined;
 if(hasFileExtension(url.pathname)&&!/\.html?$/i.test(url.pathname))return undefined;
 const headers=(location:string)=>({location,'cache-control':'public, max-age=3600','x-content-type-options':'nosniff',...(url.protocol==='https:'?{'strict-transport-security':HSTS_HEADER}:{})});
 if(apex&&isRootPage(url.pathname))return undefined;
 if((apex&&isLandingPath(url.pathname))||(www&&(isRootPage(url.pathname)||isLandingPath(url.pathname)))){
  return new Response(null,{status:301,headers:headers(APEX_ORIGIN+'/'+url.search)});
 }
 return new Response(null,{status:301,headers:headers(APP_ORIGIN+url.pathname+url.search)});
}
function withDocumentSecurity(res:Response,https:boolean,cacheControl?:string):Response{
 if(res.status===304||res.status>=300&&res.status<400)return res;
 const headers=new Headers(res.headers);
 headers.delete('access-control-allow-origin');
 if(cacheControl)headers.set('cache-control',cacheControl);
 applySecurityHeaders(headers,{https});
 return new Response(res.body,{status:res.status,statusText:res.statusText,headers});
}
export function createPagesHandler(options:{readApi?:ReturnType<typeof createAppReadApi>;holdings?:typeof holdings;history?:typeof history.fetch}={}){
 const limits=new Map<string,{until:number;count:number}>();
 return async(request:Request,env:PagesEnv,ctx?:{waitUntil:(task:Promise<unknown>)=>void})=>{
  const url=new URL(request.url),https=url.protocol==='https:';if(!url.pathname.startsWith('/api/')){
   const moved=apexRedirect(request,url);if(moved)return moved;
   if(url.pathname.endsWith('.map')||url.pathname.includes('/.'))return notFound(https);
   if(url.pathname.startsWith('/assets/'))return hashedAsset(await env.ASSETS.fetch(request),https);
   if(url.hostname===APEX_HOST&&isRootPage(url.pathname)&&(request.method==='GET'||request.method==='HEAD')){
    return withDocumentSecurity(await fetchLandingAsset(request,url,env),https,'no-cache');
   }
   if(isLandingPath(url.pathname)&&(request.method==='GET'||request.method==='HEAD')){
    return withDocumentSecurity(await fetchLandingAsset(request,url,env),https,'no-cache');
   }
   if(hasFileExtension(url.pathname)){
    const reply=staticFile(url.pathname,await env.ASSETS.fetch(request),https);
    return /\.html?$/i.test(url.pathname)?withDocumentSecurity(reply,https):reply;
   }
   return withDocumentSecurity(await env.ASSETS.fetch(request),https);
  }
  const apiReply=(reply:Response)=>{
   const headers=new Headers(reply.headers);headers.delete('access-control-allow-origin');applySecurityHeaders(headers,{https,api:true});
   if(request.method==='HEAD')void reply.body?.cancel().catch(()=>{});
   return new Response(request.method==='HEAD'?null:reply.body,{status:reply.status,headers});
  };
  try{
   const origins=configuredAppOrigins(env.APP_ALLOWED_ORIGINS??''),fetchSite=request.headers.get('sec-fetch-site')?.toLowerCase();
   if(!origins.has(url.origin)||request.headers.has('origin')&&request.headers.get('origin')!==url.origin||fetchSite&&fetchSite!=='same-origin'&&fetchSite!=='none')return apiReply(appJson({error:'Same-origin application requests only.'},403));
   const caller=pagesCaller(request),now=Date.now(),prior=limits.get(caller),bucket=!prior||prior.until<=now?{until:now+60000,count:0}:prior;bucket.count=Math.min(bucket.count+1,1201);touch(limits,caller,bucket,5000);if(bucket.count>1200)return apiReply(appJson({error:'Read limit reached. Retry shortly.'},429,{'retry-after':'60'}));
   let reply:Response;
   if(historyPaths.has(url.pathname))reply=await (options.history??history.fetch)(request,env);
   else if(url.pathname==='/api/rift/holdings'){
    if(request.method!=='GET')return apiReply(appJson({error:'GET only.'},405,{allow:'GET'}));
    const read=Object.assign(new Request(request.url,{headers:{'x-forwarded-for':caller}}),{nextUrl:url});reply=await (options.holdings??holdings)(read);
   }else if(readApiPaths.has(url.pathname)){
    // Worker invocations must not share pending I/O, queues or fetch promises.
    // The D1 cache shares completed public verification data across requests;
    // isolateReadCaches keeps only completed, verified values in this isolate.
    const service=options.readApi??createAppReadApi(env,{caches:isolateReadCaches,pacing:isolatePacing,caller,bootstrapCache:createBootstrapCache(env.YIELD_DB),protocolReport:async()=>{const row=await env.YIELD_DB.prepare('SELECT data FROM yield_reports WHERE position=?').bind(yieldPosition).first<{data:string}>();if(!row)throw Error('Protocol income is unavailable.');return JSON.parse(row.data);},waitUntil:ctx?task=>ctx.waitUntil(task):undefined});reply=await service(request);
   }else return apiReply(appJson({error:'Not found.'},404));
   return apiReply(reply);
  }catch{return apiReply(appJson({error:'Application read services are temporarily unavailable. Retry later.'},503));}
 };
}
export default {fetch:createPagesHandler()};
