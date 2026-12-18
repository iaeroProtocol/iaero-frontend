// Unmocked integration tests for Elysium (99901):
// 1. createCurrentYieldPricer fallback (thin Elysium USDC/WHYPE + deep Base WETH -> never touches Base WETH, falls back to coingecko:hyperliquid)
// 2. historicalClaimPrice across all Elysium tokens including kHYPE canonical HyperEVM fallback
// 3. summariseYield reconciling WHYPE pending rewards against native HYPE (0x0) claims via economicAssetAliases
// 4. Real Miniflare D1YieldStore 6-chain -> 7-chain cutover on the exact same 15-min grid (zero PK/immutability collisions)
// 5. ProtocolTransparency chain label for Elysium (99901)
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {Miniflare} from 'miniflare';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import policy from '../config/protocol-yield.json';
import registry from '../config/base.registry.json';
import {createCurrentYieldPricer} from '../server/yield-current-prices';
import {createOnchainAeroPricer,type OnchainPriceContext,type OnchainPricingConfig} from '../server/yield-onchain-prices';
import {historicalClaimPrice,type PricePolicy} from '../server/yield-prices';
import {recordBoundary} from '../server/yield-engine';
import {addClaim,addSnapshot,blankLedger,IAERO_MARKET_UNAVAILABLE_REASON,summariseYield,WEEK,type YieldAsset,type YieldClaim} from '../src/protocol-data/yield-model';
import {D1YieldStore,type YieldDB} from '../worker/d1-store';
import {TRANSPARENCY_CHAIN_NAMES} from '../src/live/transparency';
import {marketWorth} from './helpers/iaero-market';

const E18=10n**18n,Q96=2n**96n,ZERO='0x0000000000000000000000000000000000000000';
const WHYPE='0xbA876237B0F021A6c6D852d6c26E107997cC5E81';
const KNTQ='0xe45a355d9e9cAd2aD85F2d03E3eE3102A036acF0';
const KHYPE='0x248888D396A546A69A188f3Deb476964e581E9d0';
const UBTC='0xE9C29585EAe4B9a55b02a9605AEa892B40d972E8';
const HYPEREVM_KHYPE='hyperliquid:0xfD739d4e423301CE9385c1fb8850539D657C296D';
const elysium=policy.chains.find(c=>c.chainId===99901)!;
const hash=(n:number)=>('0x'+n.toString(16).padStart(64,'0')) as `0x${string}`;

function sqrtPriceFor(raw1PerRaw0:number){return BigInt(Math.round(Math.sqrt(raw1PerRaw0)*Number(Q96)));}

describe('Elysium unmocked pricing, reconciliation, transparency, and D1 cutover',()=>{
 it('exposes Elysium label in ProtocolTransparency chain names',()=>{
  expect(TRANSPARENCY_CHAIN_NAMES['99901']).toBe('Elysium');
 });

 it('createCurrentYieldPricer falls back from thin Elysium USDC/WHYPE to coingecko:hyperliquid without ever calling Base quote/WETH endpoints',async()=>{
  const nowSec=1796150000,nowMs=nowSec*1000;
  const BASE_USDC=policy.chains.find(c=>c.chainId===8453)!.usdc!.toLowerCase();
  const BASE_WETH=(policy.onchainPricing.hubs as any)['8453'].weth.toLowerCase();
  const EL_USDC=elysium.usdc!.toLowerCase(),EL_WHYPE=WHYPE.toLowerCase();
  const CL_FACTORY='0x'+'cc'.repeat(20),REG='0x'+'ff'.repeat(20);

  const mkCtx=(chainId:number,key:string,usdc:string,poolAddr:string,t0:string,t1:string,sqrt:bigint,liq:bigint,usdcBal:bigint,otherAddr:string,otherBal:bigint):OnchainPriceContext=>({
   source:{key,chainId,usdc},
   clients:[{getBlock:async()=>({number:1000n,timestamp:BigInt(nowSec-2)})}],
   block:950n,timestamp:nowSec-600,factory:REG,
   read:async(a,s,args=[])=>{
    const addr=a.toLowerCase(),fn=s.match(/^function (\w+)/)![1];
    if(addr===REG){if(fn==='targetFactories')return [CL_FACTORY];if(fn==='targetToFactory')return String(args[0]).toLowerCase()===poolAddr?CL_FACTORY:ZERO;}
    if(addr===CL_FACTORY){if(fn==='tickSpacings')return [100];if(fn==='isPool')return String(args[0]).toLowerCase()===poolAddr;if(fn==='getPool')return poolAddr;}
    if(addr===poolAddr){if(fn==='factory')return CL_FACTORY;if(fn==='token0')return t0;if(fn==='token1')return t1;if(fn==='slot0')return [sqrt,0,0,0,0,true];if(fn==='liquidity')return liq;}
    if(fn==='decimals')return addr===usdc?6:18;
    if(fn==='balanceOf')return addr===usdc?usdcBal:addr===otherAddr?otherBal:0n;
    throw Error(fn);
   },
  });

  // Base WETH is $2,200 with $200k depth; Elysium WHYPE pool is $2k (< $5k floor)
  const baseCtx=mkCtx(8453,'base',BASE_USDC,'0x'+'11'.repeat(20),BASE_WETH,BASE_USDC,sqrtPriceFor(2200/1e12),10n**22n,100_000n*10n**6n,BASE_WETH,50n*E18);
  const thinElCtx=mkCtx(99901,'elysium',EL_USDC,'0x'+'22'.repeat(20),EL_USDC,EL_WHYPE,sqrtPriceFor(1e12/69),10n**24n,1_000n*10n**6n,EL_WHYPE,15n*E18);

  const onchainPricer=createOnchainAeroPricer([baseCtx,thinElCtx],policy.onchainPricing as OnchainPricingConfig,{maxAgeSeconds:2100,maxFutureSeconds:60,now:()=>nowMs});
  const fetchedUrls:string[]=[];
  const fetchImpl=async(input:any)=>{
   const url=String(input);fetchedUrls.push(url);
   if(url.includes('/api/rewards/value')||url.includes('/api/sweep/quote')||url.includes('dexscreener.com'))throw Error('Elysium must never query Base valuation/quote/dexscreener: '+url);
   return Response.json({coins:{
    [policy.pricing.usdcSource.id]:{symbol:'USDC',price:1,timestamp:nowSec-5,confidence:0.999},
    ['coingecko:hyperliquid']:{symbol:'HYPE',price:69.5,timestamp:nowSec-5,confidence:0.999},
   }});
  };

  const pricer=createCurrentYieldPricer(blankLedger('1584'),{
   usdc:registry.legacy.USDC,weth:registry.legacy.WETH,swapper:registry.sweep.swapper,quoteEndpoint:registry.sweep.quoteEndpoint,
   valueEndpoint:'https://iaero-frontend.pages.dev/api/rewards/value',
   aliases:policy.displayPriceAliases,pricing:policy.pricing as PricePolicy,market:policy.currentMarketReference,markets:policy.currentChainMarketReferences,
  },{fetchImpl:fetchImpl as typeof fetch,now:()=>nowMs,onchainPricer});

  const assets:YieldAsset[]=[
   {chainId:99901,token:ZERO,amount:E18.toString(),decimals:18,symbol:'HYPE',valueUsdcWad:null},
   {chainId:99901,token:WHYPE,amount:E18.toString(),decimals:18,symbol:'WHYPE',valueUsdcWad:null},
  ];
  await pricer(assets);
  expect(assets[0].valueUsdcWad).toBe((695n*E18/10n).toString());
  expect(assets[1].valueUsdcWad).toBe((695n*E18/10n).toString());
  expect(assets[0].price?.reference).toBe('coingecko:hyperliquid');
  expect(fetchedUrls.every(u=>u.startsWith('https://coins.llama.fi/prices/current/'))).toBe(true);
 });

 it('historicalClaimPrice values Elysium HYPE, WHYPE, KNTQ, UBTC and falls back to HyperEVM kHYPE when elysium: is absent',async()=>{
  const at=1795600000;
  const mkClaim=(token:string,symbol:string,decimals:number,amount:bigint):YieldClaim=>({
   id:'99901:tx:'+symbol,chainId:99901,block:'10000000',blockHash:hash(1),timestamp:at,transactionHash:hash(2),logIndex:0,
   manager:'0x'+'aa'.repeat(20),recipient:'0xC6bcDf0d212341B4d6fA6Dd94cEed6431E08985B',recipientRecognised:true,
   token,amount:amount.toString(),decimals,symbol,kind:'fees',programId:null,valueUsdcWad:null,valuation:'unpriced',providers:1,
  });
  // Intentionally omit elysium:kHYPE to verify canonical HyperEVM kHYPE fallback works!
  const coins={
   [policy.pricing.usdcSource.id]:{symbol:'USDC',price:1,timestamp:at,confidence:0.999},
   ['coingecko:hyperliquid']:{symbol:'HYPE',price:65,timestamp:at,confidence:0.999},
   ['elysium:'+WHYPE]:{symbol:'WHYPE',price:65,timestamp:at,confidence:0.99},
   ['elysium:'+KNTQ]:{symbol:'KNTQ',price:0.25,timestamp:at,confidence:0.99},
   [HYPEREVM_KHYPE]:{symbol:'kHYPE',price:67,timestamp:at,confidence:0.99},
   ['elysium:'+UBTC]:{symbol:'UBTC',price:60000,timestamp:at,confidence:0.99},
  };
  const fetcher=async(url:any)=>{expect(String(url)).toContain('/prices/historical/'+at+'/');return Response.json({coins});};
  const rHype=await historicalClaimPrice(mkClaim(ZERO,'HYPE',18,E18),policy.pricing as PricePolicy,fetcher as typeof fetch);
  const rWhype=await historicalClaimPrice(mkClaim(WHYPE,'WHYPE',18,E18),policy.pricing as PricePolicy,fetcher as typeof fetch);
  const rKntq=await historicalClaimPrice(mkClaim(KNTQ,'KNTQ',18,10n*E18),policy.pricing as PricePolicy,fetcher as typeof fetch);
  const rKhype=await historicalClaimPrice(mkClaim(KHYPE,'kHYPE',18,E18),policy.pricing as PricePolicy,fetcher as typeof fetch);
  const rUbtc=await historicalClaimPrice(mkClaim(UBTC,'UBTC',8,10n**8n),policy.pricing as PricePolicy,fetcher as typeof fetch);

  expect(rHype?.valueUsdcWad).toBe((65n*E18).toString());
  expect(rWhype?.valueUsdcWad).toBe((65n*E18).toString());
  expect(rKntq?.valueUsdcWad).toBe((25n*E18/10n).toString());
  expect(rKhype?.valueUsdcWad).toBe((67n*E18).toString());
  expect(rKhype?.proof.source).toBe(HYPEREVM_KHYPE);
  expect(rUbtc?.valueUsdcWad).toBe((60000n*E18).toString());
 });

 it('summariseYield reconciles Elysium WHYPE pending rewards against native HYPE (0x0) claims via economicAssetAliases',()=>{
  const windowEnd=Math.floor((Date.parse(policy.positionCreatedAt)/1000+14*86400)/900)*900;
  const windowStart=windowEnd-WEEK;
  const chainIds=policy.chains.map(c=>c.chainId);
  const providers=Object.fromEntries(chainIds.map(id=>[id,1]));
  const state=blankLedger('1584');
  for(const id of chainIds)state.cursors[id]={block:'100',hash:hash(id),timestamp:windowEnd,fromBlock:'1',providers:1,complete:true,gauges:[]};

  // Start boundary: 2 WHYPE pending on Elysium
  addSnapshot(state,{
   id:'observed-boundary:'+windowStart,timestamp:windowStart,recordedAt:windowStart*1000,backingAero:(1000n*E18).toString(),tvlUsdcWad:(1000n*E18).toString(),
   assets:[{chainId:99901,token:WHYPE,amount:(2n*E18).toString(),decimals:18,symbol:'WHYPE',valueUsdcWad:null}],
   pendingComplete:false,observedComplete:true,observationProviders:providers,chains:chainIds,errors:[],
  });
  // Mid-window claim: 5 native HYPE (0x0) claimed to Elysium leaf vault
  addClaim(state,{
   id:'99901:claim:hype',chainId:99901,block:'50',blockHash:hash(50),timestamp:windowStart+3600,transactionHash:hash(51),logIndex:0,
   manager:'0x'+'aa'.repeat(20),recipient:'0xC6bcDf0d212341B4d6fA6Dd94cEed6431E08985B',recipientRecognised:true,
   token:ZERO,amount:(5n*E18).toString(),decimals:18,symbol:'HYPE',kind:'fees',programId:null,valueUsdcWad:null,valuation:'unpriced',providers:1,
  });
  // End boundary: 1 WHYPE pending on Elysium, current WHYPE price = $70 -> net earned = (1 - 2 + 5) = 4 HYPE * $70 = $280!
  const price={source:'market-reference' as const,observedAt:windowEnd-10,reference:'aero:elysium:0x97796d80b6a1db78632f7451196b04f307329eb6',carriedForward:false};
  addSnapshot(state,{
   id:'observed-aligned:'+windowEnd,timestamp:windowEnd,recordedAt:windowEnd*1000,backingAero:(1000n*E18).toString(),tvlUsdcWad:(1000n*E18).toString(),
   assets:[{chainId:99901,token:WHYPE,amount:E18.toString(),decimals:18,symbol:'WHYPE',valueUsdcWad:(70n*E18).toString(),price}],
   prices:[{chainId:99901,token:WHYPE,amount:E18.toString(),decimals:18,symbol:'WHYPE',valueUsdcWad:(70n*E18).toString(),price}],
   pendingComplete:false,observedComplete:true,observationProviders:providers,chains:chainIds,errors:[],
   iaeroMarket:marketWorth(10000n*E18,windowEnd),
  });

  const summary=summariseYield(state,windowEnd,chainIds,policy.economicAssetAliases,{startedAt:Date.parse(policy.positionCreatedAt)/1000});
  expect(summary.annualised.earnedUnavailableReason).toBeNull();
  expect(summary.annualised.earnedIncomeUsdcWad).toBe((280n*E18).toString());
  expect(summary.annualised.stakersNetApy).toBeGreaterThan(0);
 });

 describe('real Miniflare D1 6-chain -> 7-chain Elysium cutover on identical 15-min grid',()=>{
  let mf:Miniflare,db:YieldDB,folder:string;
  beforeAll(async()=>{
   folder=await mkdtemp(join(tmpdir(),'iaero-elysium-d1-'));
   mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',compatibilityDate:'2026-07-30',d1Databases:{YIELD_DB:'elysium-cutover'},d1Persist:folder});
   db=await mf.getD1Database('YIELD_DB') as unknown as YieldDB;
   const sql=(await Promise.all(['0001_yield.sql','0002_claim_assessments.sql'].map(f=>readFile('worker/migrations/'+f,'utf8')))).join('\n');
   for(const s of sql.split(/;\s*\n/).filter(x=>x.trim()))await db.exec(s+';');
  },30000);
  afterAll(async()=>{await mf?.dispose();if(folder)await rm(folder,{recursive:true,force:true});});

  it('appends 7-chain :retry snapshots without mutating pre-existing 6-chain boundary/aligned rows in D1 and selects them in summariseYield',async()=>{
   const sixChains=policy.chains.filter(c=>c.chainId!==99901).map(c=>c.chainId);
   const sevenChains=policy.chains.map(c=>c.chainId);
   const prov6=Object.fromEntries(sixChains.map(id=>[id,1]));
   const originTs=Date.parse(policy.positionCreatedAt)/1000;
   const windowEnd=Math.floor((originTs+14*86400)/900)*900;
   const windowStart=windowEnd-WEEK;
   const nowMs=(windowEnd+120)*1000;
   const pos='elysium-cutover-1584';

   // Seed D1 with existing 6-chain production state at exact same windowStart and windowEnd!
   const oldWriter=new D1YieldStore(db,pos,'old-6chain',()=>nowMs);
   oldWriter.prepare(windowStart,sixChains,windowEnd);
   await oldWriter.acquire();
   await oldWriter.update(async s=>{
    for(const id of sixChains)s.cursors[id]={block:'500',hash:hash(500),timestamp:windowEnd,fromBlock:'1',providers:1,complete:true,gauges:[]};
    addSnapshot(s,{id:'observed-boundary:'+windowStart,timestamp:windowStart,recordedAt:(windowStart+60)*1000,backingAero:(100n*E18).toString(),tvlUsdcWad:(100n*E18).toString(),assets:[],pendingComplete:false,observedComplete:true,observationProviders:prov6,chains:sixChains,errors:[]});
    addSnapshot(s,{id:'observed-aligned:'+windowEnd,timestamp:windowEnd,recordedAt:nowMs-60000,backingAero:(100n*E18).toString(),tvlUsdcWad:(100n*E18).toString(),assets:[],prices:[],pendingComplete:false,observedComplete:true,observationProviders:prov6,chains:sixChains,errors:[],iaeroMarket:marketWorth(1000n*E18,windowEnd)});
   });
   await oldWriter.release();

   // Upgrade to 7 chains (adding 99901 cursor + Elysium USDC claim + calling recordBoundary on exact same windowStart & windowEnd)
   const newWriter=new D1YieldStore(db,pos,'new-7chain',()=>nowMs);
   newWriter.prepare(windowStart,sevenChains,windowEnd);
   await newWriter.acquire();
   const seenBoundaryBlocks=new Map<number,bigint[]>();
   // Strictly monotonic block timestamps: 1n -> originTs, 300n -> windowStart, 600n -> windowEnd
   const blockTimestamp=(b:bigint)=>b<300n?originTs+Number(b-1n):b<600n?windowStart+Number(b-300n):windowEnd;
   const fakeContexts=policy.chains.map(source=>({
    source:{...source,historyFromBlock:'1'},
    clients:[{getCode:async()=>'0x'}],
    block:600n,timestamp:windowEnd,hash:hash(600),factory:'0x'+'cc'.repeat(20),
    header:async(b:bigint)=>({hash:hash(Number(b)),timestamp:BigInt(blockTimestamp(b))}),
    read:async(addr:string,sig:string,_args:readonly unknown[]=[],at?:bigint)=>{
     const fn=sig.match(/^function (\w+)/)![1];
     if(fn==='allocatedGauges'){
      if(at!==undefined){const list=seenBoundaryBlocks.get(source.chainId)??[];list.push(at);seenBoundaryBlocks.set(source.chainId,list);}
      return [];
     }
     if(fn==='gaugeToRewards')return ZERO;
     if(fn==='staked')return {amount:100n*E18,end:0,isPermanent:true};
     if(fn==='token0')return registry.aero.token;
     if(fn==='token1')return registry.legacy.USDC;
     if(fn==='getReserves')return [1000n*E18,1000n*10n**6n,0n];
     if(fn==='decimals')return addr.toLowerCase()===registry.legacy.USDC.toLowerCase()?6:18;
     throw Error(fn);
    },
   }));

   let startSnap:any,endSnap:any;
   await newWriter.update(async s=>{
    s.cursors['99901']={block:'600',hash:hash(600),timestamp:windowEnd,fromBlock:'1',providers:1,complete:true,gauges:[]};
    addClaim(s,{
     id:'99901:cutover:usdc',chainId:99901,block:'450',blockHash:hash(450),timestamp:windowStart+3600,transactionHash:hash(451),logIndex:0,
     manager:'0x'+'aa'.repeat(20),recipient:'0xC6bcDf0d212341B4d6fA6Dd94cEed6431E08985B',recipientRecognised:true,
     token:elysium.usdc!,amount:(100n*10n**6n).toString(),decimals:6,symbol:'USDC',kind:'fees',programId:null,
     valueUsdcWad:(100n*E18).toString(),valuation:'exact-usdc',providers:1,
    });
    const originTsByChain=new Map(sevenChains.map(id=>[id,originTs]));
    startSnap=await recordBoundary(s,fakeContexts as any,windowStart,{id:'observed-boundary:'+windowStart,allowSingleProvider:true,originTsByChain});
    endSnap=await recordBoundary(s,fakeContexts as any,windowEnd,{id:'observed-aligned:'+windowEnd,priceAssets:true,allowSingleProvider:true,pricer:async()=>{},originTsByChain});
   });
   await newWriter.release();

   // Confirm monotonic historicalBoundary landed on exact block 300n (windowStart) and 600n (windowEnd) on all 7 chains
   for(const id of sevenChains)expect(seenBoundaryBlocks.get(id)).toEqual([300n,600n]);
   expect(startSnap.id).toMatch(new RegExp('^observed-boundary:'+windowStart+':retry:'));
   expect(endSnap.id).toMatch(new RegExp('^observed-aligned:'+windowEnd+':retry:'));
   expect(startSnap.observedComplete).toBe(true);
   expect(endSnap.observedComplete).toBe(true);
   expect(startSnap.errors).toEqual([]);
   expect(endSnap.errors).toEqual([]);
   expect(startSnap.chains).toContain(99901);
   expect(endSnap.chains).toContain(99901);
   expect(startSnap.chains).toHaveLength(7);
   expect(endSnap.chains).toHaveLength(7);

   // Verify D1 retained both original 6-chain snapshots untouched AND persisted both new 7-chain :retry snapshots
   const loaded=await newWriter.load();
   expect(loaded.cursors['99901']).toMatchObject({block:'600',complete:true});
   expect(loaded.snapshots.some(s=>s.id==='observed-boundary:'+windowStart&&s.chains.length===6)).toBe(true);
   expect(loaded.snapshots.some(s=>s.id===startSnap.id&&s.chains.length===7)).toBe(true);
   expect(loaded.snapshots.some(s=>s.id==='observed-aligned:'+windowEnd&&s.chains.length===6)).toBe(true);
   expect(loaded.snapshots.some(s=>s.id===endSnap.id&&s.chains.length===7)).toBe(true);

   // Prove post-cutover summariseYield selects the new 7-chain :retry rows over co-located 6-chain rows and counts Elysium income
   const summary=summariseYield(loaded,windowEnd,sevenChains,policy.economicAssetAliases,{startedAt:originTs});
   expect(summary.annualised).toMatchObject({windowStart,windowSeconds:WEEK,earnedIncomeUsdcWad:(100n*E18).toString(),earnedUnavailableReason:IAERO_MARKET_UNAVAILABLE_REASON});
  });
 });
});
