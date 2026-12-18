import {expectedYieldPosition} from './identity';
import {protocolDataUrl} from './api';
import {snapshotOrder,validateLedger,WEEK,type YieldAssessment,type YieldClaim,type YieldLedger,type YieldSnapshot,type YieldValuation} from './yield-model';

// [D-M3, 17 Nov 2026 audit] "Load shared history" fetched the whole ledger:
// 331 sequential pages, about 126 MB, 53.5 s. Claims, valuations and
// assessments are small (hundreds of rows) and always load in full. Snapshots
// (8,258 rows on 17 Nov; the recorder serves at most 25 per page) load newest
// first, a few pages at a time, only as far back as the dates being viewed.
//
// The recorder appends rows in recording order: recordedAt rises with rowid
// (17 Nov sample across the table: monotone except the first imported page),
// and a snapshot is never timestamped after it was recorded. A week-start
// boundary is recorded a week after its timestamp, so it is already among the
// newest rows. Every row older than the loaded range was therefore recorded,
// and timestamped, no later than the loaded range's oldest page (plus jitter).
export const HISTORY_SNAPSHOT_PAGE=25; // the recorder's snapshot page cap
export const HISTORY_ROW_PAGE=250; // the recorder's largest page
export const HISTORY_CONCURRENCY=4;
export const HISTORY_RECORDING_JITTER_SECONDS=3600;
const KEYS=['claims','snapshots','valuations','assessments'] as const;
type Key=typeof KEYS[number];
export type HistoryBoundary=Record<Key,number>;
type Page={after:number;end:number;rows:YieldSnapshot[]};
export type SharedHistoryState={
 through:HistoryBoundary;cursors:YieldLedger['cursors'];
 claims:YieldClaim[];valuations:YieldValuation[];assessments:YieldAssessment[];smallComplete:boolean;
 pages:Map<number,Page>;requests:number;
 /** The whole ledger, when the recorder answered unpaginated. */
 whole?:YieldLedger;
};
export type SharedHistoryWindow={
 ledger:YieldLedger;
 /** Every snapshot timestamped after this (seconds) is loaded; -Infinity once the whole history is loaded. */
 coveredAfter:number;complete:boolean;pages:number;requests:number;
};
export type HistoryProgress={requests:number;pages:number;coveredAfter:number;target:number;newestRecordedAt:number|null};
type Options={fetcher?:typeof fetch;signal?:AbortSignal;concurrency?:number;onProgress?:(p:HistoryProgress)=>void};

const cursor=(n:unknown)=>Number.isSafeInteger(n)&&(n as number)>=0;
async function request(fetcher:typeof fetch,query:Record<string,string>,signal?:AbortSignal,allowWhole=false){
 signal?.throwIfAborted();
 const path='/api/protocol-yield/history'+(Object.keys(query).length?'?'+new URLSearchParams(query):'');
 const r=await fetcher(protocolDataUrl(path),{cache:'no-store',signal});if(!r.ok)throw Error('Saved history could not be downloaded. Please retry.');
 const data=await r.json();
 if(data?.position!==expectedYieldPosition)throw Error('History position does not match the protocol NFT.');
 // A development recorder answers with the whole ledger in one response.
 if(allowWhole&&data.paginated!==true){validateLedger(data,expectedYieldPosition);return data;}
 if(data.paginated!==true||!data.through||!KEYS.every(k=>cursor(data.through[k]))||!data.next||!KEYS.every(k=>k==='assessments'&&data.next[k]===undefined||cursor(data.next[k])))throw Error('History export boundary is unavailable.');
 for(const k of KEYS){if(k==='assessments'&&data[k]===undefined)continue;if(!Array.isArray(data[k]))throw Error('Incomplete history page.');}
 return data;
}
const bounded=(through:HistoryBoundary,after:Partial<HistoryBoundary>,limit:number)=>({
 claimsAfter:String(after.claims??through.claims),snapshotsAfter:String(after.snapshots??through.snapshots),valuationsAfter:String(after.valuations??through.valuations),assessmentsAfter:String(after.assessments??through.assessments),
 claimsThrough:String(through.claims),snapshotsThrough:String(through.snapshots),valuationsThrough:String(through.valuations),assessmentsThrough:String(through.assessments),limit:String(limit)});
function samePosition(data:any,through:HistoryBoundary){if(JSON.stringify(KEYS.map(k=>data.through[k]))!==JSON.stringify(KEYS.map(k=>through[k])))throw Error('History export boundary changed.');}
function addPage(state:SharedHistoryState,after:number,data:any){
 const rows=data.snapshots as YieldSnapshot[];
 // A short page reached the boundary; a full page covers through its last rowid.
 state.pages.set(after,{after,end:rows.length<HISTORY_SNAPSHOT_PAGE?state.through.snapshots:data.next.snapshots,rows});
}

/** The boundary, every claim, valuation and assessment, and the oldest snapshot page. */
export async function openSharedHistory(options:Options={}):Promise<SharedHistoryState>{
 const fetcher=options.fetcher??fetch,head=await request(fetcher,{limit:String(HISTORY_ROW_PAGE)},options.signal,true);
 if(head.paginated!==true)return {through:{claims:0,snapshots:0,valuations:0,assessments:0},cursors:head.cursors,claims:head.claims,valuations:head.valuations??[],assessments:head.assessments??[],smallComplete:true,pages:new Map(),requests:1,whole:head};
 const through=Object.fromEntries(KEYS.map(k=>[k,head.through[k]])) as HistoryBoundary;
 const state:SharedHistoryState={through,cursors:head.cursors??{},claims:[...head.claims],valuations:[...head.valuations],assessments:[...(head.assessments??[])],smallComplete:false,pages:new Map(),requests:1};
 if(head.snapshots.length)addPage(state,0,head);else state.pages.set(0,{after:0,end:through.snapshots,rows:[]});
 const done:Partial<Record<Key,boolean>>={snapshots:true},next:Partial<HistoryBoundary>={};
 for(const k of ['claims','valuations','assessments'] as const){done[k]=k==='assessments'&&head[k]===undefined||head[k].length<HISTORY_ROW_PAGE||head.next[k]>=through[k];next[k]=head.next[k];}
 for(let n=0;!(done.claims&&done.valuations&&done.assessments);n++){
  if(n>1000)throw Error('History export is too large for the browser. Use the archival data export.');
  const data=await request(fetcher,bounded(through,{claims:done.claims?through.claims:next.claims,valuations:done.valuations?through.valuations:next.valuations,assessments:done.assessments?through.assessments:next.assessments},HISTORY_ROW_PAGE),options.signal);state.requests++;
  samePosition(data,through);
  for(const k of ['claims','valuations','assessments'] as const){if(done[k])continue;const rows=data[k]??[];
   (state[k] as unknown[]).push(...rows);
   if(rows.length<HISTORY_ROW_PAGE||data.next[k]>=through[k])done[k]=true;else if(data.next[k]<=next[k]!)throw Error('History pagination did not advance.');next[k]=data.next[k];}
 }
 state.smallComplete=true;return state;
}

/** Everything above the returned rowid is loaded (0 = the whole table). */
function contiguousFloor(state:SharedHistoryState){
 let floor=state.through.snapshots,moved=true;
 while(moved&&floor>0){moved=false;for(const p of state.pages.values())if(p.after<floor&&p.end>=floor){floor=p.after;moved=true;}}
 return floor;
}
/** Seconds: every snapshot timestamped after this is loaded. */
export function historyCoveredAfter(state:SharedHistoryState){
 if(state.whole)return -Infinity;
 const floor=contiguousFloor(state);if(floor===0)return -Infinity;
 // Nothing below the boundary is loaded yet: nothing is covered.
 const lowest=state.pages.get(floor);if(!lowest)return Infinity;
 const recorded=lowest.rows.reduce((n,s)=>Number.isSafeInteger(s.recordedAt)&&s.recordedAt>n?s.recordedAt:n,0);
 // A floor page without a valid recording time proves nothing below it.
 return recorded>0?recorded/1000+60+HISTORY_RECORDING_JITTER_SECONDS:Infinity;
}

/** The newest aligned window END loaded (seconds), or null. */
export function latestHistoryEnd(state:SharedHistoryState){
 let latest:number|null=null;for(const p of state.pages.values())for(const s of p.rows)if(/(^|-)aligned:/.test(s.id)&&(latest===null||s.timestamp>latest))latest=s.timestamp;return latest;
}
/**
 * Load snapshot pages newest first, at most `concurrency` at a time, until
 * every snapshot timestamped after `target(state)` (seconds) is loaded, or the
 * table is exhausted. An abort stops it with the abort reason.
 */
export async function loadSnapshotsBack(state:SharedHistoryState,target:(state:SharedHistoryState)=>number,options:Options={}){
 const fetcher=options.fetcher??fetch,concurrency=Math.max(1,Math.min(8,options.concurrency??HISTORY_CONCURRENCY)),top=state.through.snapshots;
 const satisfied=()=>{const covered=historyCoveredAfter(state);return covered===-Infinity||covered<target(state);};
 const report=()=>{let newest:number|null=null;for(const p of state.pages.values())for(const s of p.rows)if(newest===null||s.recordedAt>newest)newest=s.recordedAt;options.onProgress?.({requests:state.requests,pages:state.pages.size,coveredAfter:historyCoveredAfter(state),target:target(state),newestRecordedAt:newest});};
 // Page i covers rowids (top - 25(i+1), top - 25i]; across rowid gaps it reaches further.
 let index=0,failed=false;
 const nextAfter=()=>{for(;;){const after=top-HISTORY_SNAPSHOT_PAGE*(index+1);if(after<=-HISTORY_SNAPSHOT_PAGE)return undefined;index++;const a=Math.max(0,after);if(!state.pages.has(a)&&a<contiguousFloor(state))return a;}};
 report();
 await Promise.all(Array.from({length:concurrency},async()=>{
  try{
   while(!failed&&!options.signal?.aborted&&!satisfied()){
    const after=nextAfter();if(after===undefined)return;
    const data=await request(fetcher,bounded(state.through,{snapshots:after},HISTORY_SNAPSHOT_PAGE),options.signal);state.requests++;
    samePosition(data,state.through);addPage(state,after,data);report();
   }
  }catch(error){failed=true;throw error;}
 }));
 options.signal?.throwIfAborted();
 return sharedHistoryWindow(state);
}

/** One ledger in recording order, validated like a full export. */
export function sharedHistoryWindow(state:SharedHistoryState):SharedHistoryWindow{
 if(state.whole)return {ledger:state.whole,coveredAfter:-Infinity,complete:true,pages:1,requests:state.requests};
 const seen=new Set<string>(),snapshots:YieldSnapshot[]=[];
 for(const page of [...state.pages.values()].sort((a,b)=>a.after-b.after))for(const s of page.rows)if(!seen.has(s.id)){seen.add(s.id);snapshots.push(s);}
 const ledger:YieldLedger={version:1,position:expectedYieldPosition,claims:state.claims,snapshots,valuations:state.valuations,assessments:state.assessments,cursors:state.cursors};
 validateLedger(ledger,expectedYieldPosition);
 const coveredAfter=historyCoveredAfter(state);
 return {ledger,coveredAfter,complete:coveredAfter===-Infinity,pages:state.pages.size,requests:state.requests};
}

/** The window END a date's figures use: the last aligned observation on or before the date (else the last observation). */
export function historyPoint(ledger:YieldLedger,date:string){
 const endDate=date?Date.parse(date+'T23:59:59Z')/1000:0,points=ledger.snapshots.filter(s=>s.timestamp<=endDate).sort(snapshotOrder),ends=points.filter(s=>/(^|-)aligned:/.test(s.id));
 return (ends.length?ends:points).at(-1);
}
export function effectiveHistoryChains(point:YieldSnapshot,chainIds:number[]){
 return /(^|-)aligned:/.test(point.id)&&(point.observedComplete??point.pendingComplete)&&point.chains.length?point.chains:chainIds;
}
/**
 * What a loaded window can show for a date exactly as the whole history would:
 * - rows: received income needs every claim (always loaded) and the same window END;
 * - rates: the whole seven days before that END, and a complete observation at
 *   or before the week start (the whole history's first one is no later).
 */
export function historyDateCoverage(w:SharedHistoryWindow,date:string,chainIds:number[]){
 const point=historyPoint(w.ledger,date);
 if(w.complete)return {point,rows:true,rates:true};
 // A partial window must hold its END itself: an aligned observation it fully covers.
 if(!point||!/(^|-)aligned:/.test(point.id)||!(point.timestamp>w.coveredAfter))return {point,rows:false,rates:false};
 const start=point.timestamp-WEEK,activeChains=effectiveHistoryChains(point,chainIds);
 const rates=w.coveredAfter<start&&w.ledger.snapshots.some(s=>s.timestamp<=start&&(s.observedComplete??s.pendingComplete)&&s.tvlUsdcWad!==null&&BigInt(s.tvlUsdcWad)>0n&&activeChains.every(id=>s.chains.includes(id)));
 return {point,rows:true,rates};
}
