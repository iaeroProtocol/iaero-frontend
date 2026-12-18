import {useEffect,useState} from 'react';
import {readProtocolYield,readProtocolYieldSummary} from './protocol-yield-read';
import {selectProtocolYieldReport} from './protocol-yield-display-cache';
import type {RealisedYield} from '../protocol-data/realised-yield';
import type {AnnualisedYield,YieldAsset,YieldClaim} from '../protocol-data/yield-model';
import {currentYieldDisplay,SERVER_CLOCK_SKEW_MS,YIELD_REPORT_MAX_AGE_MS,yieldFreshness} from '../protocol-data/yield-freshness';
export type ProtocolYieldReport={asOfTimestamp?:number;realised?:RealisedYield;status:string;positionId:string;createdAt:string;readAtMs:number|null;syncing?:boolean;syncUnavailable?:boolean;summary:{annualised?:AnnualisedYield;earnedPriceObservedAt?:number|null;historyComplete:boolean;receivedValueUsdcWad:string|null;receivedPartial:boolean;pendingValueUsdcWad:string|null;pendingPartial:boolean;receivedApy7d:number|null;earnedApy7d:number|null;apyUnavailableReason:string|null;receivedApyUnavailableReason?:string|null};chainTotals?:{chainId:number;name:string;pendingValueUsdcWad:string|null;pendingPartial:boolean;receivedValueUsdcWad?:string|null;receivedPartial?:boolean;unpricedTokens:{token:string;symbol:string}[];providers:number}[];chains:{name:string;chainId:number;providers:number;status:string;explorer:string;historyComplete?:boolean}[];assets:YieldAsset[];claims:YieldClaim[];storedClaims:number;storedObservations:number;errors:string[];sharedHistory?:boolean;receivedHistory?:{timestamp:number;from:number;to:number;claims:number;valueUsdcWad:string|null;partial:boolean}[]};
// Display cache only. Durable history and new observations remain on the shared
// service. Reports and their original price/report expiry times are unchanged.
// Full reports and compact summaries stay in separate slots so a summary never
// replaces detailed asset/claim/realised history.
let cachedReport:ProtocolYieldReport|undefined;
let cachedSummary:ProtocolYieldReport|undefined;
export function useProtocolYield(options?:{summaryOnly?:boolean}){
 const summaryOnly=options?.summaryOnly===true;
 const initial=()=>{
  if(!summaryOnly)return cachedReport;
  const now=Date.now();
  if(cachedReport?.readAtMs&&now-cachedReport.readAtMs<=YIELD_REPORT_MAX_AGE_MS&&cachedReport.readAtMs<=now+SERVER_CLOCK_SKEW_MS)return cachedReport;
  return cachedSummary??cachedReport;
 };
 const [data,setData]=useState<ProtocolYieldReport|undefined>(initial),[error,setError]=useState(false),[revision,setRevision]=useState(0),[clock,setClock]=useState(()=>Date.now());
 useEffect(()=>{const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined,running=false,failures=0;
  const schedule=(ms:number)=>{clearTimeout(timer);if(!controller.signal.aborted)timer=setTimeout(()=>void run(),ms);};
  const run=async()=>{
   if(controller.signal.aborted||running)return;if(document.hidden)return;running=true;
   try{
    const report=await(summaryOnly?readProtocolYieldSummary():readProtocolYield());
    if(!controller.signal.aborted){
     if(summaryOnly){
      const base=cachedReport&&(cachedReport.readAtMs??0)>=(cachedSummary?.readAtMs??0)?cachedReport:cachedSummary;
      const selected=selectProtocolYieldReport(base,report);
      if(selected.data!==cachedReport)cachedSummary=selected.data;
      setData(selected.data);setError(selected.retained);failures=0;schedule(report.syncing?1000:selected.retained?5000:60000);
     }else{
      const selected=selectProtocolYieldReport(cachedReport,report);cachedReport=selected.data;setData(cachedReport);setError(selected.retained);failures=0;schedule(report.syncing?1000:selected.retained?5000:60000);
     }
    }
   }catch(error){if(!controller.signal.aborted){setError(true);schedule(Math.min(5000,1000*2**Math.min(failures++,3)));}}
   finally{running=false;}
  };
  const visible=()=>{if(!document.hidden)schedule(0);};document.addEventListener('visibilitychange',visible);void run();
  return()=>{controller.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',visible);};
 },[revision,summaryOnly]);
 useEffect(()=>{
  const tick=()=>setClock(Date.now()),deadline=data?yieldFreshness(data).nextDeadlineMs:null;
  const timer=deadline===null?undefined:setTimeout(tick,Math.max(1,Math.min(deadline-Date.now(),2147483647)));
  const visible=()=>{if(!document.hidden)tick();};document.addEventListener('visibilitychange',visible);window.addEventListener('focus',tick);
  return()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',visible);window.removeEventListener('focus',tick);};
 },[data,clock]);
 const now=Date.now(),view=data?currentYieldDisplay(data,now):undefined;
 const stale=!!data?.readAtMs&&(now-data.readAtMs>YIELD_REPORT_MAX_AGE_MS||data.readAtMs>now+SERVER_CLOCK_SKEW_MS),unknown=stale||!data?.readAtMs;
 return {data:view?.data,error,unknown,priceExpired:view?.priceExpired??false,pendingPricesExpired:view?.pendingPricesExpired??false,earnedPriceExpired:view?.earnedPriceExpired??false,refresh:()=>setRevision(n=>n+1)};
}
