import {acceptedReadCoverage,type ReadCoverage} from '../src/protocol-data/read-coverage.ts';
import policy from '../config/liq-yield.json' with {type:'json'};
import yieldPolicy from '../config/protocol-yield.json' with {type:'json'};
import {priceYieldAssets} from './yield-prices.ts';
import {validateYieldReport} from '../src/protocol-data/validate-report.ts';
import {yieldFreshness,EARNED_YIELD_PRICE_MAX_AGE_SECONDS,YIELD_REPORT_MAX_AGE_MS} from '../src/protocol-data/yield-freshness.ts';
import {readBoundedJson} from './read-rpc-relay.ts';
import type {Bootstrap} from '../src/live/types.ts';
class LiqYieldError extends Error{}
const E18=10n**18n,word=(v:unknown):v is string=>typeof v==='string'&&/^\d{1,78}$/.test(v)&&BigInt(v)<2n**256n;
export type LiqYieldReport={stakingVersion?:'legacy'|'v3-usdc';basis?:'observed-protocol-income'|'published-forecast';incomeWindowStart?:number;incomeWindowEnd?:number;incomeProvisional?:boolean;sourceExpiresAtMs?:number;weeklyProtocolUsdcWad?:string;readCoverage?:ReadCoverage;status:'estimated'|'unavailable';aprPct:number|null;reason:string|null;readAtMs:number;asOfBlock:string;chainTimestamp:number;readProviders:number;forecastUpdatedAt:string|null;forecastEpochStart:number|null;forecastMaxAgeSeconds:number;weeklyProtocolUsdWad:string|null;weeklyLiqUsdcWad:string|null;totalStaked:string|null;stakedValueUsdcWad:string|null;liqPriceUsdcWad:string|null;usdcPriceUsdWad:string|null;revenueShareBps:number;annualWeeks:number;sourceUrl:string};
// [VERIFIED: old useStaking.calculateLiqStakingAPR; TreasuryDistributor.LIQ_SHARE_BPS]
// Keep the published forecast method as APR, not compounded or actually received APY.
export function calculateLiqApr(weeklyUsd:bigint,totalStaked:bigint,liqPriceUsdc:bigint,usdcPriceUsd:bigint,decimals=18){
 if(weeklyUsd<0n||totalStaked<0n||liqPriceUsdc<=0n||usdcPriceUsd<=0n||!Number.isInteger(decimals)||decimals<0||decimals>36)throw new LiqYieldError('LIQ yield inputs unavailable.');
 const weeklyLiqUsdc=weeklyUsd*BigInt(policy.revenueShareBps)/10000n*E18/usdcPriceUsd,stakedValueUsdc=totalStaked*liqPriceUsdc/10n**BigInt(decimals);
 if(totalStaked>0n&&stakedValueUsdc===0n)throw new LiqYieldError('LIQ staking value is below the calculation precision.');
 const aprPct=stakedValueUsdc===0n?0:Number(weeklyLiqUsdc*BigInt(policy.annualWeeks)*E18/stakedValueUsdc)/1e18*100;if(!Number.isFinite(aprPct))throw new LiqYieldError('LIQ yield is outside the supported range.');return {aprPct,weeklyLiqUsdc,stakedValueUsdc};
}
export function readWeeklyForecast(data:any,now:number){
 if(data?.stale===true)throw new LiqYieldError('The publisher marked the weekly forecast stale; a new forecast is required.');
 const updated=typeof data?.updatedAt==='string'?Date.parse(data.updatedAt):NaN;
 if(!Number.isFinite(updated)||updated>now+60000||now-updated>policy.forecastMaxAgeSeconds*1000)throw new LiqYieldError('The published weekly forecast is unavailable or older than seven days.');
 if(!Number.isSafeInteger(data.epochStart)||data.epochStart<0||data.epochStart*1000>updated+60000||updated-data.epochStart*1000>7*86400000+3600000)throw new LiqYieldError('The forecast week could not be verified.');
 let weekly:bigint;if(data.estimatedWeeklyUSD_1e18!==undefined){if(!word(data.estimatedWeeklyUSD_1e18))throw new LiqYieldError('Invalid weekly forecast.');weekly=BigInt(data.estimatedWeeklyUSD_1e18);}else{if(!word(data.stakersWeeklyUSD_1e18)||data.splitBps?.stakers!==undefined&&data.splitBps.stakers!==policy.stakersShareBps)throw new LiqYieldError('Invalid weekly forecast.');weekly=BigInt(data.stakersWeeklyUSD_1e18)*10000n/BigInt(policy.stakersShareBps);}
 return {weekly,updatedAt:new Date(updated).toISOString(),epochStart:data.epochStart};
}
// Gross earned income is already denominated in USDC. It includes token
// growth plus claims and is distinct from rewards funded to LIQ stakers.
export function readProtocolIncome(value:unknown,now:number){
 const report=validateYieldReport(value),a=report.summary.annualised,freshness=yieldFreshness(report,now);
 // Only the measured income is used. From the iAERO-basis reports on, income
 // is stated even when the window END has no recorded capital (earnedApy null);
 // an older report still needs its earnedApy, as before.
 if(!Number.isSafeInteger(report.readAtMs)||report.readAtMs>now+5000||now-report.readAtMs>YIELD_REPORT_MAX_AGE_MS||!a||!word(a.earnedIncomeUsdcWad)||a.earnedApy===null&&a.capitalBasis===undefined||!Number.isSafeInteger(a.windowSeconds)||a.windowSeconds<=0||a.windowSeconds>604800||freshness.earnedPriceExpired)throw new LiqYieldError('A fresh measured protocol-income window is unavailable.');
 const expiry=Math.min(report.readAtMs+YIELD_REPORT_MAX_AGE_MS,freshness.earnedPriceObservedAt===null?Infinity:(freshness.earnedPriceObservedAt+EARNED_YIELD_PRICE_MAX_AGE_SECONDS)*1000);
 if(expiry<=now)throw new LiqYieldError('The protocol-income price observation has expired.');
 return {weeklyUsdc:BigInt(a.earnedIncomeUsdcWad)*604800n/BigInt(a.windowSeconds),start:a.windowStart,end:a.windowEnd,provisional:a.provisional,expiresAt:expiry};
}
export async function loadLiqYield(boot:Bootstrap,options:{fetchImpl?:typeof fetch;now?:number;protocolReport?:()=>Promise<unknown>}={}):Promise<LiqYieldReport>{
 const now=options.now??Date.now(),fetcher=options.fetchImpl??fetch,m=boot.metrics.market,totals=boot.metrics.liqStaking;
 const marketReadAt=m&&Number.isSafeInteger(m.readAtMs)&&m.readAtMs>0?Math.min(now,m.readAtMs):now;
 const out:LiqYieldReport={stakingVersion:boot.liqYieldVersion??'legacy',readCoverage:boot.readCoverage,status:'unavailable',aprPct:null,reason:null,readAtMs:marketReadAt,asOfBlock:boot.snapshot.block,chainTimestamp:boot.snapshot.timestamp,readProviders:boot.snapshot.independentProviders,forecastUpdatedAt:null,forecastEpochStart:null,forecastMaxAgeSeconds:policy.forecastMaxAgeSeconds,weeklyProtocolUsdWad:null,weeklyLiqUsdcWad:null,totalStaked:totals?.totalStaked??null,stakedValueUsdcWad:null,liqPriceUsdcWad:m?.liqPriceUsdcWad??null,usdcPriceUsdWad:null,revenueShareBps:policy.revenueShareBps,annualWeeks:policy.annualWeeks,sourceUrl:policy.forecastUrl};
 try{
  if(!boot.liqStakingReady||!totals||!word(totals.totalStaked)||!acceptedReadCoverage(boot.snapshot.independentProviders,boot.readCoverage))throw new LiqYieldError('Verified LIQ staking totals are unavailable.');
  if(totals.paused!==false)throw new LiqYieldError('LIQ staking is paused.');
  if(boot.liqYieldVersion==='v3-usdc'&&BigInt(totals.totalStaked)===0n)throw new LiqYieldError('No LIQ is staked in the new USDC pool yet.');
  if(!m||!acceptedReadCoverage(m.readProviders,boot.readCoverage)||!Number.isSafeInteger(m.readAtMs)||now-m.readAtMs>120000||m.readAtMs>now+60000||!word(m.liqPriceUsdcWad)||BigInt(m.liqPriceUsdcWad)<=0n||m.liqDecimals===null)throw new LiqYieldError('A current verified LIQ price is unavailable.');
  if(options.protocolReport){
   try{
    const income=readProtocolIncome(await options.protocolReport(),now);
    // Identity conversion: the input is USDC, so no USD peg assumption enters this path.
    const rate=calculateLiqApr(income.weeklyUsdc,BigInt(totals.totalStaked),BigInt(m.liqPriceUsdcWad!),E18,m.liqDecimals!);
    const sourceExpiresAtMs=Math.min(income.expiresAt,marketReadAt+YIELD_REPORT_MAX_AGE_MS);
    return {...out,status:'estimated',reason:income.provisional?'Based on provisional observed protocol income; LIQ distribution is separate.':'Based on observed protocol income; LIQ distribution is separate.',basis:'observed-protocol-income',sourceUrl:'/api/protocol-yield',incomeWindowStart:income.start,incomeWindowEnd:income.end,incomeProvisional:income.provisional,sourceExpiresAtMs,weeklyProtocolUsdcWad:income.weeklyUsdc.toString(),aprPct:rate.aprPct,weeklyLiqUsdcWad:rate.weeklyLiqUsdc.toString(),stakedValueUsdcWad:rate.stakedValueUsdc.toString()};
   }catch{/* A valid published forecast remains a separately labelled fallback. */}
  }
  const asset={chainId:8453,token:boot.registry.legacy.USDC,amount:'1000000',decimals:6,symbol:'USDC',valueUsdcWad:null as string|null};
  const [forecast,proofs]=await Promise.all([
   (async()=>{const response=await fetcher(policy.forecastUrl,{cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(10000)});if(response.status>=300&&response.status<400||!response.ok){await response.body?.cancel();throw new LiqYieldError('The published weekly forecast is unavailable.');}const data=await readBoundedJson(response,1_000_000),published=typeof data?.updatedAt==='string'?Date.parse(data.updatedAt):NaN;
    if(Number.isFinite(published)&&published<=now+60000)out.forecastUpdatedAt=new Date(published).toISOString();
    return readWeeklyForecast(data,now);})(),
   priceYieldAssets([asset],yieldPolicy.pricing,{time:Math.floor(now/1000),fetchImpl:fetcher})
  ]);
  Object.assign(out,{forecastUpdatedAt:forecast.updatedAt,forecastEpochStart:forecast.epochStart,weeklyProtocolUsdWad:forecast.weekly.toString()});
  const usdc=proofs.get('8453:'+asset.token.toLowerCase());if(!usdc)throw new LiqYieldError('The USD-to-USDC reference price is unavailable.');
  const rate=calculateLiqApr(forecast.weekly,BigInt(totals.totalStaked),BigInt(m.liqPriceUsdcWad!),BigInt(usdc.usdcPriceUsdWad),m.liqDecimals!);
  return {...out,status:'estimated',basis:'published-forecast',reason:null,aprPct:rate.aprPct,weeklyLiqUsdcWad:rate.weeklyLiqUsdc.toString(),stakedValueUsdcWad:rate.stakedValueUsdc.toString(),usdcPriceUsdWad:usdc.usdcPriceUsdWad};
 }catch(error){out.reason=error instanceof LiqYieldError?error.message:'The LIQ yield estimate is temporarily unavailable.';return out;}
}
let cached:{at:number;value:LiqYieldReport}|undefined,active:Promise<LiqYieldReport>|undefined;
export async function liqYield(bootstrap:()=>Promise<Bootstrap>){
 const now=Date.now();
 if(cached&&now-cached.at<60000&&now-cached.value.readAtMs<105000&&(cached.value.sourceExpiresAtMs===undefined||cached.value.sourceExpiresAtMs>now))return cached.value;
 active??=bootstrap().then(boot=>loadLiqYield(boot)).then(value=>{cached={at:Date.now(),value};return value;}).finally(()=>{active=undefined;});
 return active;
}
