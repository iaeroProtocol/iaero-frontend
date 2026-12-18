import type {Address,Hash} from 'viem';
import config from '../../config/axiaero-display.json' with {type:'json'};
import {SERVER_CLOCK_SKEW_MS} from '../protocol-data/yield-freshness';
import {displayReadScope} from './display-read-scope';
import {verifyXiDeployment,AXI_ABI,type XiDeployment} from './xiaero-client';
import {costBasis,IncompleteHistory,WAD,utcTime,yieldWindowPlan,type AxiHistoryEvent,type CostBasis,type Holding,type YieldPoint,type YieldWindowPlan} from './axiaero-model';
import type {BaseClient} from './client';
import type {HistoryReport} from '../../server/axiaero-history';
import type {AxiPublicReport} from '../../server/axiaero-public';
import type {CurrentPositions} from './current-positions-read';

// Display reads only. Nothing here is used by review, approval or signing code.
type Hex=`0x${string}`;
const same=(a:unknown,b:string)=>typeof a==='string'&&a.toLowerCase()===b.toLowerCase();
const uint=(v:unknown):v is bigint=>typeof v==='bigint'&&v>=0n&&v<2n**256n;
const pair=(v:unknown):v is readonly [bigint,bigint]=>Array.isArray(v)&&v.length===2&&uint(v[0])&&uint(v[1]);
const DEPLOY_BLOCK=BigInt(config.deployment.block),FIRST_COMPOUND=BigInt(config.firstCompound.block),WEEK_SECONDS=config.yieldWindowSeconds;

// The display is bound to the reviewed vault address. A different deployment
// shows nothing rather than applying this vault's history to another contract.
// The vault runtime itself is proven against the deployment's code hash at
// every snapshot (verifyXiDeployment 'vaultCash').
export function axiaeroConfigured(d:XiDeployment|undefined):d is XiDeployment{
 return !!d&&d.chainId===config.chainId&&same(d.vault,config.vault)&&same(d.core,config.core);
}

export type AxiSnapshot={block:bigint;blockHash:Hash;timestamp:number;at:number;perShare:{receipts:bigint;usdc:bigint};account?:Holding&{address:Address};accountError?:string};
// One pinned block: the conversion price and (if connected)
// the wallet's shares and their current redeem value.
export async function readAxiaeroSnapshot(client:BaseClient,d:XiDeployment,user?:Address):Promise<AxiSnapshot>{
 if(!axiaeroConfigured(d))throw Error('The aXiAERO display does not match the current staking deployment.');
 const scope=await displayReadScope(client),c=scope.client,b=scope.block;
 // Vault and USDC runtime proofs at the same block as every value below.
 await verifyXiDeployment(c,d,'vaultCash');
 const get=(address:Address,abi:readonly unknown[],functionName:string,args:readonly unknown[]=[])=>c.readContract({address,abi,functionName,args,blockNumber:b.number} as any) as Promise<unknown>;
 const [perShare,shares]=await Promise.allSettled([
  get(d.vault,AXI_ABI,'previewRedeem',[WAD]),user?get(d.vault,AXI_ABI,'balanceOf',[user]):Promise.resolve(undefined)
 ]);
 if(perShare.status!=='fulfilled'||!pair(perShare.value))throw Error('The aXiAERO conversion price is unavailable.');
 // An empty vault answers (0, 0), though a new wrap mints 1:1: no price to show (outside review BSX1112-I04).
 if(perShare.value[0]===0n&&perShare.value[1]===0n)throw Error('The aXiAERO conversion price is unavailable: the vault has no shares.');
 let account:AxiSnapshot['account'],accountError:string|undefined;
 if(user){
  const value=shares.status==='fulfilled'&&uint(shares.value)?shares.value===0n?[0n,0n] as const:await get(d.vault,AXI_ABI,'previewRedeem',[shares.value]).catch(()=>undefined):undefined;
  if(shares.status==='fulfilled'&&uint(shares.value)&&pair(value))account={address:user,shares:shares.value,receipts:value[0],usdc:value[1]};
  else accountError='Your aXiAERO balance or redeem value is unavailable.';
 }
 const timestamp=Number(b.timestamp);
 await c.getBlock({blockNumber:b.number});
 return {block:b.number,blockHash:b.hash!,timestamp,at:scope.at,perShare:{receipts:perShare.value[0],usdc:perShare.value[1]},account,accountError};
}

// The same snapshot from the provider's shared current-position frame: one
// pinned block whose header was rechecked after every value, where the vault
// and USDC runtimes, links and units (the facts of verifyXiDeployment
// 'vaultCash') held. Its block number and hash are the frame's, so the profit
// history must reproduce the share balance at exactly that block and hash.
// The same rules as readAxiaeroSnapshot apply to the conversion price and the
// account; undefined means the frame does not carry the card's facts.
export function axiSnapshotFromPositions(data:CurrentPositions,d:XiDeployment):AxiSnapshot|undefined{
 const o=data.axiaero;
 if(!o||!axiaeroConfigured(d)||!/^0x[\da-f]{64}$/i.test(data.blockHash??''))return undefined;
 if(!pair(o.perShare))throw Error('The aXiAERO conversion price is unavailable.');
 if(o.perShare[0]===0n&&o.perShare[1]===0n)throw Error('The aXiAERO conversion price is unavailable: the vault has no shares.');
 const account=uint(o.shares)&&uint(o.receipts)&&uint(o.usdc)?{address:data.address,shares:o.shares,receipts:o.receipts,usdc:o.usdc}:undefined;
 return {block:data.block,blockHash:data.blockHash,timestamp:data.timestamp,at:data.at,perShare:{receipts:o.perShare[0],usdc:o.perShare[1]},account,accountError:account?undefined:'Your aXiAERO balance or redeem value is unavailable.'};
}

type Header={number:bigint;timestamp:number;hash:Hash};
async function header(client:BaseClient,number:bigint):Promise<Header>{
 const block=await client.getBlock({blockNumber:number});
 const timestamp=Number(block.timestamp);
 if(block.number!==number||!Number.isSafeInteger(timestamp)||!/^0x[\da-f]{64}$/i.test(block.hash??''))throw Error('A historical Base header is unavailable.');
 return {number,timestamp,hash:block.hash!};
}
// Last block at or before the target time (so a window from it is at least
// as long as intended), from block timestamps only. Illinois false position:
// block times change from 2 s to 200 ms inside the range, which stalls plain
// interpolation; halving the retained side keeps it converging quickly.
export async function blockAtOrBefore(client:BaseClient,target:number,low:Header,high:Header,reads=24):Promise<Header>{
 let a=low,b=high,fa=a.timestamp-target,fb=b.timestamp-target,side=0;
 if(fa>0||fb<=0)throw Error('The yield window is outside the observed history.');
 for(let i=0;i<reads&&target-a.timestamp>120&&b.number-a.number>1n;i++){
  const span=b.number-a.number;
  let guess=a.number+BigInt(Math.round(Number(span)*(-fa)/(fb-fa)));
  if(guess<=a.number)guess=a.number+1n;if(guess>=b.number)guess=b.number-1n;
  const h=await header(client,guess),fh=h.timestamp-target;
  if(fh<=0){a=h;fa=fh;if(side===-1)fb/=2;side=-1;}else{b=h;fb=fh;if(side===1)fa/=2;side=1;}
 }
 if(target-a.timestamp>900)throw Error('The 7-day window start could not be located.');
 return a;
}

async function sharePoint(client:BaseClient,d:XiDeployment,at:Header):Promise<YieldPoint>{
 const value=await client.readContract({address:d.vault,abi:AXI_ABI,functionName:'previewRedeem',args:[WAD],blockNumber:at.number});
 if(!pair(value)||value[0]===0n)throw Error('The historical share value is unavailable.');
 const again=await header(client,at.number);if(again.hash.toLowerCase()!==at.hash.toLowerCase())throw Error('The historical header changed.');
 return {block:at.number,timestamp:at.timestamp,receipts:value[0],usdc:value[1]};
}
export type WeekStart={block:bigint;timestamp:number;perShare:{receipts:bigint;usdc:bigint}};
let firstCache:{key:string;point:YieldPoint}|undefined,weekCache:{key:string;value:WeekStart}|undefined,pendingPublic:Promise<AxiInsight>|undefined;
let backoff=new Map<string,{failures:number;retryAt:number;confirmation?:string}>();
export function resetAxiaeroCaches(){firstCache=undefined;weekCache=undefined;pendingPublic=undefined;histories.clear();backoff=new Map();}
const defaultPublicFetch:HistoryFetch=(u,i)=>fetch(u,i);
const browserPublicFetch=():HistoryFetch|undefined=>typeof window!=='undefined'&&/^https?:$/.test(window.location?.protocol??'')?defaultPublicFetch:undefined;
export function parsePublicAxiReport(value:unknown,d:XiDeployment,now=Date.now()):AxiInsight{
 const r=value as AxiPublicReport,bad=()=>Error('The public aXiAERO response is invalid.');
 const num=(v:unknown):v is string=>typeof v==='string'&&/^\d{1,78}$/.test(v);
 if(!r||r.version!==1||r.chainId!==8453||!same(r.vault,d.vault)||!same(r.core,d.core))throw bad();
 const s=r.snapshot;
 if(!s||!num(s.block)||!/^0x[\da-f]{64}$/i.test(s.blockHash??'')||!Number.isSafeInteger(s.timestamp)||!Number.isSafeInteger(s.at)||s.at>now+SERVER_CLOCK_SKEW_MS||now-s.at>120000||!s.perShare||!num(s.perShare.receipts)||!num(s.perShare.usdc))throw bad();
 const receipts=BigInt(s.perShare.receipts),usdc=BigInt(s.perShare.usdc);
 if(receipts===0n&&usdc===0n)throw Error('The aXiAERO conversion price is unavailable: the vault has no shares.');
 const snapshot:AxiSnapshot={block:BigInt(s.block),blockHash:s.blockHash,timestamp:s.timestamp,at:s.at,perShare:{receipts,usdc}};
 const plan=yieldWindowPlan(snapshot.timestamp,config.firstCompound.timestamp,WEEK_SECONDS);
 let realized:YieldWindows['realized'];
 if(plan.kind!=='none'&&r.yields?.realized){
  if('point' in r.yields.realized){
   const p=r.yields.realized.point;
   if(!p||!num(p.block)||!Number.isSafeInteger(p.timestamp)||!num(p.receipts)||!num(p.usdc)||BigInt(p.receipts)===0n)throw bad();
   const point:YieldPoint={block:BigInt(p.block),timestamp:p.timestamp,receipts:BigInt(p.receipts),usdc:BigInt(p.usdc)};
   if(plan.kind==='week'&&(snapshot.timestamp-point.timestamp<WEEK_SECONDS||snapshot.timestamp-point.timestamp>WEEK_SECONDS+900))throw bad();
   realized={point};
  }else if('error' in r.yields.realized&&typeof r.yields.realized.error==='string'&&r.yields.realized.error.length<200){
   realized={error:r.yields.realized.error};
  }else throw bad();
 }
 return {snapshot,yields:{plan,...(realized?{realized}:{})}};
}
export async function fetchPublicAxiaero(d:XiDeployment,fetcher:HistoryFetch=defaultPublicFetch,timeoutMs=15000):Promise<AxiInsight>{
 const run=async()=>{
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
   const response=await fetcher('/api/axiaero/public',{cache:'no-store',signal:controller.signal});
   if(!response.ok)throw Error('The public aXiAERO display is unavailable.');
   return parsePublicAxiReport(await response.json(),d);
  }finally{clearTimeout(timer);}
 };
 if(fetcher===defaultPublicFetch||fetcher===fetch){
  if(!pendingPublic)pendingPublic=run().finally(()=>{pendingPublic=undefined;});
  return pendingPublic;
 }
 return run();
}
async function firstCompoundHeader(client:BaseClient){
 const h=await header(client,FIRST_COMPOUND);
 if(h.hash.toLowerCase()!==config.firstCompound.blockHash||h.timestamp!==config.firstCompound.timestamp)throw Error('The first compound block could not be verified.');
 return h;
}
async function firstCompoundPoint(client:BaseClient,d:XiDeployment){
 const key=d.vault.toLowerCase();
 if(firstCache?.key===key)return firstCache.point;
 const point=await sharePoint(client,d,await firstCompoundHeader(client));firstCache={key,point};return point;
}
// The vault's value per share at the last block at or before 7 days before
// the snapshot (from 7 days after the first compound). Reused while the
// window stays within [7 days, 7 days + 15 minutes].
async function weekStart(client:BaseClient,d:XiDeployment,snap:Pick<AxiSnapshot,'block'|'timestamp'|'blockHash'>,publicFetcher?:HistoryFetch):Promise<WeekStart>{
 const key=d.vault.toLowerCase(),target=snap.timestamp-WEEK_SECONDS,cached=weekCache?.key===key?weekCache.value:undefined;
 if(cached&&snap.timestamp-cached.timestamp>=WEEK_SECONDS&&snap.timestamp-cached.timestamp<=WEEK_SECONDS+900)return cached;
 if(target<config.firstCompound.timestamp)throw Error('The 7-day window predates compounding.');
 if(publicFetcher){
  try{
   const pub=await fetchPublicAxiaero(d,publicFetcher);
   if(pub.yields.realized&&'point' in pub.yields.realized){
    const pt=pub.yields.realized.point;
    if(snap.timestamp-pt.timestamp>=WEEK_SECONDS&&snap.timestamp-pt.timestamp<=WEEK_SECONDS+900){
     const value={block:pt.block,timestamp:pt.timestamp,perShare:{receipts:pt.receipts,usdc:pt.usdc}};
     weekCache={key,value};return value;
    }
   }
  }catch{/* Fall back to direct block search below. */}
 }
 const at=await blockAtOrBefore(client,target,await firstCompoundHeader(client),{number:snap.block,timestamp:snap.timestamp,hash:snap.blockHash});
 const p=await sharePoint(client,d,at),value={block:at.number,timestamp:at.timestamp,perShare:{receipts:p.receipts,usdc:p.usdc}};
 weekCache={key,value};return value;
}
const message=(error:unknown,fallback:string)=>error instanceof Error&&error.message.length<200?error.message:fallback;
export type YieldWindows={plan:YieldWindowPlan;realized?:{point:YieldPoint}|{error:string}};
// Measured yield only: growth since the first compound (not annualised) until
// 7 days of compounding exist, then the last 7 days. The forecast is the
// site's staking yield estimate and is not read here.
export async function readYieldWindows(client:BaseClient,d:XiDeployment,snap:AxiSnapshot,options:{publicFetcher?:HistoryFetch}={}):Promise<YieldWindows>{
 const plan=yieldWindowPlan(snap.timestamp,config.firstCompound.timestamp,WEEK_SECONDS);
 if(plan.kind==='none')return {plan};
 try{
  if(plan.kind==='growth')return {plan,realized:{point:await firstCompoundPoint(client,d)}};
  const week=await weekStart(client,d,snap,options.publicFetcher);
  return {plan,realized:{point:{block:week.block,timestamp:week.timestamp,...week.perShare}}};
 }catch(error){return {plan,realized:{error:message(error,'The share value history is unavailable.')}};}
}

export class HistoryChanged extends Error{}
export class HistoryPending extends Error{}
class SnapshotMismatch extends Error{}
const historyKinds=new Set(['wrap','redeem','transferIn','transferOut']);
// Strict shape check of the server's history response for this exact query.
export function parseHistoryReport(value:unknown,query:{account:Address;from:bigint;to:bigint}):{toBlockHash:Hash;toTimestamp:number;events:AxiHistoryEvent[]}{
 const r=value as HistoryReport,bad=()=>Error('The aXiAERO history response is invalid.');
 const num=(v:unknown)=>typeof v==='string'&&/^\d{1,78}$/.test(v);
 if(!r||r.version!==1||r.chainId!==8453||!same(r.vault,config.vault)||!same(r.account,query.account)||r.fromBlock!==query.from.toString()||r.toBlock!==query.to.toString()||!/^0x[\da-f]{64}$/i.test(r.toBlockHash??'')||!Number.isSafeInteger(r.toTimestamp)||!Array.isArray(r.events))throw bad();
 let last=-1n,lastIndex=-1;
 const events=r.events.map(e=>{
  if(!e||!historyKinds.has(e.kind)||!num(e.block)||!Number.isSafeInteger(e.logIndex)||e.logIndex<0||!/^0x[\da-f]{64}$/i.test(e.transaction??'')||!num(e.shares)||!num(e.receipts)||!num(e.usdc)||!/^0x[\da-f]{40}$/i.test(e.counterparty??''))throw bad();
  const block=BigInt(e.block);
  if(block<query.from||block>query.to||block<last||block===last&&e.logIndex<=lastIndex)throw bad();
  last=block;lastIndex=e.logIndex;
  return {kind:e.kind,block,logIndex:e.logIndex,transaction:e.transaction as Hex,shares:BigInt(e.shares),receipts:BigInt(e.receipts),usdc:BigInt(e.usdc),counterparty:e.counterparty as Hex};
 });
 return {toBlockHash:r.toBlockHash,toTimestamp:r.toTimestamp,events};
}
export type HistoryFetch=(url:string,init:RequestInit)=>Promise<Response>;
export async function fetchAxiaeroHistory(query:{account:Address;from:bigint;to:bigint;after?:Hash},fetcher:HistoryFetch=(u,i)=>fetch(u,i),timeoutMs=30000){
 const params=new URLSearchParams({account:query.account,from:query.from.toString(),to:query.to.toString(),...(query.after?{after:query.after}:{})});
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
 try{
  const response=await fetcher('/api/axiaero/history?'+params,{cache:'no-store',signal:controller.signal});
  if(response.status===409)throw new HistoryChanged('The aXiAERO history changed while it was read.');
  if(response.status===425)throw new HistoryPending('The aXiAERO history is catching up with Base.');
  if(!response.ok)throw Error('The aXiAERO history is unavailable.');
  return parseHistoryReport(await response.json(),query);
 }catch(error){if(controller.signal.aborted)throw Error('The aXiAERO history read timed out.');throw error;}
 finally{clearTimeout(timer);}
}

export type ProfitReady={state:'ready';asOfBlock:bigint;asOfTimestamp:number;holding:Holding;basis:CostBasis;fetchedAt:number;retained?:boolean};
export type ProfitResult=ProfitReady|{state:'none';asOfBlock:bigint;asOfTimestamp:number}|{state:'unavailable';reason:string};
type HistoryState={through:bigint;throughHash:Hash;events:AxiHistoryEvent[];fetchedAt:number;confirmation?:string;shares:bigint;result:Exclude<ProfitResult,{state:'unavailable'}>};
const histories=new Map<string,HistoryState>();
// The account's full share history is read once, then extended block range by
// block range. It must reproduce the share balance at the snapshot block, or
// the profit is unavailable (never a partial number). A failed read backs off
// per wallet: 10 minutes, doubling to an hour, so a failing wallet never
// repeats a full-range scan on every poll. Only a reorged continuation anchor
// (409) justifies a full re-read while an anchored extension is possible.
export async function readAxiaeroProfit(snap:AxiSnapshot,d:XiDeployment,confirmation?:string,options:{now?:number;fetcher?:HistoryFetch}={}):Promise<ProfitResult>{
 const account=snap.account;if(!account)return {state:'unavailable',reason:snap.accountError??'Connect a wallet on Base to see your profit.'};
 const now=options.now??Date.now(),key=d.vault.toLowerCase()+':'+account.address.toLowerCase(),known=histories.get(key),wait=backoff.get(key);
 const unchanged=!!known&&known.confirmation===confirmation&&known.shares===account.shares;
 // A provider behind the cached block: keep the cached result, never re-scan.
 if(known&&snap.block<known.through)return unchanged?known.result:{state:'unavailable',reason:'Waiting for Base to reach your latest history.'};
 if(known&&unchanged&&now-known.fetchedAt<config.historyRefreshMs)return known.result;
 const kept=()=>known&&unchanged&&now-known.fetchedAt<config.historyRetainMs?known.result.state==='ready'?{...known.result,retained:true}:known.result:undefined;
 // A new confirmed transaction allows one attempt inside the back-off.
 if(wait&&now<wait.retryAt&&wait.confirmation===confirmation)return kept()??{state:'unavailable',reason:'Your aXiAERO history is unavailable. Next attempt after '+utcTime(Math.ceil(wait.retryAt/1000))+'.'};
 const complete=(events:AxiHistoryEvent[],hash:Hash)=>{
  if(hash.toLowerCase()!==snap.blockHash.toLowerCase())throw new SnapshotMismatch('The aXiAERO history was read at a different block.');
  const basis=costBasis(events);
  if(basis.shares!==account.shares)throw new IncompleteHistory('The aXiAERO history does not reproduce your share balance.');
  return basis;
 };
 const full=async()=>{const r=await fetchAxiaeroHistory({account:account.address,from:DEPLOY_BLOCK,to:snap.block},options.fetcher);return {events:r.events,basis:complete(r.events,r.toBlockHash)};};
 const incremental=!!known&&snap.block>known.through;
 try{
  let read:{events:AxiHistoryEvent[];basis:CostBasis};
  if(known&&snap.block===known.through&&known.shares===account.shares)read={events:known.events,basis:complete(known.events,known.throughHash)};
  else if(known&&incremental){
   try{const r=await fetchAxiaeroHistory({account:account.address,from:known.through+1n,to:snap.block,after:known.throughHash},options.fetcher),events=[...known.events,...r.events];read={events,basis:complete(events,r.toBlockHash)};}
   catch(error){if(!(error instanceof HistoryChanged))throw error;histories.delete(key);read=await full();}
  }else read=await full();
  const result:HistoryState['result']=read.events.length?{state:'ready',asOfBlock:snap.block,asOfTimestamp:snap.timestamp,holding:{shares:account.shares,receipts:account.receipts,usdc:account.usdc},basis:read.basis,fetchedAt:now}:{state:'none',asOfBlock:snap.block,asOfTimestamp:snap.timestamp};
  histories.delete(key);histories.set(key,{through:snap.block,throughHash:snap.blockHash,events:read.events,fetchedAt:now,confirmation,shares:account.shares,result});
  if(histories.size>8)histories.delete(histories.keys().next().value!);
  backoff.delete(key);
  return result;
 }catch(error){
  // Not-yet-served blocks and a tip disagreement on an anchored extension are
  // cheap to retry at the next poll. Everything else backs off.
  const transient=error instanceof HistoryPending||incremental&&error instanceof SnapshotMismatch;
  if(!transient){const failures=(wait?.failures??0)+1;backoff.set(key,{failures,retryAt:now+Math.min(config.historyBackoffMs*2**(failures-1),config.historyBackoffMaxMs),confirmation});}
  // An extension that does not reproduce the balance: re-read in full, after the back-off.
  if(incremental&&error instanceof IncompleteHistory)histories.delete(key);
  // A complete earlier result stays visible, with its own block, for a while,
  // unless the wallet has since confirmed a transaction or its balance changed.
  return kept()??{state:'unavailable',reason:error instanceof IncompleteHistory?'Your aXiAERO history could not be read completely.':error instanceof Error&&error.message.startsWith('The aXiAERO')?error.message:'Your aXiAERO history is unavailable.'};
 }
}

export type AxiInsight={snapshot:AxiSnapshot;yields:YieldWindows;profit?:ProfitResult};
export async function loadAxiaeroInsight(client:BaseClient,d:XiDeployment,user?:Address,confirmation?:string,options:{publicFetcher?:HistoryFetch}={}):Promise<AxiInsight>{
 const publicFetcher=options.publicFetcher??browserPublicFetch();
 if(!user&&publicFetcher&&axiaeroConfigured(d)){
  try{
   const pub=await fetchPublicAxiaero(d,publicFetcher);
   if(pub.yields.plan.kind==='week'&&pub.yields.realized&&'point' in pub.yields.realized){
    const pt=pub.yields.realized.point;
    weekCache={key:d.vault.toLowerCase(),value:{block:pt.block,timestamp:pt.timestamp,perShare:{receipts:pt.receipts,usdc:pt.usdc}}};
   }
   publishAxiaeroRate(d.vault,{perShare:pub.snapshot.perShare,block:pub.snapshot.block,at:pub.snapshot.at});
   return pub;
  }catch{/* Fall back to direct on-chain display read below. */}
 }
 return insightFrom(client,d,await readAxiaeroSnapshot(client,d,user),!!user,confirmation,{publicFetcher});
}
// The card's figures from the shared frame instead of its own snapshot read.
export async function loadAxiaeroInsightFromPositions(client:BaseClient,d:XiDeployment,data:CurrentPositions,confirmation?:string,options:{fetcher?:HistoryFetch;publicFetcher?:HistoryFetch}={}):Promise<AxiInsight>{
 const snapshot=axiSnapshotFromPositions(data,d);
 if(!snapshot)throw Error('The aXiAERO display does not match the current staking deployment.');
 return insightFrom(client,d,snapshot,true,confirmation,{...options,publicFetcher:options.publicFetcher??browserPublicFetch()});
}
async function insightFrom(client:BaseClient,d:XiDeployment,snapshot:AxiSnapshot,connected:boolean,confirmation?:string,options:{fetcher?:HistoryFetch;publicFetcher?:HistoryFetch}={}):Promise<AxiInsight>{
 const [yields,profit]=await Promise.all([
  readYieldWindows(client,d,snapshot,{publicFetcher:options.publicFetcher}),
  connected?readAxiaeroProfit(snapshot,d,confirmation,options):Promise.resolve(undefined)
 ]);
 publishAxiaeroRate(d.vault,{perShare:snapshot.perShare,block:snapshot.block,at:snapshot.at});
 return {snapshot,yields,profit};
}

// Latest conversion price for compact notes next to aXiAERO balances.
export type AxiRate={perShare:{receipts:bigint;usdc:bigint};block:bigint;at:number};
const rates=new Map<string,AxiRate>(),listeners=new Set<()=>void>();
export function publishAxiaeroRate(vault:string,rate:AxiRate){
 const previous=rates.get(vault.toLowerCase());if(previous&&previous.block>rate.block)return;
 rates.set(vault.toLowerCase(),rate);listeners.forEach(listener=>listener());
}
export const subscribeAxiaeroRate=(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};};
export const axiaeroRate=(vault:string|undefined)=>vault?rates.get(vault.toLowerCase()):undefined;
