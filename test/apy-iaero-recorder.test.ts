// The recorder stores the window-end iAERO market on its END observation, read
// at that observation's own Base block, and the shared D1 store returns it.
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {Miniflare} from 'miniflare';
import {readFile,mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import audit from './fixtures/apy-audit-2026-11-16.json';
import registry from '../config/base.registry.json';
import policy from '../config/protocol-yield.json';
import xi from '../public/xiaero-config.json';
// The xiAERO proof checks a runtime code hash; the fake chain below has no code.
// The real reader is still called with the block-pinned reader the recorder passes.
const xiProof=vi.hoisted(()=>({verified:true}));
vi.mock('../server/xiaero-yield.ts',()=>({readXiYieldMetrics:async(read:any,_code:unknown,config:any,_registry:unknown,snapshot:any)=>{
 const base={pool:'xiAERO',configured:true,verified:false,stakersBps:8000,asOfBlock:snapshot.block,blockTimestamp:snapshot.timestamp,readProviders:snapshot.independentProviders};
 if(!xiProof.verified)return {...base,reason:'The current xiAERO staking proof is unavailable. No legacy staking total is used.'};
 return {...base,verified:true,address:config.core,codeHash:'0x'+'11'.repeat(32),totalStaked:String(await read(config.core,'function totalSupply() view returns(uint256)')),rewardRate:'0',periodFinish:0};
}}));
import {recordBoundary} from '../server/yield-engine';
import {blankLedger,summariseYield,validateLedger,addSnapshot,type YieldSnapshot} from '../src/protocol-data/yield-model';
import {clSpotPrice,iaeroUsdcPrice,reservePrice} from '../server/protocol-metrics';
import {D1YieldStore,type YieldDB} from '../worker/d1-store';
import {expectedYieldPosition} from '../src/protocol-data/identity';

const r=audit.endBlockReads,same=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase();
const price=iaeroUsdcPrice(reservePrice(BigInt(r.aeroUsdcPool.reserves[0]),BigInt(r.aeroUsdcPool.reserves[1]),18,6),clSpotPrice(BigInt(r.aeroIaeroClPool.sqrtPriceX96),false,18,18))!;
function chain(origin:number,options:{clUnlocked?:boolean}={}){
 const reads:{address:string;fn:string;block:number}[]=[];
 const contexts=policy.chains.map(source=>({source:{...source,historyFromBlock:'0',seedGauges:[]},clients:[{},{}],block:400n,timestamp:origin+400,header:async(n:bigint)=>({timestamp:BigInt(origin)+n,hash:'0x'+'11'.repeat(32)}),read:async(address:string,signature:string,_args:unknown[],block:bigint)=>{
  const fn=signature.match(/^function (\w+)/)![1];if(source.key==='base')reads.push({address,fn,block:Number(block)});
  if(fn==='allocatedGauges')return [];if(fn==='staked')return {amount:BigInt(r.stakedAero1584)};
  if(fn==='decimals')return same(address,registry.legacy.USDC)?6:18;
  if(same(address,registry.sweep.aeroUsdcPool)){if(fn==='token0')return r.aeroUsdcPool.token0;if(fn==='token1')return r.aeroUsdcPool.token1;if(fn==='getReserves')return r.aeroUsdcPool.reserves.map(BigInt);if(fn==='POOL_TYPE')return '0x'+Buffer.from('V2_VOLATILE').toString('hex').padEnd(64,'0');}
  if(same(address,registry.sweep.aeroIaeroClPool)){if(fn==='token0')return r.aeroIaeroClPool.token0;if(fn==='token1')return r.aeroIaeroClPool.token1;if(fn==='slot0')return [BigInt(r.aeroIaeroClPool.sqrtPriceX96),r.aeroIaeroClPool.tick,34,900,900,options.clUnlocked??true];if(fn==='liquidity')return 10n**24n;}
  if(fn==='totalSupply'&&same(address,registry.legacy.iAERO))return BigInt(r.iaeroTotalSupply);
  if(fn==='totalSupply'&&same(address,xi.core))return BigInt(r.xiaeroTotalSupply);
  throw Error(fn);
 }}));
 return {contexts,reads};
}
const origin=Date.parse(policy.positionCreatedAt)/1000+2*604800,pricer=async()=>{};

describe('recorder window-end market',()=>{
 it('stores the iAERO price, supply and xiAERO stake on the END observation, read at its own boundary block',async()=>{
  const {contexts,reads}=chain(origin),state=blankLedger(expectedYieldPosition);
  const start=await recordBoundary(state,contexts as any,origin+100,{id:'boundary:'+(origin+100)});
  expect(start?.iaeroMarket).toBeUndefined();
  reads.length=0;const end=await recordBoundary(state,contexts as any,origin+395,{id:'aligned:'+(origin+395),priceAssets:true,pricer});
  expect(end?.iaeroMarket).toEqual({block:'395',observedAt:origin+395,aeroPriceUsdcWad:'430163572220704686',iaeroPegWad:'839622744670768306',iaeroPriceUsdcWad:price.toString(),iaeroTotalSupply:r.iaeroTotalSupply,iaeroDecimals:18,xiaeroTotalStaked:r.xiaeroTotalSupply,xiaeroCore:xi.core.toLowerCase(),stakersBps:8000,errors:[]});
  const market=reads.filter(x=>[registry.sweep.aeroUsdcPool,registry.sweep.aeroIaeroClPool,registry.legacy.iAERO,xi.core].some(a=>same(a,x.address)));
  expect(market.length).toBeGreaterThan(8);expect(market.every(x=>x.block===395)).toBe(true);
  expect(()=>validateLedger(state,expectedYieldPosition)).not.toThrow();
 });
 it('stores a failed leg as null with its reason, never a substitute',async()=>{
  xiProof.verified=false;
  try{
   const {contexts}=chain(origin,{clUnlocked:false}),state=blankLedger(expectedYieldPosition),end=await recordBoundary(state,contexts as any,origin+395,{id:'aligned:x',priceAssets:true,pricer});
   expect(end?.iaeroMarket).toMatchObject({aeroPriceUsdcWad:'430163572220704686',iaeroPegWad:null,iaeroPriceUsdcWad:null,iaeroTotalSupply:r.iaeroTotalSupply,xiaeroTotalStaked:null,xiaeroCore:null,errors:['iAERO/AERO CL pool could not be verified at this finalized block.','The current xiAERO staking proof is unavailable. No legacy staking total is used.']});
   expect(()=>validateLedger(state,expectedYieldPosition)).not.toThrow();
  }finally{xiProof.verified=true;}
 });
 it('adds the market once to a same-cutoff END saved before it was stored, leaving that observation unchanged',async()=>{
  const now=Math.floor(Date.now()/1000),o=now-1200-395,chainIds=policy.chains.map(c=>c.chainId),state=blankLedger(expectedYieldPosition),token='0x1111111111111111111111111111111111111111';
  const asset={chainId:8453,token,decimals:18,symbol:'TOKEN',amount:'1000000000000000000',valueUsdcWad:'2000000000000000000',price:{source:'price-feed' as const,observedAt:now-100,reference:'feed',carriedForward:false}};
  const old:YieldSnapshot={id:'aligned:old',timestamp:o+395,recordedAt:now*1000-60000,backingAero:r.stakedAero1584,tvlUsdcWad:'1000',assets:[asset],prices:[structuredClone(asset)],pendingComplete:true,observedComplete:true,observationProviders:Object.fromEntries(chainIds.map(id=>[id,2])),chains:chainIds,errors:[]};
  addSnapshot(state,old);const before=JSON.stringify(old),{contexts}=chain(o);
  const next=await recordBoundary(state,contexts as any,old.timestamp,{id:old.id,priceAssets:true,pricer});
  expect(next?.id).toContain(':retry:');expect(state.snapshots).toHaveLength(2);expect(JSON.stringify(state.snapshots[0])).toBe(before);
  expect(next?.iaeroMarket).toMatchObject({block:'395',observedAt:old.timestamp,iaeroPriceUsdcWad:price.toString()});expect(next?.assets).toEqual(old.assets);
  // The next run at the same cutoff reuses it rather than appending again.
  expect(await recordBoundary(state,contexts as any,old.timestamp,{id:old.id,priceAssets:true,pricer})).toBe(next);
  expect(()=>validateLedger(state,expectedYieldPosition)).not.toThrow();
 });
});

let mf:Miniflare,db:YieldDB,folder:string;
beforeAll(async()=>{folder=await mkdtemp(join(tmpdir(),'iaero-apy-d1-'));mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("local D1 test")}}',compatibilityDate:'2026-07-30',d1Databases:{YIELD_DB:'apy-basis'},d1Persist:folder});db=await mf.getD1Database('YIELD_DB') as unknown as YieldDB;const sql=(await Promise.all(['0001_yield.sql','0002_claim_assessments.sql'].map(f=>readFile('worker/migrations/'+f,'utf8')))).join('\n');for(const statement of sql.split(/;\s*\n/).filter(s=>s.trim()))await db.exec(statement+';');},30000);
afterAll(async()=>{await mf?.dispose();});
describe('shared D1 history',()=>{
 it('loads old rows without the market beside new rows with it, and computes the same rates after reopening',async()=>{
  const at=audit.readAtMs,chainIds=audit.chains.map(c=>c.chainId),store=new D1YieldStore(db,expectedYieldPosition,'writer',()=>at);
  store.prepare(audit.base.timestamp,chainIds);await store.acquire();
  const m={block:r.block,observedAt:r.timestamp,aeroPriceUsdcWad:'430163572220704686',iaeroPegWad:'839622744670768306',iaeroPriceUsdcWad:price.toString(),iaeroTotalSupply:r.iaeroTotalSupply,iaeroDecimals:18,xiaeroTotalStaked:r.xiaeroTotalSupply,xiaeroCore:xi.core.toLowerCase(),stakersBps:8000,errors:[]};
  // Rows written by the live recorder (930e5f7) have no iaeroMarket; the new END has one.
  const old={...structuredClone(audit.end),id:'observed-aligned:'+(audit.end.timestamp-300),timestamp:audit.end.timestamp-300} as any;
  await store.update(async s=>{for(const c of audit.chains)s.cursors[c.chainId]={block:c.indexedThrough!,hash:'0x'+'11'.repeat(32),timestamp:c.timestamp!,fromBlock:'0',providers:1,complete:true,gauges:[]};s.claims.push(...structuredClone(audit.claims) as any);addSnapshot(s,structuredClone(audit.base) as any);addSnapshot(s,old);addSnapshot(s,{...structuredClone(audit.end),iaeroMarket:m} as any);});
  await store.release();
  const memory=blankLedger(expectedYieldPosition);for(const c of audit.chains)memory.cursors[c.chainId]={block:c.indexedThrough!,hash:'0x'+'11'.repeat(32),timestamp:c.timestamp!,fromBlock:'0',providers:1,complete:true,gauges:[]};memory.claims=structuredClone(audit.claims) as any;memory.snapshots=[structuredClone(audit.base) as any,{...structuredClone(audit.end),iaeroMarket:m} as any];
  const reader=new D1YieldStore(db,expectedYieldPosition,'reader',()=>at);reader.prepare(audit.base.timestamp,chainIds);const saved=await reader.load();
  expect(saved.snapshots.find(s=>s.id===audit.end.id)?.iaeroMarket).toEqual(m);expect(saved.snapshots.find(s=>s.id===old.id)?.iaeroMarket).toBeUndefined();
  const a=summariseYield(saved,audit.end.timestamp,chainIds,policy.economicAssetAliases,{startedAt:Date.parse(audit.positionCreatedAt)/1000}).annualised,b=summariseYield(memory,audit.end.timestamp,chainIds,policy.economicAssetAliases,{startedAt:Date.parse(audit.positionCreatedAt)/1000}).annualised;
  expect(a.stakersNetApy!.toFixed(2)).toBe('28.79');expect(a).toEqual(b);
 });
});
