import {describe,expect,it,vi} from 'vitest';
import {stringToHex} from 'viem';
import policy from '../config/protocol-yield.json';
import registry from '../config/base.registry.json';
import {createOnchainAeroPricer,type OnchainPriceContext,type OnchainPricingConfig} from '../server/yield-onchain-prices';
import {createCurrentYieldPricer} from '../server/yield-current-prices';
import {blankLedger,type YieldAsset} from '../src/protocol-data/yield-model';
import {validYieldPrice} from '../src/protocol-data/yield-price';

const E18=10n**18n,Q96=2n**96n,ZERO='0x0000000000000000000000000000000000000000';
const V2_VOLATILE=stringToHex('V2_VOLATILE',{size:32});
const V2_STABLE=stringToHex('V2_STABLE',{size:32});
const nowSec=1795678000,nowMs=nowSec*1000;
const addr=(n:string)=>'0x'+n.repeat(40);

const BASE_USDC=policy.chains.find(c=>c.chainId===8453)!.usdc!.toLowerCase();
const BASE_WETH=policy.onchainPricing.hubs['8453'].weth.toLowerCase();
const INK_USDC=policy.chains.find(c=>c.chainId===57073)!.usdc!.toLowerCase();
const INK_WETH=policy.onchainPricing.hubs['57073'].weth.toLowerCase();
const INK_USDT0=policy.onchainPricing.hubs['57073'].extra[0].token.toLowerCase();
const INK_KBTC='0x73e0c0d45e048d25fc26fa3159b0aa04bfa4db98';

const CL_FACTORY=addr('c');
const V2_FACTORY=addr('b');
const REGISTRY_ADDR=addr('f');

// Compute sqrtPriceX96 for price of token0 in token1 (raw ratio = raw1 / raw0).
function sqrtPriceFor(raw1PerRaw0:number){
 return BigInt(Math.round(Math.sqrt(raw1PerRaw0)*Number(Q96)));
}

type MockPool={
 address:string;
 factory:string;
 kind:'CL'|'V2';
 spacing?:number;
 token0:string;
 token1:string;
 sqrtPriceX96?:bigint;
 liquidity?:bigint;
 unlocked?:boolean;
 reserve0?:bigint;
 reserve1?:bigint;
 poolType?:string;
 balances:Record<string,bigint>;
 targetFactoryOverride?:string;
 poolFactoryOverride?:string;
 isPoolOverride?:boolean;
};

function mockChainContext(args:{
 chainId:number;
 key:string;
 usdc:string|null;
 pools:MockPool[];
 decimals:Record<string,number>;
 latestTimestamp?:number;
 latestBlock?:bigint;
}):OnchainPriceContext{
 const poolsByAddr=new Map(args.pools.map(p=>[p.address.toLowerCase(),p]));
 const decMap=new Map(Object.entries(args.decimals).map(([k,v])=>[k.toLowerCase(),v]));
 const latestBlock=args.latestBlock??1000n;
 const latestTimestamp=args.latestTimestamp??(nowSec-2);
 return {
  source:{key:args.key,chainId:args.chainId,usdc:args.usdc},
  clients:[{getBlock:async()=>({number:latestBlock,timestamp:BigInt(latestTimestamp)})}],
  block:latestBlock-50n,
  timestamp:latestTimestamp-1500,
  factory:REGISTRY_ADDR,
  read:async(address:string,sig:string,fnArgs:readonly unknown[]=[])=>{
   const a=address.toLowerCase(),fn=sig.match(/^function (\w+)/)![1];
   if(a===REGISTRY_ADDR){
    if(fn==='targetFactories')return [CL_FACTORY,V2_FACTORY];
    if(fn==='targetToFactory'){
     const p=poolsByAddr.get(String(fnArgs[0]).toLowerCase());
     return p?(p.targetFactoryOverride??p.factory):ZERO;
    }
   }
   if(a===CL_FACTORY){
    if(fn==='tickSpacings')return [100,200];
    if(fn==='isPool'){const p=poolsByAddr.get(String(fnArgs[0]).toLowerCase());return p?.isPoolOverride??(p?.factory===CL_FACTORY);}
    if(fn==='getPool'){
     const [tA,tB,sp]=[String(fnArgs[0]).toLowerCase(),String(fnArgs[1]).toLowerCase(),Number(fnArgs[2])];
     const hit=args.pools.find(p=>p.factory===CL_FACTORY&&p.spacing===sp&&((p.token0.toLowerCase()===tA&&p.token1.toLowerCase()===tB)||(p.token0.toLowerCase()===tB&&p.token1.toLowerCase()===tA)));
     return hit?hit.address:ZERO;
    }
   }
   if(a===V2_FACTORY){
    if(fn==='tickSpacings')throw Error('execution reverted');
    if(fn==='isPool'){const p=poolsByAddr.get(String(fnArgs[0]).toLowerCase());return p?.isPoolOverride??(p?.factory===V2_FACTORY);}
    if(fn==='getPool'){
     const [tA,tB]=[String(fnArgs[0]).toLowerCase(),String(fnArgs[1]).toLowerCase()];
     const hit=args.pools.find(p=>p.factory===V2_FACTORY&&((p.token0.toLowerCase()===tA&&p.token1.toLowerCase()===tB)||(p.token0.toLowerCase()===tB&&p.token1.toLowerCase()===tA)));
     return hit?hit.address:ZERO;
    }
   }
   const pool=poolsByAddr.get(a);
   if(pool){
    if(fn==='factory')return pool.poolFactoryOverride??pool.factory;
    if(fn==='token0')return pool.token0;
    if(fn==='token1')return pool.token1;
    if(fn==='slot0')return [pool.sqrtPriceX96??0n,0,0,0,0,pool.unlocked??true];
    if(fn==='liquidity')return pool.liquidity??0n;
    if(fn==='getReserves')return [pool.reserve0??0n,pool.reserve1??0n,0n];
    if(fn==='POOL_TYPE')return pool.poolType??V2_VOLATILE;
   }
   if(fn==='decimals'){
    const d=decMap.get(a);
    if(d===undefined)throw Error('unknown decimals');
    return d;
   }
   if(fn==='balanceOf'){
    const holder=String(fnArgs[0]).toLowerCase();
    const p=poolsByAddr.get(holder);
    return p?.balances[a]??0n;
   }
   throw Error(`unmocked ${a}.${fn}`);
  },
 };
}

describe('on-chain verified Aero pool pricer',()=>{
 it('prices CL (token0 and token1), V2 volatile, V2 stable, and native ETH directly at latest spot block with zero external calls',async()=>{
  const stockToken=addr('1'),volToken=addr('2'),stableToken=addr('3');
  // Base WETH/USDC = $2,000 (token0=WETH 18d, token1=USDC 6d -> raw1/raw0 = 2000 * 1e6 / 1e18 = 2e-9)
  const wethPool:MockPool={
   address:addr('a'),factory:CL_FACTORY,kind:'CL',spacing:100,token0:BASE_WETH,token1:BASE_USDC,
   sqrtPriceX96:sqrtPriceFor(2000*1e6/1e18),liquidity:10n**20n,
   balances:{[BASE_USDC]:1_000_000n*10n**6n,[BASE_WETH]:500n*E18},
  };
  // Stock token (8 dec) / USDC (6 dec) = $500 (token0=USDC 6d, token1=stock 8d -> raw1/raw0 = (1/500) * 1e8 / 1e6 = 0.2)
  const stockPool:MockPool={
   address:addr('d'),factory:CL_FACTORY,kind:'CL',spacing:100,token0:BASE_USDC,token1:stockToken,
   sqrtPriceX96:sqrtPriceFor(0.2),liquidity:10n**16n,
   balances:{[BASE_USDC]:200_000n*10n**6n},
  };
  // V2 volatile token (18 dec) / WETH (18 dec) = 0.01 WETH = $20
  const volPool:MockPool={
   address:addr('e'),factory:V2_FACTORY,kind:'V2',token0:volToken,token1:BASE_WETH,
   reserve0:10_000n*E18,reserve1:100n*E18,poolType:V2_VOLATILE,
   balances:{[BASE_WETH]:100n*E18},
  };
  // V2 stable token (18 dec) / USDC (6 dec) off-balance (x=200k, y=100k -> y/x=0.50, but sAMM curve marginal = 0.80!)
  const stablePool:MockPool={
   address:addr('9'),factory:V2_FACTORY,kind:'V2',token0:stableToken,token1:BASE_USDC,
   reserve0:200_000n*E18,reserve1:100_000n*10n**6n,poolType:V2_STABLE,
   balances:{[BASE_USDC]:100_000n*10n**6n},
  };
  const baseCtx=mockChainContext({
   chainId:8453,key:'base',usdc:BASE_USDC,
   pools:[wethPool,stockPool,volPool,stablePool],
   decimals:{[BASE_USDC]:6,[BASE_WETH]:18,[stockToken]:8,[volToken]:18,[stableToken]:18},
  });
  const onchain=createOnchainAeroPricer([baseCtx],policy.onchainPricing as OnchainPricingConfig,{maxAgeSeconds:2100,maxFutureSeconds:60,now:()=>nowMs});
  const fetcher=vi.fn(async()=>{throw Error('external API must not be called');});
  const pricer=createCurrentYieldPricer(blankLedger('onchain'),{
   usdc:registry.legacy.USDC,weth:registry.legacy.WETH,swapper:registry.sweep.swapper,quoteEndpoint:'https://quotes.example',
   aliases:policy.displayPriceAliases,pricing:policy.pricing,market:policy.currentMarketReference,markets:policy.currentChainMarketReferences,
  },{fetchImpl:fetcher as any,now:()=>nowMs,onchainPricer:onchain});

  const assets:YieldAsset[]=[
   {chainId:8453,token:stockToken,amount:(2n*10n**8n).toString(),decimals:8,symbol:'MSFTc',valueUsdcWad:null},
   {chainId:8453,token:volToken,amount:(3n*E18).toString(),decimals:18,symbol:'VOL',valueUsdcWad:null},
   {chainId:8453,token:stableToken,amount:E18.toString(),decimals:18,symbol:'sUSD',valueUsdcWad:null},
   {chainId:8453,token:ZERO,amount:E18.toString(),decimals:18,symbol:'ETH',valueUsdcWad:null},
  ];
  await pricer(assets);

  expect(fetcher).not.toHaveBeenCalled();
  // 2 MSFTc @ $500 = $1,000
  expect(Number(BigInt(assets[0].valueUsdcWad!))/1e18).toBeCloseTo(1000,1);
  // 3 VOL @ $20 = $60
  expect(Number(BigInt(assets[1].valueUsdcWad!))/1e18).toBeCloseTo(60,1);
  // 1 sUSD off-balance 2:1 on x^3y+xy^3: y*(3x^2+y^2)/(x*(x^2+3y^2)) = 1*(12+1)/(2*(4+3)) = 13/14 = 0.92857 (NOT 0.50!)
  expect(Number(BigInt(assets[2].valueUsdcWad!))/1e18).toBeCloseTo(13/14,4);
  // 1 ETH = $2,000
  expect(Number(BigInt(assets[3].valueUsdcWad!))/1e18).toBeCloseTo(2000,0);

  for(const a of assets){
   expect(validYieldPrice(a.price)).toBe(true);
   expect(a.price?.source).toBe('market-reference');
   expect(a.price?.observedAt).toBe(nowSec-2);
   expect(a.price?.reference).toMatch(/^aero:base:0x/);
   expect(a.price?.carriedForward).toBe(false);
  }
 });

 it('inherits Base WETH anchor for Ink when Ink WETH/USDC is thin, pricing USDT0 and kBTC across 2 hops with exact min timestamp',async()=>{
  const baseWethPool:MockPool={
   address:addr('a'),factory:CL_FACTORY,kind:'CL',spacing:100,token0:BASE_WETH,token1:BASE_USDC,
   sqrtPriceX96:sqrtPriceFor(2000*1e6/1e18),liquidity:10n**20n,
   balances:{[BASE_USDC]:2_000_000n*10n**6n},
  };
  // Thin Ink WETH/USDC ($2,000 depth < $25,000 minHubDepthUsdc) -> must NOT be used as WETH hub!
  const thinInkWethUsdc:MockPool={
   address:addr('1'),factory:CL_FACTORY,kind:'CL',spacing:100,token0:INK_WETH,token1:INK_USDC,
   sqrtPriceX96:sqrtPriceFor(9999*1e6/1e18),liquidity:10n**18n,
   balances:{[INK_USDC]:1_000n*10n**6n},
  };
  // Deep Ink USDT0 / WETH: 1 USDT0 = 1/2000 WETH = $1.00 (token0=USDT0 6d, token1=WETH 18d -> raw1/raw0 = 0.0005 * 1e18 / 1e6 = 5e8)
  const inkUsdt0Weth:MockPool={
   address:addr('2'),factory:CL_FACTORY,kind:'CL',spacing:100,token0:INK_USDT0,token1:INK_WETH,
   sqrtPriceX96:sqrtPriceFor(0.0005*1e18/1e6),liquidity:10n**20n,
   balances:{[INK_WETH]:100n*E18},
  };
  // Deep Ink kBTC (8 dec) / USDT0 (6 dec) = $60,000 (raw1/raw0 = 60000 * 1e6 / 1e8 = 600)
  const inkKbtcUsdt0:MockPool={
   address:addr('3'),factory:CL_FACTORY,kind:'CL',spacing:100,token0:INK_KBTC,token1:INK_USDT0,
   sqrtPriceX96:sqrtPriceFor(600),liquidity:10n**16n,
   balances:{[INK_USDT0]:50_000n*10n**6n},
  };
  const baseCtx=mockChainContext({chainId:8453,key:'base',usdc:BASE_USDC,pools:[baseWethPool],decimals:{[BASE_USDC]:6,[BASE_WETH]:18},latestTimestamp:nowSec-10});
  const inkCtx=mockChainContext({chainId:57073,key:'ink',usdc:INK_USDC,pools:[thinInkWethUsdc,inkUsdt0Weth,inkKbtcUsdt0],decimals:{[INK_USDC]:6,[INK_WETH]:18,[INK_USDT0]:6,[INK_KBTC]:8},latestTimestamp:nowSec-2});

  const onchain=createOnchainAeroPricer([baseCtx,inkCtx],policy.onchainPricing as OnchainPricingConfig,{maxAgeSeconds:2100,maxFutureSeconds:60,now:()=>nowMs});
  const kbtc:YieldAsset={chainId:57073,token:INK_KBTC,amount:(10n**8n).toString(),decimals:8,symbol:'kBTC',valueUsdcWad:null};
  const usdt0:YieldAsset={chainId:57073,token:INK_USDT0,amount:(10n**6n).toString(),decimals:6,symbol:'USD₮0',valueUsdcWad:null};
  const weth:YieldAsset={chainId:57073,token:INK_WETH,amount:E18.toString(),decimals:18,symbol:'WETH',valueUsdcWad:null};
  await onchain([kbtc,usdt0,weth]);

  expect(Number(BigInt(weth.valueUsdcWad!))/1e18).toBeCloseTo(2000,0);
  expect(Number(BigInt(usdt0.valueUsdcWad!))/1e18).toBeCloseTo(1,2);
  expect(Number(BigInt(kbtc.valueUsdcWad!))/1e18).toBeCloseTo(60000,-1);
  // Timestamp must conservatively take min(ink, base) = nowSec - 10!
  expect(kbtc.price?.observedAt).toBe(nowSec-10);
  expect(kbtc.price?.reference).toContain('aero:ink:'+addr('3'));
  expect(kbtc.price?.reference).toContain('aero:base:'+addr('a'));
  expect(validYieldPrice(kbtc.price)).toBe(true);
 });

 it('rejects spoofed factories, locked CL pools, thin pools, and >5% multi-pool spread while falling back cleanly',async()=>{
  const spoofTok=addr('1'),lockedTok=addr('2'),thinTok=addr('3'),spreadTok=addr('4');
  const pools:MockPool[]=[
   // Spoofed targetToFactory
   {address:addr('5'),factory:CL_FACTORY,kind:'CL',spacing:100,token0:spoofTok,token1:BASE_USDC,sqrtPriceX96:sqrtPriceFor(10*1e6/1e18),liquidity:10n**20n,balances:{[BASE_USDC]:50_000n*10n**6n},targetFactoryOverride:addr('9')},
   // Locked CL pool (slot0[5] = false)
   {address:addr('6'),factory:CL_FACTORY,kind:'CL',spacing:100,token0:lockedTok,token1:BASE_USDC,sqrtPriceX96:sqrtPriceFor(10*1e6/1e18),liquidity:10n**20n,unlocked:false,balances:{[BASE_USDC]:50_000n*10n**6n}},
   // Thin pool ($2,000 2-sided depth < $5,000 minDepthUsdc)
   {address:addr('7'),factory:CL_FACTORY,kind:'CL',spacing:100,token0:thinTok,token1:BASE_USDC,sqrtPriceX96:sqrtPriceFor(10*1e6/1e18),liquidity:10n**20n,balances:{[BASE_USDC]:1_000n*10n**6n}},
   // Two deep pools disagreeing by 10% ($10 vs $11 > 500 bps maxSpreadBps)
   {address:addr('8'),factory:CL_FACTORY,kind:'CL',spacing:100,token0:spreadTok,token1:BASE_USDC,sqrtPriceX96:sqrtPriceFor(10*1e6/1e18),liquidity:10n**20n,balances:{[BASE_USDC]:50_000n*10n**6n}},
   {address:addr('d'),factory:CL_FACTORY,kind:'CL',spacing:200,token0:spreadTok,token1:BASE_USDC,sqrtPriceX96:sqrtPriceFor(11*1e6/1e18),liquidity:10n**20n,balances:{[BASE_USDC]:40_000n*10n**6n}},
  ];
  const ctx=mockChainContext({
   chainId:8453,key:'base',usdc:BASE_USDC,pools,
   decimals:{[BASE_USDC]:6,[spoofTok]:18,[lockedTok]:18,[thinTok]:18,[spreadTok]:18},
  });
  const onchain=createOnchainAeroPricer([ctx],policy.onchainPricing as OnchainPricingConfig,{maxAgeSeconds:2100,maxFutureSeconds:60,now:()=>nowMs});
  const assets:YieldAsset[]=[spoofTok,lockedTok,thinTok,spreadTok].map((token,i)=>({chainId:8453,token,amount:E18.toString(),decimals:18,symbol:'T'+i,valueUsdcWad:null}));
  await onchain(assets);
  expect(assets.every(a=>a.valueUsdcWad===null)).toBe(true);

  // Now verify thinTok cleanly falls back to swap-quote via createCurrentYieldPricer!
  const thinAsset:YieldAsset={chainId:8453,token:thinTok,amount:E18.toString(),decimals:18,symbol:'BLUECHIP',valueUsdcWad:null};
  const fetcher=vi.fn(async(url:string)=>url.includes('quotes.example')?Response.json({sellToken:thinTok,buyToken:BASE_USDC,sellAmount:E18.toString(),buyAmount:'1900000'}):new Response('',{status:503}));
  const pricer=createCurrentYieldPricer(blankLedger('fallback'),{
   usdc:registry.legacy.USDC,weth:registry.legacy.WETH,swapper:registry.sweep.swapper,quoteEndpoint:'https://quotes.example',
   aliases:policy.displayPriceAliases,pricing:policy.pricing,market:policy.currentMarketReference,markets:policy.currentChainMarketReferences,
  },{fetchImpl:fetcher as any,now:()=>nowMs,onchainPricer:onchain});
  await pricer([thinAsset]);
  expect(thinAsset.valueUsdcWad).toBe((19n*E18/10n).toString());
  expect(thinAsset.price?.source).toBe('swap-quote');
 });
});
