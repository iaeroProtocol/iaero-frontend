import {afterEach,describe,it,expect,vi} from 'vitest';
import registry from '../config/base.registry.json';
import {createAppReadApi,createAppReadCaches,isolateReadCaches,type AppReadCaches} from '../worker/app-api';
import {readFileSync} from 'node:fs';

// Release A, item 2: completed, verified values at module scope.
const env={BASE_READ_RPC_URLS:'["https://first.example/private-read","https://second.example/private-read"]',ZERO_EX_API_KEY:'private-quote-credential'};
const T0=Date.parse('2026-11-13T08:00:00Z');
const proof=(at:number,extra:Record<string,unknown>={})=>({registry:{...registry,chainId:8453},snapshot:{block:'123',hash:'0x'+'ab'.repeat(32),timestamp:Math.floor(at/1000),independentProviders:1},verifiedAt:new Date(at).toISOString(),serviceErrors:{},legacyReady:true,oldAutoReady:true,liqStakingReady:false,sweepReady:true,marketRouteReady:true,aeroCompoundReady:false,newStackReady:false,metrics:{},...extra});
const get=(path:string)=>new Request('https://app.example'+path);
const quote=()=>Response.json({sellToken:registry.legacy.WETH,buyToken:registry.legacy.USDC,sellAmount:'1000000000000000000',buyAmount:'2500000000',transaction:{to:registry.sweep.swapper,data:'0x1234',value:'0'}});
// Any thenable or I/O-like object anywhere in the store breaks the isolation rule.
function plainData(value:unknown,seen=new Set<unknown>()):boolean{
 if(value===null||typeof value!=='object')return typeof value!=='function';
 if(seen.has(value))return true;seen.add(value);
 if(typeof (value as any).then==='function'||value instanceof Response||value instanceof Request||(typeof ReadableStream!=='undefined'&&value instanceof ReadableStream))return false;
 if(value instanceof Map)return [...value.entries()].every(([k,v])=>plainData(k,seen)&&plainData(v,seen));
 return Object.values(value).every(v=>plainData(v,seen));
}
afterEach(()=>vi.restoreAllMocks());

describe('isolate-wide verified bootstrap',()=>{
 it('serves a completed proof to a later invocation without another verification',async()=>{
  let now=T0;const store=createAppReadCaches(),inspect=vi.fn(async()=>proof(now));
  const first=createAppReadApi(env,{caches:store,inspect,now:()=>now});
  expect((await first(get('/api/contracts'))).status).toBe(200);
  now+=30000;
  const second=createAppReadApi(env,{caches:store,inspect,now:()=>now});
  const reply=await second(get('/api/contracts'));expect(reply.status).toBe(200);
  expect(((await reply.json()) as any).verifiedAt).toBe(new Date(T0).toISOString());
  expect(inspect).toHaveBeenCalledTimes(1);expect(plainData(store)).toBe(true);
 });
 it('never shares a pending verification: a concurrent invocation runs its own',async()=>{
  let release!:(v:unknown)=>void;const held=new Promise(r=>release=r),store=createAppReadCaches();
  const slow=vi.fn(async()=>held),fast=vi.fn(async()=>proof(T0));
  const first=createAppReadApi(env,{caches:store,inspect:slow,now:()=>T0}),second=createAppReadApi(env,{caches:store,inspect:fast,now:()=>T0});
  const pending=first(get('/api/contracts'));
  await new Promise(r=>setTimeout(r,0));
  // Nothing about the held request is visible to other invocations.
  expect(plainData(store)).toBe(true);expect(store.boot).toBeUndefined();
  expect((await second(get('/api/contracts'))).status).toBe(200);expect(fast).toHaveBeenCalledTimes(1);
  release(proof(T0));expect((await pending).status).toBe(200);expect(plainData(store)).toBe(true);
 });
 it('keeps the original lifetime: 60 s from verification, never renewed by a hit',async()=>{
  let now=T0;const store=createAppReadCaches(),inspect=vi.fn(async()=>proof(now));
  await createAppReadApi(env,{caches:store,inspect,now:()=>now})(get('/api/contracts'));
  now=T0+59999;await createAppReadApi(env,{caches:store,inspect,now:()=>now})(get('/api/contracts'));expect(inspect).toHaveBeenCalledTimes(1);
  now=T0+60000;await createAppReadApi(env,{caches:store,inspect,now:()=>now})(get('/api/contracts'));expect(inspect).toHaveBeenCalledTimes(2);
 });
 it('does not extend an older shared proof: expiry counts from its verifiedAt',async()=>{
  let now=T0;const store=createAppReadCaches(),shared={run:vi.fn(async()=>proof(T0-50000) as any)};
  await createAppReadApi(env,{caches:store,bootstrapCache:shared,now:()=>now})(get('/api/contracts'));
  now=T0+9999;await createAppReadApi(env,{caches:store,bootstrapCache:shared,now:()=>now})(get('/api/contracts'));expect(shared.run).toHaveBeenCalledTimes(1);
  now=T0+10000;await createAppReadApi(env,{caches:store,bootstrapCache:shared,now:()=>now})(get('/api/contracts'));expect(shared.run).toHaveBeenCalledTimes(2);
 });
 it('retries a partial verification after five seconds, as before',async()=>{
  let now=T0;const store=createAppReadCaches(),inspect=vi.fn(async()=>proof(now,{sweepReady:false,serviceErrors:{Sweeps:'Unavailable'}}));
  await createAppReadApi(env,{caches:store,inspect,now:()=>now})(get('/api/contracts'));
  now+=4999;await createAppReadApi(env,{caches:store,inspect,now:()=>now})(get('/api/contracts'));expect(inspect).toHaveBeenCalledTimes(1);
  now+=1;await createAppReadApi(env,{caches:store,inspect,now:()=>now})(get('/api/contracts'));expect(inspect).toHaveBeenCalledTimes(2);
 });
 it('does not keep a failed verification or reuse an expired one after a failure',async()=>{
  let now=T0;const store=createAppReadCaches(),inspect=vi.fn().mockResolvedValueOnce(proof(T0)).mockRejectedValueOnce(Error('private endpoint')).mockResolvedValueOnce(proof(T0+60001));
  expect((await createAppReadApi(env,{caches:store,inspect,now:()=>now})(get('/api/contracts'))).status).toBe(200);
  now=T0+60001;const failed=await createAppReadApi(env,{caches:store,inspect,now:()=>now})(get('/api/contracts'));
  expect(failed.status).toBe(503);expect(await failed.text()).not.toContain('private endpoint');expect(store.boot?.expiresAt).toBe(T0+60000);
  expect((await createAppReadApi(env,{caches:store,inspect,now:()=>now})(get('/api/contracts'))).status).toBe(200);expect(inspect).toHaveBeenCalledTimes(3);
 });
 it('computes the bootstrap cache key once per isolate and clears values for another identity',async()=>{
  const digest=vi.spyOn(crypto.subtle,'digest'),store=createAppReadCaches(),keys:string[]=[],shared={run:vi.fn(async(key:string)=>{keys.push(key);return proof(T0) as any;})};
  for(let i=0;i<3;i++)await createAppReadApi(env,{caches:store,bootstrapCache:shared,now:()=>T0+i*61000})(get('/api/contracts'));
  expect(digest).toHaveBeenCalledTimes(1);expect(new Set(keys).size).toBe(1);expect(keys[0]).toMatch(/^[a-f0-9]{64}$/);
  const other={...env,BASE_READ_RPC_URLS:'["https://third.example/private-read","https://second.example/private-read"]'};
  await createAppReadApi(other,{caches:store,bootstrapCache:shared,now:()=>T0+200000})(get('/api/contracts'));
  expect(digest).toHaveBeenCalledTimes(2);expect(keys.at(-1)).not.toBe(keys[0]);expect(store.identity).toBe(keys.at(-1));
  expect(JSON.stringify(store)).not.toContain('private-read');
 });
 it('keeps separate stores for separate services (the default instance store is unchanged)',async()=>{
  const inspect=vi.fn(async()=>proof(T0));
  await createAppReadApi(env,{inspect,now:()=>T0})(get('/api/contracts'));await createAppReadApi(env,{inspect,now:()=>T0})(get('/api/contracts'));
  expect(inspect).toHaveBeenCalledTimes(2);
 });
});

describe('isolate-wide display values',()=>{
 it('keeps /api/liq-yield for 60 s from the start of its computation, across invocations',async()=>{
  let now=T0;const store=createAppReadCaches(),inspect=vi.fn(async()=>proof(now));
  const read=async()=>(await (await createAppReadApi(env,{caches:store,inspect,now:()=>now})(get('/api/liq-yield'))).json()) as any;
  const first=await read();expect(first.status).toBe('unavailable');expect(first.readAtMs).toBe(T0);
  now=T0+59999;expect((await read()).readAtMs).toBe(T0);
  now=T0+60000;expect((await read()).readAtMs).toBe(T0+60000);
  expect(plainData(store)).toBe(true);
 });
 it('does not keep a failed /api/liq-yield computation',async()=>{
  const store=createAppReadCaches(),inspect=vi.fn().mockRejectedValueOnce(Error('down')).mockResolvedValue(proof(T0));
  expect((await createAppReadApi(env,{caches:store,inspect,now:()=>T0})(get('/api/liq-yield'))).status).toBe(503);expect(store.liq).toBeUndefined();
  expect((await createAppReadApi(env,{caches:store,inspect,now:()=>T0})(get('/api/liq-yield'))).status).toBe(200);expect(store.liq?.at).toBe(T0);
 });
 it('keeps a reward valuation for 60 s across invocations, then quotes again',async()=>{
  let now=T0;const store=createAppReadCaches(),fetchImpl=vi.fn(async()=>quote()),inspect=vi.fn(async()=>proof(now));
  const path='/api/rewards/value?'+new URLSearchParams({token:registry.legacy.WETH,amount:'1000000000000000000',decimals:'18'});
  const read=async()=>(await (await createAppReadApi(env,{caches:store,inspect,fetchImpl:fetchImpl as any,now:()=>now})(get(path))).json()) as any;
  const first=await read();expect(first.valueWad).toBeTruthy();const calls=fetchImpl.mock.calls.length;
  now=T0+30000;expect(await read()).toEqual(first);expect(fetchImpl.mock.calls.length).toBe(calls);
  now=T0+60000;await read();expect(fetchImpl.mock.calls.length).toBeGreaterThan(calls);
  expect(plainData(store)).toBe(true);expect(JSON.stringify(store,(_,v)=>typeof v==='bigint'?v.toString():v)).not.toContain(env.ZERO_EX_API_KEY);
 });
});

// Release B, L2: only successful valuations are kept.
it('never keeps an unavailable reward valuation; a successful one keeps its 60 s rule',async()=>{
 let now=T0,down=true;const store=createAppReadCaches(),inspect=vi.fn(async()=>proof(now)),fetchImpl=vi.fn(async()=>down?new Response('busy',{status:503}):quote());
 const path='/api/rewards/value?'+new URLSearchParams({token:registry.legacy.WETH,amount:'1000000000000000000',decimals:'18'});
 const read=async()=>(await (await createAppReadApi(env,{caches:store,inspect,fetchImpl:fetchImpl as any,now:()=>now})(get(path))).json()) as any;
 const first=await read();expect(first).toMatchObject({source:'unavailable',valueWad:null});expect(store.values.size).toBe(0);
 down=false;now=T0+1000;const second=await read();expect(second.source).toBe('quote');expect(second.valueWad).toBeTruthy();
 const calls=fetchImpl.mock.calls.length;now=T0+60999;expect(await read()).toEqual(second);expect(fetchImpl.mock.calls.length).toBe(calls);
 now=T0+61000;await read();expect(fetchImpl.mock.calls.length).toBeGreaterThan(calls);
 // A later outage does not replace or extend the earlier successful value either.
 down=true;now=T0+130000;expect((await read()).source).toBe('unavailable');expect(store.values.size).toBe(0);
});

it('uses one module-level store in the deployed Pages handler',()=>{
 const source=readFileSync(new URL('../worker/pages.ts',import.meta.url),'utf8');
 expect(source).toContain('caches:isolateReadCaches');expect(isolateReadCaches.values).toBeInstanceOf(Map);
 const store:AppReadCaches=isolateReadCaches;expect(plainData(store)).toBe(true);
});
