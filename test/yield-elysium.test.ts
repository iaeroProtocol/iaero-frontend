import {describe,it,expect,vi,afterEach} from 'vitest';
import {decodeFunctionData,encodeAbiParameters,encodeEventTopics,encodeFunctionResult,isAddress,parseAbi,toHex} from 'viem';
const rpc=vi.hoisted(()=>({handler:undefined as undefined|((url:string,body:any)=>unknown)}));
vi.mock('../server/read-rpc-fetch',async importOriginal=>({...await importOriginal<typeof import('../server/read-rpc-fetch')>(),readRpcFetch:async(input:any,init?:any)=>{
 const url=String(input),body=JSON.parse(String(init?.body)),calls=Array.isArray(body)?body:[body];
 const answer=(c:any)=>{try{return {jsonrpc:'2.0',id:c.id,result:rpc.handler!(url,c)};}catch(error){return {jsonrpc:'2.0',id:c.id,error:{code:-32000,message:String((error as Error).message)}};}};
 return Response.json(Array.isArray(body)?calls.map(answer):answer(body));
}}));
vi.mock('../server/yield-prices',async importOriginal=>({...await importOriginal<typeof import('../server/yield-prices')>(),historicalClaimPrice:async()=>null}));
vi.mock('../server/yield-current-prices',async importOriginal=>({...await importOriginal<typeof import('../server/yield-current-prices')>(),createCurrentYieldPricer:()=>async()=>new Map()}));
import policy from '../config/protocol-yield.json';
import registry from '../config/base.registry.json';
import {createYieldService,scanYieldHistory,yieldReadSources} from '../server/yield-engine';
import {createOnchainAeroPricer,type OnchainPriceContext,type OnchainPricingConfig} from '../server/yield-onchain-prices';
import {parseRpcSources} from '../worker/index';
import {priceYieldAssets} from '../server/yield-prices';
import {canonicalYieldUsdc} from '../src/protocol-data/yield-price';
import {validateYieldReport} from '../src/protocol-data/validate-report';
import {blankLedger,yieldChainTotals,type YieldAsset} from '../src/protocol-data/yield-model';

afterEach(()=>{rpc.handler=undefined;});

const E18=10n**18n,Q96=2n**96n,ZERO='0x0000000000000000000000000000000000000000';
const elysium=policy.chains.find(c=>c.key==='elysium')! as (typeof policy.chains)[number]&{usdc:string;nativeSymbol:string};
const base='https://base-mainnet.g.alchemy.com/v2/test-only-sentinel';
const vault='0xC6bcDf0d212341B4d6fA6Dd94cEed6431E08985B';
const WHYPE='0xbA876237B0F021A6c6D852d6c26E107997cC5E81';
const KNTQ='0xe45a355d9e9cAd2aD85F2d03E3eE3102A036acF0';
const KHYPE='0x248888D396A546A69A188f3Deb476964e581E9d0';
const UBTC='0xE9C29585EAe4B9a55b02a9605AEa892B40d972E8';
const gauge='0x'+'a9'.repeat(20),vrm='0x'+'b9'.repeat(20),factory='0x'+'c9'.repeat(20);
const events=parseAbi(['event ClaimFees(uint256 indexed _tokenId,address indexed _recipient,address indexed _token,uint256 _amount)','event ClaimIncentives(uint256 indexed _tokenId,address indexed _recipient,uint256 indexed _programId,uint256 _amount)']);
const allocated=parseAbi(['struct GaugeAllocation {address gauge;uint128 allocated;bytes data;}','event GaugesAllocated(uint256 indexed _tokenId,GaugeAllocation[] _allocations,uint256 _emissionsPerVP)']);
const tx=(n:number)=>('0x'+n.toString(16).padStart(64,'0')) as `0x${string}`,blockHash=(chainId:number,n:bigint)=>('0x'+chainId.toString(16).padStart(8,'0')+n.toString(16).padStart(56,'0')) as `0x${string}`;

function elysiumLogs(from:bigint){
 const at=(offset:bigint)=>toHex(from+offset);
 return [
  {address:policy.leafVoter.toLowerCase(),topics:encodeEventTopics({abi:allocated,eventName:'GaugesAllocated',args:{_tokenId:1584n}}),data:encodeAbiParameters([{type:'tuple[]',components:[{name:'gauge',type:'address'},{name:'allocated',type:'uint128'},{name:'data',type:'bytes'}]},{type:'uint256'}],[[{gauge:gauge as `0x${string}`,allocated:8n*10n**23n,data:'0x'}],1n]),blockNumber:at(10n),blockHash:blockHash(99901,from+10n),transactionHash:tx(11),logIndex:'0x0',removed:false},
  {address:vrm,topics:encodeEventTopics({abi:events,eventName:'ClaimFees',args:{_tokenId:1584n,_recipient:vault,_token:elysium.usdc as `0x${string}`}}),data:encodeAbiParameters([{type:'uint256'}],[3500000n]),blockNumber:at(20n),blockHash:blockHash(99901,from+20n),transactionHash:tx(12),logIndex:'0x1',removed:false},
  {address:vrm,topics:encodeEventTopics({abi:events,eventName:'ClaimFees',args:{_tokenId:1584n,_recipient:vault,_token:ZERO as `0x${string}`}}),data:encodeAbiParameters([{type:'uint256'}],[E18]),blockNumber:at(20n),blockHash:blockHash(99901,from+20n),transactionHash:tx(12),logIndex:'0x2',removed:false},
  {address:vrm,topics:encodeEventTopics({abi:events,eventName:'ClaimIncentives',args:{_tokenId:1584n,_recipient:vault,_programId:3n}}),data:encodeAbiParameters([{type:'uint256'}],[500n*E18]),blockNumber:at(20n),blockHash:blockHash(99901,from+20n),transactionHash:tx(12),logIndex:'0x3',removed:false},
 ];
}
const receiptFor=(log:any)=>({transactionHash:log.transactionHash,blockNumber:BigInt(log.blockNumber),blockHash:log.blockHash,status:'success',logs:[{...log,logIndex:Number(BigInt(log.logIndex))}]});

function sqrtPriceFor(raw1PerRaw0:number){
 return BigInt(Math.round(Math.sqrt(raw1PerRaw0)*Number(Q96)));
}
type MockClPool={address:string;spacing:number;token0:string;token1:string;sqrtPriceX96:bigint;liquidity:bigint;balances:Record<string,bigint>};
function mockClContext(args:{chainId:number;key:string;usdc:string;pools:MockClPool[];decimals:Record<string,number>;nowSec:number}):OnchainPriceContext{
 const CL_FACTORY='0x'+'cc'.repeat(20),REG='0x'+'ff'.repeat(20);
 const byAddr=new Map(args.pools.map(p=>[p.address.toLowerCase(),p]));
 const decs=new Map(Object.entries(args.decimals).map(([k,v])=>[k.toLowerCase(),v]));
 return {
  source:{key:args.key,chainId:args.chainId,usdc:args.usdc},
  clients:[{getBlock:async()=>({number:1000n,timestamp:BigInt(args.nowSec-2)})}],
  block:950n,
  timestamp:args.nowSec-600,
  factory:REG,
  read:async(address:string,sig:string,fnArgs:readonly unknown[]=[])=>{
   const a=address.toLowerCase(),fn=sig.match(/^function (\w+)/)![1];
   if(a===REG){
    if(fn==='targetFactories')return [CL_FACTORY];
    if(fn==='targetToFactory')return byAddr.has(String(fnArgs[0]).toLowerCase())?CL_FACTORY:ZERO;
   }
   if(a===CL_FACTORY){
    if(fn==='tickSpacings')return [1,100,200];
    if(fn==='isPool')return byAddr.has(String(fnArgs[0]).toLowerCase());
    if(fn==='getPool'){
     const [tA,tB,sp]=[String(fnArgs[0]).toLowerCase(),String(fnArgs[1]).toLowerCase(),Number(fnArgs[2])];
     const hit=args.pools.find(p=>p.spacing===sp&&((p.token0.toLowerCase()===tA&&p.token1.toLowerCase()===tB)||(p.token0.toLowerCase()===tB&&p.token1.toLowerCase()===tA)));
     return hit?hit.address:ZERO;
    }
   }
   const pool=byAddr.get(a);
   if(pool){
    if(fn==='factory')return CL_FACTORY;
    if(fn==='token0')return pool.token0;
    if(fn==='token1')return pool.token1;
    if(fn==='slot0')return [pool.sqrtPriceX96,0,0,0,0,true];
    if(fn==='liquidity')return pool.liquidity;
   }
   if(fn==='decimals')return decs.get(a);
   if(fn==='balanceOf'){
    const target=byAddr.get(String(fnArgs[0]).toLowerCase());
    return target?.balances[a]??0n;
   }
   throw Error('unexpected '+fn+' on '+a);
  },
 };
}

describe('Elysium (99901) yield coverage',()=>{
 it('derives Elysium from the approved Base Alchemy connection and preserves explicit worker overrides',()=>{
  const derived=yieldReadSources([base]).find(c=>c.source.chainId===99901);
  expect(derived?.urls).toEqual(['https://elysium-mainnet.g.alchemy.com/v2/test-only-sentinel']);
  expect(yieldReadSources(['https://base.example.test/v2/test-only-sentinel']).find(c=>c.source.chainId===99901)?.urls).toEqual([]);
  const existing={'8453':[base],'1':['https://eth-mainnet.g.alchemy.com/v2/other-test-sentinel']};
  const parsed=parseRpcSources(JSON.stringify(existing));
  expect(parsed[99901]).toEqual(derived!.urls);
  expect(parsed[57073]).toEqual(['https://ink-mainnet.g.alchemy.com/v2/test-only-sentinel']);
  expect(parsed[10]).toEqual(['https://opt-mainnet.g.alchemy.com/v2/test-only-sentinel']);
  expect(parsed[1]).toEqual(existing[1]);
  for(const urls of [[],['https://elysium-mainnet.g.alchemy.com/v2/explicit-test-sentinel']])expect(parseRpcSources(JSON.stringify({'8453':[base],'99901':urls}))[99901]).toEqual(urls);
 });

 it('configures Elysium with HYPE native coin, non-ETH nativeWrapped hub, canonical USDC and zero Base-WETH aliases',()=>{
  expect(elysium).toMatchObject({name:'Elysium',chainId:99901,nativeSymbol:'HYPE',historyFromBlock:'1944917',logChunkBlocks:10000,explorer:'https://elysium.kinetiq.xyz',usdc:'0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65'});
  expect(policy.chains.every(c=>c.logChunkBlocks<=10000)).toBe(true);
  expect(elysium.approvedRecipients.map(a=>a.toLowerCase())).toEqual(policy.chains.find(c=>c.key==='ink')!.approvedRecipients.map(a=>a.toLowerCase()));
  expect(elysium.approvedRecipients.map(a=>a.toLowerCase())).toContain(vault.toLowerCase());
  // Strict EIP-55 checksum check on every Elysium address in config.
  const elysiumPricingTokens=policy.pricing.assets.filter(a=>a.chainId===99901&&a.token!==ZERO).map(a=>a.token);
  const elysiumHub=(policy.onchainPricing.hubs as Record<string,{weth?:string;nativeWrapped?:string;extra:unknown[]}>)['99901'];
  expect([...elysium.approvedRecipients,elysium.usdc,...elysiumPricingTokens,elysiumHub.nativeWrapped!,'0xfD739d4e423301CE9385c1fb8850539D657C296D'].every(a=>isAddress(a,{strict:true}))).toBe(true);
  expect(canonicalYieldUsdc({chainId:99901,token:elysium.usdc,decimals:6})).toBe(true);
  expect(canonicalYieldUsdc({chainId:99901,token:WHYPE,decimals:18})).toBe(false);
  expect(policy.economicAssetAliases['99901:0x0000000000000000000000000000000000000000']).toBe('99901:'+WHYPE.toLowerCase());
  // Critical safety guard: Elysium must never alias native HYPE (0x0) or WHYPE to Base WETH.
  expect(policy.displayPriceAliases.some(a=>a.chainId===99901)).toBe(false);
  expect(elysiumHub.nativeWrapped?.toLowerCase()).toBe(WHYPE.toLowerCase());
  expect(elysiumHub.weth).toBeUndefined();
  expect(new Set(policy.chains.map(c=>c.chainId)).size).toBe(policy.chains.length);
 });

 it('prices Elysium tokens and unmapped Elysium addresses via DefiLlama with HYPE fallback',async()=>{
  const now=Math.floor(Date.now()/1000),unmapped='0x1234567890123456789012345678901234567890';
  const list:YieldAsset[]=[
   {chainId:99901,token:WHYPE,amount:E18.toString(),decimals:18,symbol:'WHYPE',valueUsdcWad:null},
   {chainId:99901,token:ZERO,amount:E18.toString(),decimals:18,symbol:'HYPE',valueUsdcWad:null},
   {chainId:99901,token:KNTQ,amount:E18.toString(),decimals:18,symbol:'KNTQ',valueUsdcWad:null},
   {chainId:99901,token:KHYPE,amount:E18.toString(),decimals:18,symbol:'kHYPE',valueUsdcWad:null},
   {chainId:99901,token:UBTC,amount:(10n**8n).toString(),decimals:8,symbol:'UBTC',valueUsdcWad:null},
   {chainId:99901,token:unmapped,amount:E18.toString(),decimals:18,symbol:'EXTRA',valueUsdcWad:null},
  ];
  const fetcher=async()=>Response.json({coins:{
   [policy.pricing.usdcSource.id]:{symbol:'USDC',price:1,timestamp:now,confidence:0.999},
   ['elysium:'+WHYPE]:{symbol:'WHYPE',price:69,timestamp:now-30,confidence:0.99},
   ['coingecko:hyperliquid']:{symbol:'HYPE',price:69.5,timestamp:now-5,confidence:0.999},
   ['elysium:'+KNTQ]:{symbol:'KNTQ',price:0.27,timestamp:now-10,confidence:0.99},
   ['elysium:'+KHYPE]:{symbol:'kHYPE',price:71,timestamp:now-20,confidence:0.99},
   ['elysium:'+UBTC]:{symbol:'UBTC',price:60000,timestamp:now-15,confidence:0.99},
   ['elysium:'+unmapped]:{symbol:'EXTRA',price:3,timestamp:now-10,confidence:0.99},
  }});
  await priceYieldAssets(list,policy.pricing as any,{time:now,fetchImpl:fetcher as typeof fetch});
  expect(list[0].valueUsdcWad).toBe((695n*E18/10n).toString()); // fresher coingecko:hyperliquid wins
  expect(list[1].valueUsdcWad).toBe((695n*E18/10n).toString()); // native HYPE
  expect(list[2].valueUsdcWad).toBe((27n*E18/100n).toString());
  expect(list[3].valueUsdcWad).toBe((71n*E18).toString());
  expect(list[4].valueUsdcWad).toBe((60000n*E18).toString());
  expect(list[5].valueUsdcWad).toBe((3n*E18).toString());
 });

 it('prices Elysium WHYPE, native HYPE, KNTQ and kHYPE on-chain and NEVER inherits Base WETH when local USDC/WHYPE is thin',async()=>{
  const nowSec=1796150000,nowMs=nowSec*1000;
  const BASE_USDC=policy.chains.find(c=>c.chainId===8453)!.usdc!.toLowerCase();
  const BASE_WETH=(policy.onchainPricing.hubs as any)['8453'].weth.toLowerCase();
  const EL_USDC=elysium.usdc.toLowerCase(),EL_WHYPE=WHYPE.toLowerCase(),EL_KNTQ=KNTQ.toLowerCase(),EL_KHYPE=KHYPE.toLowerCase();

  // Deep Base USDC/WETH at $2,200/ETH ($200k depth)
  const baseWethPool:MockClPool={
   address:'0x'+'11'.repeat(20),spacing:100,token0:BASE_WETH,token1:BASE_USDC,
   sqrtPriceX96:sqrtPriceFor(2200/1e12),liquidity:10n**22n,
   balances:{[BASE_USDC]:100_000n*10n**6n,[BASE_WETH]:50n*E18},
  };
  const baseCtx=mockClContext({chainId:8453,key:'base',usdc:BASE_USDC,pools:[baseWethPool],decimals:{[BASE_USDC]:6,[BASE_WETH]:18},nowSec});

  // Case A: Deep Elysium USDC/WHYPE ($69/HYPE, $200k depth) + WHYPE/KNTQ ($0.27) + kHYPE/WHYPE ($71)
  const deepWhypeUsdc:MockClPool={
   address:'0x'+'22'.repeat(20),spacing:100,token0:EL_USDC,token1:EL_WHYPE,
   sqrtPriceX96:sqrtPriceFor(1e12/69),liquidity:10n**24n,
   balances:{[EL_USDC]:100_000n*10n**6n,[EL_WHYPE]:1500n*E18},
  };
  const kntqWhype:MockClPool={
   address:'0x'+'33'.repeat(20),spacing:200,token0:EL_WHYPE,token1:EL_KNTQ,
   sqrtPriceX96:sqrtPriceFor(69/0.27),liquidity:10n**24n,
   balances:{[EL_WHYPE]:500n*E18,[EL_KNTQ]:120_000n*E18},
  };
  const khypeWhype:MockClPool={
   address:'0x'+'44'.repeat(20),spacing:1,token0:EL_KHYPE,token1:EL_WHYPE,
   sqrtPriceX96:sqrtPriceFor(71/69),liquidity:10n**24n,
   balances:{[EL_WHYPE]:500n*E18,[EL_KHYPE]:500n*E18},
  };
  const EL_UBTC=UBTC.toLowerCase();
  const ubtcUsdc:MockClPool={
   address:'0x'+'55'.repeat(20),spacing:100,token0:EL_USDC,token1:EL_UBTC,
   // token0=USDC (6 dec), token1=UBTC (8 dec): 1 UBTC = 60,000 USDC => raw1/raw0 = 1e8 / (60000 * 1e6) = 1 / 600
   sqrtPriceX96:sqrtPriceFor(1/600),liquidity:10n**16n,
   balances:{[EL_USDC]:10_000n*10n**6n,[EL_UBTC]:2n*10n**7n},
  };
  const deepCtx=mockClContext({chainId:99901,key:'elysium',usdc:EL_USDC,pools:[deepWhypeUsdc,kntqWhype,khypeWhype,ubtcUsdc],decimals:{[EL_USDC]:6,[EL_WHYPE]:18,[EL_KNTQ]:18,[EL_KHYPE]:18,[EL_UBTC]:8},nowSec});
  const pricerDeep=createOnchainAeroPricer([baseCtx,deepCtx],policy.onchainPricing as OnchainPricingConfig,{maxAgeSeconds:2100,maxFutureSeconds:60,now:()=>nowMs});
  const deepAssets:YieldAsset[]=[
   {chainId:99901,token:ZERO,amount:E18.toString(),decimals:18,symbol:'HYPE',valueUsdcWad:null},
   {chainId:99901,token:WHYPE,amount:E18.toString(),decimals:18,symbol:'WHYPE',valueUsdcWad:null},
   {chainId:99901,token:KNTQ,amount:E18.toString(),decimals:18,symbol:'KNTQ',valueUsdcWad:null},
   {chainId:99901,token:KHYPE,amount:E18.toString(),decimals:18,symbol:'kHYPE',valueUsdcWad:null},
   {chainId:99901,token:UBTC,amount:(10n**8n).toString(),decimals:8,symbol:'UBTC',valueUsdcWad:null},
  ];
  await pricerDeep(deepAssets);
  expect(Number(BigInt(deepAssets[0].valueUsdcWad!))/1e18).toBeCloseTo(69,0);
  expect(Number(BigInt(deepAssets[1].valueUsdcWad!))/1e18).toBeCloseTo(69,0);
  expect(Number(BigInt(deepAssets[2].valueUsdcWad!))/1e18).toBeCloseTo(0.27,2);
  expect(Number(BigInt(deepAssets[3].valueUsdcWad!))/1e18).toBeCloseTo(71,0);
  expect(Number(BigInt(deepAssets[4].valueUsdcWad!))/1e18).toBeCloseTo(60000,-2);
  expect(deepAssets[0].price?.reference).toBe('aero:elysium:'+deepWhypeUsdc.address);

  // Case B1: Mid-depth Elysium USDC/WHYPE ($10k: $5k <= depth < $25k minHubDepthUsdc) prices BOTH HYPE (0x0) and WHYPE
  // symmetrically from USDC/WHYPE without re-reading the pool, while NOT promoting WHYPE to a hub for KNTQ and NEVER inheriting Base WETH.
  const midWhypeUsdc:MockClPool={...deepWhypeUsdc,balances:{[EL_USDC]:5_000n*10n**6n,[EL_WHYPE]:75n*E18}};
  let slot0Reads=0;
  const rawMidCtx=mockClContext({chainId:99901,key:'elysium',usdc:EL_USDC,pools:[midWhypeUsdc,kntqWhype],decimals:{[EL_USDC]:6,[EL_WHYPE]:18,[EL_KNTQ]:18},nowSec});
  const midCtx:OnchainPriceContext={...rawMidCtx,read:async(a,s,args,at)=>{if(a.toLowerCase()===midWhypeUsdc.address&&s.includes('slot0'))slot0Reads++;return rawMidCtx.read(a,s,args,at);}};
  const pricerMid=createOnchainAeroPricer([baseCtx,midCtx],policy.onchainPricing as OnchainPricingConfig,{maxAgeSeconds:2100,maxFutureSeconds:60,now:()=>nowMs});
  const midAssets:YieldAsset[]=[
   {chainId:99901,token:ZERO,amount:E18.toString(),decimals:18,symbol:'HYPE',valueUsdcWad:null},
   {chainId:99901,token:WHYPE,amount:E18.toString(),decimals:18,symbol:'WHYPE',valueUsdcWad:null},
   {chainId:99901,token:KNTQ,amount:E18.toString(),decimals:18,symbol:'KNTQ',valueUsdcWad:null},
  ];
  await pricerMid(midAssets);
  expect(Number(BigInt(midAssets[0].valueUsdcWad!))/1e18).toBeCloseTo(69,0);
  expect(midAssets[1].valueUsdcWad).toBe(midAssets[0].valueUsdcWad); // exact 1:1 symmetry between HYPE (0x0) and WHYPE
  expect(midAssets[2].valueUsdcWad).toBeNull(); // WHYPE not promoted to multi-hop hub below $25k
  expect(slot0Reads).toBe(1); // zero duplicate read of USDC/WHYPE pool

  // Case B2: Thin Elysium USDC/WHYPE ($2k depth < $5k minDepthUsdc) must fail closed for HYPE, WHYPE, and KNTQ — NEVER inheriting Base WETH ($2,200)!
  const thinWhypeUsdc:MockClPool={...deepWhypeUsdc,balances:{[EL_USDC]:1000n*10n**6n,[EL_WHYPE]:15n*E18}};
  const thinCtx=mockClContext({chainId:99901,key:'elysium',usdc:EL_USDC,pools:[thinWhypeUsdc,kntqWhype],decimals:{[EL_USDC]:6,[EL_WHYPE]:18,[EL_KNTQ]:18},nowSec});
  const pricerThin=createOnchainAeroPricer([baseCtx,thinCtx],policy.onchainPricing as OnchainPricingConfig,{maxAgeSeconds:2100,maxFutureSeconds:60,now:()=>nowMs});
  const thinAssets:YieldAsset[]=[
   {chainId:99901,token:ZERO,amount:E18.toString(),decimals:18,symbol:'HYPE',valueUsdcWad:null},
   {chainId:99901,token:WHYPE,amount:E18.toString(),decimals:18,symbol:'WHYPE',valueUsdcWad:null},
   {chainId:99901,token:KNTQ,amount:E18.toString(),decimals:18,symbol:'KNTQ',valueUsdcWad:null},
  ];
  await pricerThin(thinAssets);
  expect(thinAssets.every(a=>a.valueUsdcWad===null)).toBe(true);

  // Case C: Ambiguous hub config setting both weth and nativeWrapped fails closed.
  const badConfig:OnchainPricingConfig={
   ...(policy.onchainPricing as OnchainPricingConfig),
   hubs:{...policy.onchainPricing.hubs,'99901':{weth:EL_WHYPE,nativeWrapped:EL_WHYPE,extra:[]}},
  };
  const pricerBad=createOnchainAeroPricer([baseCtx,deepCtx],badConfig,{maxAgeSeconds:2100,maxFutureSeconds:60,now:()=>nowMs});
  const badAsset:YieldAsset={chainId:99901,token:ZERO,amount:E18.toString(),decimals:18,symbol:'HYPE',valueUsdcWad:null};
  await pricerBad([badAsset]);
  expect(badAsset.valueUsdcWad).toBeNull();
 });

 it('reads #1584 Elysium fee, native HYPE, and incentive claims with HYPE symbol and reports them cleanly',async()=>{
  const from=BigInt(elysium.historyFromBlock),logs=elysiumLogs(from),head=from+100n,timestamp=Math.floor(Date.now()/1000)-60,state=blankLedger('1584');
  const client={request:async({params}:any)=>logs.filter(l=>BigInt(l.blockNumber)>=BigInt(params[0].fromBlock)&&BigInt(l.blockNumber)<=BigInt(params[0].toBlock)),getTransactionReceipt:async({hash}:any)=>{const rows=logs.filter(l=>l.transactionHash===hash&&l.address===vrm);return {...receiptFor(rows[0]),logs:rows.map(l=>({...l,logIndex:Number(BigInt(l.logIndex))}))};}};
  const ctx={source:elysium,clients:[client],block:head,timestamp,hash:blockHash(99901,head),factory,header:async(n:bigint)=>({hash:blockHash(99901,n),timestamp:BigInt(timestamp)-(head-n)}),
   read:async(address:string,signature:string,args:unknown[]=[])=>{const fn=signature.match(/^function (\w+)/)![1];
    if(fn==='rewardsToGauge')return address===factory&&String(args[0]).toLowerCase()===vrm?gauge:ZERO;if(fn==='gaugeToRewards')return vrm;
    if(fn==='incentive')return {token:KNTQ};if(fn==='decimals')return address.toLowerCase()===elysium.usdc.toLowerCase()?6:18;
    if(fn==='symbol')return address.toLowerCase()===KNTQ.toLowerCase()?'KNTQ':'USDC';throw Error(fn);}};
  await scanYieldHistory(ctx as any,state);
  expect(state.cursors[99901]).toMatchObject({block:head.toString(),complete:true,providers:1});
  expect(state.cursors[99901].gauges).toContain(gauge);
  expect(state.claims.map(c=>[c.chainId,c.kind,c.token.toLowerCase(),c.symbol,c.amount,c.recipientRecognised,c.valueUsdcWad])).toEqual([
   [99901,'fees',elysium.usdc.toLowerCase(),'USDC','3500000',true,'3500000000000000000'],
   [99901,'fees',ZERO,'HYPE',E18.toString(),true,null],
   [99901,'incentive',KNTQ.toLowerCase(),'KNTQ',(500n*E18).toString(),true,null],
  ]);
  const totals=yieldChainTotals(state,[],[{chainId:99901,name:'Elysium',providers:1,status:'single-provider',historyComplete:true,errors:[]}],timestamp);
  expect(totals).toEqual([expect.objectContaining({chainId:99901,name:'Elysium',receivedValueUsdcWad:'3500000000000000000',receivedPartial:true})]);
 });
});

function fakeChains(allocatedChainIds:number[]){
 const now=Math.floor(Date.now()/1000),hostChain=new Map(policy.chains.map(c=>[c.key+'.rpc.test',c])),elFrom=BigInt(elysium.historyFromBlock),logs=elysiumLogs(elFrom);
 const abi=parseAbi(['function FACTORY_REGISTRY() view returns(address)','function allocationChainIds(uint256) view returns(uint256[])','function allocatedGauges(uint256) view returns(address[])','function gaugeToRewards(address) view returns(address)','function rewardsToGauge(address) view returns(address)','function token0() view returns(address)','function token1() view returns(address)','function earnedFees(uint256,uint256) view returns(uint256,uint256)','function incentiveCount() view returns(uint256)','function userRewardCheckpointIndex(uint256) view returns(uint256)','function incentive(uint256) view returns((address token,uint256 amount,uint256 rate,uint48 start,uint48 end,address creator))','function decimals() view returns(uint8)','function symbol() view returns(string)']);
 rpc.handler=(url,{method,params})=>{
  const chain=hostChain.get(new URL(url).hostname)!,head=BigInt(chain.historyFromBlock)+100n,isEl=chain.chainId===99901;
  const block=(n:bigint)=>({number:toHex(n),hash:blockHash(chain.chainId,n),parentHash:blockHash(chain.chainId,n-1n),timestamp:toHex(BigInt(now-60)-(head-n)),transactions:[]});
  if(method==='eth_chainId')return toHex(chain.chainId);
  if(method==='eth_getBlockByNumber')return block(params[0]==='finalized'||params[0]==='latest'?head:BigInt(params[0]));
  if(method==='eth_getCode')return '0x';
  if(method==='eth_getLogs')return isEl?logs.filter(l=>BigInt(l.blockNumber)>=BigInt(params[0].fromBlock)&&BigInt(l.blockNumber)<=BigInt(params[0].toBlock)):[];
  if(method==='eth_getTransactionReceipt'){const rows=logs.filter(l=>l.transactionHash===params[0]&&l.address!==policy.leafVoter.toLowerCase());return {transactionHash:params[0],transactionIndex:'0x0',blockNumber:rows[0].blockNumber,blockHash:rows[0].blockHash,status:'0x1',from:ZERO,to:vrm,cumulativeGasUsed:'0x1',gasUsed:'0x1',effectiveGasPrice:'0x1',logsBloom:'0x'+'00'.repeat(256),type:'0x2',contractAddress:null,logs:rows.map(l=>({...l,transactionIndex:'0x0'}))};}
  if(method!=='eth_call')throw Error('unsupported '+method);
  const {functionName,args}=decodeFunctionData({abi,data:params[0].data}),to=String(params[0].to).toLowerCase(),out=(value:unknown)=>encodeFunctionResult({abi,functionName,result:value} as any);
  if(functionName==='FACTORY_REGISTRY')return out(factory);
  if(functionName==='allocationChainIds'&&chain.key==='base'&&to===registry.aero.voter.toLowerCase())return out(allocatedChainIds.map(BigInt));
  if(functionName==='allocatedGauges')return out(isEl?[gauge]:[]);
  if(functionName==='gaugeToRewards')return out(isEl&&String(args![0]).toLowerCase()===gauge?vrm:ZERO);
  if(functionName==='rewardsToGauge')return out(isEl&&String(args![0]).toLowerCase()===vrm?gauge:ZERO);
  if(isEl&&to===vrm){if(functionName==='token0')return out(elysium.usdc);if(functionName==='token1')return out(ZERO);if(functionName==='earnedFees')return out([2000000n,E18]);if(functionName==='incentiveCount')return out(0n);if(functionName==='userRewardCheckpointIndex')return out(0n);if(functionName==='incentive')return out({token:KNTQ,amount:0n,rate:0n,start:0,end:0,creator:ZERO});}
  if(isEl&&functionName==='decimals')return out(to===elysium.usdc.toLowerCase()?6:18);
  if(isEl&&functionName==='symbol')return out(to===KNTQ.toLowerCase()?'KNTQ':'USDC');
  throw Error('unexpected '+functionName+' on '+chain.key);
 };
 return now;
}
async function collect(allocatedChainIds:number[]){
 const now=fakeChains(allocatedChainIds);let saved=blankLedger('1584');
 const store={load:async()=>structuredClone(saved),update:async<T>(change:(state:typeof saved)=>Promise<T>)=>{const draft=structuredClone(saved),result=await change(draft);saved=draft;return result;}};
 const service=createYieldService(store,{automaticCatchup:false,sources:()=>policy.chains.map(source=>({source,urls:['https://'+source.key+'.rpc.test/']}))});
 return service.syncProtocolYield([],async()=>({snapshot:{timestamp:now-30},metrics:{backingAero:'100',market:{tvlUsdcWad:'1000'}}}));
}
describe('Elysium in the published yield report',()=>{
 it('reads Elysium claims and pending rewards (with HYPE symbol) into the report without unread-chain errors',async()=>{
  const report=await collect([8453,57073,99901]),row=report.chains.find((c:any)=>c.chainId===99901);
  expect(row).toMatchObject({key:'elysium',name:'Elysium',providers:1,historyComplete:true,explorer:'https://elysium.kinetiq.xyz'});
  expect(report.claims.filter((c:any)=>c.chainId===99901).map((c:any)=>[c.kind,c.symbol,c.amount])).toEqual([['incentive','KNTQ',(500n*E18).toString()],['fees','HYPE',E18.toString()],['fees','USDC','3500000']]);
  expect(report.chainTotals.find((c:any)=>c.chainId===99901)).toMatchObject({name:'Elysium',receivedValueUsdcWad:'3500000000000000000'});
  expect(report.assets.filter((a:any)=>a.chainId===99901).map((a:any)=>[a.token.toLowerCase(),a.symbol,a.amount,a.valueUsdcWad])).toEqual([
   [elysium.usdc.toLowerCase(),'USDC','2000000','2000000000000000000'],
   [ZERO,'HYPE',E18.toString(),null],
  ]);
  expect(JSON.stringify(report.errors)+report.summary.apyUnavailableReason+report.summary.annualised.earnedUnavailableReason).not.toMatch(/does not read/);
  expect(()=>validateYieldReport(structuredClone(report))).not.toThrow();
 });
});
