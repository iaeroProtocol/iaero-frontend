import {annualisedApy,simpleApr,CAPITAL_BASIS,WEEK} from './yield-model.ts';
import {validYieldPrice} from './yield-price.ts';
import {validateRealisedYield} from './realised-yield.ts';
const uint=(v:unknown)=>typeof v==='string'&&/^\d{1,78}$/.test(v)&&BigInt(v)<2n**256n;
const value=(v:unknown)=>v===null||uint(v),integer=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>=0,address=(v:unknown)=>typeof v==='string'&&/^0x[a-f0-9]{40}$/i.test(v),hash=(v:unknown)=>typeof v==='string'&&/^0x[a-f0-9]{64}$/i.test(v),text=(v:unknown,max=100)=>typeof v==='string'&&v.length<=max&&!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(v);
const close=(rate:unknown,expected:number|null)=>typeof rate==='number'&&expected!==null&&Math.abs(rate-expected)<=1e-9*Math.max(1,expected);
// Reports from the iAERO window-end basis state every input of every rate:
// each figure must be reproducible from the fields beside it.
function validateIaeroBasis(a:any,d:any,fail:()=>never){
 const rate=(v:unknown)=>v===null||typeof v==='number'&&Number.isFinite(v)&&v>=0;
 if(a.capitalBasis!==null&&a.capitalBasis!==CAPITAL_BASIS||![a.grossApy,a.grossApr,a.stakersNetApy,a.stakersNetApr].every(rate)||![a.stakersNetIncomeUsdcWad,a.stakersCapitalUsdcWad,a.iaeroPriceUsdcWad,a.iaeroTotalSupply,a.xiaeroTotalStaked].every(value)||a.iaeroPriceBlock!==null&&!uint(a.iaeroPriceBlock)||a.stakersNetUnavailableReason!==null&&!text(a.stakersNetUnavailableReason,300))fail();
 if(a.stakersBps!==null&&(!Number.isInteger(a.stakersBps)||a.stakersBps<0||a.stakersBps>10000)||a.iaeroDecimals!==null&&(!Number.isInteger(a.iaeroDecimals)||a.iaeroDecimals<0||a.iaeroDecimals>36))fail();
 if(a.iaeroPriceObservedAt!==null&&(!integer(a.iaeroPriceObservedAt)||a.iaeroPriceObservedAt>a.windowEnd||!integer(d.readAtMs)||a.iaeroPriceObservedAt>d.readAtMs/1000+60))fail();
 // The legacy name earnedApy is the gross rate; both always agree.
 if(a.grossApy!==a.earnedApy)fail();
 const priced=a.capitalBasis===CAPITAL_BASIS;
 if(priced!==(a.capitalUsdcWad!==null)||priced&&[a.iaeroPriceUsdcWad,a.iaeroTotalSupply,a.iaeroDecimals,a.iaeroPriceObservedAt,a.iaeroPriceBlock].some(v=>v===null))fail();
 if(!priced&&(a.earnedApy!==null||a.receivedApy!==null||a.stakersNetApy!==null))fail();
 if(priced){const scale=10n**BigInt(a.iaeroDecimals);if(BigInt(a.iaeroTotalSupply)*BigInt(a.iaeroPriceUsdcWad)/scale!==BigInt(a.capitalUsdcWad))fail();}
 if(a.earnedApy===null?a.grossApr!==null:!close(a.grossApr,simpleApr(BigInt(a.earnedIncomeUsdcWad),BigInt(a.capitalUsdcWad),a.windowSeconds)))fail();
 if(a.stakersNetApy===null){if(a.stakersNetApr!==null||a.stakersNetIncomeUsdcWad!==null||a.stakersCapitalUsdcWad!==null||a.stakersNetUnavailableReason===null)fail();return;}
 if(a.earnedApy===null||a.stakersBps===null||a.xiaeroTotalStaked===null||a.stakersNetIncomeUsdcWad===null||a.stakersCapitalUsdcWad===null||a.stakersNetUnavailableReason!==null)fail();
 const net=BigInt(a.earnedIncomeUsdcWad)*BigInt(a.stakersBps)/10000n,staked=BigInt(a.xiaeroTotalStaked)*BigInt(a.iaeroPriceUsdcWad)/10n**BigInt(a.iaeroDecimals);
 if(net.toString()!==a.stakersNetIncomeUsdcWad||staked.toString()!==a.stakersCapitalUsdcWad||!close(a.stakersNetApy,annualisedApy(net,staked,a.windowSeconds))||!close(a.stakersNetApr,simpleApr(net,staked,a.windowSeconds)))fail();
}
export function validateYieldReport(d:any){
 const fail=()=>{throw Error('Yield report unavailable. Saved history is retained.');},s=d?.summary;
 if(!d||d.positionId!=='1584'||!s||!Array.isArray(d.chains)||d.chains.length>16||!Array.isArray(d.assets)||d.assets.length>10000||!Array.isArray(d.claims)||d.claims.length>200||!Array.isArray(d.errors)||!integer(d.storedClaims)||!integer(d.storedObservations)||d.readAtMs!==null&&(!integer(d.readAtMs)||d.readAtMs>Date.now()+60000))fail();
 if(![s.receivedValueUsdcWad,s.pendingValueUsdcWad].every(value)||![s.historyComplete,s.receivedPartial,s.pendingPartial].every(v=>typeof v==='boolean')||![s.receivedApy7d,s.earnedApy7d].every(v=>v===null||typeof v==='number'&&Number.isFinite(v)&&v>=0)||s.apyUnavailableReason!==null&&!text(s.apyUnavailableReason,300))fail();
 if(s.capitalBasis!==undefined&&s.capitalBasis!==null&&s.capitalBasis!==CAPITAL_BASIS)fail();
 if(s.earnedPriceObservedAt!==undefined&&s.earnedPriceObservedAt!==null&&(!integer(s.earnedPriceObservedAt)||!integer(d.readAtMs)||s.earnedPriceObservedAt>d.readAtMs/1000+60))fail();
 const ids=new Set<number>();for(const c of d.chains){if(!integer(c.chainId)||c.chainId<=0||ids.has(c.chainId)||!integer(c.providers)||c.providers>10||!text(c.name)||!text(c.status))fail();ids.add(c.chainId);if(c.explorer!==undefined){try{const u=new URL(c.explorer);if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash)fail();}catch{fail();}}}
 if(s.annualised!==undefined){
  const a=s.annualised;
  if(!a||!integer(a.windowEnd)||a.windowStart!==null&&!integer(a.windowStart)||a.windowSeconds!==null&&(!integer(a.windowSeconds)||a.windowSeconds<1||a.windowSeconds>WEEK)||a.windowSeconds!==null&&(a.windowStart===null||a.windowEnd-a.windowStart!==a.windowSeconds)||typeof a.provisional!=='boolean'||!['verified','provisional','unavailable'].includes(a.qualification)||!Array.isArray(a.unverifiedChainIds)||new Set(a.unverifiedChainIds).size!==a.unverifiedChainIds.length||a.unverifiedChainIds.some((id:number)=>!ids.has(id))||![a.earnedApy,a.receivedApy].every(v=>v===null||typeof v==='number'&&Number.isFinite(v)&&v>=0)||![a.earnedIncomeUsdcWad,a.receivedIncomeUsdcWad,a.capitalUsdcWad].every(value)||![a.earnedUnavailableReason,a.receivedUnavailableReason].every(v=>v===null||text(v,300))||a.provisional!==(a.windowSeconds!==WEEK||a.unverifiedChainIds.length>0))fail();
  if(a.earnedPriceObservedAt!==undefined&&a.earnedPriceObservedAt!==null&&(!integer(a.earnedPriceObservedAt)||!integer(d.readAtMs)||a.earnedPriceObservedAt>d.readAtMs/1000+60))fail();
  const available=a.earnedApy!==null||a.receivedApy!==null;
  if(a.qualification!==(available?a.provisional?'provisional':'verified':'unavailable')||available&&(a.windowSeconds===null||a.capitalUsdcWad===null||BigInt(a.capitalUsdcWad)<=0n)||d.asOfTimestamp!==undefined&&a.windowEnd!==d.asOfTimestamp)fail();
  for(const [rate,income] of [[a.earnedApy,a.earnedIncomeUsdcWad],[a.receivedApy,a.receivedIncomeUsdcWad]])if(rate!==null){if(income===null)fail();const expected=annualisedApy(BigInt(income),BigInt(a.capitalUsdcWad),a.windowSeconds);if(expected===null||Math.abs(rate-expected)>1e-9*Math.max(1,expected))fail();}
  if(a.capitalBasis!==undefined)validateIaeroBasis(a,d,fail);
 }
 for(const a of d.assets)if(!ids.has(a.chainId)||!address(a.token)||!uint(a.amount)||!value(a.valueUsdcWad)||!text(a.symbol,32)||a.price!==undefined&&(!validYieldPrice(a.price)||a.valueUsdcWad===null||a.price.observedAt>Date.now()/1000+60)||a.decimals!==null&&(!integer(a.decimals)||a.decimals>36))fail();
 for(const c of d.claims)if(!ids.has(c.chainId)||!address(c.token)||!address(c.recipient)||!hash(c.transactionHash)||!uint(c.amount)||!value(c.valueUsdcWad)||c.historicalValueUsdcWad!==undefined&&!value(c.historicalValueUsdcWad)||!text(c.symbol,32)||!integer(c.timestamp)||!integer(c.logIndex)||c.decimals!==null&&(!integer(c.decimals)||c.decimals>36))fail();
 if(d.chainTotals!==undefined){if(!Array.isArray(d.chainTotals)||d.chainTotals.length>16)fail();const seen=new Set<number>();for(const c of d.chainTotals){if(!ids.has(c.chainId)||seen.has(c.chainId)||!value(c.pendingValueUsdcWad)||c.receivedValueUsdcWad!==undefined&&!value(c.receivedValueUsdcWad)||!text(c.name)||!Array.isArray(c.unpricedTokens)||!c.unpricedTokens.every((t:any)=>address(t.token)&&text(t.symbol,32)))fail();seen.add(c.chainId);}}
 if(d.receivedHistory!==undefined){if(!Array.isArray(d.receivedHistory)||d.receivedHistory.length>8)fail();for(const day of d.receivedHistory)if(!integer(day.timestamp)||!integer(day.claims)||!value(day.valueUsdcWad)||typeof day.partial!=='boolean')fail();}
 if(d.realised!==undefined){validateRealisedYield(d.realised);if(d.realised.readAtMs>d.readAtMs||d.realised.windowEnd>d.readAtMs/1000+60)fail();}
 return d;
}
