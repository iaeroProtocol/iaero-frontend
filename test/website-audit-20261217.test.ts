import {afterEach,describe,expect,it,vi} from 'vitest';
import {keccak256,type Address} from 'viem';
vi.mock('../public/xiaero-config.json',async importOriginal=>{
 const original=await importOriginal<{default:any}>();const {keccak256}=await import('viem');
 return {default:{...original.default,codeHashes:{...original.default.codeHashes,vault:keccak256('0x6000'),USDC:keccak256('0x6001')}}};
});
import registry from '../config/base.registry.json';
import xiConfig from '../public/xiaero-config.json';
import {canonicalReadRequest} from '../server/read-rpc-policy';
import {readCallUnits} from '../server/read-rpc-fetch';
import {readPublicAxiaeroReport} from '../server/axiaero-public';
import {createAppReadApi,createAppReadCaches} from '../worker/app-api';
import {createPagesHandler,hashedAsset,staticFile,type PagesEnv} from '../worker/pages';
import {API_CONTENT_SECURITY_POLICY} from '../worker/security-headers';
import {btcStillPayable,payWindowOpen,sanitizeOrder} from '../src/restored/lib/rift/order-state';
import {transferDeliversInFull} from '../src/restored/lib/rift/payment-io';
import {parseReviewedXiDeployment} from '../src/live/xiaero-client';
import {fetchBootstrap} from '../src/live/client';
import {addClaim,addSnapshot,blankLedger,summariseYield,WEEK,type YieldSnapshot} from '../src/protocol-data/yield-model';
import {effectiveHistoryChains,historyDateCoverage,type SharedHistoryWindow} from '../src/protocol-data/history-window';
import {historicalYieldView} from '../src/live/yield-history-explorer';
import {formatYieldPercent} from '../src/protocol-data/yield-display';
import {fetchPublicAxiaero,resetAxiaeroCaches} from '../src/live/axiaero-read';
import {loadLiqYield} from '../server/liq-yield';
import {reconcileAlignedPrices} from '../server/yield-engine';
import {acquireRiftWorkflow,baseWorkflowActive,riftWorkflowActive,walletWorkflow,walletWorkflowActive} from '../src/live/session';
import {fundedXiYield,FUNDED_MARKET_READ_MAX_AGE_MS} from '../src/live/position-model';
import {initialLiveState} from '../src/live/types';
import {pageFromHash} from '../src/store';
import {marketWorth} from './helpers/iaero-market';

const rpc=(method:string,params:unknown[]=[],id=1)=>({jsonrpc:'2.0',id,method,params});
const user='0x2222222222222222222222222222222222222222' as Address;
const token='0x3333333333333333333333333333333333333333' as Address;
const HASH='0x'+'ab'.repeat(32);

afterEach(()=>{
 vi.unstubAllGlobals();
 vi.restoreAllMocks();
 resetAxiaeroCaches();
});

describe('Website Audit 2026-12-17 Round 1 Regressions',()=>{
 it('A-H1: blocks multicall3 simulation, missing eth_call.to, multi-fullTx block batches, huge feeHistory, and scales eth_simulateV1 CU',()=>{
  const mc=registry.sweep.multicall3;
  expect(()=>canonicalReadRequest(rpc('eth_simulateV1',[{blockStateCalls:[{calls:[{from:user,to:mc,data:'0x82ad56cb'}]}]},'latest']))).toThrow();
  expect(()=>canonicalReadRequest(rpc('eth_estimateGas',[{from:user,to:mc,data:'0x82ad56cb'}]))).toThrow();
  expect(()=>canonicalReadRequest(rpc('eth_call',[{data:'0x6080'},'latest']))).toThrow();
  expect(()=>canonicalReadRequest(rpc('eth_call',[{to:'0x0000000000000000000000000000000000000000',data:'0x313ce567'},'latest']))).toThrow();
  expect(()=>canonicalReadRequest([rpc('eth_getBlockByNumber',['0x1',true],1),rpc('eth_getBlockByNumber',['0x2',true],2)])).toThrow();
  expect(()=>canonicalReadRequest(rpc('eth_getBlockByNumber',['0x1',true]))).not.toThrow();
  expect(()=>canonicalReadRequest(rpc('eth_feeHistory',['0x400','latest',[]]))).toThrow();
  expect(()=>canonicalReadRequest(rpc('eth_feeHistory',['0x10','latest',[]]))).not.toThrow();
  const simCall=rpc('eth_simulateV1',[{blockStateCalls:[{calls:[{from:user,to:registry.sweep.swapper,data:'0x12345678'},{from:user,to:registry.sweep.swapper,data:'0x12345678'},{from:user,to:registry.sweep.swapper,data:'0x12345678'}]}]},'latest']);
  expect(readCallUnits(simCall)).toBe(40+3*26);
 });

 it('A-H2: redacts unexpected RPC URL errors from /api/axiaero/public realized yields',async()=>{
  const nowSec=Math.floor(Date.now()/1000);
  const client={
   getChainId:async()=>8453,
   getBlock:async(arg?:{blockNumber?:bigint})=>{
    if(arg?.blockNumber!==undefined&&arg.blockNumber<58000000n)throw Error('HTTP request failed URL: https://base-mainnet.g.alchemy.com/v2/SUPER_SECRET_KEY');
    return {number:58000000n,hash:HASH,timestamp:BigInt(nowSec)};
   },
   getCode:async({address}:any)=>address.toLowerCase()===xiConfig.vault.toLowerCase()?'0x6000':'0x6001',
   readContract:async({address,functionName}:any)=>{
    if(functionName==='stream'||functionName==='receipt')return xiConfig.core;
    if(functionName==='USDC')return xiConfig.USDC;
    if(functionName==='decimals')return address.toLowerCase()===xiConfig.vault.toLowerCase()?18:6;
    if(functionName==='previewRedeem')return [1050000000000000000n,0n];
    return 0n;
   },
  };
  const report=await readPublicAxiaeroReport(client as any,()=>nowSec*1000);
  expect(report.yields.realized).toEqual({error:'The share value history is unavailable.'});
  expect(JSON.stringify(report)).not.toContain('SUPER_SECRET_KEY');
 });

 it('A-H4, A-M5, A-M6: blocks cross-site Sec-Fetch-Site, rejects HEAD /api/rift/holdings, and strips ACAO from HTML & early API errors',async()=>{
  const pagesEnv={
   BASE_READ_RPC_URLS:'["https://first.example/a","https://second.example/b"]',
   APP_ALLOWED_ORIGINS:'["https://app.example"]',
   ASSETS:{fetch:vi.fn(async()=>new Response('<!doctype html><main>iAERO</main>',{headers:{'content-type':'text/html; charset=utf-8','access-control-allow-origin':'*'}}))},
   YIELD_DB:{} as any,
  } as PagesEnv;
  const holdings=vi.fn(async()=>new Response('{}'));
  const handler=createPagesHandler({holdings:holdings as any});
  const doc=await handler(new Request('https://app.example/'),pagesEnv);
  expect(doc.headers.get('access-control-allow-origin')).toBeNull();

  const cross=await handler(new Request('https://app.example/api/contracts',{headers:{'sec-fetch-site':'cross-site'}}),pagesEnv);
  expect(cross.status).toBe(403);
  expect(cross.headers.get('content-security-policy')).toBe(API_CONTENT_SECURITY_POLICY);
  expect(cross.headers.get('access-control-allow-origin')).toBeNull();

  const headHoldings=await handler(new Request('https://app.example/api/rift/holdings?address='+user,{method:'HEAD'}),pagesEnv);
  expect(headHoldings.status).toBe(405);
  expect(headHoldings.headers.get('content-security-policy')).toBe(API_CONTENT_SECURITY_POLICY);
  expect(holdings).not.toHaveBeenCalled();
 });

 it('A-M2: /api/sweep/quote rejects malformed calldata, non-zero value, non-object JSON, and minBuyAmount > buyAmount',async()=>{
  const boot={legacyReady:true,sweepReady:true,aeroCompoundReady:true,verifiedAt:new Date().toISOString(),registry,snapshot:{block:'1',hash:HASH,timestamp:Math.floor(Date.now()/1000),independentProviders:2},readCoverage:{providers:2,independentLaunchProvidersRequired:2,independentlyVerified:true}};
  const badPayloads=[
   'null',
   JSON.stringify({sellToken:registry.legacy.WETH,buyToken:registry.legacy.USDC,sellAmount:'1000',buyAmount:'2000',minBuyAmount:'2001',transaction:{to:registry.sweep.swapper,data:'0x12345678',value:'0'}}),
   JSON.stringify({sellToken:registry.legacy.WETH,buyToken:registry.legacy.USDC,sellAmount:'1000',buyAmount:'2000',minBuyAmount:'1000',transaction:{to:registry.sweep.swapper,data:'0x123',value:'0'}}),
   JSON.stringify({sellToken:registry.legacy.WETH,buyToken:registry.legacy.USDC,sellAmount:'1000',buyAmount:'2000',minBuyAmount:'1000',transaction:{to:registry.sweep.swapper,data:'0x12345678',value:'1'}}),
  ];
  for(const raw of badPayloads){
   const api=createAppReadApi({BASE_READ_RPC_URLS:'["https://a.example/1","https://b.example/2"]',ZERO_EX_API_KEY:'k'},{
    inspect:async()=>boot,
    caches:createAppReadCaches(),
    fetchImpl:vi.fn(async()=>new Response(raw,{status:200,headers:{'content-type':'application/json'}})) as any,
   });
   const res=await api(new Request(`https://app.example/api/sweep/quote?sellToken=${registry.legacy.WETH}&sellAmount=1000&slippageBps=100&buyToken=${registry.legacy.USDC}`));
   expect(res.status).toBe(422);
  }
 });

 it('B-H2 & B-M5: disables payWindowOpen for imported BTC orders, validates segwit checksum, and sanitizes dangerous optional fields',()=>{
  const now=Date.now();
  const baseOrder={
   id:'11111111-2222-3333-4444-555555555555',
   quoteId:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
   createdAt:now-60_000,
   sourceChain:'bitcoin' as const,
   token:{symbol:'BTC',decimals:8,asset:'bitcoin.btc'},
   fromAmount:'0.01',
   fromAmountRaw:'1000000',
   estimatedOut:'10',
   route:[{venue:'rift',from:'bitcoin.btc',to:'base.iaero',step_amount_in:'0.01',step_amount_out:'10'}],
   depositAddress:'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
   depositDeadline:new Date(now+3_600_000).toISOString(),
   toAddress:user,
   status:'awaiting_deposit' as const,
   statusTimes:{},
  };
  expect(payWindowOpen(baseOrder,'bitcoin',now)).toBe(true);
  expect(payWindowOpen({...baseOrder,importedRecoveryOnly:true},'bitcoin',now)).toBe(false);
  expect(sanitizeOrder({...baseOrder,depositAddress:'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdr'})).toBeNull();
  const cleaned=sanitizeOrder({
   ...baseOrder,
   deliveryTxHash:'../../evil',
   refundAddress:'not-a-btc-address',
   rawStatus:'x'.repeat(100),
   notifiedStatus:'bogus',
   depositFailReason:'evil',
   importedRecoveryOnly:'yes',
  });
  expect(cleaned).not.toBeNull();
  expect(cleaned!.deliveryTxHash).toBeUndefined();
  expect(cleaned!.refundAddress).toBeUndefined();
  expect(cleaned!.rawStatus).toBeUndefined();
  expect(cleaned!.notifiedStatus).toBeUndefined();
  expect(cleaned!.depositFailReason).toBeUndefined();
  expect(cleaned!.importedRecoveryOnly).toBeUndefined();
 });

 it('B-H3: pins reviewed xiAERO deployment and compiled-in base.registry.json addresses',async()=>{
  expect(parseReviewedXiDeployment(xiConfig)?.core.toLowerCase()).toBe(xiConfig.core.toLowerCase());
  expect(()=>parseReviewedXiDeployment({...xiConfig,core:user})).toThrow(/unreviewed/i);
  expect(()=>parseReviewedXiDeployment({...xiConfig,codeHashes:{...xiConfig.codeHashes,core:HASH}})).toThrow(/proof/i);

  const tamperedBoot={registry:{...registry,sweep:{...registry.sweep,swapper:user}},snapshot:{independentProviders:2},metrics:{}};
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json(tamperedBoot)));
  await expect(fetchBootstrap()).rejects.toThrow(/Invalid Base contract registry/);
 });

 it('B-M1: transferDeliversInFull accepts USDT empty 0x return data and rejects ABI false return data',async()=>{
  const usdtClient={simulateCalls:async()=>({results:[{status:'success',result:0n},{status:'success',data:'0x'},{status:'success',result:100n}]})} as any;
  expect(await transferDeliversInFull(usdtClient,token,user,100n)).toBe(true);
  const falseClient={simulateCalls:async()=>({results:[{status:'success',result:0n},{status:'success',data:'0x'+'00'.repeat(32)},{status:'success',result:100n}]})} as any;
  expect(await transferDeliversInFull(falseClient,token,user,100n)).toBe('reverts');
 });

 it('C-H2: preserves earnedIncomeUsdcWad when backingAero changes while keeping APYs null',()=>{
  const now=1793100000,E=10n**18n;
  const s=blankLedger('test');
  s.cursors[8453]={block:'1',hash:HASH,timestamp:now,fromBlock:'0',providers:2,complete:true,gauges:[]};
  const baseSnap=(id:string,ts:number,backingAero:string,usdcAmt:string):YieldSnapshot=>({
   id,timestamp:ts,recordedAt:now*1000,backingAero,tvlUsdcWad:(1000n*E).toString(),
   assets:[{chainId:8453,token:registry.legacy.USDC,amount:usdcAmt,decimals:6,symbol:'USDC',valueUsdcWad:(BigInt(usdcAmt)*10n**12n).toString()}],
   pendingComplete:true,observedComplete:true,observationProviders:{8453:2},chains:[8453],errors:[],iaeroMarket:marketWorth(1000n*E,ts),
  });
  addSnapshot(s,baseSnap('start',now-WEEK,'1000','0'));
  addSnapshot(s,baseSnap('end',now,'1500','5000000'));
  const summary=summariseYield(s,now,[8453],{},{startedAt:now-WEEK});
  expect(summary.annualised.earnedApy).toBeNull();
  expect(summary.annualised.stakersNetApy).toBeNull();
  expect(summary.annualised.earnedIncomeUsdcWad).toBe((5n*E).toString());
 });

 it('C-H3: resolves direct path URLs when hash is empty',()=>{
  vi.stubGlobal('window',{location:{hash:'',pathname:'/overview'}});
  expect(pageFromHash()).toBe('overview');
  vi.stubGlobal('window',{location:{hash:'',pathname:'/liq/'}});
  expect(pageFromHash()).toBe('liq');
  vi.stubGlobal('window',{location:{hash:'#get',pathname:'/portfolio'}});
  expect(pageFromHash()).toBe('get');
  vi.stubGlobal('window',{location:{hash:'',pathname:'/unknown-path'}});
  expect(pageFromHash()).toBe('earn');
 });

 it('C-H4: historicalYieldView and historyDateCoverage work for pre-Elysium dates even when chainIds includes 99901',()=>{
  const now=1793100000,E=10n**18n,day=new Date(now*1000).toISOString().slice(0,10);
  const s=blankLedger('test');
  s.cursors[8453]={block:'1',hash:HASH,timestamp:now,fromBlock:'0',providers:2,complete:true,gauges:[]};
  const snap=(id:string,ts:number,amt:string):YieldSnapshot=>({
   id,timestamp:ts,recordedAt:now*1000,backingAero:'1000',tvlUsdcWad:(1000n*E).toString(),
   assets:[{chainId:8453,token:registry.legacy.USDC,amount:amt,decimals:6,symbol:'USDC',valueUsdcWad:(BigInt(amt)*10n**12n).toString()}],
   pendingComplete:true,observedComplete:true,observationProviders:{8453:2},chains:[8453],errors:[],iaeroMarket:marketWorth(1000n*E,ts),
  });
  addSnapshot(s,snap('observed-boundary:'+(now-WEEK),now-WEEK,'0'));
  addSnapshot(s,snap('observed-aligned:'+now,now,'10000000'));
  const w:SharedHistoryWindow={ledger:s,coveredAfter:now-WEEK-100,complete:false,pages:1,requests:1};
  const cov=historyDateCoverage(w,day,[8453,99901]);
  expect(cov.rates).toBe(true);
  const view=historicalYieldView(s,day,new Date((now-WEEK)*1000).toISOString(),[8453,99901],true,7);
  expect(view.rate?.earned).toBeGreaterThan(0);
 });

 it('C-L3 & C-L4: deduplicates concurrent fetchPublicAxiaero calls and normalizes -0.00%',async()=>{
  expect(formatYieldPercent(-0)).toBe('0.00%');
  expect(formatYieldPercent(-0.001)).toBe('0.00%');
  const now=Date.now(),ts=Math.floor(now/1000);
  const payload={version:1,chainId:8453,core:xiConfig.core,vault:xiConfig.vault,snapshot:{block:'54000000',blockHash:HASH,timestamp:ts,at:now,perShare:{receipts:'1050000000000000000',usdc:'0'}},yields:{}};
  let release!:(r:Response)=>void;
  const fetcher=vi.fn(()=>new Promise<Response>(r=>{release=r;}));
  vi.stubGlobal('fetch',fetcher);
  const a=fetchPublicAxiaero(xiConfig as any),b=fetchPublicAxiaero(xiConfig as any);
  expect(fetcher).toHaveBeenCalledTimes(1);
  release(Response.json(payload));
  const [ra,rb]=await Promise.all([a,b]);
  expect(ra.snapshot.block).toBe(54000000n);
  expect(rb.snapshot.block).toBe(54000000n);
 });
});

describe('Website Audit 2026-12-17 Round 2 Regressions',()=>{
 it('R2-E1/Y1: clamps LIQ yield sourceExpiresAtMs to readAtMs + 900000 when collector report is newer than bootstrap marketReadAt',async()=>{
  const now=1793100000000,E=10n**18n;
  const boot={
   registry,liqStakingReady:true,liqYieldVersion:'v3-usdc',
   snapshot:{block:'123',hash:HASH,timestamp:Math.floor(now/1000),independentProviders:2},
   metrics:{liqStaking:{totalStaked:(1000000n*E).toString(),paused:false},market:{liqPriceUsdcWad:(E/10n).toString(),liqDecimals:18,readAtMs:now-40000,readProviders:2}},
  } as any;
  const s=blankLedger('test');
  const endTs=Math.floor(now/1000);
  s.cursors[8453]={block:'123',hash:HASH,timestamp:endTs,fromBlock:'0',providers:2,complete:true,gauges:[]};
  const snap=(id:string,ts:number,amt:string):YieldSnapshot=>({
   id,timestamp:ts,recordedAt:now,backingAero:'1000',tvlUsdcWad:(1000n*E).toString(),
   assets:[{chainId:8453,token:registry.legacy.USDC,amount:amt,decimals:6,symbol:'USDC',valueUsdcWad:(BigInt(amt)*10n**12n).toString()}],
   pendingComplete:true,observedComplete:true,observationProviders:{8453:2},chains:[8453],errors:[],iaeroMarket:marketWorth(1000n*E,ts),
  });
  addSnapshot(s,snap('start',endTs-WEEK,'0'));
  addSnapshot(s,snap('end',endTs,'5000000'));
  const report={
   status:'OBSERVED',positionId:'1584',createdAt:new Date((endTs-WEEK)*1000).toISOString(),asOfTimestamp:endTs,
   readAtMs:now-2000,summary:summariseYield(s,endTs,[8453],{},{startedAt:endTs-WEEK}),
   chains:[{chainId:8453,name:'Base',providers:2,status:'verified'}],assets:s.snapshots[1].assets,claims:[],errors:[],storedClaims:0,storedObservations:2,
  };
  const out=await loadLiqYield(boot,{now,protocolReport:async()=>report});
  expect(out.status).toBe('estimated');
  expect(out.readAtMs).toBe(now-40000);
  expect(out.sourceExpiresAtMs!).toBeLessThanOrEqual(out.readAtMs+900000);
  expect(out.sourceExpiresAtMs!).toBeGreaterThan(now);
 });

 it('R2-Y2: 1-wei and 10-wei dust pending assets cannot zero out or truncate earned income when snapshot.prices has unit ratio',()=>{
  const now=1793100000,E=10n**18n;
  const s=blankLedger('test');
  s.cursors[8453]={block:'1',hash:HASH,timestamp:now,fromBlock:'0',providers:2,complete:true,gauges:[]};
  const base:YieldSnapshot={
   id:'start',timestamp:now-WEEK,recordedAt:now*1000,backingAero:'1000',tvlUsdcWad:(1000n*E).toString(),
   assets:[],pendingComplete:true,observedComplete:true,observationProviders:{8453:2},chains:[8453],errors:[],iaeroMarket:marketWorth(1000n*E,now-WEEK),
  };
  addClaim(s,{
   id:'8453:0x1:0',chainId:8453,block:'1',blockHash:HASH,timestamp:now-100,transactionHash:HASH,logIndex:0,
   manager:user,recipient:user,token,amount:(200000n*E).toString(),decimals:18,symbol:'AERO',kind:'fees',
   programId:null,recipientRecognised:true,valueUsdcWad:(100000n*E).toString(),valuation:'unpriced',providers:2,
  });
  const endZeroDust:YieldSnapshot={
   id:'end',timestamp:now,recordedAt:now*1000,backingAero:'1000',tvlUsdcWad:(1000n*E).toString(),
   assets:[{chainId:8453,token,amount:'1',decimals:18,symbol:'AERO',valueUsdcWad:'0',price:{source:'price-feed',observedAt:now,reference:'feed',carriedForward:false}}],
   prices:[{chainId:8453,token,amount:E.toString(),decimals:18,symbol:'AERO',valueUsdcWad:(E/2n).toString(),price:{source:'price-feed',observedAt:now,reference:'feed',carriedForward:false}}],
   pendingComplete:true,observedComplete:true,observationProviders:{8453:2},chains:[8453],errors:[],iaeroMarket:marketWorth(1000n*E,now),
  };
  addSnapshot(s,base);addSnapshot(s,endZeroDust);
  const summary1=summariseYield(s,now,[8453],{},{startedAt:now-WEEK});
  expect(BigInt(summary1.annualised.earnedIncomeUsdcWad!)).toBeGreaterThanOrEqual(100000n*E);

  // Also check 10-wei truncated dust ("1" instead of 1.5 -> -33% truncation if used)
  const s2=structuredClone(s);
  s2.snapshots[1].assets[0]={chainId:8453,token,amount:'10',decimals:18,symbol:'AERO',valueUsdcWad:'1',price:{source:'price-feed',observedAt:now,reference:'feed',carriedForward:false}};
  const summary2=summariseYield(s2,now,[8453],{},{startedAt:now-WEEK});
  expect(BigInt(summary2.annualised.earnedIncomeUsdcWad!)).toBeGreaterThanOrEqual(100000n*E);
 });

 it('R2-Y3: refuses outage snapshots and excluded-chain claims from silently passing historicalYieldView',()=>{
  const now=1793100000,E=10n**18n;
  const outageSnap:YieldSnapshot={
   id:'observation:'+now,timestamp:now,recordedAt:now*1000,backingAero:'1000',tvlUsdcWad:(1000n*E).toString(),
   assets:[],pendingComplete:false,observedComplete:false,chains:[8453],errors:['OP down'],
  };
  expect(effectiveHistoryChains(outageSnap,[8453,10])).toEqual([8453,10]);

  const s=blankLedger('test');
  s.cursors[8453]={block:'1',hash:HASH,timestamp:now,fromBlock:'0',providers:2,complete:true,gauges:[]};
  const snap=(id:string,ts:number):YieldSnapshot=>({
   id,timestamp:ts,recordedAt:now*1000,backingAero:'1000',tvlUsdcWad:(1000n*E).toString(),
   assets:[{chainId:8453,token:registry.legacy.USDC,amount:'1000000',decimals:6,symbol:'USDC',valueUsdcWad:E.toString()}],
   pendingComplete:true,observedComplete:true,observationProviders:{8453:2},chains:[8453],errors:[],iaeroMarket:marketWorth(1000n*E,ts),
  });
  addSnapshot(s,snap('observed-boundary:'+(now-WEEK),now-WEEK));
  addSnapshot(s,snap('observed-aligned:'+now,now));
  addClaim(s,{
   id:'10:0x1:0',chainId:10,block:'1',blockHash:HASH,timestamp:now-100,transactionHash:HASH,logIndex:0,
   manager:user,recipient:user,token:registry.legacy.USDC,amount:'5000000',decimals:6,symbol:'USDC',kind:'fees',
   programId:null,recipientRecognised:true,valueUsdcWad:(5n*E).toString(),valuation:'exact-usdc',providers:2,
  });
  const summary=summariseYield(s,now,[8453],{},{startedAt:now-WEEK});
  expect(summary.annualised.earnedApy).toBeNull();
  expect(summary.annualised.earnedUnavailableReason).toContain('missing from this observation window');
 });

 it('R2-E5/E6: strips ACAO and adds security headers on hashedAsset and blocks HEAD on quote/value/history endpoints',async()=>{
  const raw=new Response('console.log(1)',{status:200,headers:{'content-type':'text/javascript','access-control-allow-origin':'*'}});
  const secured=hashedAsset(raw,true);
  expect(secured.headers.get('access-control-allow-origin')).toBeNull();
  expect(secured.headers.get('x-frame-options')).toBe('DENY');
  expect(secured.headers.get('strict-transport-security')).toContain('max-age=');

  const api=createAppReadApi({BASE_READ_RPC_URLS:'["https://rpc1.example/base","https://rpc2.example/base"]'},{inspect:async()=>({registry:{...registry,chainId:8453},snapshot:{block:'1',hash:HASH,timestamp:1,independentProviders:2},verifiedAt:new Date().toISOString(),metrics:{}})});
  for(const path of ['/api/sweep/quote','/api/rewards/value','/api/axiaero/history']){
   const res=await api(new Request('https://app.example'+path,{method:'HEAD'}));
   expect(res.status).toBe(405);
   expect(res.headers.get('allow')).toBe('GET');
  }
 });

 it('R2-W3/W4/WM4: btcStillPayable ignores imported EVM orders and workflow counters separate Base vs Rift',()=>{
  const now=Date.now();
  const importedEvm={id:'evm-1',createdAt:now-1000,status:'awaiting_deposit',sourceChain:'ethereum',depositDeadline:new Date(now+3600000).toISOString(),importedRecoveryOnly:true} as any;
  expect(btcStillPayable(importedEvm,now)).toBeNull();
  const importedBtcUnchecked={id:'btc-1',createdAt:now-1000,status:'awaiting_deposit',sourceChain:'bitcoin',depositDeadline:new Date(now+3600000).toISOString(),importedRecoveryOnly:true} as any;
  expect(btcStillPayable(importedBtcUnchecked,now)).toBe('closed');

  const release=acquireRiftWorkflow();
  expect(riftWorkflowActive()).toBe(true);
  expect(walletWorkflowActive()).toBe(true);
  expect(baseWorkflowActive()).toBe(false);
  release();
  expect(riftWorkflowActive()).toBe(false);
  expect(walletWorkflowActive()).toBe(false);
 });

 it('R2-WM2/YM3: rejects unreviewed newStackReady from /api/contracts and expires stale market readAtMs in fundedXiYield',async()=>{
  const tampered={registry:{...registry,chainId:8453},newStackReady:true,newStack:{ready:true,addresses:{vault:user}},snapshot:{independentProviders:2},metrics:{}};
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json(tampered)));
  await expect(fetchBootstrap()).rejects.toThrow(/Unreviewed new-stack/);

  const ts=1794900109,E=10n**18n;
  const staleLive={...initialLiveState(),boot:{
   snapshot:{block:'10',hash:HASH,timestamp:ts,independentProviders:2},
   metrics:{market:{aeroPriceUsdcWad:E.toString(),iaeroPegWad:E.toString(),blockTimestamp:ts,readAtMs:(ts+10)*1000,readProviders:2}},
  } as any};
  const snap={timestamp:ts+20,totalStaked:100n*E,periodFinish:BigInt(ts+86400),rewardRate:10n**30n,precision:10n**30n,block:11n,at:0} as any;
  expect(fundedXiYield(staleLive,snap,undefined,(ts+10)*1000+FUNDED_MARKET_READ_MAX_AGE_MS+1).apr).toBeNull();
 });
});

describe('Website Audit 2026-12-17 Round 3 Regressions',()=>{
 it('R3-E1: blocks newer (T0+1) 1-wei dust from corrupting reconcileAlignedPrices or currentRatios',()=>{
  const now=1793100000,E=10n**18n;
  const assets:any[]=[{chainId:8453,token,amount:'1',decimals:18,symbol:'AERO',valueUsdcWad:'1',price:{source:'price-feed',observedAt:now+1,reference:'feed',carriedForward:false}}];
  const prices:any[]=[{chainId:8453,token,amount:E.toString(),decimals:18,symbol:'AERO',valueUsdcWad:(199n*E/100n).toString(),price:{source:'price-feed',observedAt:now,reference:'feed',carriedForward:false}}];
  reconcileAlignedPrices(assets,prices,1800,now+2);
  expect(prices[0].valueUsdcWad).toBe((199n*E/100n).toString());

  const s=blankLedger('test');
  s.cursors[8453]={block:'1',hash:HASH,timestamp:now,fromBlock:'0',providers:2,complete:true,gauges:[]};
  addClaim(s,{
   id:'8453:0x2:0',chainId:8453,block:'1',blockHash:HASH,timestamp:now-100,transactionHash:HASH,logIndex:0,
   manager:user,recipient:user,token,amount:(1000n*E).toString(),decimals:18,symbol:'AERO',kind:'fees',
   programId:null,recipientRecognised:true,valueUsdcWad:(1990n*E).toString(),valuation:'unpriced',providers:2,
  });
  addSnapshot(s,{id:'start',timestamp:now-WEEK,recordedAt:now*1000,backingAero:'1000',tvlUsdcWad:(1000n*E).toString(),assets:[],pendingComplete:true,observedComplete:true,observationProviders:{8453:2},chains:[8453],errors:[],iaeroMarket:marketWorth(1000n*E,now-WEEK)});
  addSnapshot(s,{id:'end',timestamp:now,recordedAt:now*1000,backingAero:'1000',tvlUsdcWad:(1000n*E).toString(),assets:[{chainId:8453,token,amount:'1',decimals:18,symbol:'AERO',valueUsdcWad:'1',price:{source:'price-feed',observedAt:now+1,reference:'feed',carriedForward:false}}],prices:[{chainId:8453,token,amount:E.toString(),decimals:18,symbol:'AERO',valueUsdcWad:(199n*E/100n).toString(),price:{source:'price-feed',observedAt:now,reference:'feed',carriedForward:false}}],pendingComplete:true,observedComplete:true,observationProviders:{8453:2},chains:[8453],errors:[],iaeroMarket:marketWorth(1000n*E,now)});
  const summary=summariseYield(s,now,[8453],{},{startedAt:now-WEEK});
  expect(BigInt(summary.annualised.earnedIncomeUsdcWad!)).toBeGreaterThanOrEqual(1990n*E);
 });

 it('R3-E3/E4: rejects NaN market readAtMs in loadLiqYield and hardens 206/304 responses in hashedAsset/staticFile',async()=>{
  const now=1793100000000,E=10n**18n;
  const badBoot={registry,liqStakingReady:true,snapshot:{block:'1',hash:HASH,timestamp:Math.floor(now/1000),independentProviders:2},metrics:{liqStaking:{totalStaked:(1000n*E).toString(),paused:false},market:{liqPriceUsdcWad:E.toString(),liqDecimals:18,readAtMs:NaN,readProviders:2}}} as any;
  const res=await loadLiqYield(badBoot,{now});
  expect(res.status).toBe('unavailable');

  const partialAsset=hashedAsset(new Response('chunk',{status:206,headers:{'content-type':'text/javascript','access-control-allow-origin':'*'}}),true);
  expect(partialAsset.status).toBe(206);
  expect(partialAsset.headers.get('access-control-allow-origin')).toBeNull();
  expect(partialAsset.headers.get('strict-transport-security')).toContain('max-age=');

  const partialHtmlFallback=staticFile('/favicon.ico',new Response('<html>',{status:206,headers:{'content-type':'text/html'}}),true);
  expect(partialHtmlFallback.status).toBe(404);
 });

 it('R3-W5/W7: rejects truthy non-boolean newStackReady: 1 and enforces Base/Rift mutual exclusion',async()=>{
  const tampered={registry:{...registry,chainId:8453},newStackReady:1,newStack:{ready:1,addresses:{vault:user}},snapshot:{independentProviders:2},metrics:{}};
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json(tampered)));
  await expect(fetchBootstrap()).rejects.toThrow(/Unreviewed new-stack/);

  const release=acquireRiftWorkflow();
  try{
   await expect(walletWorkflow(user,async()=>'ok')).rejects.toThrow(/active Rift purchase/);
  }finally{release();}
 });
});
