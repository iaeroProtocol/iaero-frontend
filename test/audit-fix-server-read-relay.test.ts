// Website audit 17 Nov 2026, B-M1: the anonymous read relay. Calls per request
// sized to the site's largest batch, simulations and gas estimates kept to the
// site's own targets, a per-caller CU budget, and the aXiAERO history bounded,
// cached per (account, range) and paced per caller.
import {describe,it,expect,vi} from 'vitest';
import {readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {createPublicClient,custom,encodeFunctionData,erc20Abi,maxUint256,parseAbi,type Address} from 'viem';
import {base} from 'viem/chains';
import registry from '../config/base.registry.json';
import spam from '../config/spam-tokens.base.json';
import {canonicalReadRequest,MAX_READ_CALLS} from '../server/read-rpc-policy';
import {SIMULATION_TARGETS,MAX_SIMULATION_CALLS} from '../server/read-target-policy';
import {MAX_HISTORY_LAG_BLOCKS,AXIAERO_HISTORY_PATH} from '../server/axiaero-history';
import {createAppReadApi,createAppPacing,READ_PACE,HISTORY_PACE} from '../worker/app-api';
import {SWEEP_BATCH_LIMIT} from '../src/live/sweep';
import {SWEEP_GAS_LIMIT} from '../src/live/sweep-retries';
import {transferDeliversInFull} from '../src/restored/lib/rift/payment-io';
import {ACCOUNT,DEPLOY,E,fakeChain,wrapTx} from './axiaero-fixture';

const user='0x2222222222222222222222222222222222222222' as Address,stranger='0x3333333333333333333333333333333333333333' as Address;
const rpc=(method:string,params:unknown[]=[],id:number=1)=>({jsonrpc:'2.0',id,method,params});
// The exact JSON-RPC requests viem builds for the site's calls, captured without a network.
async function captured(run:(client:any)=>Promise<unknown>){
 const requests:any[]=[],client=createPublicClient({chain:base,transport:custom({request:async(r:any)=>{requests.push(rpc(r.method,r.params));throw Error('captured');}})});
 await run(client).catch(()=>{});return requests;
}
const accepted=(value:unknown)=>{try{canonicalReadRequest(value);return true;}catch{return false;}};

describe('calls per request (B-M1)',()=>{
 it('caps a relay request at 8 calls, above the site\'s largest batch',()=>{
  // Every batched transport the browser points at /api/base lives in read-http-fetch.ts.
  const sizes=[...readFileSync('src/live/read-http-fetch.ts','utf8').matchAll(/batchSize:(\d+)/g)].map(m=>Number(m[1]));
  expect(sizes.length).toBeGreaterThan(0);expect(Math.max(...sizes)).toBeLessThanOrEqual(MAX_READ_CALLS);
  expect(MAX_READ_CALLS).toBe(8);
  expect(accepted(Array.from({length:8},(_,i)=>rpc('eth_blockNumber',[],i)))).toBe(true);
  expect(accepted(Array.from({length:9},(_,i)=>rpc('eth_blockNumber',[],i)))).toBe(false);
  expect(accepted(Array.from({length:50},(_,i)=>rpc('eth_call',[{to:stranger,data:'0x'}],i)))).toBe(false);
 });
});

describe('simulation and gas-estimate targets (B-M1)',()=>{
 const swapperCall=encodeFunctionData({abi:parseAbi(['function harvest(uint256)']),functionName:'harvest',args:[1n]});
 it('allows the sweep\'s largest simulation: approvals on any wallet token plus the reviewed swapper',async()=>{
  const calls:{to:Address;data:`0x${string}`;account:Address;gas:bigint}[]=[];for(let i=0;i<SWEEP_BATCH_LIMIT;i++){const t=('0x'+(i+10).toString(16).padStart(40,'a')) as Address;calls.push({to:t,data:encodeFunctionData({abi:erc20Abi,functionName:'approve',args:[registry.sweep.swapper as Address,0n]}),account:user,gas:SWEEP_GAS_LIMIT},{to:t,data:encodeFunctionData({abi:erc20Abi,functionName:'approve',args:[registry.sweep.swapper as Address,maxUint256]}),account:user,gas:SWEEP_GAS_LIMIT});}
  calls.push({to:registry.sweep.swapper as Address,data:swapperCall,account:user,gas:SWEEP_GAS_LIMIT});
  expect(calls.length).toBeLessThanOrEqual(MAX_SIMULATION_CALLS);
  const [request]=await captured(c=>c.simulateBlocks({blocks:[{calls}],validation:false,blockNumber:123n}));
  expect(request.method).toBe('eth_simulateV1');expect(accepted(request)).toBe(true);
 });
 it('allows Rift\'s fee-on-transfer probe on any token (balanceOf, transfer, balanceOf)',async()=>{
  const requests=await captured(c=>transferDeliversInFull(c,stranger,user,10n));
  expect(requests.map(r=>r.method)).toContain('eth_simulateV1');
  for(const r of requests)expect(accepted(r)).toBe(true);
 });
 it('allows gas estimates to site contracts and plain value transfers; refuses arbitrary contracts and creations',async()=>{
  const [site]=await captured(c=>c.estimateGas({account:user,to:registry.sweep.swapper,data:swapperCall}));
  expect(site.method).toBe('eth_estimateGas');expect(accepted(site)).toBe(true);
  const [send]=await captured(c=>c.estimateGas({account:user,to:stranger,value:1n}));expect(accepted(send)).toBe(true);
  const [other]=await captured(c=>c.estimateGas({account:user,to:stranger,data:swapperCall}));expect(accepted(other)).toBe(false);
  expect(accepted(rpc('eth_estimateGas',[{from:user,data:'0x6080'}]))).toBe(false);
  expect(accepted(rpc('eth_estimateGas',[]))).toBe(false);
 });
 it('refuses a simulation to a random contract, state or block overrides, extra blocks and oversized blocks',()=>{
  const sim=(blocks:unknown[],extra:Record<string,unknown>={})=>rpc('eth_simulateV1',[{blockStateCalls:blocks,...extra},'latest']);
  const call=(to:string,data=swapperCall)=>({from:user,to,data});
  expect(accepted(sim([{calls:[call(registry.sweep.swapper)]}]))).toBe(true);
  expect(accepted(sim([{calls:[call(stranger)]}]))).toBe(false);
  expect(accepted(sim([{calls:[call(registry.sweep.swapper)],stateOverrides:{[stranger]:{code:'0x00'}}}]))).toBe(false);
  expect(accepted(sim([{calls:[call(registry.sweep.swapper)],blockOverrides:{number:'0x1'}}]))).toBe(false);
  expect(accepted(sim([{calls:[call(registry.sweep.swapper)]},{calls:[call(registry.sweep.swapper)]}]))).toBe(false);
  expect(accepted(sim([{calls:Array.from({length:MAX_SIMULATION_CALLS+1},()=>call(registry.sweep.swapper))}]))).toBe(false);
  expect(accepted(sim([{calls:[call(registry.sweep.swapper)]}],{traceTransfers:true}))).toBe(false);
  expect(accepted(sim([{calls:[{from:user,data:'0x6080'}]}]))).toBe(false);
 });
 it('keeps eth_call open to any target but refuses state and block overrides',()=>{
  expect(accepted(rpc('eth_call',[{to:stranger,data:'0x313ce567'},'latest']))).toBe(true);
  expect(accepted(rpc('eth_call',[{to:stranger,data:'0x313ce567'},'latest',{[stranger]:{code:'0x00'}}]))).toBe(false);
  expect(accepted(rpc('eth_call',[{to:stranger,data:'0x313ce567'},'latest',null,{number:'0x1'}]))).toBe(false);
 });
 it('derives the target list from configuration: every protocol address the client names, no spam token',()=>{
  const walk=(d:string):string[]=>readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(join(d,e.name)):/\.tsx?$/.test(e.name)?[join(d,e.name)]:[]);
  const named=new Set(walk('src').filter(f=>!f.includes('restored/lib/rift')).flatMap(f=>readFileSync(f,'utf8').match(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g)??[]).map(a=>a.toLowerCase()));
  named.delete('0x0000000000000000000000000000000000000000');
  named.delete(registry.sweep.multicall3.toLowerCase());
  expect(SIMULATION_TARGETS.has(registry.sweep.multicall3.toLowerCase())).toBe(false);
  expect(named.size).toBeGreaterThan(10);for(const a of named)expect(SIMULATION_TARGETS.has(a),a).toBe(true);
  for(const a of [registry.sweep.swapper,registry.sweep.metarouter,registry.legacy.epochDistributor,registry.liqStaking.distributor])expect(SIMULATION_TARGETS.has(a.toLowerCase())).toBe(true);
  const spamOnly=JSON.stringify(spam).match(/0x[0-9a-fA-F]{40}/g)!.map(a=>a.toLowerCase()).filter(a=>!named.has(a));
  expect(spamOnly.length).toBeGreaterThan(100);expect(spamOnly.filter(a=>SIMULATION_TARGETS.has(a)).length/spamOnly.length).toBeLessThan(0.01);
 });
 it('rejects an off-target simulation at /api/base before any provider or bootstrap work',async()=>{
  const fetchImpl=vi.fn(),inspect=vi.fn(),api=createAppReadApi({BASE_READ_RPC_URLS:'["https://first.example/r","https://second.example/r"]'},{fetchImpl:fetchImpl as any,inspect});
  const reply=await api(new Request('https://app.example/api/base',{method:'POST',body:JSON.stringify(rpc('eth_simulateV1',[{blockStateCalls:[{calls:[{from:user,to:stranger,data:'0xdeadbeef'}]}]},'latest']))}));
  expect(reply.status).toBe(400);expect(fetchImpl).not.toHaveBeenCalled();expect(inspect).not.toHaveBeenCalled();
 });
});

describe('per-caller CU budget (B-M1)',()=>{
 const alchemy={BASE_READ_RPC_URLS:'["https://base-mainnet.g.alchemy.com/v2/audit-budget-fixture"]'},fast={interactive:{cuPerSecond:1e9,burstCu:1e9},background:{cuPerSecond:1e9,burstCu:1e9}};
 const relay=vi.fn(async(_:unknown,init?:RequestInit)=>Response.json((JSON.parse(String(init?.body)) as any[]).map((c,i)=>({jsonrpc:'2.0',id:c.id,result:i===0?'0x2105':'0x1'}))));
 const batch=()=>new Request('https://app.example/api/base',{method:'POST',body:JSON.stringify(Array.from({length:8},(_,i)=>rpc('eth_call',[{to:stranger,data:'0x313ce567'},'latest'],i)))});
 it('charges each caller its CU, queues past the burst, refuses past the queue, and never delays another caller',async()=>{
  const sleeps:number[]=[],pacing=createAppPacing({now:()=>5_000_000,sleep:async ms=>{sleeps.push(ms);}}),api=(caller:string)=>createAppReadApi(alchemy,{fetchImpl:relay as any,inspect:async()=>({}),lanes:fast,caller,pacing});
  const cu=8*26+5,limit=Math.floor((READ_PACE.burst+READ_PACE.maxQueueMs/1000*READ_PACE.perSecond)/cu),a=api('198.51.100.20');
  for(let i=0;i<limit;i++)expect((await a(batch())).status).toBe(200);
  expect(sleeps.length).toBe(limit-Math.floor(READ_PACE.burst/cu));
  const refused=await a(batch());expect(refused.status).toBe(429);expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
  const before=sleeps.length,other=await api('198.51.100.21')(batch());expect(other.status).toBe(200);expect(sleeps.length).toBe(before);
 });
});

describe('aXiAERO history (B-M1)',()=>{
 const env={BASE_READ_RPC_URLS:'["https://first.example/history-a","https://second.example/history-b"]'};
 const served=(head?:bigint)=>{
  const chain=fakeChain([wrapTx(DEPLOY+10n,ACCOUNT,ACCOUNT,E,E)],head===undefined?{}:{head});
  const answer=async(call:any)=>{try{return {jsonrpc:'2.0',id:call.id,result:await chain.rpc(call.method,call.params??[])};}catch{return {jsonrpc:'2.0',id:call.id,error:{code:-32000,message:'failed'}};}};
  return {chain,fetchImpl:vi.fn(async(_:unknown,init:RequestInit)=>{const body=JSON.parse(String(init.body));return Response.json(Array.isArray(body)?await Promise.all(body.map(answer)):await answer(body));})};
 };
 const ask=(to:bigint)=>new Request('https://app.example'+AXIAERO_HISTORY_PATH+'?'+new URLSearchParams({account:ACCOUNT,from:DEPLOY.toString(),to:to.toString()}));
 it('serves the same (account, range) again from the isolate cache without new reads',async()=>{
  const s=served(),api=createAppReadApi(env,{fetchImpl:s.fetchImpl as any,inspect:async()=>({}),caller:'198.51.100.30',pacing:createAppPacing()});
  const first=await api(ask(DEPLOY+500n));expect(first.status).toBe(200);const reads=s.fetchImpl.mock.calls.length;expect(reads).toBeGreaterThan(0);
  const again=await api(ask(DEPLOY+500n));expect(again.status).toBe(200);expect(await again.json()).toEqual(await first.json());
  expect(s.fetchImpl.mock.calls.length).toBe(reads);
 },20000);
 it('refuses an end block far behind the head',async()=>{
  const s=served(DEPLOY+MAX_HISTORY_LAG_BLOCKS+600n),api=createAppReadApi(env,{fetchImpl:s.fetchImpl as any,inspect:async()=>({}),caller:'198.51.100.31',pacing:createAppPacing()});
  expect((await api(ask(DEPLOY+500n))).status).toBe(400);
  expect(s.chain.calls.some(c=>c.method==='eth_getLogs')).toBe(false);
 },20000);
 it('paces uncached reads per caller (429 with Retry-After) without touching another caller',async()=>{
  const fetchImpl=vi.fn(async()=>{throw Error('provider down');}),pacing=createAppPacing({now:()=>7_000_000}),api=(caller:string)=>createAppReadApi(env,{fetchImpl:fetchImpl as any,inspect:async()=>({}),caller,pacing});
  const a=api('198.51.100.32');
  for(let i=0;i<HISTORY_PACE.burst;i++)expect((await a(ask(DEPLOY+100n+BigInt(i)))).status).toBe(503);
  const calls=fetchImpl.mock.calls.length,refused=await a(ask(DEPLOY+200n));
  expect(refused.status).toBe(429);expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);expect(fetchImpl.mock.calls.length).toBe(calls);
  expect((await api('198.51.100.33')(ask(DEPLOY+200n))).status).toBe(503);
 },20000);
});
