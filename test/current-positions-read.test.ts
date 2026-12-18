import {afterEach,describe,expect,it,vi} from 'vitest';
import {keccak256,type Address,type Hash} from 'viem';
import registry from '../config/base.registry.json';
import policy from '../config/protocol-yield.json';
import liqRuntime from './fixtures/liq-v3-runtime.json';
import liqV4Runtime from './fixtures/liq-v4-runtime.json';
import multicallRuntime from './fixtures/base-multicall3-runtime.json';
import {readCurrentPositions,type CurrentPositions} from '../src/live/current-positions-read';
import {DisplaySnapshotChanged} from '../src/live/display-read-scope';
import type {XiDeployment} from '../src/live/xiaero-client';
import type {LiqDeployment} from '../src/protocol/liq-v3-deployment';

const a=(n:number)=>('0x'+n.toString(16).padStart(40,'0')) as Address;
const user=a(100),E=10n**18n,U=10n**6n,hash=('0x'+'ab'.repeat(32)) as Hash;
const key=(address:string,fn:string)=>address.toLowerCase()+':'+fn;
function fixture(){
 let now=Date.parse('2026-11-12T20:00:00Z');vi.spyOn(Date,'now').mockImplementation(()=>now);
 const liq=structuredClone(liqRuntime.deployment) as LiqDeployment;
 const xi={version:1,enabled:true,chainId:8453,core:a(1),vault:a(2),converter:a(3),policy:a(4),oracle:a(5),owner:a(6),
  iAERO:registry.legacy.iAERO as Address,USDC:registry.legacy.USDC as Address,
  codeHashes:{core:keccak256('0x6001'),vault:keccak256('0x6002'),iAERO:keccak256('0x6003'),USDC:liq.codeHashes.USDC}} as XiDeployment;
 const codes=new Map<string,string>(Object.entries(liqRuntime.codes));
 codes.set(xi.core.toLowerCase(),'0x6001');codes.set(xi.vault.toLowerCase(),'0x6002');codes.set(xi.iAERO.toLowerCase(),'0x6003');codes.set(multicallRuntime.address.toLowerCase(),multicallRuntime.code);
 const header={number:123n,hash,timestamp:BigInt(now/1000-2)};
 const s={chain:8453,reorgAtCheck:Infinity,pinnedChecks:0,aggregate:'healthy' as 'healthy'|'throws'|'incomplete'|'malformed',
  failures:new Set<string>(),overrides:new Map<string,unknown>(),codeFailures:new Set<string>(),
  shares:5n*E,preview:[11n*E+1n,2n*U+1n] as unknown,perShare:[2n*E+3n,4n*U/10n] as unknown,previewGate:undefined as Promise<void>|undefined,
  activeCodes:0,maxActiveCodes:0};
 const requests:{origin:'aggregate'|'direct';request:any}[]=[];
 const value=async(q:any)=>{
  expect(q.blockNumber).toBe(123n);
  const at=q.address.toLowerCase(),fn=q.functionName,id=key(at,fn);
  if(s.failures.has(id))throw Error('Read unavailable');
  if(s.overrides.has(id))return s.overrides.get(id);
  if(fn==='decimals')return at===xi.USDC.toLowerCase()?6:18;
  if(fn==='stakingToken')return at===xi.core.toLowerCase()?xi.iAERO:liq.LIQ;
  if(fn==='rewardToken'||fn==='USDC')return xi.USDC;
  if(fn==='stream'||fn==='receipt')return xi.core;
  if(fn==='LOCK_PERIOD')return 604800n;
  if(fn==='balanceOf'){
   const balances:Record<string,bigint>={
    [registry.aero.token.toLowerCase()]:10n*E,[xi.iAERO.toLowerCase()]:100n*E,[xi.USDC.toLowerCase()]:80n*U,
    [liq.LIQ.toLowerCase()]:70n*E,[xi.core.toLowerCase()]:20n*E,[xi.vault.toLowerCase()]:s.shares,[liq.core.toLowerCase()]:42n*E,
   };
   if(at in balances)return balances[at];
  }
  if(fn==='getEthBalance')return 4n*10n**15n;
  if(fn==='paused')return false;
  if(fn==='unlockTime')return header.timestamp+604800n;
  if(fn==='earned')return at===xi.core.toLowerCase()?3n*U:2n*U;
  if(fn==='claimableUSDC')return U;
  if(fn==='totalSupply'||fn==='totalStaked')return 1000n*E;
  if(fn==='lastNotifiedAt')return header.timestamp-100n;
  if(fn==='periodFinish')return header.timestamp+604700n;
  if(fn==='rewardRate')return 7n;
  if(fn==='PRECISION')return 10n**30n;
  // previewRedeem(1e18) is the conversion price in the aggregate; any other
  // amount is the account's own preview, after the first publication.
  if(fn==='previewRedeem'){if(q.args?.[0]===E)return s.perShare;await s.previewGate;return s.preview;}
  throw Error('Unexpected getter '+fn);
 };
 const client:any={
  getChainId:vi.fn(async()=>s.chain),
  getBlock:vi.fn(async(q?:any)=>{
   if(q){expect(q.blockNumber).toBe(123n);s.pinnedChecks++;}
   return {...header,hash:q&&s.pinnedChecks>=s.reorgAtCheck?('0x'+'cd'.repeat(32)):header.hash};
  }),
  getBytecode:vi.fn(async(q:any)=>{
   expect(q.blockNumber).toBe(123n);s.maxActiveCodes=Math.max(s.maxActiveCodes,++s.activeCodes);
   try{await Promise.resolve();if(s.codeFailures.has(q.address.toLowerCase()))throw Error('Code unavailable');return codes.get(q.address.toLowerCase())??'0x';}
   finally{s.activeCodes--;}
  }),
  getBalance:vi.fn(async(q:any)=>{expect(q).toEqual({address:user,blockNumber:123n});return 4n*10n**15n;}),
  readContract:vi.fn(async(q:any)=>{requests.push({origin:'direct',request:q});return value(q);}),
  multicall:vi.fn(async(q:any)=>{
   expect(q.blockNumber).toBe(123n);
   if(s.aggregate==='throws')throw Error('Aggregate unavailable');
   const values=await Promise.all(q.contracts.map(async(call:any)=>{
    const request={...call,blockNumber:q.blockNumber};requests.push({origin:'aggregate',request});
    try{const result=await value(request);return q.allowFailure?{status:'success',result}:result;}
    catch(error){if(!q.allowFailure)throw error;return {status:'failure',error};}
   }));
   if(q.allowFailure&&s.aggregate==='incomplete')return values.slice(1);
   if(q.allowFailure&&s.aggregate==='malformed')values[0]={status:'success'};
   return values;
  }),
 };
 return {client,xi,liq,codes,header,s,requests,advance:(ms:number)=>now+=ms};
}
afterEach(()=>vi.restoreAllMocks());

describe('one pinned current-position display frame',()=>{
 it('reads nonzero new LIQ and exact aXi underlying, with one independent-failure aggregate',async()=>{
  const f=fixture(),progress:CurrentPositions[]=[];
  const full=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user,p=>progress.push(p));
  expect(full).toMatchObject({address:user,block:123n,blockHash:hash,at:Number(f.header.timestamp)*1000,errors:[],
   xi:{iaero:100n*E,xi:20n*E,axi:5n*E,axiPrincipal:11n*E+1n,axiCash:2n*U+1n,cash:3n*U,exitCash:U,cashVerified:true,legacyObserved:false},
   liq:{balance:42n*E,wallet:70n*E,earned:2n*U,unlockTime:f.header.timestamp+604800n,total:1000n*E,stakeReady:true},
   wallet:{amounts:{aero:10n*E,iaero:100n*E,usdc:80n*U,liq:70n*E,eth:4n*10n**15n}},
  });
  expect(f.client.multicall).toHaveBeenCalledTimes(1);
  expect(f.client.multicall.mock.calls[0][0]).toMatchObject({blockNumber:123n,multicallAddress:policy.readBatch.address,allowFailure:true,batchSize:2048});
  expect(progress).toHaveLength(1);expect(progress[0].liq?.balance).toBe(42n*E);expect(progress[0].xi?.cash).toBe(3n*U);
  expect(progress[0].xi?.axi).toBe(5n*E);expect(progress[0].xi?.axiPrincipal).toBeUndefined();expect(progress[0].xi?.axiCash).toBeUndefined();
  expect(f.client.readContract).toHaveBeenCalledWith(expect.objectContaining({address:f.xi.vault,functionName:'previewRedeem',args:[5n*E],blockNumber:123n}));
  expect(f.client.getBytecode).toHaveBeenCalledTimes(7);
  expect(full.at).toBe(progress[0].at);expect(full.xi?.at).toBe(full.at);expect(full.liq?.at).toBe(full.at);expect(full.wallet.at).toBe(full.at);
  expect(f.requests.every(r=>r.request.blockNumber===123n&&r.request.account===undefined&&r.request.stateOverride===undefined)).toBe(true);
  expect(f.client.getChainId).toHaveBeenCalledTimes(1);
  expect(f.client.getBlock.mock.calls.filter(([q]:any)=>!q)).toHaveLength(1);
 });
 it('publishes a cloned partial result before a held preview, without refreshing the observation time',async()=>{
  const f=fixture();let release!:()=>void,partial!:()=>void;
  const ready=new Promise<void>(r=>partial=r);f.s.previewGate=new Promise<void>(r=>release=r);
  let seen:CurrentPositions|undefined;
  const pending=readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user,p=>{seen=p;partial();});await ready;
  expect(seen?.wallet.amounts.iaero).toBe(100n*E);expect(seen?.xi?.axiPrincipal).toBeUndefined();
  f.advance(90000);release();const full=await pending;
  expect(full.xi?.axiPrincipal).toBe(11n*E+1n);expect(seen?.xi?.axiPrincipal).toBeUndefined();
  expect(full).not.toBe(seen);expect(full.wallet).not.toBe(seen?.wallet);expect(full.xi).not.toBe(seen?.xi);expect(full.liq?.errors).not.toBe(seen?.liq?.errors);
  expect(full.at).toBe(Number(f.header.timestamp)*1000);expect(full.at).toBe(seen?.at);
 });
 it('reads each unique frame runtime once, all in one round, before the first aggregate',async()=>{
  const f=fixture();f.s.shares=0n;await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  const calls=f.client.getBytecode.mock.calls.map(([q]:any)=>q.address.toLowerCase());
  expect(calls).toHaveLength(7);expect(new Set(calls).size).toBe(7);expect(f.s.maxActiveCodes).toBe(7);
  expect(f.client.getBytecode.mock.invocationCallOrder.at(-1)).toBeLessThan(f.client.multicall.mock.invocationCallOrder[0]);
 });
 it('only requests fixed current getters, canonical wallet tokens and the verified ETH getter',async()=>{
  const f=fixture();await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  const allowed=new Set(['balanceOf','decimals','getEthBalance','stakingToken','rewardToken','stream','receipt','USDC','LOCK_PERIOD','paused','totalSupply','totalStaked','unlockTime','earned','claimableUSDC','lastNotifiedAt','periodFinish','rewardRate','PRECISION','previewRedeem']);
  expect(f.requests.every(r=>allowed.has(r.request.functionName))).toBe(true);
  expect(f.requests.some(r=>r.request.address.toLowerCase()===registry.liqStaking.distributor.toLowerCase())).toBe(false);
  expect(f.requests.some(r=>r.request.address.toLowerCase()===registry.legacy.epochDistributor.toLowerCase())).toBe(false);
  const eth=f.client.multicall.mock.calls[0][0].contracts.find((r:any)=>r.functionName==='getEthBalance');
  expect(eth).toMatchObject({address:multicallRuntime.address,args:[user]});
 });
 it('does not turn a zero share balance into a preview request',async()=>{
  const f=fixture();f.s.shares=0n;const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data.xi).toMatchObject({axi:0n,axiPrincipal:0n,axiCash:0n});expect(f.requests.some(r=>r.request.functionName==='previewRedeem'&&r.request.args[0]!==E)).toBe(false);
  // Only the per-share conversion price, inside the one aggregate.
  expect(f.requests.filter(r=>r.request.functionName==='previewRedeem').map(r=>[r.origin,r.request.args[0]])).toEqual([['aggregate',E]]);
 });
 it('keeps a failed optional preview unknown while retaining shares, current claims and LIQ',async()=>{
  const f=fixture();f.s.failures.add(key(f.xi.vault,'previewRedeem'));
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data.xi).toMatchObject({axi:5n*E,xi:20n*E,cash:3n*U,exitCash:U});expect(data.xi?.axiPrincipal).toBeUndefined();expect(data.xi?.axiCash).toBeUndefined();expect(data.liq?.balance).toBe(42n*E);
 });
 it.each([[1n],[-1n,0n],[0n,-1n],[0n,2n**256n],[1n,2n,3n],['1',0n]].map((quote,index)=>({quote,index})))('rejects malformed preview case $index without inventing underlying',async({quote})=>{
  const f=fixture();f.s.preview=quote;const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data.xi?.axi).toBe(5n*E);expect(data.xi?.axiPrincipal).toBeUndefined();expect(data.xi?.axiCash).toBeUndefined();
 });
 it('keeps a healthy amount when another aggregate member fails and never infers a failed balance as zero',async()=>{
  const f=fixture();f.s.failures.add(key(f.xi.core,'balanceOf'));f.s.failures.add(key(f.liq.LIQ,'balanceOf'));
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data.xi?.xi).toBeUndefined();expect(data.wallet.amounts.liq).toBeUndefined();expect(data.liq?.wallet).toBeUndefined();
  expect(data.xi?.axiPrincipal).toBe(11n*E+1n);expect(data.liq?.balance).toBe(42n*E);expect(data.wallet.amounts.iaero).toBe(100n*E);
 });
 it.each([true,0n,undefined])('allows only a verified false pause flag to open a LIQ review (%s)',async paused=>{
  const f=fixture();f.s.overrides.set(key(f.liq.core,'paused'),paused);
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data.liq?.balance).toBe(42n*E);expect(data.liq?.stakeReady).toBe(false);
 });
 it.each([-1n,2n**256n,'42',undefined])('keeps invalid LIQ balance case %s unknown instead of a known zero',async balance=>{
  const f=fixture();f.s.overrides.set(key(f.liq.core,'balanceOf'),balance);
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data.liq?.balance).toBeUndefined();expect(data.xi?.xi).toBe(20n*E);
 });
 it.each(['wrong-code','code-outage','wrong-decimals'])('keeps both principal pools while USDC has %s',async fault=>{
  const f=fixture();if(fault==='wrong-code')f.codes.set(f.xi.USDC.toLowerCase(),'0x6000');
  if(fault==='code-outage')f.s.codeFailures.add(f.xi.USDC.toLowerCase());if(fault==='wrong-decimals')f.s.overrides.set(key(f.xi.USDC,'decimals'),18);
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data.xi).toMatchObject({xi:20n*E,axiPrincipal:11n*E+1n,cashVerified:false});expect(data.liq?.balance).toBe(42n*E);
  expect(data.xi?.cash).toBeUndefined();expect(data.xi?.exitCash).toBeUndefined();expect(data.xi?.axiCash).toBeUndefined();expect(data.liq?.earned).toBeUndefined();
 });
 it.each(['wrong-code','wrong-stream','wrong-units'])('keeps xi and LIQ when the vault has %s',async fault=>{
  const f=fixture();if(fault==='wrong-code')f.codes.set(f.xi.vault.toLowerCase(),'0x6000');
  if(fault==='wrong-stream')f.s.overrides.set(key(f.xi.vault,'stream'),a(99));if(fault==='wrong-units')f.s.overrides.set(key(f.xi.vault,'decimals'),6);
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data.xi).toMatchObject({xi:20n*E,cash:3n*U});expect(data.xi?.axi).toBeUndefined();expect(data.xi?.axiPrincipal).toBeUndefined();expect(data.xi?.exitCash).toBeUndefined();expect(data.liq?.balance).toBe(42n*E);
 });
 it.each(['wrong-code','wrong-token','wrong-lock'])('keeps Xi and wallet amounts when LIQ has %s',async fault=>{
  const f=fixture();if(fault==='wrong-code')f.codes.set(f.liq.core.toLowerCase(),'0x6000');
  if(fault==='wrong-token')f.s.overrides.set(key(f.liq.core,'stakingToken'),f.xi.iAERO);if(fault==='wrong-lock')f.s.overrides.set(key(f.liq.core,'LOCK_PERIOD'),1n);
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data.liq).toBeUndefined();expect(data.liqError).toContain('could not be verified');expect(data.xi?.xi).toBe(20n*E);expect(data.wallet.amounts.liq).toBe(70n*E);
 });
 it.each(['wrong-code','wrong-token','wrong-units'])('keeps LIQ independent when Xi core has %s',async fault=>{
  const f=fixture();if(fault==='wrong-code')f.codes.set(f.xi.core.toLowerCase(),'0x6000');
  if(fault==='wrong-token')f.s.overrides.set(key(f.xi.core,'stakingToken'),f.liq.LIQ);if(fault==='wrong-units')f.s.overrides.set(key(f.xi.core,'decimals'),6);
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data.xi).toBeUndefined();expect(data.xiError).toContain('could not be verified');expect(data.liq?.balance).toBe(42n*E);
 });
 it('compares shared token runtime expectations independently for each deployment',async()=>{
  const f=fixture();f.xi.codeHashes.USDC=('0x'+'ff'.repeat(32)) as Hash;
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data.xi?.xi).toBe(20n*E);expect(data.xi?.cash).toBeUndefined();expect(data.liq?.earned).toBe(2n*U);
 });
 it('does not aggregate invalid deployment token addresses and retains the independent pool',async()=>{
  const f=fixture(),other=a(99);f.xi.iAERO=other;
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data.xi).toBeUndefined();expect(data.liq?.balance).toBe(42n*E);expect(f.requests.some(r=>r.request.address===other)).toBe(false);
 });
 it('does not let missing configurations hide canonical wallet balances or manufacture pool positions',async()=>{
  const f=fixture(),data=await readCurrentPositions(f.client,{xiError:'Staking config unavailable'},user);
  expect(data.wallet.amounts.iaero).toBe(100n*E);expect(data.xi).toBeUndefined();expect(data.liq).toBeUndefined();expect(data.xiError).toBe('Staking config unavailable');
 });
 it.each(['chain','old','future','zero-hash'])('rejects an invalid %s frame before codes or aggregates',async fault=>{
  const f=fixture();if(fault==='chain')f.s.chain=1;if(fault==='old')f.header.timestamp-=121n;if(fault==='future')f.header.timestamp+=63n;if(fault==='zero-hash')f.header.hash=('0x'+'00'.repeat(32)) as Hash;
  await expect(readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user)).rejects.toThrow();expect(f.client.multicall).not.toHaveBeenCalled();expect(f.client.getBytecode).not.toHaveBeenCalled();
 });
 it('publishes no partial result if the canonical frame changes after MC1',async()=>{
  const f=fixture(),progress=vi.fn();f.s.reorgAtCheck=1;
  await expect(readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user,progress)).rejects.toBeInstanceOf(DisplaySnapshotChanged);expect(progress).not.toHaveBeenCalled();
 });
 it('throws a typed reorg error after the partial stage instead of returning an old final snapshot',async()=>{
  const f=fixture(),progress=vi.fn(()=>{f.s.reorgAtCheck=f.s.pinnedChecks+1;});
  await expect(readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user,progress)).rejects.toBeInstanceOf(DisplaySnapshotChanged);expect(progress).toHaveBeenCalledTimes(1);
 });
 it('does not cache a frame or proofs across subsequent reads',async()=>{
  const f=fixture();f.s.shares=0n;await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(f.client.getChainId).toHaveBeenCalledTimes(2);expect(f.client.multicall).toHaveBeenCalledTimes(2);expect(f.client.getBytecode).toHaveBeenCalledTimes(14);
 });
});

describe('checked direct-reader fallback',()=>{
 it('publishes healthy wallet and LIQ independently while the fallback aXi preview is held',async()=>{
  const f=fixture(),seen:CurrentPositions[]=[];delete f.client.multicall;
  let release!:()=>void,ready!:()=>void;f.s.previewGate=new Promise<void>(r=>release=r);
  const partial=new Promise<void>(r=>ready=r);let done=false;
  const pending=readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user,p=>{
   seen.push(p);if(p.wallet.amounts.iaero===100n*E&&p.liq?.balance===42n*E)ready();
  }).then(value=>{done=true;return value;});
  await partial;
  expect(done).toBe(false);const first=seen.find(p=>p.wallet.amounts.iaero===100n*E&&p.liq?.balance===42n*E)!;
  expect(first.xi?.axiPrincipal).toBeUndefined();expect(first.at).toBe(Number(f.header.timestamp)*1000);
  f.advance(90000);release();const full=await pending;
  expect(full.xi?.axiPrincipal).toBe(11n*E+1n);expect(full.liq?.balance).toBe(42n*E);expect(full.wallet.amounts.iaero).toBe(100n*E);
  expect(full.at).toBe(first.at);expect(first.xi?.axiPrincipal).toBeUndefined();
  expect(seen.every(p=>p.at===first.at&&p.block===123n&&p.blockHash===hash)).toBe(true);
 });
 it('invalidates fallback progress on a canonical change and never lets a held sibling republish',async()=>{
  const f=fixture(),seen:CurrentPositions[]=[];delete f.client.multicall;
  let releasePreview!:()=>void,releaseWallet!:()=>void,releaseLiq!:()=>void,previewStarted!:()=>void,progressed!:()=>void;
  f.s.previewGate=new Promise<void>(r=>releasePreview=r);
  const walletGate=new Promise<void>(r=>releaseWallet=r),liqGate=new Promise<void>(r=>releaseLiq=r);
  const previewEntered=new Promise<void>(r=>previewStarted=r),progressEntered=new Promise<void>(r=>progressed=r);
  const original=f.client.readContract.getMockImplementation()!;
  f.client.readContract.mockImplementation(async(q:any)=>{
   if(q.functionName==='previewRedeem')previewStarted();
   if(q.address.toLowerCase()===f.liq.core.toLowerCase()&&q.functionName==='unlockTime')await liqGate;
   return original(q);
  });
  f.client.getBalance.mockImplementation(async()=>{await walletGate;return 4n*10n**15n;});
  const pending=readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user,p=>{
   seen.push(p);f.s.reorgAtCheck=f.s.pinnedChecks+1;progressed();
  });
  const rejected=expect(pending).rejects.toBeInstanceOf(DisplaySnapshotChanged);
  await previewEntered;releaseWallet();await progressEntered;releaseLiq();await rejected;
  const count=seen.length;expect(count).toBeGreaterThan(0);
  // A later matching header cannot revive the rejected frame's Xi completion.
  f.s.reorgAtCheck=Infinity;releasePreview();await new Promise(resolve=>setTimeout(resolve,20));
  expect(seen).toHaveLength(count);
 });
 it.each(['missing','wrong-code','code-outage','unavailable','incomplete','malformed'])('keeps independently healthy positions when Multicall is %s',async fault=>{
  const f=fixture();if(fault==='missing')delete f.client.multicall;if(fault==='wrong-code')f.codes.set(multicallRuntime.address.toLowerCase(),'0x6000');
  if(fault==='code-outage')f.s.codeFailures.add(multicallRuntime.address.toLowerCase());if(fault==='unavailable')f.s.aggregate='throws';if(fault==='incomplete')f.s.aggregate='incomplete';if(fault==='malformed')f.s.aggregate='malformed';
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data).toMatchObject({at:Number(f.header.timestamp)*1000,xi:{xi:20n*E,axiPrincipal:11n*E+1n,cash:3n*U,exitCash:U},liq:{balance:42n*E,earned:2n*U},wallet:{amounts:{iaero:100n*E,liq:70n*E}}});
  expect(f.requests.every(r=>r.request.blockNumber===123n)).toBe(true);
  expect(f.requests.some(r=>r.request.address.toLowerCase()===registry.legacy.epochDistributor.toLowerCase())).toBe(false);
  if(fault==='wrong-code'||fault==='code-outage')expect(f.client.multicall).not.toHaveBeenCalled();
 });
 it('retains LIQ and wallet amounts after direct Xi proof failure',async()=>{
  const f=fixture();delete f.client.multicall;f.codes.set(f.xi.core.toLowerCase(),'0x6000');
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data.xi).toBeUndefined();expect(data.xiError).toBeTruthy();expect(data.liq?.balance).toBe(42n*E);expect(data.wallet.amounts.iaero).toBe(100n*E);
 });
 it('keeps LIQ principal with unknown earned cash when direct USDC proof fails',async()=>{
  const f=fixture();delete f.client.multicall;f.codes.set(f.xi.USDC.toLowerCase(),'0x6000');
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data.liq?.balance).toBe(42n*E);expect(data.liq?.earned).toBeUndefined();expect(data.xi?.xi).toBe(20n*E);expect(data.xi?.cash).toBeUndefined();
 });
 it('never swallows a fallback canonical reorg as a partial pool outage',async()=>{
  const f=fixture(),progress=vi.fn();delete f.client.multicall;f.s.reorgAtCheck=1;
  await expect(readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user,progress)).rejects.toBeInstanceOf(DisplaySnapshotChanged);expect(progress).not.toHaveBeenCalled();
 });
 it('propagates an all-read transport cause without publishing a fresh empty frame',async()=>{
  const f=fixture(),progress=vi.fn(),down=Object.assign(Error('Transport unavailable'),{name:'HttpRequestError'});
  f.client.multicall.mockRejectedValue(down);f.client.readContract.mockRejectedValue(down);f.client.getBalance.mockRejectedValue(down);
  const job=readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user,progress);
  await expect(job).rejects.toMatchObject({message:'Current position reads are temporarily unavailable.',cause:down});expect(progress).not.toHaveBeenCalled();
 });
});

// Release A, item 5: the conversion price joins the one aggregate, and the
// final frame carries the aXiAERO facts only when the vault and USDC proofs hold.
describe('aXiAERO facts on the shared frame',()=>{
 it('adds previewRedeem(1e18) to the one aggregate and carries the facts on the final result only',async()=>{
  const f=fixture(),progress:CurrentPositions[]=[];
  const full=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user,p=>progress.push(p));
  expect(f.client.multicall).toHaveBeenCalledTimes(1);
  expect(f.client.multicall.mock.calls[0][0].contracts.filter((c:any)=>c.functionName==='previewRedeem').map((c:any)=>c.args)).toEqual([[E]]);
  expect(full.axiaero).toEqual({perShare:[2n*E+3n,4n*U/10n],shares:5n*E,receipts:11n*E+1n,usdc:2n*U+1n});
  expect(progress[0].axiaero).toBeUndefined();
 });
 it.each([
  ['USDC code differs',(f:any)=>f.codes.set(f.xi.USDC.toLowerCase(),'0x6000')],
  ['USDC units differ',(f:any)=>f.s.overrides.set(key(f.xi.USDC,'decimals'),18)],
  ['the vault runtime differs',(f:any)=>f.codes.set(f.xi.vault.toLowerCase(),'0x6000')],
  ['a vault link differs',(f:any)=>f.s.overrides.set(key(f.xi.vault,'stream'),a(9))],
 ])('carries no aXiAERO facts when %s',async(_name,change)=>{
  const f=fixture();change(f);const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data.axiaero).toBeUndefined();
 });
 it('keeps a failed conversion price or account preview unknown, never zero',async()=>{
  const f=fixture();f.s.overrides.set(key(f.xi.vault,'previewRedeem'),undefined);f.s.failures.add(key(f.xi.vault,'previewRedeem'));
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data.axiaero).toEqual({perShare:undefined,shares:5n*E,receipts:undefined,usdc:undefined});
 });
});

// 17 Nov 2026: the Portfolio's next-72-hours USDC figure needs LIQ's stream
// facts from the same pinned, header-checked frame as the balance it applies to.
describe('LIQ USDC stream facts on the shared frame',()=>{
 const streamCalls=(f:ReturnType<typeof fixture>)=>f.requests.filter(r=>r.request.address.toLowerCase()===f.liq.core.toLowerCase()&&['rewardRate','periodFinish','PRECISION'].includes(r.request.functionName));
 it('reads rewardRate, periodFinish and PRECISION inside the one aggregate, adding no error',async()=>{
  const f=fixture();f.s.overrides.set(key(f.liq.core,'rewardRate'),935n*10n**30n);f.s.overrides.set(key(f.liq.core,'periodFinish'),f.header.timestamp+3600n);
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data.liq).toMatchObject({balance:42n*E,total:1000n*E,earned:2n*U,rewardRate:935n*10n**30n,periodFinish:f.header.timestamp+3600n,precision:10n**30n,timestamp:f.header.timestamp,errors:[]});
  expect(data.errors).toEqual([]);expect(f.client.multicall).toHaveBeenCalledTimes(1);
  expect(streamCalls(f).map(r=>[r.origin,r.request.functionName,r.request.blockNumber])).toEqual([['aggregate','rewardRate',123n],['aggregate','periodFinish',123n],['aggregate','PRECISION',123n]]);
 });
 it('leaves a failed stream getter unknown, with the balance and errors unchanged',async()=>{
  const f=fixture();f.s.failures.add(key(f.liq.core,'rewardRate'));
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data.liq?.rewardRate).toBeUndefined();expect(data.liq?.periodFinish).toBe(f.header.timestamp+604700n);
  expect(data.liq).toMatchObject({balance:42n*E,earned:2n*U,errors:[]});expect(data.errors).toEqual([]);
 });
 it('counts no stream facts without verified 6-decimal USDC',async()=>{
  const f=fixture();f.s.overrides.set(key(f.xi.USDC,'decimals'),18);
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data.liq).toMatchObject({balance:42n*E,rewardRate:undefined,periodFinish:undefined,precision:undefined});
 });
 it('reads the same facts at the frame block when the aggregator is unavailable',async()=>{
  const f=fixture();delete f.client.multicall;
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data.liq).toMatchObject({balance:42n*E,total:1000n*E,earned:2n*U,rewardRate:7n,periodFinish:f.header.timestamp+604700n,precision:10n**30n,errors:[]});
  expect(streamCalls(f).map(r=>[r.origin,r.request.functionName,r.request.blockNumber])).toEqual([['direct','rewardRate',123n],['direct','periodFinish',123n],['direct','PRECISION',123n]]);
 });
 it('keeps fallback stream failures unknown and out of the LIQ errors',async()=>{
  const f=fixture();delete f.client.multicall;f.s.failures.add(key(f.liq.core,'periodFinish'));
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq:f.liq},user);
  expect(data.liq).toMatchObject({rewardRate:7n,precision:10n**30n,earned:2n*U});expect(data.liq?.periodFinish).toBeUndefined();
  expect(data.liq?.errors).toEqual([]);
 });
});

// Production config switched to the reviewed V4 converter while preserving the
// same LIQ/USDC staking core. Every shared display path must accept that binding.
describe('reviewed LIQ V4 current positions',()=>{
 const deployment=()=>structuredClone(liqV4Runtime.deployment) as LiqDeployment;
 it.each(['healthy','throws'] as const)('reads V4 principal, rewards, unlock and stream facts with aggregate %s',async aggregate=>{
  const f=fixture();f.s.aggregate=aggregate;const liq=deployment();
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq},user);
  expect(data.liqError).toBeUndefined();
  expect(data.liqDeployment).toEqual(liq);
  expect(data.liq).toMatchObject({balance:42n*E,wallet:70n*E,earned:2n*U,unlockTime:f.header.timestamp+604800n,total:1000n*E,stakeReady:true,rewardRate:7n,periodFinish:f.header.timestamp+604700n,precision:10n**30n,errors:[]});
  expect(data.xi?.cash).toBe(3n*U);
  expect(f.requests.filter(r=>r.request.address.toLowerCase()===liq.core.toLowerCase()).every(r=>r.request.blockNumber===f.header.number)).toBe(true);
 });
 it.each(['healthy','throws'] as const)('keeps V4 principal readable during a USDC reward outage with aggregate %s',async aggregate=>{
  const f=fixture();f.s.aggregate=aggregate;const liq=deployment();f.s.failures.add(key(liq.core,'earned'));
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq},user);
  expect(data.liqError).toBeUndefined();expect(data.liq?.balance).toBe(42n*E);expect(data.liq?.earned).toBeUndefined();
  expect(data.liq?.errors).toContain('USDC rewards could not be read. Your LIQ withdrawal remains separate.');
 });
 it.each(['healthy','throws'] as const)('refuses a mismatched V4 core runtime with aggregate %s',async aggregate=>{
  const f=fixture();f.s.aggregate=aggregate;const liq=deployment();f.codes.set(liq.core.toLowerCase(),'0x6000');
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq},user);
  expect(data.liq).toBeUndefined();expect(data.liqError).toBe('Current LIQ staking principal could not be verified.');
  expect(data.xi?.cash).toBe(3n*U);
 });
 it('keeps a verified zero V4 position distinct from a failed read',async()=>{
  const f=fixture(),liq=deployment();for(const fn of ['balanceOf','unlockTime','earned'])f.s.overrides.set(key(liq.core,fn),0n);
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq},user);
  expect(data.liq).toMatchObject({balance:0n,unlockTime:0n,earned:0n});expect(data.liqError).toBeUndefined();
 });
 it('does not admit an unsupported future LIQ version',async()=>{
  const f=fixture(),liq={...deployment(),version:5} as unknown as LiqDeployment;
  const data=await readCurrentPositions(f.client,{xi:f.xi,liq},user);
  expect(data.liq).toBeUndefined();expect(data.liqError).toBe('Current LIQ staking principal could not be verified.');
 });
});
