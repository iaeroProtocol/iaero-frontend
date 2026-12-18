// D-M3 (17 Nov 2026 full website audit): "Load shared history" fetched the
// whole ledger (331 sequential pages, ~126 MB, 53.5 s). The explorer now loads
// every claim and only the recent observations a date needs, newest first,
// with bounded concurrency; each figure equals the whole-history figure.
// Runs against the real recorder worker and a local D1, seeded in the
// production shape: observations, aligned window ENDs recorded ~25 min late,
// week-start boundaries recorded a week late, and rowid gaps.
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {Miniflare} from 'miniflare';
import {readFile,mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {YieldDB} from '../worker/d1-store';
import worker from '../worker/index';
import {yieldPosition} from '../server/yield-engine';
import {exportProtocolHistory} from '../src/protocol-data/api';
import {expectedYieldPosition} from '../src/protocol-data/identity';
import {WEEK,type YieldClaim,type YieldSnapshot} from '../src/protocol-data/yield-model';
import {HISTORY_CONCURRENCY,historyDateCoverage,latestHistoryEnd,loadSnapshotsBack,openSharedHistory,sharedHistoryWindow} from '../src/protocol-data/history-window';
import {defaultHistoryDate,historicalYieldView,historyLoadFraction} from '../src/live/yield-history-explorer';

const USDC='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',H='0x'+'11'.repeat(32),M='0x'+'22'.repeat(20),DAY=86400,RUN=4*3600,DAYS=40;
const T0=1791504000,RATE=10000n,createdAt=new Date(T0*1000).toISOString(),chainIds=[8453];
const claimTimes=Array.from({length:DAYS},(_,d)=>T0+d*DAY+43200+11);
const lastClaim=(t:number)=>claimTimes.filter(c=>c<=t).at(-1)??T0;
const pending=(t:number)=>RATE*BigInt(t-lastClaim(t));
const asset=(t:number)=>({chainId:8453,token:USDC,amount:pending(t).toString(),decimals:6,symbol:'USDC',valueUsdcWad:(pending(t)*10n**12n).toString()});
const market=(at:number)=>({block:String(at),observedAt:at-10,aeroPriceUsdcWad:'430000000000000000',iaeroPegWad:'840000000000000000',iaeroPriceUsdcWad:'361200000000000000',iaeroTotalSupply:(6000000n*10n**18n).toString(),iaeroDecimals:18,xiaeroTotalStaked:(4000000n*10n**18n).toString(),xiaeroCore:M,stakersBps:8000,errors:[]});
const snapshot=(id:string,timestamp:number,recordedAt:number,complete:boolean,end=false):YieldSnapshot=>({id,timestamp,recordedAt,backingAero:'4853405556766722419772530',tvlUsdcWad:'2000000000000000000000000',assets:[asset(timestamp)],pendingComplete:complete,...(complete?{observedComplete:true,observationProviders:{8453:2}}:{}),chains:[8453],errors:[],...(end?{iaeroMarket:market(timestamp)}:{})});
const claim=(t:number,i:number):YieldClaim=>({id:'claim:'+i,chainId:8453,block:String(t),blockHash:H,timestamp:t,transactionHash:'0x'+i.toString(16).padStart(64,'0'),logIndex:i,manager:M,recipient:M,token:USDC,amount:pending(t-1).toString(),decimals:6,symbol:'USDC',kind:'fees',programId:null,valueUsdcWad:(pending(t-1)*10n**12n).toString(),valuation:'exact-usdc',providers:2});

let mf:Miniflare,db:YieldDB,last=0,runs=0;
beforeAll(async()=>{
 mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("local D1 test")}}',compatibilityDate:'2026-07-30',d1Databases:{YIELD_DB:'audit-fix-history'},d1Persist:await mkdtemp(join(tmpdir(),'iaero-history-'))});
 db=await mf.getD1Database('YIELD_DB') as unknown as YieldDB;
 const sql=(await Promise.all(['0001_yield.sql','0002_claim_assessments.sql'].map(f=>readFile('worker/migrations/'+f,'utf8')))).join('\n');for(const statement of sql.split(/;\s*\n/).filter(s=>s.trim()))await db.exec(statement+';');
 const insert=(position:string,s:YieldSnapshot)=>db.prepare('INSERT INTO yield_snapshots VALUES(?,?,?,?)').bind(position,s.id,s.timestamp,JSON.stringify(s));
 const statements=[];let c=0;
 // Recorder runs every 4 h, appending in recording order; another position's rows leave rowid gaps.
 for(let r=T0+RUN;r<=T0+DAYS*DAY;r+=RUN,runs++){
  const end=r-1500;
  statements.push(insert(yieldPosition,snapshot('observation:'+r,r-1000,r*1000,false)),insert(yieldPosition,snapshot('observed-aligned:'+end,end,r*1000,true,true)));
  if(end-WEEK>T0)statements.push(insert(yieldPosition,snapshot('observed-boundary:'+(end-WEEK),end-WEEK,r*1000+5,true)));
  if(runs%7===3)statements.push(insert('another-position',snapshot('other:'+r,r,r*1000,false)));
  for(;c<claimTimes.length&&claimTimes[c]<=r;c++)statements.push(db.prepare('INSERT INTO yield_claims VALUES(?,?,?,?)').bind(yieldPosition,'claim:'+c,claimTimes[c],JSON.stringify(claim(claimTimes[c],c))));
  last=r;
 }
 statements.push(db.prepare('INSERT INTO yield_meta VALUES(?,?,?)').bind(yieldPosition,1,JSON.stringify({8453:{block:String(last),hash:H,timestamp:last,fromBlock:'0',providers:2,complete:true,gauges:[]}})));
 await db.batch(statements as any);
},60000);
afterAll(async()=>{await mf?.dispose();});

type Log={urls:URL[];inFlight:number;maxInFlight:number};
const recorder=(log:Log,onResponse?:()=>void):typeof fetch=>(async(url:any,init?:RequestInit)=>{
 const u=new URL(String(url),'https://public.test');log.urls.push(u);log.inFlight++;log.maxInFlight=Math.max(log.maxInFlight,log.inFlight);
 try{await new Promise(r=>setTimeout(r,2));init?.signal?.throwIfAborted();return await worker.fetch(new Request(u),{YIELD_DB:db} as any);}finally{log.inFlight--;onResponse?.();}
}) as typeof fetch;
const newLog=():Log=>({urls:[],inFlight:0,maxInFlight:0});
const day=(t:number)=>new Date(t*1000).toISOString().slice(0,10);
const view=(ledger:any,date:string)=>historicalYieldView(ledger,date,createdAt,chainIds,true,30);

describe('D-M3: bounded shared-history loading',()=>{
 it('serves the same position the client expects',()=>{expect(expectedYieldPosition).toBe(yieldPosition);});
 it('shows the newest date from a fraction of the requests, at most four at a time, with figures identical to the whole history',async()=>{
  const fullLog=newLog(),full=await exportProtocolHistory(recorder(fullLog));
  expect(full.snapshots.length).toBeGreaterThan(300);
  const log=newLog(),progress:number[]=[];
  const state=await openSharedHistory({fetcher:recorder(log)});
  const w=await loadSnapshotsBack(state,st=>latestHistoryEnd(st)!-WEEK,{fetcher:recorder(log),onProgress:p=>progress.push(historyLoadFraction(p))});
  expect(w.complete).toBe(false);
  expect(log.urls.length).toBeLessThan(fullLog.urls.length*0.6);
  expect(log.maxInFlight).toBeLessThanOrEqual(HISTORY_CONCURRENCY);expect(log.maxInFlight).toBeGreaterThan(1);
  expect(progress.at(-1)).toBe(1);expect(progress.every((p,i)=>i===0||p>=0)).toBe(true);
  // Every claim is loaded in full; snapshots only from the recent range.
  expect(w.ledger.claims).toEqual(full.claims);expect(w.ledger.snapshots.length).toBeLessThan(full.snapshots.length*0.6);
  const newest=day(Math.max(...full.snapshots.map((s:YieldSnapshot)=>s.timestamp)));
  // Only the oldest page (from the first response) is no basis for the default date.
  expect(defaultHistoryDate(sharedHistoryWindow(await openSharedHistory({fetcher:recorder(newLog())})))).toBe('');
  expect(defaultHistoryDate(w)).toBe(newest);
  const coverage=historyDateCoverage(w,newest,chainIds);expect(coverage).toMatchObject({rows:true,rates:true});
  const shown=view(w.ledger,newest);expect(shown).toEqual(view(full,newest));
  expect(shown.rate!.earned).toBeGreaterThan(0);expect(shown.rate!.received).toBeGreaterThan(0);expect(shown.rows.some(r=>r.claims>0)).toBe(true);
  // Every date the window claims to cover matches the whole history exactly.
  let rates=0;
  for(let t=T0;t<=last;t+=DAY){const date=day(t),c=historyDateCoverage(w,date,chainIds);if(c.rows){const a=view(w.ledger,date),b=view(full,date);expect(a.point).toEqual(b.point);expect(a.rows).toEqual(b.rows);if(c.rates){rates++;expect(a).toEqual(b);}}}
  expect(rates).toBeGreaterThanOrEqual(1);
  // An older date is labelled as needing older history, never estimated.
  const older=day(last-12*DAY);expect(historyDateCoverage(w,older,chainIds).rates).toBe(false);
  await loadSnapshotsBack(state,st=>latestHistoryEnd(st)!-3*WEEK,{fetcher:recorder(log)});
  const extended=sharedHistoryWindow(state);expect(historyDateCoverage(extended,older,chainIds).rates).toBe(true);expect(view(extended.ledger,older)).toEqual(view(full,older));
 },60000);
 it('rebuilds the whole export, in the same order, when loaded to the beginning',async()=>{
  const full=await exportProtocolHistory(recorder(newLog())),state=await openSharedHistory({fetcher:recorder(newLog())});
  const w=await loadSnapshotsBack(state,()=>-Infinity,{fetcher:recorder(newLog())});
  expect(w.complete).toBe(true);expect(w.coveredAfter).toBe(-Infinity);
  expect(w.ledger.snapshots).toEqual(full.snapshots);expect(w.ledger.claims).toEqual(full.claims);expect(w.ledger.cursors).toEqual(full.cursors);
 },60000);
 it('accepts a development recorder that answers with the whole ledger in one response',async()=>{
  let calls=0;const whole={version:1,position:expectedYieldPosition,claims:[],snapshots:[],cursors:{}};
  const fetcher=(async()=>{calls++;return new Response(JSON.stringify(whole));}) as unknown as typeof fetch;
  const state=await openSharedHistory({fetcher}),w=await loadSnapshotsBack(state,st=>latestHistoryEnd(st)??-Infinity,{fetcher});
  expect(calls).toBe(1);expect(w.complete).toBe(true);expect(w.ledger).toEqual(whole);
  expect(historyDateCoverage(w,'2026-11-17',chainIds)).toEqual({point:undefined,rows:true,rates:true});
  await expect(openSharedHistory({fetcher:(async()=>new Response(JSON.stringify({...whole,position:'8453:other:1'}))) as unknown as typeof fetch})).rejects.toThrow('History position does not match the protocol NFT.');
 });
 it('stops every request when the visitor leaves',async()=>{
  const log=newLog(),controller=new AbortController(),state=await openSharedHistory({fetcher:recorder(newLog())});
  let pages=0;const fetcher=recorder(log,()=>{if(++pages===3)controller.abort();});
  await expect(loadSnapshotsBack(state,()=>-Infinity,{fetcher,signal:controller.signal})).rejects.toThrow();
  const sent=log.urls.length;await new Promise(r=>setTimeout(r,50));
  expect(log.urls.length).toBe(sent);expect(sent).toBeLessThanOrEqual(3+HISTORY_CONCURRENCY);
  expect(sharedHistoryWindow(state).complete).toBe(false);
 },60000);
});
