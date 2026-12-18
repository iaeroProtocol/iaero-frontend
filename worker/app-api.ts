import {createPublicClient,http,isAddress,type Address,type Transport} from 'viem';
import {base} from 'viem/chains';
import registry from '../config/base.registry.json' with {type:'json'};
import tokenFilter from '../config/spam-tokens.base.json' with {type:'json'};
import deployment from '../config/saero.deployment.json' with {type:'json'};
import {inspectBootstrap} from '../server/bootstrap.ts';
import {configuredBaseReads,canonicalReadRequest,scrubReadResponse} from '../server/read-rpc-policy.ts';
import {estimateTokenValue,valueInput,type TokenValue} from '../server/reward-value.ts';
import {loadLiqYield} from '../server/liq-yield.ts';
import {withLiqV3YieldBasis,liqYieldReadFetch} from '../server/liq-v3-yield-basis.ts';
import liqConfiguration from '../public/liq-v3-config.json' with {type:'json'};
import {checkQuoteServiceResponse,SweepQuoteError,CallerQuoteLimit} from '../server/sweep-quote.ts';
import {createReadRpcFetch,readCallUnits} from '../server/read-rpc-fetch.ts';
import {createCallerPacer,PaceExceeded,type CallerPace,type CallerPacer} from '../server/caller-pacing.ts';
import {needsContractVerification,readBoundedJson,relayBaseDisplayRead,RedirectRefusedError,TransientRpcError} from '../server/read-rpc-relay.ts';
import {BOOTSTRAP_REFRESH_LEASE_MS,bootstrapCacheKey,bootstrapLifetime,createBootstrapCache,refreshAheadDue} from './bootstrap-cache.ts';
import xiDeployment from '../public/xiaero-config.json' with {type:'json'};
import {depositManifest} from '../server/deposit-connection.ts';
import {AXIAERO_HISTORY_PATH,HistoryRequestError,parseHistoryQuery,readAxiaeroHistory} from '../server/axiaero-history.ts';
import {AXIAERO_PUBLIC_PATH,readPublicAxiaeroReport} from '../server/axiaero-public.ts';
import {createCodeCache,type CodeCacheEntry} from '../src/live/read-http-fetch.ts';

export type AppReadEnv={BASE_READ_RPC_URLS?:string;ZERO_EX_API_KEY?:string};
export const appJson=(value:unknown,status=200,headers:Record<string,string>={})=>new Response(JSON.stringify(value,(_,v)=>typeof v==='bigint'?v.toString():v),{status,headers:{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff',...headers}});
export const readApiPaths=new Set(['/api/base','/api/contracts','/api/rewards/value','/api/sweep/quote','/api/liq-yield',AXIAERO_HISTORY_PATH,AXIAERO_PUBLIC_PATH]);
// [DECISION 2026-11-13, owner] Two pacing lanes per isolate. Interactive
// /api/base reads: 300 CU/s with a 1,200-CU burst. Server-initiated reads
// (bootstrap verification, /api/liq-yield, /api/axiaero/history): the original
// 100 CU/s with a 400-CU burst, so a background verification cannot queue a
// visitor's display read. Each lane keeps its own reservations per RPC source.
// Only reservation timestamps cross Worker invocations, never pending I/O.
export type ReadLane={cuPerSecond:number;burstCu:number};
export const INTERACTIVE_LANE:ReadLane={cuPerSecond:300,burstCu:1200},BACKGROUND_LANE:ReadLane={cuPerSecond:100,burstCu:400},HISTORY_LANE:ReadLane={cuPerSecond:50,burstCu:200};
type LaneStartTimes={interactive:Map<string,number>;background:Map<string,number>;history?:Map<string,number>};
const laneStartTimes:LaneStartTimes={interactive:new Map(),background:new Map(),history:new Map()};
// [AUDIT 2026-11-17 B-H1, B-M1] Per-caller pacing, per isolate, keyed by the
// Cloudflare ingress address (IPv6 per /64; pages.ts pagesCaller). Varying
// parameters cannot defeat the caches below because the pacing counts the
// upstream work each caller causes, never cache hits:
// - ZERO_EX_PACE: upstream 0x quotes caused by /api/sweep/quote and
//   /api/rewards/value (a valuation can take two: its amount, then the
//   reference unit). 30 at once, then 1 per second (60 per minute); a call
//   waits up to 8 s for its turn (under the recorder's 12 s timeout), then 429.
//   A Portfolio with 60 reward tokens (3 requests at a time, every 60 s) or a
//   60-token sweep (4 quotes at a time) is slowed, never refused.
// - READ_PACE: Alchemy CU of each /api/base request (calls plus the 5-CU
//   Base attestation of a display read): 1,500 CU at once, then 100 CU/s
//   (6,000 CU per minute); waits up to 10 s, then 429. A connected page load is
//   about 150-300 CU, the 30 s refresh about 150 CU, a wallet flow up to about
//   1,250 CU, receipt polling about 63 CU/s (PERF_RELEASE_A/B_TESTLOG). One
//   caller can use at most a third of the 300 CU/s interactive lane, so it
//   cannot starve other visitors.
// - HISTORY_PACE: uncached /api/axiaero/history reads (each can take up to 48
//   log requests and 400 receipts): 4 at once, then 6 per minute; no queue.
//   The client reads once per wallet and then every 120 s.
export const ZERO_EX_PACE:CallerPace={perSecond:1,burst:30,maxQueueMs:8000},READ_PACE:CallerPace={perSecond:100,burst:1500,maxQueueMs:10000},HISTORY_PACE:CallerPace={perSecond:0.1,burst:4,maxQueueMs:0};
export type AppPacing={zeroEx:CallerPacer;reads:CallerPacer;history:CallerPacer};
export const createAppPacing=(options:{now?:()=>number;sleep?:(ms:number,signal?:AbortSignal|null)=>Promise<void>}={}):AppPacing=>({zeroEx:createCallerPacer(ZERO_EX_PACE,options),reads:createCallerPacer(READ_PACE,options),history:createCallerPacer(HISTORY_PACE,options)});
// The Pages handler passes this isolate-wide instance (numbers only).
export const isolatePacing=createAppPacing();
// Completed aXiAERO histories, per (account, from, to, anchor), for 60 s.
export const HISTORY_CACHE_MS=60000,HISTORY_CACHE_ENTRIES=64;
export function createReadLanes(fetcher:typeof fetch,options:{lanes?:{interactive?:ReadLane;background?:ReadLane;history?:ReadLane};startTimes?:LaneStartTimes;now?:()=>number;sleep?:(ms:number,signal?:AbortSignal|null)=>Promise<void>}={}){
 const starts=options.startTimes??laneStartTimes;
 // A fresh queue (states) per invocation; maxQueueMs, retries and the method allowlist are unchanged.
 const lane=(pace:ReadLane,startTimes:Map<string,number>)=>createReadRpcFetch({alchemyBurst:true,alchemyCuPerSecond:pace.cuPerSecond,alchemyBurstCu:pace.burstCu,fetchImpl:fetcher,states:new Map(),startTimes,maxQueueMs:15000,now:options.now,sleep:options.sleep});
 return {interactive:lane(options.lanes?.interactive??INTERACTIVE_LANE,starts.interactive),background:lane(options.lanes?.background??BACKGROUND_LANE,starts.background),history:lane(options.lanes?.history??HISTORY_LANE,starts.history??=new Map())};
}

// Completed, verified values only, at module scope: plain data, never a pending
// promise, queue, fetch response or other I/O object (Cloudflare forbids using
// another request's I/O). Each value keeps exactly its original validity rule.
// The identity is the bootstrap cache key (configured URLs, registry and
// deployments), computed once per isolate; another identity clears the values.
// `refreshing` (Release B, B5): when this isolate's one background bootstrap
// refresh started (a number only; the job itself belongs to its invocation).
export type AppReadCaches={identity?:string;boot?:{expiresAt:number;value:any};liq?:{at:number;value:any};axiaeroPublic?:{expiresAt:number;value:unknown};values:Map<string,{at:number;value:TokenValue}>;history?:Map<string,{at:number;value:unknown}>;codes?:Map<string,CodeCacheEntry>;refreshing?:number;refreshCooldownUntil?:number};
export const createAppReadCaches=():AppReadCaches=>({values:new Map(),history:new Map(),codes:new Map()});
export const isolateReadCaches=createAppReadCaches();
// The configured URLs carry provider credentials: the once-per-isolate key memo
// is held here, outside the store, so the store itself never holds them.
const keyMemo=new WeakMap<AppReadCaches,{urls:string;value:string}>();

// viem keys HTTP batches by URL and request signal. Give each bootstrap client
// its own signal so separate Worker invocations never share a pending batch.
// [B5 review M-1] A background refresh passes its own (per-refresh) abort
// signal, so a timed-out refresh cancels its queued and in-flight reads.
function bootstrapTransport(url:string,fetchFn:typeof fetch,cancel?:AbortSignal):Transport{
 const signal=cancel??new AbortController().signal;
 return options=>{
  const transport=http(url,{timeout:20000,retryCount:0,batch:{batchSize:6,wait:0},fetchFn})(options);
  return {...transport,request:(args:any,requestOptions:any)=>transport.request(args,{...requestOptions,signal:requestOptions?.signal??signal})};
 };
}

// Fetch + injected secret bindings only: no filesystem, SQLite or signing keys.
export function createAppReadApi(env:AppReadEnv,options:{fetchImpl?:typeof fetch;inspect?:(signal?:AbortSignal)=>Promise<any>;now?:()=>number;bootstrapCache?:{run:ReturnType<typeof createBootstrapCache>['run'];refresh?:ReturnType<typeof createBootstrapCache>['refresh']};waitUntil?:(task:Promise<unknown>)=>void;protocolReport?:()=>Promise<unknown>;caches?:AppReadCaches;lanes?:{interactive?:ReadLane;background?:ReadLane;history?:ReadLane};caller?:string;pacing?:AppPacing}={}){
 const fetcher=options.fetchImpl??fetch,now=options.now??Date.now,urls=configuredBaseReads(env.BASE_READ_RPC_URLS??'');
 const lanes=createReadLanes(fetcher,{lanes:options.lanes}),interactiveFetch=lanes.interactive,backgroundFetch=lanes.background,historyFetch=lanes.history;
 // Without a shared instance (tests, a single API object) pacing is per instance.
 const caller=options.caller??'unknown',pacing=options.pacing??createAppPacing({now:options.now});
 // Without a shared store or D1 cache, values live only in this instance (as before).
 const store=options.caches??createAppReadCaches(),urlsKey=JSON.stringify(urls),shared=!!options.caches||!!options.bootstrapCache;
 // The bootstrap cache key hashes about 150 KB of static configuration; it
 // depends only on the configured URLs, so it is computed once per isolate.
 const knownIdentity=()=>{if(!shared)return 'instance';const memo=keyMemo.get(store);return memo?.urls===urlsKey?memo.value:undefined;};
 async function cacheIdentity(){
  let id=knownIdentity();
  if(id===undefined){id=await bootstrapCacheKey({urls,registry,deployment,xiDeployment,tokenFilter,depositManifest});keyMemo.set(store,{urls:urlsKey,value:id});}
  if(store.identity!==id){store.identity=id;store.boot=undefined;store.liq=undefined;store.axiaeroPublic=undefined;store.refreshing=undefined;store.refreshCooldownUntil=undefined;store.values.clear();store.history?.clear();store.codes?.clear();}
  return id;
 }
 const cachedBoot=(id:string|undefined)=>id!==undefined&&store.identity===id&&store.boot&&now()<store.boot.expiresAt?store.boot.value:undefined;
 let active=0;const queue:(()=>void)[]=[];
 async function bounded<T>(run:()=>Promise<T>){if(active>=6){if(queue.length>=100)throw Error('Read service busy');await new Promise<void>(r=>queue.push(r));}else active++;try{return await run();}finally{const next=queue.shift();if(next)next();else active--;}}
 const produce=async(signal?:AbortSignal)=>{const clients=urls.map(url=>createPublicClient({chain:{...base,contracts:{...base.contracts,multicall3:{address:registry.sweep.multicall3 as Address}}},batch:{multicall:{batchSize:16384,wait:0}},transport:bootstrapTransport(url,backgroundFetch,signal),ccipRead:false}));const codeCache=createCodeCache(128,store.codes??=new Map());return options.inspect?await options.inspect(signal):await inspectBootstrap(clients as any,bounded,{codeCache});};
 // Same lifetime as before: from the proof's own verification time, never renewed by a hit.
 const kept=(result:any)=>{const verified=Date.parse(result.verifiedAt);return {expiresAt:(Number.isFinite(verified)?Math.min(now(),verified):now())+bootstrapLifetime(result),value:result};};
 // [Release B, B5] Refresh ahead. A copy served with less than 15 s of its own
 // 60 s lifetime left starts ONE background rebuild in this isolate, through
 // the shared cache's non-waiting refresh (same producer, validity check and
 // D1 lease; skipped if another isolate holds the lease). The response never
 // waits for it; a hit never extends a lifetime; a failure changes nothing, so
 // the served copy still expires at its own time. Needs waitUntil and the
 // shared cache; otherwise (tests, local server) nothing changes.
 // [B5 review M-1] Matches the refresh lease's own lifetime (bootstrap-cache.ts).
 const REFRESH_FLAG_MS=BOOTSTRAP_REFRESH_LEASE_MS,REFRESH_SKIP_COOLDOWN_MS=5000;
 function refreshAhead(id:string){
  const refresh=options.bootstrapCache?.refresh,b=store.boot,t=now();
  if(!options.waitUntil||typeof refresh!=='function'||store.identity!==id||!b||!refreshAheadDue(b.value,b.expiresAt,t))return;
  if(store.refreshing!==undefined&&t-store.refreshing<REFRESH_FLAG_MS)return;
  if(store.refreshCooldownUntil!==undefined&&t<store.refreshCooldownUntil)return;
  store.refreshing=t;
  options.waitUntil((async()=>{
   try{
    const result=await refresh(id,produce);
    if(result&&store.identity===id){const next=kept(result);if(!store.boot||next.expiresAt>store.boot.expiresAt)store.boot=next;store.refreshCooldownUntil=undefined;}
    else if(result===undefined&&store.identity===id)store.refreshCooldownUntil=now()+REFRESH_SKIP_COOLDOWN_MS;
   }
   catch{if(store.identity===id)store.refreshCooldownUntil=now()+REFRESH_SKIP_COOLDOWN_MS;/* The served copy keeps its own expiry; the next request after it rebuilds inline. */}
   finally{if(store.refreshing===t)store.refreshing=undefined;}
  })());
 }
 // This promise belongs to one invocation only; it is never stored in the store.
 let pending:Promise<any>|undefined;
 function bootstrap():Promise<any>{
  const known=knownIdentity(),hit=cachedBoot(known);if(hit){refreshAhead(known!);return Promise.resolve(hit);}
  if(!pending){
   pending=(async()=>{const id=await cacheIdentity(),again=cachedBoot(id);if(again){refreshAhead(id);return again;}const result=options.bootstrapCache?await options.bootstrapCache.run(id,produce):await produce();
    if(store.identity===id){store.boot=kept(result);refreshAhead(id);}return result;})().finally(()=>{pending=undefined;});
   // Finish the shared proof and release its lease if this visitor navigates away.
   options.waitUntil?.(pending.catch(()=>{}));
  }return pending;
 }
 async function liqBootstrap(boot:any){const budgetFetch=liqYieldReadFetch(backgroundFetch);return withLiqV3YieldBasis(boot,urls.map(url=>createPublicClient({chain:base,transport:bootstrapTransport(url,budgetFetch),ccipRead:false})),liqConfiguration);}
 async function quote(token:Address,amount:bigint,slippage=100,buyToken:Address=registry.legacy.USDC as Address,txOrigin?:Address){
  if(!env.ZERO_EX_API_KEY)throw new SweepQuoteError('QUOTE_AUTHENTICATION',503,'The quote service authentication needs attention.');
  const upstream=new URL('https://api.0x.org/swap/allowance-holder/quote');
  upstream.search=new URLSearchParams({chainId:'8453',sellToken:token,sellAmount:amount.toString(),buyToken,taker:registry.sweep.swapper,recipient:registry.sweep.swapper,slippageBps:String(slippage)}).toString();
  if(txOrigin)upstream.searchParams.set('txOrigin',txOrigin);
  try{await pacing.zeroEx.wait(caller);}catch(error){if(error instanceof PaceExceeded)throw new CallerQuoteLimit(error.retryAfterSeconds);throw error;}
  return bounded(async()=>{const r=await fetcher(upstream,{headers:{'0x-api-key':env.ZERO_EX_API_KEY!,'0x-version':'v2'},signal:AbortSignal.timeout(25000),redirect:'manual'});if(r.status>=300&&r.status<400){await r.body?.cancel();throw Error('Quote redirect refused');}const data=await readBoundedJson(r,1_000_000).catch(()=>null);checkQuoteServiceResponse(r.status,data);return data;});
 }
 const shouldFailover=(error:unknown)=>{
  if(error instanceof RedirectRefusedError)return false;
  if(error instanceof HistoryRequestError)return error.status>=500&&!error.capExceeded;
  if(error instanceof TransientRpcError||error instanceof TypeError)return true;
  if(error&&typeof error==='object'&&['AbortError','TimeoutError'].includes(String((error as {name?:unknown}).name)))return true;
  return error instanceof Error&&/http request failed|timeout|timed out|fetch failed|\b(429|500|502|503|504)\b/i.test(error.message);
 };
 async function withBaseFailover<T>(run:(url:string)=>Promise<T>):Promise<T>{
  try{return await run(urls[0]);}
  catch(error){
   if(urls.length<2||!shouldFailover(error))throw error;
   return run(urls[1]);
  }
 }
 return async(request:Request)=>{
  const url=new URL(request.url),path=url.pathname;
  const head=request.method==='HEAD';
  const reply=(data:unknown,status=200,extra:Record<string,string>={})=>{
   const res=appJson(data,status,extra);
   return head?new Response(null,{status:res.status,headers:res.headers}):res;
  };
  if(!readApiPaths.has(path))return reply({error:'Not found.'},404);
  const postOnly=path==='/api/base',getOnly=path==='/api/sweep/quote'||path==='/api/rewards/value'||path===AXIAERO_HISTORY_PATH;
  if(postOnly?request.method!=='POST':getOnly?request.method!=='GET':request.method!=='GET'&&!head)return reply({error:postOnly?'POST only.':'GET only.'},405,{allow:postOnly?'POST':getOnly?'GET':'GET, HEAD'});
  try{
   if(path==='/api/contracts'){
    const data=await bootstrap();
    if(url.searchParams.get('compact')==='1'){const {tokenFilter:_omit,...compact}=data;return reply(compact);}
    return reply(data.tokenFilter?data:{...data,tokenFilter});
   }
   if(path===AXIAERO_PUBLIC_PATH){
    const id=await cacheIdentity(),cached=store.axiaeroPublic;
    if(cached&&store.identity===id&&now()<cached.expiresAt)return reply(cached.value);
    const readPublic=(rpcUrl:string)=>readPublicAxiaeroReport(createPublicClient({chain:base,transport:http(rpcUrl,{timeout:20000,retryCount:0,batch:{batchSize:6,wait:0},fetchFn:backgroundFetch}),ccipRead:false}) as any);
    const isDegraded=(v:any)=>!!(v?.yields?.realized&&'error' in v.yields.realized);
    const at=now();let usedUrl='';
    let value=await bounded(()=>withBaseFailover(rpcUrl=>{usedUrl=rpcUrl;return readPublic(rpcUrl);}));
    if(isDegraded(value)&&urls.length>=2&&usedUrl===urls[0]){
     try{const alt=await bounded(()=>readPublic(urls[1]));if(!isDegraded(alt))value=alt;}catch{/* Keep primary degraded report for short retry TTL. */}
    }
    if(store.identity===id)store.axiaeroPublic={expiresAt:isDegraded(value)?Math.min(now()+5000,at+105000):at+60000,value};
    return reply(value);
   }
   if(path===AXIAERO_HISTORY_PATH){
    // Display-only share history for one account: fixed vault, fixed topics.
    let query;try{query=parseHistoryQuery(url.searchParams);}catch{return reply({error:'Invalid aXiAERO history request.'},400);}
    // A completed report for the same account and block range is served again
    // for 60 s; only a miss costs reads, and misses are paced per caller.
    const id=await cacheIdentity(),key=[query.account,query.from,query.to,query.after??''].join(':'),history=store.history??=new Map(),hit=history.get(key);
    if(hit&&store.identity===id&&now()-hit.at<HISTORY_CACHE_MS)return reply(hit.value);
    try{pacing.history.reserve(caller);}catch(error){if(error instanceof PaceExceeded)return reply({error:'Too many aXiAERO history reads from this connection. Retry shortly.'},429,{'retry-after':String(error.retryAfterSeconds)});throw error;}
    const at=now();
    try{
     const report=await bounded(()=>withBaseFailover(rpcUrl=>{
      const client=createPublicClient({chain:base,transport:http(rpcUrl,{timeout:20000,retryCount:0,batch:{batchSize:10,wait:0},fetchFn:historyFetch}),ccipRead:false});
      return readAxiaeroHistory((method,params)=>client.request({method,params} as any),query);
     }));
     if(store.identity===id){history.delete(key);history.set(key,{at,value:report});for(const old of history.keys()){if(history.size<=HISTORY_CACHE_ENTRIES)break;history.delete(old);}}
     return reply(report);
    }
    catch(error){if(error instanceof HistoryRequestError)return reply({error:error.message},error.status);throw error;}
   }
   if(path==='/api/liq-yield'){
    // Same 60-second rule, counted from the start of the computation; a failure is not kept,
    // and an estimated response is never served past its source expiry.
    const id=await cacheIdentity(),cached=store.liq,t=now();
    if(cached&&store.identity===id&&t-cached.at<60000&&(typeof cached.value?.readAtMs!=='number'||t-cached.value.readAtMs<105000)&&!(typeof cached.value?.sourceExpiresAtMs==='number'&&cached.value.sourceExpiresAtMs<=t))return reply(cached.value);
    const at=now(),value=await bootstrap().then(async boot=>loadLiqYield(await liqBootstrap(boot),{fetchImpl:fetcher,now:now(),protocolReport:options.protocolReport}));
    if(store.identity===id)store.liq={at,value};return reply(value);
   }
   if(path==='/api/base'){
    // Enforce a byte limit even when Content-Length is absent or misleading.
    const length=Number(request.headers.get('content-length')??0);if(length>100000)return appJson({error:'Request too large.'},413);
    const reader=request.body?.getReader();if(!reader)return appJson({error:'Missing read request.'},400);const decoder=new TextDecoder();let size=0,body='';
    try{for(;;){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.byteLength;if(size>100000){await reader.cancel();return appJson({error:'Request too large.'},413);}body+=decoder.decode(chunk.value,{stream:true});}body+=decoder.decode();}finally{reader.releaseLock();}
    let canonical:string,calls:any[];try{const parsed=JSON.parse(body);canonical=canonicalReadRequest(parsed);calls=Array.isArray(parsed)?parsed:[parsed];}catch{return appJson({error:'Only supported Base read and simulation requests are permitted.'},400);}
    // Charge this caller the request's CU (plus the display attestation) before any lane or bootstrap work.
    const display=!needsContractVerification(canonical),units=calls.reduce((sum,call)=>sum+readCallUnits(call),display?readCallUnits('eth_chainId'):0);
    try{await pacing.reads.wait(caller,units);}catch(error){if(error instanceof PaceExceeded)return appJson({error:'Read limit reached for this connection. Retry shortly.'},429,{'retry-after':String(error.retryAfterSeconds)});throw error;}
    if(display)return appJson(await bounded(()=>withBaseFailover(rpcUrl=>relayBaseDisplayRead(interactiveFetch,rpcUrl,canonical,AbortSignal.timeout(25000)))));
    await bootstrap();const reply=await bounded(()=>withBaseFailover(async rpcUrl=>{const r=await interactiveFetch(rpcUrl,{method:'POST',headers:{'content-type':'application/json'},body:canonical,signal:AbortSignal.timeout(25000),redirect:'manual'});if(r.status>=300&&r.status<400){await r.body?.cancel();throw new RedirectRefusedError('Base redirect refused');}if(r.status===429||r.status>=500){await r.body?.cancel();throw new TransientRpcError('Base unavailable');}if(!r.ok){await r.body?.cancel();throw Error('Base unavailable');}return scrubReadResponse(await readBoundedJson(r));}));return appJson(reply);
   }
   if(path==='/api/rewards/value'){
    let input;try{input=valueInput(url.searchParams);}catch{return reply({error:'Invalid reward valuation request.'},400);}
    await bootstrap();const id=await cacheIdentity(),key=input.token.toLowerCase()+':'+input.amount+':'+input.decimals,cached=store.values.get(key);
    // Never expose quote calldata or an approval as a display valuation.
    if(cached&&now()-cached.at<60000)return reply(cached.value);
    // This caller's own quote pacing is a retryable 429, never a final "unavailable" value.
    let limited:CallerQuoteLimit|undefined;const paced=(token:Address,size:bigint)=>quote(token,size).catch(error=>{if(error instanceof CallerQuoteLimit)limited??=error;throw error;});
    const at=now(),value=await estimateTokenValue(input,{usdc:registry.legacy.USDC as Address,weth:registry.legacy.WETH as Address},paced);
    if(value.source==='unavailable'&&limited)throw limited;
    // [Release B, L2] Only a successful valuation is kept (60 s, as before). An
    // `unavailable` answer (for example a brief quote outage) is final for the
    // browser that asked, so it is never served to the next request.
    if(store.identity===id){store.values.delete(key);if(value.source!=='unavailable'&&value.valueWad!==null){store.values.set(key,{at,value});if(store.values.size>1024)store.values.delete(store.values.keys().next().value!);}}
    return reply(value);
   }
   const params=url.searchParams,sellToken=params.get('sellToken')??'',sellAmount=params.get('sellAmount')??'',slippage=Number(params.get('slippageBps')),buyToken=params.get('buyToken')??registry.legacy.USDC,txOrigin=params.get('txOrigin')??undefined;
   if(txOrigin&&(!isAddress(txOrigin)||BigInt(txOrigin)===0n))return reply({error:'Invalid transaction origin.'},400);
   if(!isAddress(sellToken)||BigInt(sellToken)===0n||!isAddress(buyToken)||![registry.legacy.USDC,registry.aero.token].some(a=>a.toLowerCase()===buyToken.toLowerCase())||[registry.legacy.iAERO,registry.legacy.stiAERO,buyToken].some(a=>a.toLowerCase()===sellToken.toLowerCase())||!/^\d{1,78}$/.test(sellAmount)||BigInt(sellAmount)<=0n||BigInt(sellAmount)>=2n**256n||!Number.isInteger(slippage)||slippage<10||slippage>1000)return reply({error:'Invalid token, output, amount or slippage.'},400);
   const boot=await bootstrap();if(!boot.sweepReady)return reply({error:'The deployed reward swapper is not verified.'},503);
   if(buyToken.toLowerCase()===registry.aero.token.toLowerCase()&&!boot.aeroCompoundReady)return reply({error:'The new AERO output and compound route are not verified.'},503);
   const data=await quote(sellToken,BigInt(sellAmount),slippage,buyToken,txOrigin as Address|undefined);
   const txData=data.transaction?.data,txValue=data.transaction?.value===undefined||data.transaction?.value===null?'0':String(data.transaction.value),minBuy=data.minBuyAmount===undefined||data.minBuyAmount===null?'0':String(data.minBuyAmount);
   if(data.liquidityAvailable===false||typeof txData!=='string'||!/^0x(?:[0-9a-f]{2})+$/i.test(txData)||txData.length>131074||!isAddress(data.transaction?.to)||String(data.sellAmount)!==sellAmount||!/^\d{1,78}$/.test(String(data.buyAmount))||BigInt(data.buyAmount)<=0n||BigInt(data.buyAmount)>=2n**256n||!/^(?:0|0x0+)$/i.test(txValue)||!/^\d{1,78}$/.test(minBuy)||BigInt(minBuy)>BigInt(data.buyAmount))return reply({code:'INVALID_EXECUTABLE_QUOTE',error:'The service did not return a valid executable quote.'},422);
   if(data.sellToken&&String(data.sellToken).toLowerCase()!==sellToken.toLowerCase()||data.buyToken&&String(data.buyToken).toLowerCase()!==buyToken.toLowerCase())return reply({code:'INVALID_EXECUTABLE_QUOTE',error:'Quote tokens do not match the requested swap.'},422);
   return reply({sellToken,sellAmount,buyToken,buyAmount:String(data.buyAmount),minBuyAmount:minBuy,taker:registry.sweep.swapper,recipient:registry.sweep.swapper,transaction:{to:data.transaction.to,data:txData,value:'0'},quotedAt:now()});
  }catch(error){
   if(error instanceof SweepQuoteError)return reply({code:error.code,error:error.message},error.status,error instanceof CallerQuoteLimit?{'retry-after':String(error.retryAfterSeconds)}:{});
   return reply({error:path==='/api/rewards/value'?'Reward value is unavailable. Claims are unaffected.':path.includes('quote')?'The quote connection is temporarily unavailable. Retry later.':'Verified Base read connection unavailable. Retry later.'},503);
  }
 };
}
