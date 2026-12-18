import {useEffect,useRef,useState} from 'react';
import {formatUnits} from 'viem';
import {Icon} from '../icons';
import {effectiveHistoryChains,historyDateCoverage,historyPoint,latestHistoryEnd,loadSnapshotsBack,openSharedHistory,sharedHistoryWindow,type HistoryProgress,type SharedHistoryState,type SharedHistoryWindow} from '../protocol-data/history-window';
import {receivedYieldDays,summariseYield,WEEK,type YieldLedger} from '../protocol-data/yield-model';
import policy from '../../config/protocol-yield.json';
import {protocolYieldDisplay,formatYieldPercent,yieldPriceTime} from '../protocol-data/yield-display';
const money=(n:string|null)=>n===null?'Unavailable':Number(formatUnits(BigInt(n),18)).toLocaleString('en-GB',{minimumFractionDigits:2,maximumFractionDigits:2})+' USDC';
// The browser recomputes a past window with the recorder's own model.
export function historicalYieldView(history:YieldLedger,date:string,createdAt:string,chainIds:number[],coverageComplete:boolean,days=7){
 // A window ends at an aligned END observation (the one that stores the iAERO
 // price). A later-recorded START boundary is never used as a window end.
 const point=historyPoint(history,date),scope=coverageComplete?history:{...history,cursors:{}};
 if(!point)return {point,summary:undefined,rate:undefined,rows:[]};
 const activeChains=effectiveHistoryChains(point,chainIds);
 const summary=summariseYield(scope,point.timestamp,activeChains,policy.economicAssetAliases,{startedAt:Date.parse(createdAt)/1000});
 return {point,summary,rate:protocolYieldDisplay({summary,chains:policy.chains.map(c=>({chainId:c.chainId,name:c.name,providers:scope.cursors[c.chainId]?.providers??0}))}),rows:receivedYieldDays(scope,point.timestamp,Date.parse(createdAt)/1000,chainIds,days)};
}
const utcDay=(seconds:number)=>new Date(seconds*1000).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'UTC'})+' UTC';
/** The UTC date of the newest observation loaded, once the newest pages are in. */
export function defaultHistoryDate(w:SharedHistoryWindow){
 if(w.coveredAfter===Infinity)return '';
 const last=w.ledger.snapshots.reduce((n,s)=>Math.max(n,s.timestamp),0);return last?new Date(last*1000).toISOString().slice(0,10):'';
}
/** Share of the requested range loaded so far, 0-1. */
export function historyLoadFraction(p:HistoryProgress|undefined){
 if(!p||p.newestRecordedAt===null||!Number.isFinite(p.target))return 0;
 if(p.coveredAfter===-Infinity||p.coveredAfter<p.target)return 1;
 const span=p.newestRecordedAt/1000-p.target;
 return !Number.isFinite(p.coveredAfter)||span<=0?0:Math.max(0,Math.min(1,(p.newestRecordedAt/1000-p.coveredAfter)/span));
}
// [D-M3] Loads every claim and only the recent observations a date needs,
// newest first, four pages at a time; "Load older history" extends it by a
// week. Every figure shown is the one the whole history gives for that date;
// a date the loaded range cannot prove is labelled, never estimated.
export function YieldHistoryExplorer({createdAt,chainIds,coverageComplete}:{createdAt:string;chainIds:number[];coverageComplete:boolean}){
 const [win,setWin]=useState<SharedHistoryWindow>(),[error,setError]=useState(''),[loading,setLoading]=useState(false),[progress,setProgress]=useState<HistoryProgress>(),[days,setDays]=useState(7),[date,setDate]=useState('');
 const state=useRef<SharedHistoryState|undefined>(undefined),controller=useRef<AbortController|undefined>(undefined),weeks=useRef(1);
 // Leaving the page stops every request still in flight.
 useEffect(()=>()=>controller.current?.abort(),[]);
 const load=async(older=false)=>{
  controller.current?.abort();const c=new AbortController();controller.current=c;
  if(older)weeks.current++;setLoading(true);setError('');
  let shown=0;const publish=(force=false)=>{if(!state.current||c.signal.aborted||!force&&Date.now()-shown<400)return;shown=Date.now();try{const w=sharedHistoryWindow(state.current);setWin(w);
   // The default date waits for the newest pages; the first response also carries the oldest one.
   if(w.coveredAfter!==Infinity)setDate(old=>old||defaultHistoryDate(w));}catch{/* validated again when loading ends */}};
  try{
   state.current??=await openSharedHistory({signal:c.signal});
   const target=(st:SharedHistoryState)=>{const end=latestHistoryEnd(st);return end===null?-Infinity:end-weeks.current*WEEK;};
   await loadSnapshotsBack(state.current,target,{signal:c.signal,onProgress:p=>{if(c.signal.aborted)return;setProgress(p);publish();}});
   publish(true);
  }catch{if(!c.signal.aborted)setError('Saved yield history could not be validated. Retry; saved receipts are retained.');}
  finally{if(controller.current===c){setLoading(false);controller.current=undefined;}}
 };
 const history=win?.ledger,coverage=win?historyDateCoverage(win,date,chainIds):undefined;
 const view=history&&coverage?.rows?historicalYieldView(history,date,createdAt,chainIds,coverageComplete,days):undefined,point=view?.point,summary=view?.summary,rate=view?.rate,rows=view?.rows??[];
 const fraction=historyLoadFraction(progress);
 const status=loading&&<div className="yield-history-progress" role="status"><progress max={1} value={fraction} aria-label="Shared history loaded"/><span>{win?'Loading saved observations':'Loading claims and the newest observations'} · {progress?.pages??0} pages{win&&Number.isFinite(win.coveredAfter)?' · back to '+utcDay(win.coveredAfter):''}</span></div>;
 const older=win&&!win.complete&&<button className="button button-secondary" disabled={loading} onClick={()=>void load(true)}>{loading?'Loading older history…':'Load older history'}</button>;
 return <details className="yield-details"><summary>Explore historical yield <Icon name="chevron" size={15}/></summary><div><p>Choose a UTC date and a received-income range. Historical rates use the same calculation as the live figures: the observed period until seven days are available, then a rolling week, with capital valued at the iAERO price stored with the window-end observation. Observations saved before that price was stored show no rate. Received values use receipt-time valuations.</p>{!history?<>{!loading&&<button className="button button-secondary" onClick={()=>void load()}>Load shared history</button>}{status}</>:<><div className="yield-history-controls"><label>Through UTC date<input type="date" aria-label="Historical yield date" value={date} max={new Date().toISOString().slice(0,10)} onChange={e=>setDate(e.target.value)}/></label><label>Received income range<select aria-label="Received income range" value={days} onChange={e=>setDays(Number(e.target.value))}><option value={7}>7 days</option><option value={30}>30 days</option><option value={90}>90 days</option></select></label></div>{status}{point&&summary?<><p>Last saved observation on or before your date: {new Date(point.timestamp*1000).toLocaleString('en-GB',{timeZone:'UTC'})} UTC.</p>{coverage?.rates?<><div className="historical-rate"><span>xiAERO stakers’ APY · net, if reinvested weekly · {rate!.label}</span><strong>{rate!.net===null?'Unavailable':formatYieldPercent(rate!.net)}</strong></div><div className="historical-rate"><span>Earned APY · gross, on iAERO market value · {rate!.label}</span><strong>{rate!.earned===null?'Unavailable':formatYieldPercent(rate!.earned)}</strong></div><div className="historical-rate"><span>Received APY · gross, claim-time values · {rate!.label}</span><strong>{rate!.received===null?'Unavailable':formatYieldPercent(rate!.received)}</strong></div>{rate!.priceObservedAt!==null&&<p>iAERO price {yieldPriceTime(rate!.priceObservedAt)}.</p>}{(rate!.netReason??rate!.receivedReason)&&<p role="status">{rate!.netReason??rate!.receivedReason}</p>}{rate!.qualification&&<p className="yield-window-qualification">{rate!.qualification}</p>}</>:<p role="status">{loading?'Loading the seven days of observations before this date…':'This date’s rates need older observations. Load older history to see them.'}</p>}<div className="historical-income-days">{rows.map(day=><div key={day.timestamp}><span>{new Date(day.timestamp*1000).toLocaleDateString('en-GB',{timeZone:'UTC'})}</span><span>{day.claims} claims</span><strong>{money(day.valueUsdcWad)}{day.partial?' · partial':''}</strong></div>)}</div></>:<p role="status">{loading?'Loading observations for this date…':win?.complete?'No saved observation is available for this date. No yield is inferred.':'This date needs older observations. Load older history to see it.'}</p>}<p className="yield-history-range">{win?.complete?'The whole saved history is loaded.':win&&Number.isFinite(win.coveredAfter)?'Observations loaded from '+utcDay(win.coveredAfter)+'. Claims are loaded in full.':''}</p>{older}</>}{error&&<p role="alert">{error}</p>}</div></details>;
}
