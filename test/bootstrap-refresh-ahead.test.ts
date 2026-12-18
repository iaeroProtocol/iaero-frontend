import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {readFile} from 'node:fs/promises';
import {Miniflare,Log,LogLevel} from 'miniflare';
import {BOOTSTRAP_REFRESH_AHEAD_MS,BOOTSTRAP_REFRESH_LEASE_MS,BOOTSTRAP_REFRESH_PRODUCE_MS,createBootstrapCache,refreshAheadDue} from '../worker/bootstrap-cache';
import {createAppReadApi,createAppReadCaches,type AppReadCaches} from '../worker/app-api';
import type {Bootstrap} from '../src/live/types';

// Release B, B5: refresh the shared verified bootstrap ahead of its expiry.
// Real local D1 (in memory, port 8881 from this agent's range; disposed after).
let mf:Miniflare,db:any;
beforeAll(async()=>{
 mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("test")}}',compatibilityDate:'2026-07-30',host:'127.0.0.1',port:8881,log:new Log(LogLevel.NONE),d1Databases:{YIELD_DB:'bootstrap-refresh-ahead'}});
 db=await mf.getD1Database('YIELD_DB');
 for(const sql of (await readFile('worker/migrations/0003_bootstrap_cache.sql','utf8')).split(/;\s*\n/).filter(s=>s.trim()))await db.exec(sql+';');
});
afterAll(async()=>{await mf?.dispose();});

const T0=1793122000000;
function proof(at:number,extra:Partial<Bootstrap>={}):Bootstrap{return {registry:{chainId:8453},snapshot:{block:'53165746',hash:'0x'+'ab'.repeat(32),timestamp:Math.floor(at/1000),independentProviders:2},verifiedAt:new Date(at).toISOString(),serviceErrors:{},legacyReady:true,oldAutoReady:true,liqStakingReady:true,sweepReady:true,marketRouteReady:true,aeroCompoundReady:true,newStackReady:false,...extra} as any;}
// Any thenable or I/O-like object in the isolate store breaks the isolation rule.
const plainData=(value:unknown,seen=new Set<unknown>()):boolean=>{if(value===null||typeof value!=='object')return typeof value!=='function';if(seen.has(value))return true;seen.add(value);if(typeof (value as any).then==='function')return false;if(value instanceof Map)return [...value.values()].every(v=>plainData(v,seen));return Object.values(value).every(v=>plainData(v,seen));};
const get=()=>new Request('https://app.example/api/contracts');
let n=0;
// One "isolate": a shared store, a clock, a controllable producer and the
// waitUntil tasks of every request (each request builds its own service, as pages.ts does).
function isolate(clock:{now:number},inspect:(signal?:AbortSignal)=>Promise<Bootstrap>,options:{waitUntil?:boolean;env?:string;store?:AppReadCaches;cache?:Parameters<typeof createBootstrapCache>[1]}={}){
 const env=options.env??(++n,`["https://b5-${n}-a.example/secret","https://b5-${n}-b.example/secret"]`),store=options.store??createAppReadCaches(),tasks:Promise<unknown>[]=[];
 const cache=createBootstrapCache(db,{now:()=>clock.now,sleep:async()=>{},...options.cache}),refresh=vi.spyOn(cache,'refresh'),run=vi.spyOn(cache,'run');
 const request=async()=>{const api=createAppReadApi({BASE_READ_RPC_URLS:env},{caches:store,bootstrapCache:cache,inspect,now:()=>clock.now,waitUntil:options.waitUntil===false?undefined:task=>{tasks.push(task);}});const r=await api(get());expect(r.status).toBe(200);return (await r.json()) as any;};
 return {env,store,tasks,cache,refresh,run,request,settle:()=>Promise.all(tasks)};
}
function held(){let release!:(v:Bootstrap)=>void,fail!:(e:unknown)=>void;const promise=new Promise<Bootstrap>((r,j)=>{release=r;fail=j;});return {promise,release,fail};}

describe('B5: when a copy is due',()=>{
 it('is due only in the last 15 s of a 60 s lifetime, never for a 5 s partial proof or an expired copy',()=>{
  const full=proof(T0),partial=proof(T0,{serviceErrors:{Sweeps:'Unavailable'}});
  expect(BOOTSTRAP_REFRESH_AHEAD_MS).toBe(15000);
  expect(refreshAheadDue(full,T0+60000,T0+45000)).toBe(false);expect(refreshAheadDue(full,T0+60000,T0+45001)).toBe(true);
  expect(refreshAheadDue(full,T0+60000,T0+59999)).toBe(true);expect(refreshAheadDue(full,T0+60000,T0+60000)).toBe(false);
  expect(refreshAheadDue(partial,T0+5000,T0+1000)).toBe(false);
 });
});

describe('B5: refresh ahead of expiry',()=>{
 it('with 10 s left serves the copy at once and starts one background rebuild, which replaces it on its own lifetime',async()=>{
  const clock={now:T0},next=held(),inspect=vi.fn(async()=>proof(clock.now)).mockImplementationOnce(async()=>proof(T0));
  const s=isolate(clock,inspect);expect((await s.request()).verifiedAt).toBe(new Date(T0).toISOString());await s.settle();expect(inspect).toHaveBeenCalledTimes(1);
  inspect.mockImplementationOnce(()=>next.promise);clock.now=T0+50000;
  // The response returns while the background rebuild is still held.
  expect((await s.request()).verifiedAt).toBe(new Date(T0).toISOString());
  await vi.waitFor(()=>expect(inspect).toHaveBeenCalledTimes(2));expect(s.refresh).toHaveBeenCalledTimes(1);expect(s.store.boot?.expiresAt).toBe(T0+60000);
  expect(plainData(s.store)).toBe(true);expect(typeof s.store.refreshing).toBe('number');
  next.release(proof(T0+50000));await s.settle();
  expect(s.store.boot?.expiresAt).toBe(T0+110000);expect(s.store.refreshing).toBeUndefined();
  expect(await db.prepare('SELECT expiresAt FROM app_bootstrap_cache WHERE key=?').bind(s.store.identity).first()).toEqual({expiresAt:T0+110000});
  clock.now=T0+65000;expect((await s.request()).verifiedAt).toBe(new Date(T0+50000).toISOString());expect(inspect).toHaveBeenCalledTimes(2);
 });
 it('starts no second rebuild for later requests, in this isolate or (through the D1 lease) in another',async()=>{
  const clock={now:T0},next=held(),inspect=vi.fn(async()=>proof(T0));
  const a=isolate(clock,inspect);await a.request();await a.settle();
  inspect.mockImplementation(()=>next.promise);clock.now=T0+50000;await a.request();await vi.waitFor(()=>expect(inspect).toHaveBeenCalledTimes(2));
  clock.now=T0+51000;expect((await a.request()).verifiedAt).toBe(new Date(T0).toISOString());
  expect(a.refresh).toHaveBeenCalledTimes(1);
  // Another isolate (own store) with the same identity: served from D1 at once, refresh skipped (lease held).
  const b=isolate(clock,inspect,{env:a.env});expect((await b.request()).verifiedAt).toBe(new Date(T0).toISOString());await b.settle();
  expect(b.refresh).toHaveBeenCalledTimes(1);await expect(b.refresh.mock.results[0].value).resolves.toBeUndefined();
  expect(inspect).toHaveBeenCalledTimes(2);expect(b.store.boot?.expiresAt).toBe(T0+60000);
  next.release(proof(T0+50000));await a.settle();expect(inspect).toHaveBeenCalledTimes(2);
 });
 it('changes nothing when the background rebuild fails: the copy expires at its original time and the next request rebuilds inline',async()=>{
  const clock={now:T0},inspect=vi.fn(async()=>proof(T0));
  const s=isolate(clock,inspect);await s.request();await s.settle();
  inspect.mockRejectedValueOnce(Error('private provider failure'));clock.now=T0+50000;
  expect((await s.request()).verifiedAt).toBe(new Date(T0).toISOString());await s.settle();
  expect(inspect).toHaveBeenCalledTimes(2);expect(s.refresh).toHaveBeenCalledTimes(1);await expect(s.refresh.mock.results[0].value).rejects.toThrow('private provider failure');
  expect(s.store.boot?.expiresAt).toBe(T0+60000);expect(s.store.refreshing).toBeUndefined();expect(JSON.stringify(s.store)).not.toContain('private provider failure');
  expect(await db.prepare('SELECT expiresAt FROM app_bootstrap_cache WHERE key=?').bind(s.store.identity).first()).toEqual({expiresAt:T0+60000});
  expect(await db.prepare('SELECT COUNT(*) n FROM app_bootstrap_leases WHERE key=?').bind(s.store.identity).first()).toEqual({n:0});
  // At its original expiry the copy is no longer served; the request waits for an inline rebuild.
  const next=held();inspect.mockImplementationOnce(()=>next.promise);clock.now=T0+60000;let done=false;
  const inline=s.request().then(v=>{done=true;return v;});await vi.waitFor(()=>expect(inspect).toHaveBeenCalledTimes(3));expect(done).toBe(false);
  next.release(proof(T0+60000));expect((await inline).verifiedAt).toBe(new Date(T0+60000).toISOString());
 });
 it('skips the refresh and serves the copy when another holder has the lease',async()=>{
  const clock={now:T0},inspect=vi.fn(async()=>proof(T0));
  const s=isolate(clock,inspect);await s.request();await s.settle();
  await db.prepare('INSERT INTO app_bootstrap_leases VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET owner=excluded.owner,expiresAt=excluded.expiresAt').bind(s.store.identity,'another-isolate',T0+200000).run();
  clock.now=T0+50000;expect((await s.request()).verifiedAt).toBe(new Date(T0).toISOString());await s.settle();
  expect(s.refresh).toHaveBeenCalledTimes(1);await expect(s.refresh.mock.results[0].value).resolves.toBeUndefined();
  expect(inspect).toHaveBeenCalledTimes(1);expect(s.store.boot?.expiresAt).toBe(T0+60000);
  expect(await db.prepare('SELECT owner FROM app_bootstrap_leases WHERE key=?').bind(s.store.identity).first()).toEqual({owner:'another-isolate'});
 });
 it('adopts a shared copy another isolate already refreshed, without rebuilding',async()=>{
  const clock={now:T0},inspect=vi.fn(async()=>proof(clock.now));
  const a=isolate(clock,inspect);await a.request();await a.settle();
  const b=isolate(clock,inspect,{env:a.env});clock.now=T0+30000;await b.request();await b.settle();
  // A fresher shared row (as another isolate's refresh would leave it).
  await db.prepare('UPDATE app_bootstrap_cache SET data=?,updatedAt=?,expiresAt=? WHERE key=?').bind(JSON.stringify(proof(T0+40000)),T0+40000,T0+100000,a.store.identity).run();
  clock.now=T0+50000;expect((await b.request()).verifiedAt).toBe(new Date(T0).toISOString());await b.settle();
  expect(inspect).toHaveBeenCalledTimes(1);expect(b.store.boot?.expiresAt).toBe(T0+100000);
 });
});

// B5 review M-1: a background refresh that never finishes must not block
// verification for long. Polling in run() advances the test clock by 500 ms.
describe('B5 review M-1: bounded background refresh',()=>{
 const polling=(clock:{now:number})=>async(ms:number)=>{clock.now+=ms;};
 it('bounds the stall after a cut-off refresh to the refresh lease (30 s, inside run()’s 40 s): no 503',async()=>{
  expect(BOOTSTRAP_REFRESH_LEASE_MS).toBe(30000);expect(BOOTSTRAP_REFRESH_PRODUCE_MS).toBe(20000);
  // Worst case: the refresh takes its lease 1 ms before the copy expires, then its
  // invocation is cut off (produce never settles, its timeout never runs, no finally).
  const scenario=async(refreshLeaseMs?:number)=>{
   const clock={now:T0},inspect=vi.fn(async()=>proof(clock.now));
   const s=isolate(clock,inspect,{cache:{sleep:polling(clock),refreshProduceMs:600000,...(refreshLeaseMs?{refreshLeaseMs}:{})}});
   await s.request();await s.settle();
   inspect.mockImplementationOnce(()=>new Promise<Bootstrap>(()=>{}));clock.now=T0+59999;
   expect((await s.request()).verifiedAt).toBe(new Date(T0).toISOString());await vi.waitFor(()=>expect(inspect).toHaveBeenCalledTimes(2));
   const lease=await db.prepare('SELECT expiresAt FROM app_bootstrap_leases WHERE key=?').bind(s.store.identity).first();
   clock.now=T0+60000;const api=createAppReadApi({BASE_READ_RPC_URLS:s.env},{caches:s.store,bootstrapCache:s.cache,inspect,now:()=>clock.now});
   const reply=await api(get());return {reply,lease,stalled:clock.now-(T0+60000),inspect};
  };
  const fixed=await scenario();
  expect(fixed.lease).toEqual({expiresAt:T0+59999+30000});
  expect(fixed.reply.status).toBe(200);expect(fixed.stalled).toBe(30000);expect(((await fixed.reply.json()) as any).verifiedAt).toBe(new Date(T0+90000).toISOString());
  // With the inline 90 s lease lifetime (the B5 commit's refresh lease) the same request times out.
  const before=await scenario(90000);expect(before.lease).toEqual({expiresAt:T0+59999+90000});expect(before.reply.status).toBe(503);expect(before.stalled).toBe(40000);
 });
 it('gives up after the produce limit while the invocation is alive: lease released, signal aborted, nothing cached, a late result never written',async()=>{
  const clock={now:T0},next=held(),signals:(AbortSignal|undefined)[]=[];
  const inspect=vi.fn(async(signal?:AbortSignal)=>{signals.push(signal);return proof(T0);});
  const s=isolate(clock,inspect,{cache:{sleep:polling(clock),refreshProduceMs:30}});await s.request();await s.settle();
  inspect.mockImplementationOnce((signal?:AbortSignal)=>{signals.push(signal);return next.promise;});clock.now=T0+50000;
  expect((await s.request()).verifiedAt).toBe(new Date(T0).toISOString());await s.settle();
  expect(signals[0]?.aborted).toBe(false);expect(signals[1]?.aborted).toBe(true);expect(String((signals[1]?.reason as Error)?.message)).toBe('Background contract verification timed out.');
  await expect(s.refresh.mock.results[0].value).rejects.toThrow('timed out');
  expect(await db.prepare('SELECT COUNT(*) n FROM app_bootstrap_leases WHERE key=?').bind(s.store.identity).first()).toEqual({n:0});
  expect(s.store.boot?.expiresAt).toBe(T0+60000);expect(s.store.refreshing).toBeUndefined();expect(JSON.stringify(s.store)).not.toContain('timed out');
  next.release(proof(T0+50000));await new Promise(r=>setTimeout(r,20));
  expect(await db.prepare('SELECT expiresAt FROM app_bootstrap_cache WHERE key=?').bind(s.store.identity).first()).toEqual({expiresAt:T0+60000});
  clock.now=T0+59999;expect((await s.request()).verifiedAt).toBe(new Date(T0).toISOString());await s.settle();
  inspect.mockImplementation(async()=>proof(clock.now));clock.now=T0+60000;expect((await s.request()).verifiedAt).toBe(new Date(T0+60000).toISOString());
 });
 it('refuses a write after the refresh lease has lapsed',async()=>{
  const clock={now:T0},cache=createBootstrapCache(db,{now:()=>clock.now,sleep:async()=>{}}),key='m1-late-write';
  await cache.run(key,async()=>proof(T0));clock.now=T0+50000;
  await expect(cache.refresh(key,async()=>{clock.now+=BOOTSTRAP_REFRESH_LEASE_MS;return proof(T0+50000);})).rejects.toThrow('Contract verification lease expired.');
  expect(await db.prepare('SELECT expiresAt FROM app_bootstrap_cache WHERE key=?').bind(key).first()).toEqual({expiresAt:T0+60000});
 });
 it('cancels the timed-out refresh’s reads on the real producer path',async()=>{
  const clock={now:T0},s=isolate(clock,async()=>proof(T0),{cache:{refreshProduceMs:50}});await s.request();await s.settle();
  const signals:(AbortSignal|null|undefined)[]=[],hanging=vi.fn((_input:unknown,init?:RequestInit)=>{signals.push(init?.signal);return new Promise<Response>(()=>{});});
  clock.now=T0+50000;
  const api=createAppReadApi({BASE_READ_RPC_URLS:s.env},{caches:s.store,bootstrapCache:s.cache,fetchImpl:hanging as unknown as typeof fetch,now:()=>clock.now,waitUntil:task=>{s.tasks.push(task);}});
  expect((await api(get())).status).toBe(200);await s.settle();
  expect(hanging).toHaveBeenCalled();expect(signals.length).toBeGreaterThan(0);expect(signals.every(signal=>signal?.aborted===true)).toBe(true);
  expect(await db.prepare('SELECT COUNT(*) n FROM app_bootstrap_leases WHERE key=?').bind(s.store.identity).first()).toEqual({n:0});
  expect(s.store.boot?.expiresAt).toBe(T0+60000);
 });
});

describe('B5: unchanged paths',()=>{
 it('rebuilds an expired copy inline, as before',async()=>{
  const clock={now:T0},inspect=vi.fn(async()=>proof(T0));
  const s=isolate(clock,inspect);await s.request();await s.settle();
  const next=held();inspect.mockImplementationOnce(()=>next.promise);clock.now=T0+60000;let done=false;
  const inline=s.request().then(v=>{done=true;return v;});await vi.waitFor(()=>expect(inspect).toHaveBeenCalledTimes(2));expect(done).toBe(false);
  next.release(proof(T0+60000));expect((await inline).verifiedAt).toBe(new Date(T0+60000).toISOString());await s.settle();
  expect(s.refresh).not.toHaveBeenCalled();
 });
 it('keeps the inline 5 s retry for a partial proof and changes nothing without waitUntil',async()=>{
  const clock={now:T0},inspect=vi.fn(async()=>proof(T0,{sweepReady:false,serviceErrors:{Sweeps:'Unavailable'}}));
  const s=isolate(clock,inspect);await s.request();clock.now=T0+1000;await s.request();clock.now=T0+4999;await s.request();await s.settle();
  expect(s.refresh).not.toHaveBeenCalled();expect(inspect).toHaveBeenCalledTimes(1);
  const plain={now:T0},quiet=vi.fn(async()=>proof(T0)),t=isolate(plain,quiet,{waitUntil:false});
  await t.request();plain.now=T0+50000;expect((await t.request()).verifiedAt).toBe(new Date(T0).toISOString());
  expect(t.refresh).not.toHaveBeenCalled();expect(quiet).toHaveBeenCalledTimes(1);
 });
});
