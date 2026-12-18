// End-to-end Miniflare D1 & fail-closed tests for deferring a pre-onboarded,
// on-chain-proven never-allocated leaf chain (e.g. Elysium 99901) whose
// `finalized` head is stale while `latest` is live and active chains are healthy.
import {afterAll,afterEach,beforeAll,describe,expect,it,vi} from 'vitest';
import {Miniflare} from 'miniflare';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {decodeFunctionData,encodeAbiParameters,encodeFunctionResult,parseAbi,toHex} from 'viem';

const rpc=vi.hoisted(()=>({handler:undefined as undefined|((url:string,body:any)=>unknown)}));
vi.mock('../server/read-rpc-fetch',async importOriginal=>({...await importOriginal<typeof import('../server/read-rpc-fetch')>(),readRpcFetch:async(input:any,init?:any)=>{
 const url=String(input),body=JSON.parse(String(init?.body)),calls=Array.isArray(body)?body:[body];
 const answer=(c:any)=>{try{return {jsonrpc:'2.0',id:c.id,result:rpc.handler!(url,c)};}catch(error){return {jsonrpc:'2.0',id:c.id,error:{code:-32000,message:String((error as Error).message)}};}};
 return Response.json(Array.isArray(body)?calls.map(answer):answer(body));
}}));
vi.mock('../server/yield-prices',async importOriginal=>({...await importOriginal<typeof import('../server/yield-prices')>(),historicalClaimPrice:async()=>null}));
vi.mock('../server/yield-current-prices',async importOriginal=>({...await importOriginal<typeof import('../server/yield-current-prices')>(),createCurrentYieldPricer:()=>async()=>new Map()}));
vi.mock('../server/yield-realised',()=>({collectRealisedYield:async()=>undefined}));
vi.mock('../server/xiaero-yield',()=>({readXiYieldMetrics:async(_read:any,_code:unknown,config:any,_registry:unknown,snapshot:any)=>({
 pool:'xiAERO',configured:true,verified:true,address:config.core,codeHash:'0x'+'11'.repeat(32),
 totalStaked:(5_000_000n*10n**18n).toString(),stakersBps:8000,rewardRate:'0',periodFinish:0,
 asOfBlock:snapshot.block,blockTimestamp:snapshot.timestamp,readProviders:snapshot.independentProviders,
})}));

import audit from './fixtures/apy-audit-2026-11-16.json';
import policy from '../config/protocol-yield.json';
import registry from '../config/base.registry.json';
import xi from '../public/xiaero-config.json';
import {createYieldService,IDLE_LEAF_LATEST_MAX_AGE_SECONDS,yieldPosition} from '../server/yield-engine';
import {readProtocolIncome} from '../server/liq-yield';
import {historyHealth} from '../worker/health';
import {D1YieldStore,type YieldDB} from '../worker/d1-store';
import {addClaim,addSnapshot,blankLedger,WEEK,type YieldLedger} from '../src/protocol-data/yield-model';
import {validateYieldReport} from '../src/protocol-data/validate-report';
import {historicalYieldView} from '../src/live/yield-history-explorer';

const E18=10n**18n,ZERO='0x0000000000000000000000000000000000000000';
const FACTORY='0x'+'c9'.repeat(20),BASE_GAUGE='0x'+'a1'.repeat(20),BASE_VRM='0x'+'b1'.repeat(20);
const VAULT='0xC6bcDf0d212341B4d6fA6Dd94cEed6431E08985B';
const r=audit.endBlockReads;
const same=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase();
const blockHash=(chainId:number,n:bigint)=>('0x'+chainId.toString(16).padStart(8,'0')+n.toString(16).padStart(56,'0')) as `0x${string}`;

const ABI=parseAbi([
 'function FACTORY_REGISTRY() view returns(address)',
 'function allocationChainIds(uint256) view returns(uint256[])',
 'function allocatedGauges(uint256) view returns(address[])',
 'function tokenStates(uint256) view returns(address operator,uint48 lastAllocated,bool canVoteForZeroCapGauges,uint128 chainAllocation)',
 'function gaugeToRewards(address) view returns(address)',
 'function rewardsToGauge(address) view returns(address)',
 'function token0() view returns(address)',
 'function token1() view returns(address)',
 'function earnedFees(uint256,uint256) view returns(uint256,uint256)',
 'function incentiveCount() view returns(uint256)',
 'function userRewardCheckpointIndex(uint256) view returns(uint256)',
 'function decimals() view returns(uint8)',
 'function symbol() view returns(string)',
 'function staked(uint256) view returns((uint128 amount,uint48 end,bool isPermanent))',
 'function getReserves() view returns(uint256,uint256,uint256)',
 'function POOL_TYPE() view returns(bytes32)',
 'function slot0() view returns(uint160,int24,uint16,uint16,uint16,bool)',
 'function liquidity() view returns(uint128)',
 'function totalSupply() view returns(uint256)',
]);

type SimOpts={
 nowSec:number;
 allocatedChainIds?:number[];
 elysiumFinalizedLagSec?:number;
 elysiumLatestLagSec?:number;
 elysiumLastAllocated?:number;
 elysiumChainAllocation?:bigint;
 elysiumAllocatedGauges?:string[];
 elysiumFactory?:string;
 elysiumRpcDown?:boolean;
 staleChainKey?:string;
 failAllocationIds?:boolean;
 basePendingEndUsdc?:bigint;
};

function installMockNetwork(opts:SimOpts){
 const now=opts.nowSec;
 const originTs=Date.parse(policy.positionCreatedAt)/1000;
 const hostChain=new Map(policy.chains.map(c=>[c.key+'.rpc.test',c]));
 const baseUsdc=policy.chains.find(c=>c.key==='base')!.usdc!;
 const allocIds=opts.allocatedChainIds??[8453,4663,1,57073];
 const elFinLag=opts.elysiumFinalizedLagSec??5100; // 85m stale by default
 const elLatLag=opts.elysiumLatestLagSec??2;

 // Monotonic block -> timestamp mapping per chain:
 // historyFromBlock -> originTs; every block = +1 second!
 // So blockAt(ts) = historyFromBlock + BigInt(ts - originTs).
 const tsOf=(from:bigint,b:bigint)=>originTs+Number(b-from);
 const blockAt=(from:bigint,ts:number)=>from+BigInt(Math.max(0,ts-originTs));

 rpc.handler=(url,{method,params})=>{
  const chain=hostChain.get(new URL(url).hostname)!;
  const from=BigInt(chain.historyFromBlock);
  const isEl=chain.chainId===99901;
  const isStaleOther=opts.staleChainKey===chain.key;
  if(isEl&&opts.elysiumRpcDown)throw Error('upstream rpc 503');

  const finTs=isEl?now-elFinLag:isStaleOther?now-5100:now-600;
  const latTs=isEl?now-elLatLag:now-2;
  const finBlock=blockAt(from,finTs);
  const latBlock=blockAt(from,Math.max(originTs,latTs));
  const mkBlock=(n:bigint,tsOverride?:number)=>({
   number:toHex(n),
   hash:blockHash(chain.chainId,n),
   parentHash:blockHash(chain.chainId,n>0n?n-1n:0n),
   timestamp:toHex(BigInt(tsOverride??tsOf(from,n))),
   transactions:[],
  });

  if(method==='eth_chainId')return toHex(chain.chainId);
  if(method==='eth_getCode')return '0x1234';
  if(method==='eth_getBlockByNumber'){
   if(params[0]==='finalized')return mkBlock(finBlock,finTs);
   if(params[0]==='latest')return mkBlock(latBlock,latTs);
   const n=BigInt(params[0]);
   return mkBlock(n);
  }
  if(method==='eth_getLogs')return [];
  if(method!=='eth_call')throw Error('unsupported '+method);

  const {functionName,args}=decodeFunctionData({abi:ABI,data:params[0].data});
  const to=String(params[0].to).toLowerCase();
  const atBlock=typeof params[1]==='string'&&params[1].startsWith('0x')?BigInt(params[1]):finBlock;
  const atTs=tsOf(from,atBlock);
  const out=(v:unknown)=>encodeFunctionResult({abi:ABI,functionName,result:v} as any);

  if(functionName==='FACTORY_REGISTRY')return out(isEl?(opts.elysiumFactory??FACTORY):FACTORY);
  if(functionName==='allocationChainIds'&&chain.key==='base'&&same(to,registry.aero.voter)){
   if(opts.failAllocationIds)throw Error('voter unavailable');
   return out(allocIds.map(BigInt));
  }
  if(functionName==='allocatedGauges'){
   if(isEl)return out((opts.elysiumAllocatedGauges??[]) as `0x${string}`[]);
   return out(chain.key==='base'?[BASE_GAUGE]:[]);
  }
  if(functionName==='tokenStates'&&isEl){
   return out([VAULT as `0x${string}`,opts.elysiumLastAllocated??0,false,opts.elysiumChainAllocation??0n]);
  }
  if(functionName==='gaugeToRewards'){
   return out(chain.key==='base'&&same(String(args![0]),BASE_GAUGE)?BASE_VRM:ZERO);
  }
  if(functionName==='rewardsToGauge'){
   return out(chain.key==='base'&&same(String(args![0]),BASE_VRM)?BASE_GAUGE:ZERO);
  }
  if(chain.key==='base'&&same(to,BASE_VRM)){
   if(functionName==='token0')return out(baseUsdc);
   if(functionName==='token1')return out(ZERO);
   // 100 USDC at windowStart (<= now - WEEK + 1800), 10,100 USDC near windowEnd -> +10,000 USDC earned over 7d
   if(functionName==='earnedFees'){
    const startCutoff=now-WEEK+3600;
    const endAmt=opts.basePendingEndUsdc??10_100_000_000n;
    return out([atTs<=startCutoff?100_000_000n:endAmt,0n]);
   }
   if(functionName==='incentiveCount')return out(0n);
   if(functionName==='userRewardCheckpointIndex')return out(0n);
  }
  if(chain.key==='base'){
   if(functionName==='staked')return out({amount:BigInt(r.stakedAero1584),end:0,isPermanent:true});
   if(functionName==='decimals')return out(same(to,registry.legacy.USDC)?6:18);
   if(functionName==='symbol')return out(same(to,registry.legacy.USDC)?'USDC':'TOK');
   if(same(to,registry.sweep.aeroUsdcPool)){
    if(functionName==='token0')return out(r.aeroUsdcPool.token0);
    if(functionName==='token1')return out(r.aeroUsdcPool.token1);
    if(functionName==='getReserves')return out(r.aeroUsdcPool.reserves.map(BigInt));
    if(functionName==='POOL_TYPE')return out(('0x'+Buffer.from('V2_VOLATILE').toString('hex').padEnd(64,'0')) as `0x${string}`);
   }
   if(same(to,registry.sweep.aeroIaeroClPool)){
    if(functionName==='token0')return out(r.aeroIaeroClPool.token0);
    if(functionName==='token1')return out(r.aeroIaeroClPool.token1);
    if(functionName==='slot0')return out([BigInt(r.aeroIaeroClPool.sqrtPriceX96),r.aeroIaeroClPool.tick,34,900,900,true]);
    if(functionName==='liquidity')return out(10n**24n);
   }
   if(functionName==='totalSupply'&&same(to,registry.legacy.iAERO))return out(BigInt(r.iaeroTotalSupply));
   if(functionName==='totalSupply'&&same(to,xi.core))return out(5_000_000n*E18);
  }
  throw Error(`unexpected ${functionName} on ${chain.key} (${to})`);
 };
 return {originTs,blockAt};
}

function memStore(initial?:YieldLedger){
 let saved=initial?structuredClone(initial):blankLedger(yieldPosition);
 return {
  get state(){return saved;},
  load:async()=>structuredClone(saved),
  update:async<T>(change:(s:YieldLedger)=>Promise<T>)=>{const draft=structuredClone(saved),res=await change(draft);saved=draft;return res;},
 };
}

async function runCollect(store:any,nowSec:number){
 const service=createYieldService(store,{
  automaticCatchup:false,
  sources:()=>policy.chains.map(source=>({source:{...source,logChunkBlocks:100_000_000},urls:['https://'+source.key+'.rpc.test/']})),
 });
 return service.syncProtocolYield([],async()=>({
  snapshot:{timestamp:nowSec-600},
  metrics:{backingAero:r.stakedAero1584,market:{tvlUsdcWad:(2_000_000n*E18).toString()}},
 }));
}

afterEach(()=>{rpc.handler=undefined;});

describe('stale finalized head deferral for proven never-allocated idle leaf chains',()=>{
 let mf:Miniflare,db:YieldDB,folder:string;
 beforeAll(async()=>{
  folder=await mkdtemp(join(tmpdir(),'iaero-idle-leaf-d1-'));
  mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',compatibilityDate:'2026-07-30',d1Databases:{YIELD_DB:'idle-leaf'},d1Persist:folder});
  db=await mf.getD1Database('YIELD_DB') as unknown as YieldDB;
  const sql=(await Promise.all(['0001_yield.sql','0002_claim_assessments.sql'].map(f=>readFile('worker/migrations/'+f,'utf8')))).join('\n');
  for(const s of sql.split(/;\s*\n/).filter(x=>x.trim()))await db.exec(s+';');
 },30000);
 afterAll(async()=>{await mf?.dispose();if(folder)await rm(folder,{recursive:true,force:true});});

 it('keeps APY, LIQ income, health, and YieldHistoryExplorer live during an Elysium finality stall, then seamlessly recovers to 7 chains on the exact same 15-min slot in real Miniflare D1',async()=>{
  const nowSec=Math.floor(Date.now()/1000);
  const pos='idle-leaf-d1-recovery';
  const el=policy.chains.find(c=>c.chainId===99901)!;
  const elFrom=BigInt(el.historyFromBlock);
  const {blockAt}=installMockNetwork({nowSec,elysiumFinalizedLagSec:5100,elysiumLatestLagSec:2});
  const elStalledBlock=blockAt(elFrom,nowSec-5100);
  const elStalledHash=blockHash(99901,elStalledBlock);

  // Seed D1 with prior Elysium finalized cursor (exact production state: indexed through 06:11 UTC, gauges=[], complete=false)
  const seed=new D1YieldStore(db,pos,'seed',()=>nowSec*1000);
  await seed.acquire();
  await seed.update(async s=>{
   s.cursors['99901']={block:elStalledBlock.toString(),hash:elStalledHash,timestamp:nowSec-5100,fromBlock:el.historyFromBlock,providers:1,complete:false,gauges:[]};
  });
  await seed.release();

  // Tick 1: Elysium finalized is 85m stale, latest is live with lastAllocated=0, chainAllocation=0, allocatedGauges=[]
  const store1=new D1YieldStore(db,pos,'tick1',()=>nowSec*1000);
  await store1.acquire();
  const report1=await runCollect(store1,nowSec);
  await store1.release();

  expect(report1.errors).toEqual([]);
  expect(report1.chains.map((c:any)=>c.chainId)).not.toContain(99901);
  expect(report1.chains).toHaveLength(6);
  expect(report1.chains.every((c:any)=>c.historyComplete)).toBe(true);
  expect(report1.summary.historyComplete).toBe(true);
  expect(report1.summary.pendingPartial).toBe(false);
  expect(report1.summary.annualised.windowSeconds).toBe(WEEK);
  expect(report1.summary.annualised.earnedIncomeUsdcWad).toBe((10_000n*E18).toString());
  expect(report1.summary.annualised.earnedApy).toBeGreaterThan(0);
  expect(report1.summary.annualised.stakersNetApy).toBeGreaterThan(0);

  // Live deployed frontend validators & consumers all pass cleanly!
  expect(()=>validateYieldReport(structuredClone(report1))).not.toThrow();
  const health1=historyHealth(report1,{complete:true,readAtMs:Date.now()},true,Date.now());
  expect(health1).toMatchObject({healthy:true,status:'limited',claimHistoryComplete:true,pricedPendingComplete:true});
  const liqIncome1=readProtocolIncome(report1,Date.now());
  expect(liqIncome1.weeklyUsdc).toBe(10_000n*E18);

  // YieldHistoryExplorer recomputes the exact same APY from the persisted D1 ledger!
  const loaded1=await store1.load();
  expect(loaded1.cursors['99901']).toMatchObject({block:elStalledBlock.toString(),hash:elStalledHash,complete:false,gauges:[]});
  const todayUtc=new Date(report1.asOfTimestamp*1000).toISOString().slice(0,10);
  const hist1=historicalYieldView(loaded1,todayUtc,policy.positionCreatedAt,report1.chains.map((c:any)=>c.chainId),true);
  expect(hist1.summary?.annualised.earnedIncomeUsdcWad).toBe((10_000n*E18).toString());
  expect(hist1.summary?.annualised.stakersNetApy).toBeCloseTo(report1.summary.annualised.stakersNetApy,9);

  // Tick 2: Elysium finalized catches back up on the EXACT SAME 15-min windowEnd grid slot!
  installMockNetwork({nowSec,elysiumFinalizedLagSec:600,elysiumLatestLagSec:2});
  const store2=new D1YieldStore(db,pos,'tick2',()=>nowSec*1000);
  await store2.acquire();
  const report2=await runCollect(store2,nowSec);
  await store2.release();

  expect(report2.errors).toEqual([]);
  expect(report2.chains).toHaveLength(7);
  expect(report2.chains.find((c:any)=>c.chainId===99901)).toMatchObject({key:'elysium',historyComplete:true,status:'single-provider'});
  expect(report2.summary.historyComplete).toBe(true);
  expect(report2.summary.annualised.earnedIncomeUsdcWad).toBe((10_000n*E18).toString());
  expect(report2.summary.annualised.stakersNetApy).toBeGreaterThan(0);
  expect(()=>validateYieldReport(structuredClone(report2))).not.toThrow();
  expect(historyHealth(report2,{complete:true,readAtMs:Date.now()},true,Date.now()).healthy).toBe(true);

  const loaded2=await store2.load();
  expect(loaded2.cursors['99901'].complete).toBe(true);
  expect(BigInt(loaded2.cursors['99901'].block)).toBeGreaterThan(elStalledBlock);
  // Original 6-chain aligned snapshot retained untouched; 7-chain :retry appended cleanly!
  expect(loaded2.snapshots.some(s=>s.timestamp===report1.asOfTimestamp&&s.chains.length===6)).toBe(true);
  expect(loaded2.snapshots.some(s=>s.timestamp===report2.asOfTimestamp&&s.chains.length===7&&s.id.includes(':retry:'))).toBe(true);
 });

 it.each([
  ['Elysium allocated on Base finalized (in-flight LZ)',(nowSec:number)=>({nowSec,allocatedChainIds:[8453,4663,1,57073,99901]})],
  ['Elysium LeafVoter lastAllocated > 0 (historical vote, later deallocated)',(nowSec:number)=>({nowSec,elysiumLastAllocated:nowSec-86400})],
  ['Elysium LeafVoter chainAllocation > 0',(nowSec:number)=>({nowSec,elysiumChainAllocation:1n})],
  ['Elysium LeafVoter allocatedGauges non-empty',(nowSec:number)=>({nowSec,elysiumAllocatedGauges:['0x'+'de'.repeat(20)]})],
  ['Elysium latest block stale (> 300s)',(nowSec:number)=>({nowSec,elysiumLatestLagSec:IDLE_LEAF_LATEST_MAX_AGE_SECONDS+30})],
  ['Elysium latest timestamp behind active windowEnd',(nowSec:number)=>({nowSec,elysiumLatestLagSec:900})],
  ['Elysium latest timestamp in future beyond maxFutureSeconds',(nowSec:number)=>({nowSec,elysiumLatestLagSec:-(policy.pricing.maxFutureSeconds+30)})],
  ['Elysium RPC unreachable (503)',(nowSec:number)=>({nowSec,elysiumRpcDown:true})],
  ['Elysium FACTORY_REGISTRY returns zero address',(nowSec:number)=>({nowSec,elysiumFactory:ZERO})],
  ['OP Mainnet (non-empty seedGauges) finalized stale',(nowSec:number)=>({nowSec,elysiumFinalizedLagSec:600,staleChainKey:'optimism'})],
  ['Base (root) finalized stale',(nowSec:number)=>({nowSec,elysiumFinalizedLagSec:600,staleChainKey:'base'})],
  ['Base allocationChainIds read fails (coverageVerified=false)',(nowSec:number)=>({nowSec,failAllocationIds:true})],
 ])('fails strictly closed when: %s',async(_label,buildOpts)=>{
  const nowSec=Math.floor(Date.now()/1000);
  installMockNetwork(buildOpts(nowSec));
  const store=memStore();
  const report=await runCollect(store,nowSec);
  expect(report.errors.length).toBeGreaterThan(0);
  expect(report.summary.annualised.earnedApy).toBeNull();
  expect(report.summary.earnedApy7d).toBeNull();
  expect(historyHealth(report,{complete:true,readAtMs:Date.now()},true,Date.now()).healthy).toBe(false);
 });

 it.each(['cursor-gauges','stored-claim','stored-snapshot-asset','checkpoint-hash-mismatch','checkpoint-rewound'] as const)(
  'fails strictly closed inside durable state verification on: %s',
  async mode=>{
   const nowSec=Math.floor(Date.now()/1000);
   const el=policy.chains.find(c=>c.chainId===99901)!;
   const elFrom=BigInt(el.historyFromBlock);
   const {blockAt}=installMockNetwork({nowSec,elysiumFinalizedLagSec:5100,elysiumLatestLagSec:2});
   const elStalledBlock=blockAt(elFrom,nowSec-5100);
   const elStalledHash=blockHash(99901,elStalledBlock);
   const init=blankLedger(yieldPosition);

   if(mode==='cursor-gauges'){
    init.cursors['99901']={block:elStalledBlock.toString(),hash:elStalledHash,timestamp:nowSec-5100,fromBlock:el.historyFromBlock,providers:1,complete:true,gauges:['0x'+'ab'.repeat(20)]};
   }else if(mode==='stored-claim'){
    addClaim(init,{id:'99901:old:0',chainId:99901,block:elStalledBlock.toString(),blockHash:elStalledHash,timestamp:nowSec-7200,transactionHash:'0x'+'33'.repeat(32),logIndex:0,manager:'0x'+'44'.repeat(20),recipient:VAULT,token:el.usdc!,amount:'1000000',decimals:6,symbol:'USDC',kind:'fees',programId:null,recipientRecognised:true,valueUsdcWad:E18.toString(),valuation:'exact-usdc',providers:1});
   }else if(mode==='stored-snapshot-asset'){
    addSnapshot(init,{id:'prior:snap',timestamp:nowSec-7200,recordedAt:(nowSec-7200)*1000,backingAero:r.stakedAero1584,tvlUsdcWad:(2_000_000n*E18).toString(),assets:[{chainId:99901,token:el.usdc!,amount:'1000000',decimals:6,symbol:'USDC',valueUsdcWad:E18.toString()}],pendingComplete:false,observedComplete:true,observationProviders:{99901:1},chains:[99901],errors:[]});
   }else if(mode==='checkpoint-hash-mismatch'){
    init.cursors['99901']={block:elStalledBlock.toString(),hash:'0x'+'ff'.repeat(32),timestamp:nowSec-5100,fromBlock:el.historyFromBlock,providers:1,complete:true,gauges:[]};
   }else if(mode==='checkpoint-rewound'){
    const ahead=elStalledBlock+100n;
    init.cursors['99901']={block:ahead.toString(),hash:blockHash(99901,ahead),timestamp:nowSec-5000,fromBlock:el.historyFromBlock,providers:1,complete:true,gauges:[]};
   }

   const store=memStore(init);
   const report=await runCollect(store,nowSec);
   expect(report.errors).toContain('Elysium: finalized read connection unavailable.');
   expect(report.chains.find((c:any)=>c.chainId===99901)).toMatchObject({status:'unavailable',providers:0});
   expect(report.summary.historyComplete).toBe(false);
   expect(report.summary.annualised.earnedApy).toBeNull();
   expect(historyHealth(report,{complete:true,readAtMs:Date.now()},true,Date.now()).healthy).toBe(false);
  },
 );
});
