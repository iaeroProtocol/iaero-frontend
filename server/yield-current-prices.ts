// [VERIFIED: docs.dexscreener.com/api/reference, token-pairs/v1]
// Informational USDC valuations only. A market reference is never a swap route
// or evidence that a token is authorised for trading by a quote provider.
import {isAddress,type Address} from 'viem';
import type {YieldAsset,YieldLedger} from '../src/protocol-data/yield-model.ts';
import type {YieldPrice} from '../src/protocol-data/yield-price.ts';
import {validYieldPrice,freshYieldPrice,canonicalYieldUsdc} from '../src/protocol-data/yield-price.ts';
import {EARNED_YIELD_PRICE_MAX_AGE_SECONDS} from '../src/protocol-data/yield-freshness.ts';
import {estimateTokenValue} from './reward-value.ts';
import {priceYieldAssets,type PricePolicy,type PriceProof} from './yield-prices.ts';
import {readBoundedJson} from './read-rpc-relay.ts';
type Config={usdc:string;weth:string;swapper:string;quoteEndpoint:string;valueEndpoint?:string;aliases:{chainId:number;token:string;baseToken:string;decimals:number}[];pricing:PricePolicy;market:{endpoint:string;minLiquidityUsdc:number};markets?:{chainId:number;chain:string;quoteToken:string;quoteSymbol:string;quoteDecimals:number}[]};
type Basis={amount:bigint;value:bigint;price:YieldPrice};
export type CurrentPriceFailure={source:'swap-quote'|'market-reference'|'valuation-api';reason:'http'|'transport'|'invalid-json'|'invalid-response';token:string;symbol:string;status?:number};
const VALUE_ORIGIN='https://iaero-frontend.pages.dev',VALUE_PATH='/api/rewards/value';
const key=(a:YieldAsset)=>[a.chainId,a.token.toLowerCase(),a.decimals,a.symbol.toUpperCase()].join(':'),same=(a:unknown,b:unknown)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const decimal=(v:unknown)=>{if(typeof v!=='string'||!/^\d{1,13}(?:\.\d{1,30})?$/.test(v))return null;const [whole,fraction='']=v.split('.'),n=BigInt(whole)*10n**18n+BigInt((fraction+'0'.repeat(18)).slice(0,18));return n>0n&&n<=10n**30n?n:null;};
const lowPrecisionRatio=(a:{decimals:number|null},amt:bigint,val:bigint)=>a.decimals!==null&&amt<10n**BigInt(a.decimals)&&val<10n**6n;
// A long collection can outlive an early price. Reuse a newer, provenanced
// ratio from its aligned observation without changing any archived fact or age.
export function finalizePendingPrices(assets:YieldAsset[],snapshots:YieldLedger['snapshots'],policy:Pick<PricePolicy,'maxAgeSeconds'|'maxFutureSeconds'>,now=Date.now()){
 const fresh=(p:YieldPrice|undefined):p is YieldPrice=>!!p&&validYieldPrice(p)&&freshYieldPrice(p.observedAt,policy.maxAgeSeconds,policy.maxFutureSeconds,now/1000),ratios=new Map<string,YieldAsset>(),changedKeys:string[]=[];
 for(const snapshot of snapshots)for(const a of [...snapshot.assets,...(snapshot.prices??[])])if(fresh(a.price)&&a.valueUsdcWad!==null&&BigInt(a.amount)>0n&&BigInt(a.valueUsdcWad)>0n&&!lowPrecisionRatio(a,BigInt(a.amount),BigInt(a.valueUsdcWad))){const old=ratios.get(key(a));if(!old||old.price!.observedAt<a.price.observedAt||old.price!.observedAt===a.price.observedAt&&BigInt(a.amount)>BigInt(old.amount))ratios.set(key(a),a);}
 const result=assets.map(a=>{
  if(canonicalYieldUsdc(a)||BigInt(a.amount)===0n)return a;
  const ratio=ratios.get(key(a));
  if(ratio&&(!fresh(a.price)||ratio.price!.observedAt>a.price.observedAt)){changedKeys.push(a.chainId+':'+a.token.toLowerCase());return {...a,valueUsdcWad:(BigInt(a.amount)*BigInt(ratio.valueUsdcWad!)/BigInt(ratio.amount)).toString(),price:{...ratio.price!,carriedForward:true}};}
  if(a.valueUsdcWad!==null&&!fresh(a.price)){changedKeys.push(a.chainId+':'+a.token.toLowerCase());const {price,...rest}=a;return {...rest,valueUsdcWad:null};}
  return a;
 });
 return {assets:result,changedKeys};
}
export function createCurrentYieldPricer(state:YieldLedger,config:Config,options:{fetchImpl?:typeof fetch;now?:()=>number;onFailure?:(failure:CurrentPriceFailure)=>void;onchainPricer?:(assets:YieldAsset[],callOptions?:{maxAgeSeconds?:number})=>Promise<void>}={}){
 const fetcher=options.fetchImpl??fetch,clock=options.now??Date.now,prior=new Map<string,Basis>(),current=new Map<string,Basis>(),attempted=new Map<string,Promise<Basis|null>>();
 const failure=(asset:YieldAsset,source:CurrentPriceFailure['source'],reason:CurrentPriceFailure['reason'],status?:number)=>{
  // Never pass a request, URL, response body or thrown error to a logger.
  try{options.onFailure?.({source,reason,token:asset.token,symbol:asset.symbol,...(typeof status==='number'&&Number.isInteger(status)&&status>=100&&status<=599?{status}:{})});}catch{/* Diagnostics cannot change pricing or fallback. */}
 };
 const usable=(p:YieldPrice,maxAge=config.pricing.maxAgeSeconds)=>validYieldPrice(p)&&freshYieldPrice(p.observedAt,maxAge,config.pricing.maxFutureSeconds,clock()/1000);
 // A transient failed token quote must not poison the later aligned-price
 // phase. Keep successful work shared and allow at most one further attempt.
 const attempts=new Map<string,number>();
 const attempt=async(id:string,load:()=>Promise<Basis|null>,maxAge=config.pricing.maxAgeSeconds):Promise<Basis|null>=>{
  let job=attempted.get(id);
  if(job){
   const value=await job;
   if(!value||usable(value.price,maxAge))return value;
   // A successful early quote can age out during this collection. Its original
   // timestamp stays fixed; the existing two-attempt bound permits one retry.
   if(attempted.get(id)===job)attempted.delete(id);
   return attempt(id,load,maxAge);
  }
  if(!job){
   const count=attempts.get(id)??0;if(count>=2)return Promise.resolve(null);
   attempts.set(id,count+1);job=Promise.resolve().then(load).catch(()=>null);attempted.set(id,job);
   const owned=job;void job.then(value=>{if(!value&&attempted.get(id)===owned)attempted.delete(id);});
  }
  return job;
 };
 const carryForwardMaxAge=Math.max(config.pricing.maxAgeSeconds,EARNED_YIELD_PRICE_MAX_AGE_SECONDS);
 for(const s of state.snapshots)for(const a of [...s.assets,...(s.prices??[])])if(a.price&&usable(a.price,carryForwardMaxAge)&&a.valueUsdcWad!==null&&BigInt(a.valueUsdcWad)>0n&&BigInt(a.amount)>0n&&!lowPrecisionRatio(a,BigInt(a.amount),BigInt(a.valueUsdcWad))){const old=prior.get(key(a));if(!old||old.price.observedAt<a.price.observedAt||old.price.observedAt===a.price.observedAt&&BigInt(a.amount)>old.amount)prior.set(key(a),{amount:BigInt(a.amount),value:BigInt(a.valueUsdcWad),price:{...a.price,carriedForward:true}});}
 const quoteAmount=(asset:YieldAsset)=>asset.decimals!==null&&BigInt(asset.amount)<10n**BigInt(asset.decimals)?10n**BigInt(asset.decimals):BigInt(asset.amount);
 const apply=(asset:YieldAsset,basis:Basis,maxAge=config.pricing.maxAgeSeconds)=>{if(!usable(basis.price,maxAge))return false;asset.valueUsdcWad=(BigInt(asset.amount)*basis.value/basis.amount).toString();asset.price={...basis.price};return true;};
 async function apiValue(asset:YieldAsset,token:string):Promise<Basis|null>{
  if(config.valueEndpoint===undefined)return null;
  let u:URL;
  try{
   u=new URL(config.valueEndpoint);
   if(u.origin!==VALUE_ORIGIN||u.pathname!==VALUE_PATH||u.username||u.password||u.search||u.hash||!isAddress(token))throw Error();
  }catch{failure(asset,'valuation-api','invalid-response');return null;}
  const amount=quoteAmount(asset);
  u.search=new URLSearchParams({token,amount:amount.toString(),...(asset.decimals===null?{}:{decimals:String(asset.decimals)})}).toString();
  let response:Response;
  try{response=await fetcher(u.href,{headers:{accept:'application/json',origin:VALUE_ORIGIN},cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(12000)});}
  catch{failure(asset,'valuation-api','transport');return null;}
  if(response.status>=300&&response.status<400||!response.ok){await response.body?.cancel();failure(asset,'valuation-api','http',response.status);return null;}
  try{
   const data=await readBoundedJson(response,1_000_000),at=clock();
   if(!data||typeof data!=='object'||Array.isArray(data)||typeof data.token!=='string'||!same(data.token,token)||data.amount!==amount.toString()
    ||typeof data.valueWad!=='string'||!/^[1-9]\d{0,77}$/.test(data.valueWad)||BigInt(data.valueWad)>=2n**256n
    ||!Number.isSafeInteger(data.quotedAt)||data.quotedAt<0||at-data.quotedAt>config.pricing.maxAgeSeconds*1000||data.quotedAt-at>config.pricing.maxFutureSeconds*1000)throw Error();
   if(same(token,config.usdc)){
    if(asset.decimals!==6||data.source!=='usdc'||BigInt(data.valueWad)!==amount*10n**12n)throw Error();
   }else if(!['quote','reference'].includes(data.source)||data.source==='reference'&&asset.decimals===null&&BigInt(token)!==0n)throw Error();
   const price:YieldPrice={source:'swap-quote',observedAt:Math.floor(data.quotedAt/1000),reference:VALUE_ORIGIN+VALUE_PATH,carriedForward:false};
   if(!usable(price))throw Error();
   return {amount,value:BigInt(data.valueWad),price};
  }catch{failure(asset,'valuation-api','invalid-response',response.status);return null;}
 }
 async function basePrice(asset:YieldAsset,token:string,maxAge=config.pricing.maxAgeSeconds):Promise<Basis|null>{
  const valuation=await apiValue(asset,token);if(valuation)return valuation;
  let denied=false;
  const input={token:token as Address,amount:quoteAmount(asset),decimals:asset.decimals};
  const quote=await estimateTokenValue(input,{usdc:config.usdc as Address,weth:config.weth as Address},async(sellToken,amount)=>{
   if(denied)throw Error('yield_quote_unavailable');
   // [AUDIT 2026-11-17 B-H1] The validated /api/sweep/quote fixes chain 8453 and the
   // swapper as taker and recipient itself; it takes only these four parameters.
   const u=new URL(config.quoteEndpoint);for(const [k,v] of Object.entries({sellToken,sellAmount:amount.toString(),buyToken:config.usdc,slippageBps:'100'}))u.searchParams.set(k,v);
   // A 422 can reject this amount while the existing reference-unit quote is
   // valid. Authentication and rate denials still suppress redundant retries.
   let r:Response;
   try{r=await fetcher(u.href,{redirect:'manual',signal:AbortSignal.timeout(12000)});}catch{failure(asset,'swap-quote','transport');throw Error('yield_quote_unavailable');}
   if(r.status>=300&&r.status<400){await r.body?.cancel();failure(asset,'swap-quote','http',r.status);throw Error('yield_quote_unavailable');}
   if(!r.ok){await r.body?.cancel();denied=[401,403,429].includes(r.status);failure(asset,'swap-quote','http',r.status);throw Error('yield_quote_unavailable');}
   try{return await readBoundedJson(r,1_000_000);}catch{failure(asset,'swap-quote','invalid-json',r.status);throw Error('yield_quote_unavailable');}
  },clock());
  if(quote.valueWad!==null&&BigInt(quote.valueWad)>0n)return {amount:input.amount,value:BigInt(quote.valueWad),price:{source:'swap-quote',observedAt:Math.floor(quote.quotedAt/1000),reference:config.quoteEndpoint,carriedForward:false}};
  if(asset.decimals===null)return null;
  try{
   const u=new URL(config.market.endpoint);if(u.protocol!=='https:'||u.hostname!=='api.dexscreener.com'||u.username||u.password||u.search||u.hash)throw Error('yield_market_configuration');
   u.pathname='/token-pairs/v1/base/'+token;const r=await fetcher(u.href,{headers:{accept:'application/json'},redirect:'manual',signal:AbortSignal.timeout(12000)});if(r.status>=300&&r.status<400||!r.ok){await r.body?.cancel();failure(asset,'market-reference','http',r.status);return null;}const rows=await readBoundedJson(r,1_000_000);if(!Array.isArray(rows)||rows.length>1000)return null;const pairObservedAt=Math.floor(clock()/1000);
   const pairs=rows.filter(p=>p?.chainId==='base'&&same(p.baseToken?.address,token)&&same(p.baseToken?.symbol,asset.symbol)&&typeof p.pairAddress==='string'&&/^0x[0-9a-f]{40}$/i.test(p.pairAddress)&&typeof p.liquidity?.usd==='number'&&Number.isFinite(p.liquidity.usd)&&p.liquidity.usd>=config.market.minLiquidityUsdc&&typeof p.liquidity.quote==='number'&&Number.isFinite(p.liquidity.quote)&&p.liquidity.quote>0&&decimal(p.priceNative)!==null).sort((a,b)=>b.liquidity.usd-a.liquidity.usd);
   const direct=pairs.find(p=>same(p.quoteToken?.address,config.usdc)&&p.liquidity.quote>=config.market.minLiquidityUsdc/4);
   if(direct)return {amount:10n**BigInt(asset.decimals),value:decimal(direct.priceNative)!,price:{source:'market-reference',observedAt:pairObservedAt,reference:'base:'+direct.pairAddress.toLowerCase(),carriedForward:false}};
   // A WETH-quoted market needs a separately validated WETH/USDC ratio.
   // Neither its priceUsd field nor a $1 peg assumption enters this estimate.
   const wrapped=pairs.filter(p=>!same(token,config.weth)&&same(p.quoteToken?.address,config.weth)&&same(p.quoteToken?.symbol,'WETH'));
   if(!wrapped.length)return null;
   const weth:YieldAsset={chainId:8453,token:config.weth,decimals:18,symbol:'WETH',amount:(10n**18n).toString(),valueUsdcWad:null},id=key(weth);
   let basis=current.get(id);
   if(!basis||!usable(basis.price,maxAge)){
    basis=await attempt(id,()=>basePrice(weth,config.weth,maxAge),maxAge)??undefined;
    if(basis&&usable(basis.price,maxAge))current.set(id,basis);
   }
   if(!basis||!usable(basis.price,maxAge))return null;
   const pair=wrapped.find(p=>p.liquidity.quote*Number(basis!.value)/Number(basis!.amount)>=config.market.minLiquidityUsdc/4);
   if(!pair)return null;
   const value=decimal(pair.priceNative)!*basis.value/basis.amount;if(value<=0n||value>10n**30n)return null;
   return {amount:10n**BigInt(asset.decimals),value,price:{source:'market-reference',observedAt:Math.min(pairObservedAt,basis.price.observedAt),reference:'base:'+pair.pairAddress.toLowerCase()+' via '+basis.price.reference,carriedForward:basis.price.carriedForward}};
  }catch{return null;}
 }
 async function chainMarketPrice(asset:YieldAsset,maxAge=config.pricing.maxAgeSeconds):Promise<Basis|null>{
  const market=config.markets?.find(m=>m.chainId===asset.chainId),slugs:Record<number,string>={1:'ethereum',42161:'arbitrum',4663:'robinhood'};
  if(!market||slugs[market.chainId]!==market.chain||asset.decimals===null||same(asset.token,market.quoteToken)||!config.pricing.assets.some(r=>r.chainId===market.chainId&&same(r.token,market.quoteToken)&&same(r.symbol,market.quoteSymbol)&&r.decimals===market.quoteDecimals))return null;
  try{
   const u=new URL(config.market.endpoint);if(u.protocol!=='https:'||u.hostname!=='api.dexscreener.com'||u.username||u.password||u.search||u.hash)return null;
   u.pathname='/token-pairs/v1/'+market.chain+'/'+asset.token;
   const response=await fetcher(u.href,{headers:{accept:'application/json'},redirect:'manual',signal:AbortSignal.timeout(12000)});if(response.status>=300&&response.status<400||!response.ok){await response.body?.cancel();failure(asset,'market-reference','http',response.status);return null;}
   const rows=await readBoundedJson(response,1_000_000);if(!Array.isArray(rows)||rows.length>1000)return null;const pairObservedAt=Math.floor(clock()/1000);
   const pairs=rows.filter(p=>p?.chainId===market.chain&&same(p.baseToken?.address,asset.token)&&same(p.baseToken?.symbol,asset.symbol)&&same(p.quoteToken?.address,market.quoteToken)&&same(p.quoteToken?.symbol,market.quoteSymbol)&&typeof p.pairAddress==='string'&&/^0x(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(p.pairAddress)&&typeof p.liquidity?.usd==='number'&&Number.isFinite(p.liquidity.usd)&&p.liquidity.usd>=config.market.minLiquidityUsdc&&typeof p.liquidity.quote==='number'&&Number.isFinite(p.liquidity.quote)&&p.liquidity.quote>0&&decimal(p.priceNative)!==null).sort((a,b)=>b.liquidity.usd-a.liquidity.usd);
   if(!pairs.length)return null;
   const quote:YieldAsset={chainId:market.chainId,token:market.quoteToken,decimals:market.quoteDecimals,symbol:market.quoteSymbol,amount:(10n**BigInt(market.quoteDecimals)).toString(),valueUsdcWad:null},id=key(quote);
   let basis=current.get(id);
   if(!basis||!usable(basis.price,maxAge)){
    basis=await attempt(id+':quote-feed',async()=>{await priceYieldAssets([quote],{...config.pricing,maxAgeSeconds:maxAge},{fetchImpl:fetcher,time:Math.floor(clock()/1000)});return quote.valueUsdcWad!==null&&BigInt(quote.valueUsdcWad)>0n&&quote.price&&usable(quote.price,maxAge)?{amount:BigInt(quote.amount),value:BigInt(quote.valueUsdcWad),price:quote.price}:null;},maxAge)??undefined;if(basis&&usable(basis.price,maxAge))current.set(id,basis);
   }
   if(!basis||!usable(basis.price,maxAge))return null;
   const quoteUnitValue=basis.value*10n**BigInt(market.quoteDecimals)/basis.amount;
   const pair=pairs.find(p=>p.liquidity.quote*Number(quoteUnitValue)/1e18>=config.market.minLiquidityUsdc/4);if(!pair)return null;
   const value=decimal(pair.priceNative)!*quoteUnitValue/10n**18n;if(value<=0n||value>10n**30n)return null;
   return {amount:10n**BigInt(asset.decimals),value,price:{source:'market-reference',observedAt:Math.min(pairObservedAt,basis.price.observedAt),reference:market.chain+':'+pair.pairAddress.toLowerCase()+' via '+basis.price.reference,carriedForward:basis.price.carriedForward}};
  }catch{return null;}
 }
 return async function price(assets:YieldAsset[],callOptions?:{maxAgeSeconds?:number}){
  const maxAge=callOptions?.maxAgeSeconds??config.pricing.maxAgeSeconds;
  for(const asset of assets){if(asset.valueUsdcWad!==null)continue;const id=key(asset),live=current.get(id);if(live&&apply(asset,live,maxAge))continue;}
  if(options.onchainPricer){
   const needOnchain=assets.filter(a=>a.valueUsdcWad===null&&a.decimals!==null);
   if(needOnchain.length){
    try{await options.onchainPricer(needOnchain,{maxAgeSeconds:maxAge});}catch{/* On-chain read failure falls through to existing fallbacks. */}
    for(const asset of needOnchain){
     if(asset.valueUsdcWad!==null&&BigInt(asset.valueUsdcWad)>0n&&BigInt(asset.amount)>0n&&asset.price&&usable(asset.price,maxAge)){
      const id=key(asset),old=current.get(id),amt=BigInt(asset.amount),val=BigInt(asset.valueUsdcWad);
      const lowPrecision=asset.decimals!==null&&amt<10n**BigInt(asset.decimals)&&val<10n**6n;
      if(!lowPrecision&&(!old||asset.price.observedAt>old.price.observedAt||asset.price.observedAt===old.price.observedAt&&amt>=old.amount))current.set(id,{amount:amt,value:val,price:{...asset.price}});
     }
    }
   }
  }
  for(const asset of assets){if(asset.valueUsdcWad!==null)continue;const id=key(asset),live=current.get(id);if(live&&apply(asset,live,maxAge))continue;
   const alias=config.aliases.find(a=>a.chainId===asset.chainId&&same(a.token,asset.token)&&a.decimals===asset.decimals);
   if(asset.chainId===8453||alias){const basis=await attempt(id,()=>basePrice(asset,alias?.baseToken??asset.token,maxAge),maxAge);if(basis&&apply(asset,basis,maxAge))current.set(id,basis);}
   else if(config.markets?.some(m=>m.chainId===asset.chainId)){const basis=await attempt(id,()=>chainMarketPrice(asset,maxAge),maxAge);if(basis&&apply(asset,basis,maxAge))current.set(id,basis);}
  }
  const proofs:Map<string,PriceProof>=await priceYieldAssets(assets,{...config.pricing,maxAgeSeconds:maxAge},{fetchImpl:fetcher,time:Math.floor(clock()/1000)});
  for(const asset of assets){
   const id=key(asset);
   // A valid feed can be older than a known market ratio. Pick the freshest
   // same-identity observation before aligned copies become immutable facts.
   if(asset.valueUsdcWad!==null&&!asset.price)continue;
   const incoming=asset.price&&asset.valueUsdcWad!==null&&BigInt(asset.valueUsdcWad)>0n&&BigInt(asset.amount)>0n&&usable(asset.price,maxAge)?{amount:BigInt(asset.amount),value:BigInt(asset.valueUsdcWad),price:{...asset.price}}:undefined;
   let best=incoming;
   for(const basis of [current.get(id),prior.get(id)])if(basis&&usable(basis.price,maxAge)&&(!best||basis.price.observedAt>best.price.observedAt||basis.price.observedAt===best.price.observedAt&&basis.amount>best.amount))best=basis;
   if(best){
    if(best!==incoming&&apply(asset,best,maxAge))proofs.delete(asset.chainId+':'+asset.token.toLowerCase());
    // A saved fallback must not suppress the allowed retry of a failed live
    // quote in a later phase. Successful live/feed work remains shared.
    const lowPrecision=asset.decimals!==null&&best.amount<10n**BigInt(asset.decimals)&&best.value<10n**6n;
    if(best!==prior.get(id)&&!lowPrecision){
     const old=current.get(id);
     if(!old||best.price.observedAt>old.price.observedAt||best.price.observedAt===old.price.observedAt&&best.amount>=old.amount)current.set(id,best);
    }
   }
  }
  return proofs;
 };
}
