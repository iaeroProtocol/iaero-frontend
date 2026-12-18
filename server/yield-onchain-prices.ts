// On-chain verified Aero pool current pricer across all allocated chains.
// Reads registered CL (slot0/liquidity) and V2 (getReserves/POOL_TYPE) pools
// directly from each chain's LeafVoter.FACTORY_REGISTRY() at fresh spot blocks
// without external price APIs (DeFiLlama / DexScreener).
import {isAddress,stringToHex} from 'viem';
import type {YieldAsset} from '../src/protocol-data/yield-model.ts';
import {freshYieldPrice,type YieldPrice} from '../src/protocol-data/yield-price.ts';

const ZERO='0x0000000000000000000000000000000000000000';
const E18=10n**18n,Q96=2n**96n,Q192=2n**192n;
const MAX_PRICE_WAD=10n**30n;
const STABLE=stringToHex('V2_STABLE',{size:32}).toLowerCase();
const VOLATILE=stringToHex('V2_VOLATILE',{size:32}).toLowerCase();
const same=(a:unknown,b:unknown)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const nonZeroAddress=(v:unknown):v is string=>typeof v==='string'&&isAddress(v)&&!same(v,ZERO);

export type OnchainHubToken={token:string;symbol:string;decimals:number};
export type OnchainChainHubs={weth?:string;nativeWrapped?:string;extra:OnchainHubToken[]};
export type OnchainPricingConfig={
 minDepthUsdc:number;
 minHubDepthUsdc:number;
 maxSpreadBps:number;
 hubs:Record<string,OnchainChainHubs>;
};
export type OnchainPriceContext={
 source:{key:string;chainId:number;usdc:string|null};
 clients:{getBlock?:(args:{blockTag:'latest'}|{blockNumber:bigint})=>Promise<{number:bigint;timestamp:bigint;hash?:string}>}[];
 block:bigint;
 timestamp:number;
 factory:string;
 read:(address:string,signature:string,args?:readonly unknown[],at?:bigint)=>Promise<any>;
 header?:(at:bigint)=>Promise<{timestamp:bigint;hash:string}>;
};

type FactoryOption={factory:string;kind:'CL'|'V2';spacing:number};
type HubEntry={token:string;decimals:number;priceUsdcWad:bigint;observedAt:number;reference:string};
type PoolQuote={priceUsdcWad:bigint;depthUsdcWad:bigint;observedAt:number;reference:string};
type TokenResult={priceUsdcWad:bigint;price:YieldPrice};
type ChainSession={
 ctx:OnchainPriceContext;
 block:bigint;
 timestamp:number;
 options:FactoryOption[];
 decimalsCache:Map<string,Promise<number|null>>;
 hubs:Map<string,HubEntry>;
 wethHub?:HubEntry;
 nativeHub?:HubEntry;
 nativeLeaf?:HubEntry;
 tier1Token?:string;
 tier2Tokens:Set<string>;
};

function boundReference(ref:string){return ref.length<=300?ref:ref.slice(0,300);}

function selectQualifyingPool(quotes:PoolQuote[],minDepthUsdcWad:bigint,maxSpreadBps:bigint):PoolQuote|null{
 const deep=quotes.filter(q=>q.priceUsdcWad>0n&&q.priceUsdcWad<=MAX_PRICE_WAD&&q.depthUsdcWad>=minDepthUsdcWad)
  .sort((a,b)=>a.depthUsdcWad===b.depthUsdcWad?0:a.depthUsdcWad>b.depthUsdcWad?-1:1);
 if(!deep.length)return null;
 if(deep.length>1){
  let min=deep[0].priceUsdcWad,max=deep[0].priceUsdcWad;
  for(const q of deep){if(q.priceUsdcWad<min)min=q.priceUsdcWad;if(q.priceUsdcWad>max)max=q.priceUsdcWad;}
  if((max-min)*10000n>maxSpreadBps*min)return null;
 }
 return deep[0];
}

/** Spot block for informational current prices (falls back to finalized block
 * if latest read fails or providers disagree on tip). */
async function resolveSpotBlock(ctx:OnchainPriceContext,maxFutureSeconds:number,nowSec:number):Promise<{block:bigint;timestamp:number}>{
 try{
  if(!ctx.clients.length||!ctx.clients.every(c=>typeof c?.getBlock==='function'))return {block:ctx.block,timestamp:ctx.timestamp};
  const heads=await Promise.all(ctx.clients.map(c=>c.getBlock!({blockTag:'latest'})));
  const minHead=heads.reduce((a,b)=>b.number<a.number?b:a,heads[0]);
  let block=minHead.number,ts=Number(minHead.timestamp);
  if(ctx.clients.length>1&&ctx.header){
   const unanimous=heads.every(h=>h.number===block&&!!h.hash&&h.hash===heads[0].hash&&h.timestamp===heads[0].timestamp);
   if(!unanimous){
    try{const h=await ctx.header(block);ts=Number(h.timestamp);}
    catch{
     if(block>2n){
      const back=block-2n,h=await ctx.header(back);
      block=back;ts=Number(h.timestamp);
     }else return {block:ctx.block,timestamp:ctx.timestamp};
    }
   }
  }
  if(!Number.isSafeInteger(ts)||ts<=0||ts>nowSec+maxFutureSeconds)return {block:ctx.block,timestamp:ctx.timestamp};
  return {block,timestamp:ts};
 }catch{
  return {block:ctx.block,timestamp:ctx.timestamp};
 }
}

export function createOnchainAeroPricer(
 contexts:readonly OnchainPriceContext[],
 config:OnchainPricingConfig,
 options:{maxAgeSeconds:number;maxFutureSeconds:number;now?:()=>number}
){
 const clock=options.now??Date.now;
 const minDepthWad=BigInt(config.minDepthUsdc)*E18;
 const minHubDepthWad=BigInt(config.minHubDepthUsdc)*E18;
 const maxSpreadBps=BigInt(config.maxSpreadBps);
 const byChain=new Map<number,OnchainPriceContext>();
 for(const ctx of contexts)byChain.set(ctx.source.chainId,ctx);

 const sessions=new Map<number,Promise<ChainSession|null>>();
 const tokenCache=new Map<string,Promise<TokenResult|null>>();

 function tokenDecimals(session:Pick<ChainSession,'ctx'|'block'|'decimalsCache'>,token:string){
  const k=token.toLowerCase();
  if(!session.decimalsCache.has(k)){
   session.decimalsCache.set(k,(async()=>{
    try{
     const d=Number(await session.ctx.read(token,'function decimals() view returns(uint8)',[],session.block));
     return Number.isInteger(d)&&d>=0&&d<=36?d:null;
    }catch{return null;}
   })());
  }
  return session.decimalsCache.get(k)!;
 }

 async function readVerifiedPools(
  session:Pick<ChainSession,'ctx'|'block'|'timestamp'|'options'|'decimalsCache'>,
  targetToken:string,
  targetDecimals:number,
  hub:HubEntry
 ):Promise<PoolQuote[]>{
  if(same(targetToken,hub.token)||!nonZeroAddress(targetToken)||!nonZeroAddress(hub.token))return [];
  const candidates=(await Promise.all(session.options.map(async opt=>{
   try{
    const pool=opt.kind==='CL'
     ?await session.ctx.read(opt.factory,'function getPool(address,address,int24) view returns(address)',[targetToken,hub.token,opt.spacing],session.block)
     :await session.ctx.read(opt.factory,'function getPool(address,address) view returns(address)',[targetToken,hub.token],session.block);
    return nonZeroAddress(pool)?{pool:pool.toLowerCase(),opt}:null;
   }catch{return null;}
  }))).filter((x):x is {pool:string;opt:FactoryOption}=>x!==null);
  if(!candidates.length)return [];
  // Deduplicate pool addresses while preserving factory option.
  const unique=[...new Map(candidates.map(c=>[c.pool,c])).values()];
  // Fuse decimals, pool factory/pair verification, quote balance, and pool price
  // state into one Multicall3 wave per chain (2 waves total instead of 4).
  const [actualTargetDec,actualHubDec,...quotes]=await Promise.all([
   tokenDecimals(session,targetToken),
   tokenDecimals(session,hub.token),
   ...unique.map(async({pool,opt}):Promise<PoolQuote|null>=>{
    try{
     if(opt.kind==='CL'){
      const [poolFactory,targetFactory,isPool,t0,t1,quoteBal,slot,liq]=await Promise.all([
       session.ctx.read(pool,'function factory() view returns(address)',[],session.block),
       session.ctx.read(session.ctx.factory,'function targetToFactory(address) view returns(address)',[pool],session.block),
       session.ctx.read(opt.factory,'function isPool(address) view returns(bool)',[pool],session.block),
       session.ctx.read(pool,'function token0() view returns(address)',[],session.block),
       session.ctx.read(pool,'function token1() view returns(address)',[],session.block),
       session.ctx.read(hub.token,'function balanceOf(address) view returns(uint256)',[pool],session.block),
       session.ctx.read(pool,'function slot0() view returns(uint160,int24,uint16,uint16,uint16,bool)',[],session.block),
       session.ctx.read(pool,'function liquidity() view returns(uint128)',[],session.block),
      ]);
      if(!same(poolFactory,opt.factory)||!same(targetFactory,opt.factory)||isPool!==true)return null;
      const asset0=same(t0,targetToken);
      if(!asset0&&!same(t1,targetToken)||!same(asset0?t1:t0,hub.token))return null;
      const balance=BigInt(quoteBal);if(balance<=0n)return null;
      const sqrt=BigInt(slot?.[0]??0n),liquidity=BigInt(liq??0n);
      if(!Array.isArray(slot)||slot.length!==6||slot[5]!==true||liquidity<=0n||sqrt<=0n||sqrt>=2n**160n)return null;
      const sq=sqrt*sqrt;
      const priceInHubWad=(asset0?sq:Q192)*(10n**BigInt(targetDecimals))*E18/((asset0?Q192:sq)*(10n**BigInt(hub.decimals)));
      let quoteDepthRaw=balance;
      const virtualQuote=asset0?liquidity*sqrt/Q96:liquidity*Q96/sqrt;
      if(virtualQuote<quoteDepthRaw)quoteDepthRaw=virtualQuote;
      if(priceInHubWad<=0n||quoteDepthRaw<=0n)return null;
      const priceUsdcWad=priceInHubWad*hub.priceUsdcWad/E18;
      const depthUsdcWad=2n*quoteDepthRaw*hub.priceUsdcWad/(10n**BigInt(hub.decimals));
      if(priceUsdcWad<=0n||priceUsdcWad>MAX_PRICE_WAD||depthUsdcWad<=0n)return null;
      const leg='aero:'+session.ctx.source.key+':'+pool;
      const reference=boundReference(hub.reference?leg+' via '+hub.reference:leg);
      return {priceUsdcWad,depthUsdcWad,observedAt:Math.min(session.timestamp,hub.observedAt),reference};
     }else{
      const [poolFactory,targetFactory,isPool,t0,t1,quoteBal,reserves,poolType]=await Promise.all([
       session.ctx.read(pool,'function factory() view returns(address)',[],session.block),
       session.ctx.read(session.ctx.factory,'function targetToFactory(address) view returns(address)',[pool],session.block),
       session.ctx.read(opt.factory,'function isPool(address) view returns(bool)',[pool],session.block),
       session.ctx.read(pool,'function token0() view returns(address)',[],session.block),
       session.ctx.read(pool,'function token1() view returns(address)',[],session.block),
       session.ctx.read(hub.token,'function balanceOf(address) view returns(uint256)',[pool],session.block),
       session.ctx.read(pool,'function getReserves() view returns(uint256,uint256,uint256)',[],session.block),
       session.ctx.read(pool,'function POOL_TYPE() view returns(bytes32)',[],session.block),
      ]);
      if(!same(poolFactory,opt.factory)||!same(targetFactory,opt.factory)||isPool!==true)return null;
      const asset0=same(t0,targetToken);
      if(!asset0&&!same(t1,targetToken)||!same(asset0?t1:t0,hub.token))return null;
      const balance=BigInt(quoteBal);if(balance<=0n)return null;
      const rin=BigInt(reserves[asset0?0:1]),rout=BigInt(reserves[asset0?1:0]);
      if(rin<=0n||rout<=0n)return null;
      let quoteDepthRaw=balance;
      if(rout<quoteDepthRaw)quoteDepthRaw=rout;
      const sIn=10n**BigInt(targetDecimals),sOut=10n**BigInt(hub.decimals);
      let priceInHubWad:bigint;
      if(same(poolType,VOLATILE)){
       priceInHubWad=rout*sIn*E18/(rin*sOut);
      }else if(same(poolType,STABLE)){
       const x=rin*E18/sIn,y=rout*E18/sOut;
       if(x<=0n||y<=0n)return null;
       priceInHubWad=E18*y*(3n*x*x+y*y)/(x*(x*x+3n*y*y));
      }else return null;
      if(priceInHubWad<=0n||quoteDepthRaw<=0n)return null;
      const priceUsdcWad=priceInHubWad*hub.priceUsdcWad/E18;
      const depthUsdcWad=2n*quoteDepthRaw*hub.priceUsdcWad/(10n**BigInt(hub.decimals));
      if(priceUsdcWad<=0n||priceUsdcWad>MAX_PRICE_WAD||depthUsdcWad<=0n)return null;
      const leg='aero:'+session.ctx.source.key+':'+pool;
      const reference=boundReference(hub.reference?leg+' via '+hub.reference:leg);
      return {priceUsdcWad,depthUsdcWad,observedAt:Math.min(session.timestamp,hub.observedAt),reference};
     }
    }catch{return null;}
   }),
  ]);
  if(actualTargetDec!==targetDecimals||actualHubDec!==hub.decimals)return [];
  return quotes.filter((q):q is PoolQuote=>q!==null);
 }

 function getSession(chainId:number):Promise<ChainSession|null>{
  if(sessions.has(chainId))return sessions.get(chainId)!;
  const job=(async()=>{
   const ctx=byChain.get(chainId),chainHubs=config.hubs[String(chainId)];
   if(!ctx||!chainHubs||!nonZeroAddress(ctx.factory))return null;
   try{
    const nowSec=Math.floor(clock()/1000);
    const {block,timestamp}=await resolveSpotBlock(ctx,options.maxFutureSeconds,nowSec);
    const factories=await ctx.read(ctx.factory,'function targetFactories() view returns(address[])',[],block);
    if(!Array.isArray(factories)||factories.length<1||factories.length>16||!factories.every(nonZeroAddress))return null;
    const uniqueFactories=[...new Set(factories.map((f:string)=>f.toLowerCase()))];
    const discovered=await Promise.all(uniqueFactories.map(async factory=>{
     try{
      const spacings=await ctx.read(factory,'function tickSpacings() view returns(int24[])',[],block);
      if(!Array.isArray(spacings)||!spacings.length||spacings.length>32||spacings.some(s=>!Number.isInteger(Number(s))||Number(s)<=0||Number(s)>=2**23))return null;
      return spacings.map(s=>({factory,kind:'CL' as const,spacing:Number(s)}));
     }catch{
      return [{factory,kind:'V2' as const,spacing:0}];
     }
    }));
    const factoryOptions=discovered.flat().filter((o):o is FactoryOption=>o!==null);
    if(!factoryOptions.length)return null;

    const session:ChainSession={
     ctx,block,timestamp,options:factoryOptions,
     decimalsCache:new Map(),hubs:new Map(),tier2Tokens:new Set(),
    };
    // Tier 0: canonical USDC (exact 1:1).
    if(ctx.source.usdc&&nonZeroAddress(ctx.source.usdc)){
     session.hubs.set(ctx.source.usdc.toLowerCase(),{
      token:ctx.source.usdc.toLowerCase(),decimals:6,priceUsdcWad:E18,observedAt:timestamp,reference:'',
     });
    }
    // Tier 1: wrapped native hub.
    // - ETH-gas chains configure `weth`: priced from local >= minHubDepthUsdc WETH/USDC Aero pools,
    //   or inherited from Base's verified WETH/USDC Aero pool (Robinhood, Ink).
    // - Non-ETH-gas chains (e.g. Elysium WHYPE) configure `nativeWrapped`: priced strictly from
    //   local >= minHubDepthUsdc USDC pools and NEVER allowed to inherit Base WETH.
    const hasNativeWrapped=nonZeroAddress(chainHubs.nativeWrapped),hasWeth=nonZeroAddress(chainHubs.weth);
    if(hasNativeWrapped&&hasWeth)return null;
    const tier1Addr=hasNativeWrapped?chainHubs.nativeWrapped!.toLowerCase():hasWeth?chainHubs.weth!.toLowerCase():null;
    if(tier1Addr){
     session.tier1Token=tier1Addr;
     const usdcHub=ctx.source.usdc?session.hubs.get(ctx.source.usdc.toLowerCase()):undefined;
     let tier1Entry:HubEntry|undefined;
     let tier1Leaf:HubEntry|undefined;
     if(usdcHub){
      const quotes=await readVerifiedPools(session,tier1Addr,18,usdcHub);
      const bestHub=selectQualifyingPool(quotes,minHubDepthWad,maxSpreadBps);
      if(bestHub)tier1Entry={token:tier1Addr,decimals:18,priceUsdcWad:bestHub.priceUsdcWad,observedAt:bestHub.observedAt,reference:bestHub.reference};
      else{
       const bestLeaf=selectQualifyingPool(quotes,minDepthWad,maxSpreadBps);
       if(bestLeaf)tier1Leaf={token:tier1Addr,decimals:18,priceUsdcWad:bestLeaf.priceUsdcWad,observedAt:bestLeaf.observedAt,reference:bestLeaf.reference};
      }
     }
     if(!tier1Entry&&hasWeth&&chainId!==8453){
      const baseSession=await getSession(8453);
      if(baseSession?.wethHub){
       tier1Entry={token:tier1Addr,decimals:18,priceUsdcWad:baseSession.wethHub.priceUsdcWad,observedAt:Math.min(timestamp,baseSession.wethHub.observedAt),reference:baseSession.wethHub.reference};
      }
     }
     if(tier1Entry){
      session.nativeHub=tier1Entry;
      session.nativeLeaf=tier1Entry;
      if(hasWeth)session.wethHub=tier1Entry;
      session.hubs.set(tier1Addr,tier1Entry);
     }else if(tier1Leaf){
      // Direct USDC pool meets minDepthUsdc ($5k) but not minHubDepthUsdc ($25k):
      // price native (0x0) and tier1Token symmetrically without promoting to a multi-hop hub.
      session.nativeLeaf=tier1Leaf;
     }
    }
    // Tier 2: configured extra hubs priced strictly from Tier 0 & Tier 1 only (DAG, zero circularity).
    const tier01=[...session.hubs.values()];
    if(tier01.length&&chainHubs.extra.length){
     const tier2=await Promise.all(chainHubs.extra.map(async eh=>{
      if(!nonZeroAddress(eh.token)||session.hubs.has(eh.token.toLowerCase()))return null;
      const quotes=(await Promise.all(tier01.map(h=>readVerifiedPools(session,eh.token.toLowerCase(),eh.decimals,h)))).flat();
      const best=selectQualifyingPool(quotes,minHubDepthWad,maxSpreadBps);
      return best?{token:eh.token.toLowerCase(),decimals:eh.decimals,priceUsdcWad:best.priceUsdcWad,observedAt:best.observedAt,reference:best.reference}:null;
     }));
     for(const entry of tier2)if(entry){session.hubs.set(entry.token,entry);session.tier2Tokens.add(entry.token);}
    }
    return session;
   }catch{
    return null;
   }
  })();
  sessions.set(chainId,job);
  return job;
 }

 function priceToken(chainId:number,token:string,decimals:number):Promise<TokenResult|null>{
  const cacheKey=chainId+':'+token.toLowerCase()+':'+decimals;
  if(tokenCache.has(cacheKey))return tokenCache.get(cacheKey)!;
  const job=(async():Promise<TokenResult|null>=>{
   const session=await getSession(chainId);
   if(!session)return null;
   const lower=token.toLowerCase();
   // Native coin (0x0) and its wrapped Tier 1 token share the same verified direct-USDC/WETH price
   // (symmetric across [$5k, $25k) and >= $25k, never bypassing Tier 1 through Tier 2 hubs or re-reading USDC pools).
   if(same(lower,ZERO)||(session.tier1Token&&same(lower,session.tier1Token))){
    const leaf=session.nativeHub??session.nativeLeaf;
    if(decimals!==18||!leaf)return null;
    return {priceUsdcWad:leaf.priceUsdcWad,price:{source:'market-reference',observedAt:leaf.observedAt,reference:leaf.reference,carriedForward:false}};
   }
   // Tier 2 hubs were already verified strictly from Tier 0/1 during session init.
   if(session.tier2Tokens.has(lower)){
    const hub=session.hubs.get(lower);
    if(!hub||decimals!==hub.decimals)return null;
    return {priceUsdcWad:hub.priceUsdcWad,price:{source:'market-reference',observedAt:hub.observedAt,reference:hub.reference,carriedForward:false}};
   }
   const eligibleHubs=[...session.hubs.values()].filter(h=>!same(h.token,lower));
   if(!eligibleHubs.length)return null;
   const quotes=(await Promise.all(eligibleHubs.map(h=>readVerifiedPools(session,lower,decimals,h)))).flat();
   const best=selectQualifyingPool(quotes,minDepthWad,maxSpreadBps);
   if(!best)return null;
   return {priceUsdcWad:best.priceUsdcWad,price:{source:'market-reference',observedAt:best.observedAt,reference:best.reference,carriedForward:false}};
  })();
  tokenCache.set(cacheKey,job);
  return job;
 }

 return async function priceOnchain(assets:YieldAsset[],callOptions?:{maxAgeSeconds?:number}){
  const maxAge=callOptions?.maxAgeSeconds??options.maxAgeSeconds;
  const candidates=assets.filter(a=>a.valueUsdcWad===null&&a.decimals!==null&&BigInt(a.amount)>0n&&byChain.has(a.chainId));
  if(!candidates.length)return;
  // Deduplicate token lookups and execute across all chains in parallel so
  // Multicall3 batches each chain into minimal RPC calls.
  const uniqueTokens=new Map<string,{chainId:number;token:string;decimals:number}>();
  for(const a of candidates){
   const id=a.chainId+':'+a.token.toLowerCase()+':'+a.decimals;
   if(!uniqueTokens.has(id))uniqueTokens.set(id,{chainId:a.chainId,token:a.token,decimals:a.decimals!});
  }
  const results=new Map<string,TokenResult|null>();
  await Promise.all([...uniqueTokens.entries()].map(async([id,info])=>{
   results.set(id,await priceToken(info.chainId,info.token,info.decimals));
  }));
  const nowSec=clock()/1000;
  for(const a of candidates){
   if(a.valueUsdcWad!==null)continue;
   const id=a.chainId+':'+a.token.toLowerCase()+':'+a.decimals;
   const hit=results.get(id);
   if(!hit||!freshYieldPrice(hit.price.observedAt,maxAge,options.maxFutureSeconds,nowSec))continue;
   a.valueUsdcWad=(BigInt(a.amount)*hit.priceUsdcWad/(10n**BigInt(a.decimals!))).toString();
   a.price={...hit.price};
  }
 };
}
