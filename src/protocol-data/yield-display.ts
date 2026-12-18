import type {AnnualisedYield,YieldAsset} from './yield-model';
import {WEEK} from './yield-model.ts';
import policy from '../../config/protocol-yield.json' with {type:'json'};
import {canonicalYieldUsdc,freshYieldPrice} from './yield-price.ts';
export const formatYieldPercent=(value:number|null|undefined)=>{
 if(value==null||!Number.isFinite(value))return '—';
 const v=Object.is(value,-0)||(value<0&&value>-0.005)?0:value;
 return v>0&&v<.01?'< 0.01%':v>=1000000?v.toExponential(2)+'%':v.toLocaleString('en-GB',{minimumFractionDigits:2,maximumFractionDigits:2})+'%';
};

export function yieldWindowLabel(seconds:number|null){
 if(seconds===null)return 'observing';
 if(seconds===WEEK)return 'rolling 7d';
 if(seconds>=86400)return (Math.floor(seconds/864)/100).toLocaleString('en-GB',{maximumFractionDigits:2})+'d estimate';
 if(seconds>=3600)return (Math.floor(seconds/36)/100).toLocaleString('en-GB',{maximumFractionDigits:2})+'h estimate';
 if(seconds>=60)return Math.floor(seconds/60)+'m estimate';
 return seconds+'s estimate';
}
type Input={summary:{annualised?:AnnualisedYield;earnedApy7d:number|null;receivedApy7d:number|null;apyUnavailableReason:string|null;receivedApyUnavailableReason?:string|null;capitalBasis?:string|null};chains?:{chainId:number;name:string;providers:number}[]};
export const PREVIOUS_BASIS_REASON='This report is on the previous AERO basis. Waiting for the updated shared recorder.';
// Every rate shown is on the iAERO window-end basis (yield-model.ts
// CAPITAL_BASIS). A report without that basis shows no rate rather than an
// AERO-basis figure under the new labels.
export function protocolYieldDisplay(data:Input){
 const rate=data.summary.annualised,none={grossApr:null,net:null,netApr:null,netReason:PREVIOUS_BASIS_REASON,priceObservedAt:null,iaeroPriceUsdcWad:null};
 if(!rate){const strict=data.summary.capitalBasis!==undefined;return {earned:strict?data.summary.earnedApy7d:null,received:strict?data.summary.receivedApy7d:null,label:'rolling 7d',start:null,end:null,provisional:false,qualification:null,earnedReason:strict?data.summary.apyUnavailableReason:PREVIOUS_BASIS_REASON,receivedReason:strict?data.summary.receivedApyUnavailableReason??data.summary.apyUnavailableReason:PREVIOUS_BASIS_REASON,...none};}
 const names=rate.unverifiedChainIds.map(id=>data.chains?.find(c=>c.chainId===id)?.name??'Chain '+id);
 const qualification=rate.qualification==='unavailable'?null:names.length?'Provisional estimate · independent confirmation pending: '+names.join(', ')+'.':rate.provisional?'Early estimate · annualised from the observed period.':null;
 const base={label:yieldWindowLabel(rate.windowSeconds),start:rate.windowStart,end:rate.windowEnd,provisional:rate.provisional,qualification};
 if(rate.capitalBasis===undefined)return {...base,earned:null,received:null,earnedReason:PREVIOUS_BASIS_REASON,receivedReason:PREVIOUS_BASIS_REASON,...none};
 return {...base,earned:rate.earnedApy,received:rate.receivedApy,earnedReason:rate.earnedUnavailableReason,receivedReason:rate.receivedUnavailableReason,grossApr:rate.grossApr??null,net:rate.stakersNetApy??null,netApr:rate.stakersNetApr??null,netReason:rate.stakersNetApy==null?rate.stakersNetUnavailableReason??rate.earnedUnavailableReason:null,priceObservedAt:rate.iaeroPriceObservedAt??null,iaeroPriceUsdcWad:rate.iaeroPriceUsdcWad??null};
}
/** UTC time of a price observation, e.g. "16 Nov, 16:40 UTC". */
export const yieldPriceTime=(seconds:number|null|undefined)=>seconds==null?'—':new Date(seconds*1000).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'UTC'})+' UTC';
export function yieldPriceNote(assets:YieldAsset[],now=Date.now()/1000){
 if(assets.some(a=>BigInt(a.amount)>0n&&a.price&&!canonicalYieldUsdc(a)&&!freshYieldPrice(a.price.observedAt,policy.pricing.maxAgeSeconds,policy.pricing.maxFutureSeconds,now)))return 'Price observations expired. Refresh for current reward estimates.';
 const saved=assets.filter(a=>a.price?.carriedForward),market=assets.some(a=>a.price?.source==='market-reference');
 if(saved.length){const oldest=Math.min(...saved.map(a=>a.price!.observedAt));return 'Some estimates use saved prices observed '+new Date(oldest*1000).toISOString().replace('T',' ').replace('.000Z',' UTC')+'. Current token balances are used; saved prices expire.';}
 return market?'Some tokens use USDC market-price references. Estimated value does not imply that a swap is available.':null;
}
