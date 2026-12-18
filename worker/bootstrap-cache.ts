import type {YieldDB} from './d1-store.ts';
import type {Bootstrap} from '../src/live/types.ts';
import {acceptedReadCoverage} from '../src/protocol-data/read-coverage.ts';
// [DECISION] Retain the original one-minute verification lifetime. The shared
// cache prevents each visitor/isolate repeating the same configured-provider reads.
export function bootstrapLifetime(value:Bootstrap){return Object.keys(value.serviceErrors??{}).length?5000:60000;}
// Bump the format version when verification rules change. Provider credentials,
// registry and accepted deployment are also included in the opaque identity.
export async function bootstrapCacheKey(context:unknown){const bytes=new TextEncoder().encode(JSON.stringify(['bootstrap-v8-xiaero-global-stake-20261105',context]));return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');}
function valid(value:Bootstrap,now:number){
 const verified=Date.parse(value?.verifiedAt??'');
 return value?.registry?.chainId===8453&&acceptedReadCoverage(value.snapshot?.independentProviders,value.readCoverage)&&/^\d+$/.test(value.snapshot.block)&&/^0x[\da-f]{64}$/i.test(value.snapshot.hash)&&Number.isSafeInteger(value.snapshot.timestamp)&&value.snapshot.timestamp<=now/1000+60&&now/1000-value.snapshot.timestamp<=3600&&Number.isFinite(verified)&&verified<=now+5000&&now-verified<bootstrapLifetime(value)&&['legacyReady','oldAutoReady','liqStakingReady','sweepReady','marketRouteReady','aeroCompoundReady','newStackReady'].every(k=>typeof (value as any)[k]==='boolean');
}
// [Release B, B5] Refresh ahead. A still-valid copy with less than this much of
// its own lifetime left is served at once while one background rebuild (same
// producer, same validity check, same D1 lease, taken without waiting) replaces
// it. Only for the 60 s lifetime: a 5 s partial-verification copy always has
// less than 15 s left, so it keeps the inline retry (see PERF_RELEASE_B_TESTLOG).
export const BOOTSTRAP_REFRESH_AHEAD_MS=15000;
export function refreshAheadDue(value:Bootstrap,expiresAt:number,now:number){return bootstrapLifetime(value)>BOOTSTRAP_REFRESH_AHEAD_MS&&expiresAt>now&&expiresAt-now<BOOTSTRAP_REFRESH_AHEAD_MS;}
// [Release B, B5 review M-1] A background refresh lives only on waitUntil (about
// 30 s after the response). It must finish or give up, releasing its lease,
// inside that budget: its producer gets BOOTSTRAP_REFRESH_PRODUCE_MS, after which
// the producer's signal is aborted and the refresh throws (its `finally` deletes
// the lease). If the invocation is cut off anyway, the refresh lease has its own
// BOOTSTRAP_REFRESH_LEASE_MS lifetime, so an inline run() (40 s of polling) can
// take over. The inline run() lease keeps 90 s, unchanged.
export const BOOTSTRAP_REFRESH_PRODUCE_MS=20000,BOOTSTRAP_REFRESH_LEASE_MS=30000;
export const BOOTSTRAP_INLINE_PRODUCE_MS=25000,BOOTSTRAP_INLINE_LEASE_MS=35000;
export function createBootstrapCache(db:YieldDB,options:{now?:()=>number;sleep?:(ms:number)=>Promise<void>;maxWaitMs?:number;refreshProduceMs?:number;refreshLeaseMs?:number;inlineProduceMs?:number;inlineLeaseMs?:number}={}){
 const now=options.now??Date.now,wait=options.sleep??(ms=>new Promise(r=>setTimeout(r,ms)));
 const cached=async(key:string)=>{
  const row=await db.prepare('SELECT data,expiresAt FROM app_bootstrap_cache WHERE key=?').bind(key).first<{data:string;expiresAt:number}>();
  if(row&&row.expiresAt>now()){try{const value=JSON.parse(row.data);if(valid(value,now()))return {value:value as Bootstrap,expiresAt:row.expiresAt};}catch{/* Reverify malformed cached data. */}}
  return undefined;
 };
 const lease=(key:string,owner:string,lifetime=BOOTSTRAP_INLINE_LEASE_MS)=>db.prepare('INSERT INTO app_bootstrap_leases VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET owner=excluded.owner,expiresAt=excluded.expiresAt WHERE app_bootstrap_leases.expiresAt<=?').bind(key,owner,now()+lifetime,now()).run();
 const produceUnderLease=async(key:string,owner:string,produce:()=>Promise<Bootstrap>):Promise<Bootstrap>=>{
  try{
   const value=await produce();if(!valid(value,now()))throw Error('Fresh contract verification is unavailable.');
   const at=Date.parse(value.verifiedAt),written=await db.batch([
    db.prepare('INSERT INTO app_bootstrap_cache SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM app_bootstrap_leases WHERE key=? AND owner=? AND expiresAt>?) ON CONFLICT(key) DO UPDATE SET data=excluded.data,updatedAt=excluded.updatedAt,expiresAt=excluded.expiresAt').bind(key,JSON.stringify(value,(_,v)=>typeof v==='bigint'?v.toString():v),at,at+bootstrapLifetime(value),key,owner,now()),
    db.prepare('DELETE FROM app_bootstrap_leases WHERE key=? AND owner=?').bind(key,owner),
    db.prepare('DELETE FROM app_bootstrap_cache WHERE expiresAt<?').bind(now()-3600000),
    db.prepare('DELETE FROM app_bootstrap_leases WHERE expiresAt<=?').bind(now())
   ]);
   if((written[0] as any).meta?.changes!==1)throw Error('Contract verification lease expired.');
   return value;
  }finally{await db.prepare('DELETE FROM app_bootstrap_leases WHERE key=? AND owner=?').bind(key,owner).run();}
 };
 const boundedProduce=(produce:(signal:AbortSignal)=>Promise<Bootstrap>,ms:number,label:string)=>{
  const abort=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
  return ()=>Promise.race([produce(abort.signal),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{const error=Error(label);abort.abort(error);reject(error);},ms);})]).finally(()=>clearTimeout(timer));
 };
 return {async run(key:string,produce:(signal?:AbortSignal)=>Promise<Bootstrap>):Promise<Bootstrap>{
  const began=now(),maxWaitMs=options.maxWaitMs??40000,owner=crypto.randomUUID(),leaseMs=options.inlineLeaseMs??BOOTSTRAP_INLINE_LEASE_MS,produceMs=options.inlineProduceMs??BOOTSTRAP_INLINE_PRODUCE_MS;
  const steps=[500,500,1000,2000];
  for(let attempt=0;;attempt++){
   const hit=await cached(key);if(hit)return hit.value;
   const acquired=await lease(key,owner,leaseMs);
   if(acquired.meta.changes===1)return produceUnderLease(key,owner,boundedProduce(produce,produceMs,'Contract verification timed out.'));
   const remaining=maxWaitMs-(now()-began);
   if(remaining<=0)throw Error('Contract verification is in progress. Retry shortly.');
   await wait(Math.min(steps[Math.min(attempt,steps.length-1)],remaining));
  }
 },
 // [Release B, B5] One attempt, never waits. A shared copy that is no longer
 // due (another isolate already refreshed it) is returned as it is; otherwise
 // the lease is tried once and, if someone else holds it, nothing happens.
 async refresh(key:string,produce:(signal:AbortSignal)=>Promise<Bootstrap>):Promise<Bootstrap|undefined>{
  const hit=await cached(key);if(hit&&!refreshAheadDue(hit.value,hit.expiresAt,now()))return hit.value;
  const owner=crypto.randomUUID(),acquired=await lease(key,owner,options.refreshLeaseMs??BOOTSTRAP_REFRESH_LEASE_MS);
  if(acquired.meta.changes!==1)return undefined;
  // A late result never reaches the write: the timeout has already thrown and
  // released the lease, and the write itself requires this owner's live lease.
  return produceUnderLease(key,owner,boundedProduce(produce,options.refreshProduceMs??BOOTSTRAP_REFRESH_PRODUCE_MS,'Background contract verification timed out.'));
 }};
}
