import policy from '../../config/iaero-yield.json' with {type:'json'};
import {WEEK} from '../protocol-data/yield-model';
import {yieldWindowLabel,PREVIOUS_BASIS_REASON} from '../protocol-data/yield-display';
import {currentYieldDisplay,SERVER_CLOCK_SKEW_MS,YIELD_REPORT_MAX_AGE_MS} from '../protocol-data/yield-freshness';
import {acceptedReadCoverage} from '../protocol-data/read-coverage';
import type {ProtocolYieldReport} from './use-protocol-yield';
import type {Bootstrap} from './types';
const uint=(value:unknown):value is string=>typeof value==='string'&&/^\d{1,78}$/.test(value)&&BigInt(value)<2n**256n;

// The xiAERO stakers' APY: the report's own figure, computed once by the
// shared model (src/protocol-data/yield-model.ts) from the window END: the
// 80% staker share of income over the verified xiAERO stake, both valued at
// the iAERO price at the window-end block. Overview and the aXiAERO card both
// show this one figure; nothing is re-derived from a later browser price.
function verifiedStaking(boot:Bootstrap|undefined){
 const b=boot?.metrics.iaeroStaking;
 if(!boot||!b||b.pool!=='xiAERO'||!b.configured||!b.verified||typeof b.address!=='string'||!/^0x[\da-fA-F]{40}$/.test(b.address)||BigInt(b.address)===0n||typeof b.codeHash!=='string'||!/^0x[\da-fA-F]{64}$/.test(b.codeHash)||!uint(b.totalStaked)||BigInt(b.totalStaked)===0n||b.stakersBps!==policy.stakersBps||b.asOfBlock!==boot.snapshot.block||b.blockTimestamp!==boot.snapshot.timestamp||b.readProviders!==boot.snapshot.independentProviders||!acceptedReadCoverage(b.readProviders,boot.readCoverage)||!uint(b.rewardRate)||!Number.isSafeInteger(b.periodFinish)||b.periodFinish!<0)return undefined;
 return b;
}
// Stream status is a separate, current fact: it never changes the figure.
const streamFunding=(boot:Bootstrap|undefined)=>{const b=verifiedStaking(boot);return b?BigInt(b.rewardRate!)>0n&&b.periodFinish!>boot!.snapshot.timestamp:null;};
export function observedIaeroYield(data:ProtocolYieldReport|undefined,boot:Bootstrap|undefined,now=Date.now()){
 const rate=data?.summary.annualised,seconds=rate?.windowSeconds??null,fundingActive=streamFunding(boot);
 const unavailable=(reason:string)=>({apy:null as number|null,apr:null as number|null,label:yieldWindowLabel(seconds),reason,priceUsdcWad:null as string|null,priceObservedAt:null as number|null,totalStaked:null as string|null,capitalUsdcWad:null as string|null,netIncomeUsdcWad:null as string|null,stakersBps:policy.stakersBps,fundingActive});
 if(!data?.readAtMs||now-data.readAtMs>YIELD_REPORT_MAX_AGE_MS||data.readAtMs>now+SERVER_CLOCK_SKEW_MS)return unavailable('Waiting for a fresh shared reward observation.');
 if(!rate||seconds===null||!Number.isSafeInteger(seconds)||seconds<=0||seconds>WEEK)return unavailable(rate?.earnedUnavailableReason??'The observed income window is unavailable.');
 // An older report never fills this figure from its AERO-basis capital.
 if(rate.capitalBasis===undefined)return unavailable(PREVIOUS_BASIS_REASON);
 if(typeof rate.stakersNetApy!=='number'||!uint(rate.stakersNetIncomeUsdcWad)||!uint(rate.stakersCapitalUsdcWad)||!uint(rate.iaeroPriceUsdcWad)||!uint(rate.xiaeroTotalStaked)||typeof rate.iaeroPriceObservedAt!=='number'||typeof rate.stakersBps!=='number')return unavailable(rate.stakersNetUnavailableReason??rate.earnedUnavailableReason??'The xiAERO stakers’ APY is unavailable for this observation.');
 return {apy:rate.stakersNetApy,apr:rate.stakersNetApr??null,label:yieldWindowLabel(seconds),reason:null,priceUsdcWad:rate.iaeroPriceUsdcWad,priceObservedAt:rate.iaeroPriceObservedAt,totalStaked:rate.xiaeroTotalStaked,capitalUsdcWad:rate.stakersCapitalUsdcWad,netIncomeUsdcWad:rate.stakersNetIncomeUsdcWad,stakersBps:rate.stakersBps,fundingActive};
}

export type IaeroEstimate=ReturnType<typeof observedIaeroYield>;
// One selection for every consumer. The report's own price deadlines apply
// (currentYieldDisplay); a report is retained by useProtocolYield, not here.
export function selectIaeroYieldEstimate(data:ProtocolYieldReport|undefined,boot:Bootstrap|undefined,now=Date.now()){
 return {rate:observedIaeroYield(data?currentYieldDisplay(data,now).data:undefined,boot,now)};
}

// Select one whole observation, including a newer explicit failed pool proof.
// A stale independent read must not hide a newer valid app observation.
export function selectYieldBootstrap(independent:Bootstrap|undefined,live:Bootstrap|undefined,now=Date.now()){
 const stamp=(b:Bootstrap)=>{
  const times=[Date.parse(b.verifiedAt),b.metrics?.market?.readAtMs].filter((n):n is number=>typeof n==='number'&&Number.isFinite(n));
  return times.length?Math.max(...times):NaN;
 };
 return [independent,live].filter((b):b is Bootstrap=>!!b&&Number.isFinite(stamp(b))&&stamp(b)<=now+SERVER_CLOCK_SKEW_MS&&now-stamp(b)<policy.marketMaxAgeMs).sort((a,b)=>stamp(b)-stamp(a))[0];
}
