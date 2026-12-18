import {currentYieldDisplay,SERVER_CLOCK_SKEW_MS,YIELD_REPORT_MAX_AGE_MS} from '../protocol-data/yield-freshness';
import {protocolYieldDisplay} from '../protocol-data/yield-display';
import type {ProtocolYieldReport} from './use-protocol-yield';

// Keep one coherent, validated observation for display when a refresh loses
// coverage. Its original report and price deadlines still govern every rate.
export function selectProtocolYieldReport(previous:ProtocolYieldReport|undefined,incoming:ProtocolYieldReport,now=Date.now()){
 if(!previous||previous.positionId!==incoming.positionId)return {data:incoming,retained:false};
 if((incoming.readAtMs??0)<(previous.readAtMs??0))return {data:previous,retained:true};
 const fresh=previous.readAtMs!==null&&previous.readAtMs<=now+SERVER_CLOCK_SKEW_MS&&now-previous.readAtMs<=YIELD_REPORT_MAX_AGE_MS;
 if(fresh){
  const before=protocolYieldDisplay(currentYieldDisplay(previous,now).data),after=protocolYieldDisplay(currentYieldDisplay(incoming,now).data);
  if(before.earned!==null&&after.earned===null||before.received!==null&&after.received===null||before.net!==null&&after.net===null)return {data:previous,retained:true};
 }
 return {data:incoming,retained:false};
}
