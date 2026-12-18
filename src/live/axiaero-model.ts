import policy from '../../config/iaero-yield.json' with {type:'json'};
import {acceptedReadCoverage} from '../protocol-data/read-coverage';
import {SERVER_CLOCK_SKEW_MS} from '../protocol-data/yield-freshness';
import {WEEK} from '../protocol-data/yield-model';
import {tokenText} from '../domain';
import type {Bootstrap} from './types';

// Display arithmetic for aXiAERO. Amounts stay integers; only the final
// percentage is a floating-point estimate. Nothing here builds a transaction.
export const WAD=10n**18n;
const USDC_TO_WAD=10n**12n,YEAR_SECONDS=365*86400;
type Hex=`0x${string}`;

export type AxiHistoryKind='wrap'|'redeem'|'transferIn'|'transferOut';
// receipts/usdc: wrap = xiAERO wrapped + USDC contributed in that transaction;
// redeem = xiAERO returned + USDC credit reserved; transferIn = previewRedeem of
// the received shares at that block; transferOut = 0 (not used).
export type AxiHistoryEvent={kind:AxiHistoryKind;block:bigint;logIndex:number;transaction:Hex;shares:bigint;receipts:bigint;usdc:bigint;counterparty:Hex};
// transfersIn: shares received by transfer, each counted from its redeem value on arrival. returned: some came back
// from an address this wallet had sent shares to (a lending market, the owner's other wallet): growth they earned
// while away is then not in the figures (outside review BSX1112-L02, 13 Nov 2026), and the card says so.
export type CostBasis={shares:bigint;receipts:bigint;usdc:bigint;realizedReceipts:bigint;realizedUsdc:bigint;redemptions:number;events:number;transfersIn:number;returned:boolean};
export class IncompleteHistory extends Error{}

// Average-cost basis in two parts (xiAERO and USDC). An exit removes the same
// fraction of both parts as the fraction of held shares it removes.
export function costBasis(events:readonly AxiHistoryEvent[]):CostBasis{
 let shares=0n,receipts=0n,usdc=0n,realizedReceipts=0n,realizedUsdc=0n,redemptions=0,lastBlock=-1n,lastIndex=-1,transfersIn=0,returned=false;
 const sentTo=new Set<string>();
 for(const e of events){
  if(e.shares<=0n||e.receipts<0n||e.usdc<0n)throw new IncompleteHistory('The aXiAERO history contains an invalid amount.');
  if(e.block<lastBlock||e.block===lastBlock&&e.logIndex<=lastIndex)throw new IncompleteHistory('The aXiAERO history is out of order.');
  lastBlock=e.block;lastIndex=e.logIndex;
  if(e.kind==='transferIn'){transfersIn++;if(sentTo.has(e.counterparty.toLowerCase()))returned=true;}
  if(e.kind==='wrap'||e.kind==='transferIn'){shares+=e.shares;receipts+=e.receipts;usdc+=e.usdc;continue;}
  if(e.kind!=='redeem'&&e.kind!=='transferOut')throw new IncompleteHistory('The aXiAERO history contains an unknown entry.');
  if(e.shares>shares)throw new IncompleteHistory('The aXiAERO history removes shares it never recorded.');
  const all=e.shares===shares,removedReceipts=all?receipts:receipts*e.shares/shares,removedUsdc=all?usdc:usdc*e.shares/shares;
  shares-=e.shares;receipts-=removedReceipts;usdc-=removedUsdc;
  if(e.kind==='redeem'){realizedReceipts+=e.receipts-removedReceipts;realizedUsdc+=e.usdc-removedUsdc;redemptions++;}
  else sentTo.add(e.counterparty.toLowerCase());
 }
 return {shares,receipts,usdc,realizedReceipts,realizedUsdc,redemptions,events:events.length,transfersIn,returned};
}

// USDC-denominated value (18 decimals) of xiAERO + USDC, xiAERO at the given
// iAERO price (1 xiAERO = 1 staked iAERO). Signed inputs are allowed.
export const valueWad=(receipts:bigint,usdc:bigint,priceWad:bigint)=>receipts*priceWad/WAD+usdc*USDC_TO_WAD;

export type Holding={shares:bigint;receipts:bigint;usdc:bigint};
export type ProfitView={shares:bigint;basis:{receipts:bigint;usdc:bigint};current:{receipts:bigint;usdc:bigint};unrealized:{receipts:bigint;usdc:bigint;valueWad?:bigint};realized?:{receipts:bigint;usdc:bigint;valueWad?:bigint};redemptions:number;events:number;transfersIn:number;returned:boolean};
export function profitView(basis:CostBasis,current:Holding,priceWad?:bigint):ProfitView{
 if(current.shares!==basis.shares)throw new IncompleteHistory('The aXiAERO history does not match the current share balance.');
 const unrealized={receipts:current.receipts-basis.receipts,usdc:current.usdc-basis.usdc};
 const realized=basis.redemptions?{receipts:basis.realizedReceipts,usdc:basis.realizedUsdc}:undefined;
 const priced=<T extends {receipts:bigint;usdc:bigint}>(v:T)=>priceWad===undefined?v:{...v,valueWad:valueWad(v.receipts,v.usdc,priceWad)};
 return {shares:current.shares,basis:{receipts:basis.receipts,usdc:basis.usdc},current:{receipts:current.receipts,usdc:current.usdc},unrealized:priced(unrealized),realized:realized&&priced(realized),redemptions:basis.redemptions,events:basis.events,transfersIn:basis.transfersIn,returned:basis.returned};
}

// The site's iAERO market price, with the same freshness, block and coverage
// rules as the existing iAERO yield forecast. No other price source is used.
export type IaeroPrice={priceWad:bigint;readAtMs:number;expiresAt:number};
const uint=(value:unknown):value is string=>typeof value==='string'&&/^\d{1,78}$/.test(value)&&BigInt(value)<2n**256n;
export function currentIaeroPrice(boot:Bootstrap|undefined,now=Date.now()):IaeroPrice|{reason:string}{
 const market=boot?.metrics?.market;
 if(!boot||!market)return {reason:'The current iAERO price is loading.'};
 if(!Number.isSafeInteger(market.readAtMs)||market.readAtMs>now+SERVER_CLOCK_SKEW_MS||now-market.readAtMs>policy.marketMaxAgeMs||market.asOfBlock!==boot.snapshot.block||market.blockTimestamp!==boot.snapshot.timestamp||!acceptedReadCoverage(market.readProviders,boot.readCoverage))return {reason:'The current iAERO price is unavailable or expired.'};
 if(market.iaeroDecimals!==undefined&&market.iaeroDecimals!==policy.stakingDecimals)return {reason:'iAERO token precision could not be verified.'};
 const raw=market.iaeroPriceUsdcWad===undefined&&uint(market.aeroPriceUsdcWad)&&uint(market.iaeroPegWad)?(BigInt(market.aeroPriceUsdcWad)*BigInt(market.iaeroPegWad)/WAD).toString():market.iaeroPriceUsdcWad;
 if(!uint(raw)||BigInt(raw)<=0n)return {reason:'A positive iAERO market price is required.'};
 return {priceWad:BigInt(raw),readAtMs:market.readAtMs,expiresAt:market.readAtMs+policy.marketMaxAgeMs};
}

// One aXiAERO share = previewRedeem(1e18). The USDC part is shown when it is
// at least 0.0001 USDC per share; below that it is listed only in the details.
export const USDC_SHOWN_FROM=100n;
export function conversionView(perShare:{receipts:bigint;usdc:bigint},priceWad?:bigint){
 return {receipts:perShare.receipts,usdc:perShare.usdc,usdcShown:perShare.usdc>=USDC_SHOWN_FROM,valueWad:priceWad===undefined?undefined:valueWad(perShare.receipts,perShare.usdc,priceWad)};
}

// Each weekly funding streams over about 3 days, so a window shorter than a
// week sits inside one stream and would overstate an annual rate (about 2.3x).
// Before 7 days of compounding: the plain growth since the first compound,
// not annualised. From 7 days: the last 7 days, annualised.
export type YieldWindowPlan={kind:'none';since:number}|{kind:'growth';since:number;seconds:number}|{kind:'week';target:number};
export function yieldWindowPlan(nowSeconds:number,firstCompoundSeconds:number,week=WEEK):YieldWindowPlan{
 const elapsed=nowSeconds-firstCompoundSeconds;
 if(elapsed<=0)return {kind:'none',since:firstCompoundSeconds};
 if(elapsed<week)return {kind:'growth',since:firstCompoundSeconds,seconds:elapsed};
 return {kind:'week',target:nowSeconds-week};
}

export type YieldPoint={block:bigint;timestamp:number;receipts:bigint;usdc:bigint};
export type ShareGrowth={growth:number;seconds:number;startValueWad:bigint;endValueWad:bigint}|{growth:null;reason:string};
// Growth in redeem value per share, both ends valued at the CURRENT iAERO
// price, so iAERO price moves are excluded.
export function shareGrowth(now:YieldPoint,start:YieldPoint,priceWad:bigint):ShareGrowth{
 const seconds=now.timestamp-start.timestamp;
 if(!Number.isSafeInteger(seconds)||seconds<=0)return {growth:null,reason:'Not enough history yet.'};
 if(priceWad<=0n)return {growth:null,reason:'The current iAERO price is unavailable.'};
 const startValueWad=valueWad(start.receipts,start.usdc,priceWad),endValueWad=valueWad(now.receipts,now.usdc,priceWad);
 if(startValueWad<=0n||endValueWad<=0n)return {growth:null,reason:'The share value could not be read.'};
 const growth=Number((endValueWad-startValueWad)*WAD/startValueWad)/1e18;
 return growth>-1?{growth,seconds,startValueWad,endValueWad}:{growth:null,reason:'The share value could not be read.'};
}
// (1 + growth)^(365 days / window) - 1, in percent.
export function annualise(growth:number,seconds:number){
 const apy=Math.expm1(Math.log1p(growth)*YEAR_SECONDS/seconds)*100;
 return Number.isFinite(apy)&&growth>-1&&seconds>0?apy:null;
}
export type RealizedYield={apy:number;seconds:number;growth:number;startValueWad:bigint;endValueWad:bigint}|{apy:null;reason:string;seconds?:number};
// Annualised only over a full window of at least 7 days.
export function realizedYield(now:YieldPoint,start:YieldPoint,priceWad:bigint,minimum=WEEK):RealizedYield{
 const seconds=now.timestamp-start.timestamp;
 if(!Number.isSafeInteger(seconds)||seconds<minimum)return {apy:null,reason:'An annual rate needs a full 7-day window.',seconds:Math.max(0,seconds)};
 const g=shareGrowth(now,start,priceWad);
 if(g.growth===null)return {apy:null,reason:g.reason};
 const apy=annualise(g.growth,g.seconds);
 return apy===null?{apy:null,reason:'The share value could not be annualised.'}:{apy,...g};
}

export function growthText(growth:number){
 const pct=growth*100,abs=Math.abs(pct);
 if(pct!==0&&abs<0.001)return (pct<0?'> −':'< +')+'0.001%';
 return (pct<0?'−':pct>0?'+':'')+abs.toLocaleString('en-GB',{minimumFractionDigits:3,maximumFractionDigits:3})+'%';
}

// Presentation only.
export function signedAmount(value:bigint,decimals:number,digits:number){
 const text=tokenText(value<0n?-value:value,decimals,digits);
 if(value===0n)return text;
 if(text.startsWith('<'))return (value<0n?'> −':'< +')+text.slice(1).trim();
 return (value<0n?'−':'+')+text;
}
export function usdText(value:bigint,digits=2,signed=false){
 const negative=value<0n,text=tokenText(negative?-value:value,18,digits);
 if(text.startsWith('<'))return (negative?'> −':'< '+(signed?'+':''))+'$'+text.slice(1).trim();
 return (negative?'−':signed&&value>0n?'+':'')+'$'+text;
}
export const sinceLabel=(seconds:number)=>new Date(seconds*1000).toLocaleDateString('en-GB',{day:'numeric',month:'short',timeZone:'UTC'});
export const utcTime=(seconds:number)=>new Date(seconds*1000).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'UTC'})+' UTC';
export function windowLabel(seconds:number){
 if(seconds>=WEEK-600&&seconds<=WEEK+3600)return '7 days';
 const days=seconds/86400;
 return days>=1?(Math.floor(days*10)/10).toLocaleString('en-GB',{maximumFractionDigits:1})+' days':Math.floor(seconds/3600)+' hours';
}
