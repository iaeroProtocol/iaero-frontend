import {describe,expect,it,vi} from 'vitest';
import {keccak256,type Address,type Hash} from 'viem';
import aggregateRuntime from './fixtures/base-multicall3-runtime.json';
import {executeXi,readXi,reviewXi,verifyXiDeployment,type XiDeployment} from '../src/live/xiaero-client';
import {MULTICALL3,provenMulticall} from '../src/live/proven-multicall';
import {verifyLiqCore,type LiqDeployment} from '../src/protocol/liq-v3-deployment';
import {receiptReadClient} from '../src/live/receipt-read-client';
import liqRuntime from './fixtures/liq-v3-runtime.json';

// Release A, item 3: block-pinned xiAERO getters as one proven aggregate3.
const a=(n:number)=>('0x'+n.toString(16).padStart(40,'0')) as Address,u=10n**18n,user=a(100),code='0x6001',hash=('0x'+'cc'.repeat(32)) as Hash;
function fixture({multicall=true}={}){
 const names=['core','vault','converter','policy','oracle','iAERO','USDC','owner'] as const;
 const d={version:1,enabled:true,chainId:8453,...Object.fromEntries(names.map((n,i)=>[n,a(i+1)])),codeHashes:Object.fromEntries(names.slice(0,7).map(n=>[n,keccak256(code)]))} as XiDeployment;
 const s={iaero:100n*u,xi:20n*u,axi:10n*u,usdc:100000000n,cash:5000000n,exitCash:1000000n,topup:2000000n,minimum:5n*u,paused:false as unknown,bootstrap:false,chain:8453,overrides:new Map<string,unknown>(),failures:new Set<string>(),aggregate:'healthy' as 'healthy'|'throws'|'all-fail',multicallCode:aggregateRuntime.code,activeCodes:0,maxActiveCodes:0};
 const value=(r:any)=>{
  const at=r.address.toLowerCase(),fn=r.functionName,id=at+':'+fn;
  if(s.failures.has(fn)||s.failures.has(id))throw Error('Reverted '+fn);
  if(s.overrides.has(fn))return s.overrides.get(fn);
  if(fn==='owner')return d.owner;if(fn==='bootstrap')return s.bootstrap;if(fn==='stakingToken')return d.iAERO;
  if(fn==='rewardToken'||fn==='USDC')return d.USDC;if(fn==='stream'||fn==='receipt'||fn==='staking')return d.core;
  if(fn==='swapPolicy')return d.policy;if(fn==='underlyingOracle')return d.oracle;
  if(fn==='decimals')return at===d.USDC.toLowerCase()?6:18;if(fn==='paused')return s.paused;
  if(fn==='balanceOf')return at===d.iAERO.toLowerCase()?s.iaero:at===d.core.toLowerCase()?s.xi:at===d.vault.toLowerCase()?s.axi:s.usdc;
  if(fn==='earned')return s.cash;if(fn==='claimableUSDC')return s.exitCash;
  if(fn==='totalSupply')return 1000n*u;if(['lastNotifiedAt','periodFinish','rewardRate','PRECISION'].includes(fn))return 7n;
  if(fn==='allowance')return 0n;if(fn==='previewWrapUSDC')return s.topup;if(fn==='previewWrap')return s.minimum;
  if(fn==='previewRedeem')return [2n*r.args[0],s.topup];
  throw Error('Unexpected '+fn);
 };
 const order:string[]=[];
 const client:any={
  getChainId:vi.fn(async()=>{order.push('chain');await Promise.resolve();order.push('chain-done');return s.chain;}),
  getBlock:vi.fn(async(r?:any)=>{order.push(r?'pinned-block':'block');await Promise.resolve();order.push(r?'pinned-block-done':'block-done');return {number:123n,timestamp:BigInt(Math.floor(Date.now()/1000)),hash};}),
  getBytecode:vi.fn(async(r:any)=>{expect(r.blockNumber).toBe(123n);s.maxActiveCodes=Math.max(s.maxActiveCodes,++s.activeCodes);try{await Promise.resolve();return r.address.toLowerCase()===MULTICALL3.toLowerCase()?s.multicallCode:code;}finally{s.activeCodes--;}}),
  // Only the allowance read before an approval is unpinned (unchanged by Release A).
  readContract:vi.fn(async(r:any)=>{if(r.functionName!=='allowance')expect(r.blockNumber).toBe(123n);return value(r);}),
  getTransactionReceipt:vi.fn(),
 };
 if(multicall)client.multicall=vi.fn(async(q:any)=>{
  expect(q).toMatchObject({blockNumber:123n,multicallAddress:MULTICALL3,allowFailure:true});
  if(s.aggregate==='throws')throw Error('Aggregate unavailable');
  return q.contracts.map((c:any)=>{if(s.aggregate==='all-fail')return {status:'failure',error:Error('x')};try{return {status:'success',result:value({...c,blockNumber:q.blockNumber})};}catch(error){return {status:'failure',error};}});
 });
 return {d,s,client,order};
}
const aggregated=(f:ReturnType<typeof fixture>)=>f.client.multicall.mock.calls.map(([q]:any)=>q.contracts.map((c:any)=>c.functionName));

describe('deployment verification through the proven Multicall3',()=>{
 it('checks all 21 entry getters in one aggregate at the pinned block, with every runtime at once',async()=>{
  const f=fixture();await expect(verifyXiDeployment(f.client,f.d,'entry')).resolves.toMatchObject({number:123n,hash});
  expect(f.client.multicall).toHaveBeenCalledTimes(1);expect(aggregated(f)[0]).toHaveLength(21);
  expect(f.client.readContract).not.toHaveBeenCalled();
  // Seven deployment runtimes plus the aggregator's, all in flight together.
  expect(f.client.getBytecode).toHaveBeenCalledTimes(8);expect(f.s.maxActiveCodes).toBe(8);
  // The block-hash recheck still follows the aggregate.
  expect(f.client.getBlock.mock.calls.filter(([r]:any)=>r?.blockNumber===123n)).toHaveLength(1);
  expect(f.client.getBlock.mock.invocationCallOrder.at(-1)).toBeGreaterThan(f.client.multicall.mock.invocationCallOrder[0]);
 });
 it('reads chain ID and block together, but still judges the chain first',async()=>{
  const f=fixture();await verifyXiDeployment(f.client,f.d,'core');
  expect(f.order.slice(0,2).sort()).toEqual(['block','chain']);
  f.s.chain=1;await expect(verifyXiDeployment(f.client,f.d,'core')).rejects.toThrow('Read connection must be on Base');
  const g=fixture();g.client.getChainId.mockRejectedValue(Error('chain unavailable'));g.client.getBlock.mockRejectedValue(Error('block unavailable'));
  await expect(verifyXiDeployment(g.client,g.d,'core')).rejects.toThrow('chain unavailable');
 });
 it.each(['owner','bootstrap','stream','swapPolicy','staking'])('refuses a failed aggregate member (%s) with the same error',async fn=>{
  const f=fixture();f.s.failures.add(fn);
  await expect(verifyXiDeployment(f.client,f.d,'entry')).rejects.toThrow('Staking contract links could not be verified');
  expect(f.client.readContract).not.toHaveBeenCalled();
 });
 it.each([['owner',a(77)],['bootstrap',true],['stakingToken',a(77)],['decimals',17],['underlyingOracle','not-an-address']])('refuses a wrong %s value with the same error',async(fn,wrong)=>{
  const f=fixture();f.s.overrides.set(fn,wrong);
  await expect(verifyXiDeployment(f.client,f.d,'entry')).rejects.toThrow('Staking contract links could not be verified');
 });
 it('still refuses a changed runtime even when every getter answers correctly',async()=>{
  const f=fixture();f.client.getBytecode.mockImplementation(async(r:any)=>r.address.toLowerCase()===f.d.vault.toLowerCase()?'0x6002':r.address.toLowerCase()===MULTICALL3.toLowerCase()?aggregateRuntime.code:code);
  await expect(verifyXiDeployment(f.client,f.d,'vault')).rejects.toThrow('Staking runtime does not match');
 });
 it.each(['unproven','throws','all-fail','absent'])('falls back to the original direct reads when the aggregator is %s',async mode=>{
  const f=fixture({multicall:mode!=='absent'});
  if(mode==='unproven')f.s.multicallCode='0x6000';if(mode==='throws')f.s.aggregate='throws';if(mode==='all-fail')f.s.aggregate='all-fail';
  await expect(verifyXiDeployment(f.client,f.d,'entry')).resolves.toMatchObject({number:123n});
  expect(f.client.readContract).toHaveBeenCalledTimes(21);
  // The fallback checks exactly the same facts.
  f.s.overrides.set('owner',a(77));await expect(verifyXiDeployment(f.client,f.d,'entry')).rejects.toThrow('Staking contract links could not be verified');
 });
 it('does not use an aggregate for a single getter',async()=>{
  expect(await provenMulticall(fixture().client,123n,[{address:a(1),abi:[],functionName:'paused'}])).toBeUndefined();
 });
});

describe('snapshot, review and entry checks',()=>{
 it('reads the same snapshot through one aggregate as through direct reads',async()=>{
  const direct=fixture({multicall:false}),proven=fixture();
  const strip=(x:any)=>({...x,at:0});
  const [a1,b1]=await Promise.all([readXi(direct.client,direct.d,user),readXi(proven.client,proven.d,user)]);
  expect(strip(b1)).toEqual(strip(a1));expect(b1).toMatchObject({iaero:100n*u,xi:20n*u,axi:10n*u,axiPrincipal:20n*u,cash:5000000n,exitCash:1000000n,cashVerified:true});
  // Snapshot getters: one aggregate of 14; the previewRedeem(shares) follows it directly.
  expect(aggregated(proven).some((fns:string[])=>fns.length===14&&fns.includes('earned')&&fns.includes('PRECISION'))).toBe(true);
  expect(proven.client.readContract.mock.calls.map(([r]:any)=>r.functionName)).toEqual(['decimals','previewRedeem']);
 });
 it('keeps a failed snapshot member unknown, never zero',async()=>{
  const f=fixture();f.s.failures.add(a(2).toLowerCase()+':claimableUSDC');f.s.failures.add('earned');
  const snap=await readXi(f.client,f.d,user);expect(snap.exitCash).toBeUndefined();expect(snap.cash).toBeUndefined();expect(snap.xi).toBe(20n*u);
 });
 it('reads both compounding previews of a review as one aggregate and refuses a failed preview',async()=>{
  const f=fixture(),review=await reviewXi(f.client,f.d,user,'compoundDeposit',10n*u);
  expect(review).toMatchObject({cash:2010000n,minimum:5n*u});
  expect(aggregated(f).some((fns:string[])=>fns.join()==='previewWrapUSDC,previewWrap')).toBe(true);
  const g=fixture();g.s.failures.add('previewWrap');await expect(reviewXi(g.client,g.d,user,'compoundDeposit',10n*u)).rejects.toThrow('compounding quote is unavailable');
  const h=fixture({multicall:false});h.s.failures.add('previewWrap');await expect(reviewXi(h.client,h.d,user,'compoundDeposit',10n*u)).rejects.toThrow('Reverted previewWrap');
 });
 it('checks pause, principal and quote before each entry step in one aggregate',async()=>{
  const f=fixture(),review=await reviewXi(f.client,f.d,user,'compoundDeposit',10n*u),send=vi.fn(async()=>('0x'+'ab'.repeat(32)) as Hash);
  f.client.getTransactionReceipt.mockResolvedValue({logs:[]});f.client.multicall.mockClear();
  await expect(executeXi(f.client,review,send,()=>true)).rejects.toThrow('Stake confirmed');
  const entry=aggregated(f).filter((fns:string[])=>fns[0]==='paused');
  expect(entry.length).toBeGreaterThan(0);expect(entry[0]).toEqual(['paused','paused','balanceOf','previewWrapUSDC','previewWrap','balanceOf']);
 });
 it.each([
  ['a paused core',(f:any)=>f.s.overrides.set('paused',true),'Staking is paused.'],
  ['an unreadable pause flag',(f:any)=>f.s.failures.add('paused'),'Staking is unavailable.'],
  ['a smaller principal',(f:any)=>{f.s.iaero=1n;},'The available balance changed'],
  ['a smaller share quote',(f:any)=>f.s.overrides.set('previewWrap',1n),'compounding share quote changed'],
  ['an unreadable quote',(f:any)=>f.s.failures.add('previewWrapUSDC'),'compounding quote or USDC balance is unavailable'],
 ])('refuses %s before any wallet request',async(_name,change,message)=>{
  const f=fixture(),review=await reviewXi(f.client,f.d,user,'compoundDeposit',10n*u),send=vi.fn(async()=>('0x'+'ab'.repeat(32)) as Hash);
  change(f);await expect(executeXi(f.client,review,send,()=>true)).rejects.toThrow(message);expect(send).not.toHaveBeenCalled();
 });
 // Release B, B2: after a confirmed transaction, an approval step proves the
 // head once (allowance and readiness at one block) instead of twice.
 it('proves the head once per approval step after a confirmed transaction',async()=>{
  const f=fixture(),review=await reviewXi(f.client,f.d,user,'stake',10n*u),tracked=receiptReadClient(f.client as any);
  tracked.remember({status:'success',transactionHash:'0x'+'ee'.repeat(32),blockNumber:123n,blockHash:hash},('0x'+'ee'.repeat(32)) as Hash);
  f.client.getBlock.mockClear();f.client.readContract.mockClear();const send=vi.fn(async()=>('0x'+'ab'.repeat(32)) as Hash);
  await executeXi(tracked.client,review,send,()=>true);expect(send.mock.calls.map(c=>(c as any[])[2])).toEqual(['approve','stake']);
  // Deployment check, the approval step, then the stake's own readiness check.
  expect(f.client.getBlock.mock.calls.filter(([r]:any)=>r?.blockTag==='latest')).toHaveLength(3);
  expect(f.client.readContract.mock.calls.find(([r]:any)=>r.functionName==='allowance')?.[0].blockNumber).toBe(123n);
 });
 it('LIQ snapshot reads chain ID and block together and still refuses another chain',async()=>{
  const d=liqRuntime.deployment as LiqDeployment,block={number:100n,hash:'0x'+'cc'.repeat(32),timestamp:BigInt(Math.floor(Date.now()/1000))};
  let chain=8453;const order:string[]=[];
  const client:any={getChainId:vi.fn(async()=>{order.push('chain');await Promise.resolve();return chain;}),getBlock:vi.fn(async()=>{order.push('block');return block;}),getBytecode:vi.fn(async({address}:any)=>(liqRuntime.codes as Record<string,string>)[address.toLowerCase()]??'0x'),readContract:vi.fn(async({functionName:fn}:any)=>({stakingToken:d.LIQ,rewardToken:d.USDC,LOCK_PERIOD:604800n} as Record<string,unknown>)[fn])};
  await expect(verifyLiqCore(client,d)).resolves.toMatchObject({number:100n});expect(order.slice(0,2)).toEqual(['chain','block']);
  chain=1;await expect(verifyLiqCore(client,d)).rejects.toThrow('LIQ reads require Base');
 });
});
