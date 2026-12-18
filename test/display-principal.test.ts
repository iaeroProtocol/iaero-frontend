import {afterEach,expect,it,vi} from 'vitest';
import {keccak256,parseAbi,type Address} from 'viem';
import {displayReadScope,DisplaySnapshotChanged} from '../src/live/display-read-scope';
import {readXiDisplay} from '../src/live/xiaero-display';
import type {XiDeployment,XiSnapshot} from '../src/live/xiaero-client';
const a=(n:number)=>('0x'+n.toString(16).padStart(40,'0')) as Address,hash='0x'+'ab'.repeat(32),code='0x6001',E=10n**18n;
function fixture(){
 let now=Date.parse('2026-11-06T12:00:00Z');vi.spyOn(Date,'now').mockImplementation(()=>now);
 const names=['core','vault','converter','policy','oracle','iAERO','USDC','owner'] as const;
 const d={version:1,enabled:true,chainId:8453,...Object.fromEntries(names.map((n,i)=>[n,a(i+1)])),codeHashes:Object.fromEntries(names.slice(0,7).map(n=>[n,keccak256(code)]))} as XiDeployment;
 const legacy:any={iAERO:d.iAERO,USDC:d.USDC,epochDistributor:a(20),stiAERO:a(21),autoVault:a(22)};
 const s={chain:8453,reorg:false,wrongCore:false,wrongVault:false,legacyLinks:true,reward:undefined as Promise<bigint>|undefined,legacyGate:undefined as Promise<void>|undefined};
 const header={number:123n,hash,timestamp:BigInt(now/1000-2)};
 const client:any={
  getChainId:vi.fn(async()=>s.chain),
  getBlock:vi.fn(async(p:any)=>({...header,hash:p&&s.reorg?'0x'+'cd'.repeat(32):header.hash})),
  getBytecode:vi.fn(async(p:any)=>s.wrongCore&&p.address===d.core||s.wrongVault&&p.address===d.vault?'0x6002':code),
  readContract:vi.fn(async(p:any)=>{
   const at=p.address,n=p.functionName;
   if(n==='decimals')return at===d.USDC?6:18;
   if(n==='stakingToken'||n==='iAERO')return d.iAERO;
   if(n==='rewardToken'||n==='USDC')return d.USDC;
   if(n==='stream'||n==='receipt')return d.core;
   if(n==='receiptToken'){await s.legacyGate;return s.legacyLinks?legacy.stiAERO:a(99);}
   if(n==='epochDist')return legacy.epochDistributor;
   if(n==='balanceOf')return at===d.iAERO?100n*E:at===d.core?20n*E:at===d.vault?5n*E:at===legacy.epochDistributor?7n*E:200000000n;
   if(n==='sharesOf')return 3n*E;if(n==='previewRedeem')return[p.args[0]*2n,1000000n];
   if(n==='paused')return false;if(n==='earned')return s.reward??2000000n;
   if(n==='claimableUSDC')return 1000000n;if(n==='totalSupply')return 1000n*E;
   if(n==='PRECISION')return 10n**30n;
   if(['lastNotifiedAt','periodFinish','rewardRate'].includes(n))return 0n;
   throw Error('Unexpected getter '+n);
  })
 };
 return{client,d,legacy,s,header,advance:(ms:number)=>now+=ms};
}
afterEach(()=>vi.restoreAllMocks());
it('skips all legacy dependencies in current-only views while retaining current cash and exit credit',async()=>{
 const f=fixture(),seen:XiSnapshot[]=[];f.s.legacyGate=new Promise<void>(()=>{});
 const result=await readXiDisplay(f.client,f.d,a(100),f.legacy,p=>seen.push(p),{includeLegacy:false});
 expect(result).toMatchObject({iaero:100n*E,xi:20n*E,axiPrincipal:10n*E,cash:2000000n,exitCash:1000000n,legacyObserved:false});
 expect(seen[0]).toMatchObject({iaero:100n*E,xi:20n*E,axiPrincipal:10n*E});
 expect(f.client.readContract.mock.calls.some(([p]:any)=>[f.legacy.epochDistributor,f.legacy.autoVault].includes(p.address))).toBe(false);
 expect(f.client.getBytecode.mock.calls.some(([p]:any)=>[f.legacy.epochDistributor,f.legacy.stiAERO,f.legacy.autoVault].includes(p.address))).toBe(false);
});
it('reuses only pinned display getters and runtime proofs; canonical rechecks always hit the source',async()=>{
 const f=fixture(),scope=await displayReadScope(f.client),abi=parseAbi(['function balanceOf(address) view returns(uint256)']);
 const q:any={address:f.d.iAERO,abi,functionName:'balanceOf',args:[a(100)],blockNumber:123n};
 expect(await Promise.all([scope.client.readContract(q),scope.client.readContract(q)])).toEqual([100n*E,100n*E]);
 expect(f.client.readContract).toHaveBeenCalledTimes(1);
 await scope.client.getBytecode({address:f.d.core,blockNumber:123n});await scope.client.getBytecode({address:f.d.core,blockNumber:123n});
 expect(f.client.getBytecode.mock.calls.filter(([p]:any)=>p.address===f.d.core)).toHaveLength(1);
 await scope.client.getBlock({blockNumber:123n});await scope.client.getBlock({blockNumber:123n});
 expect(f.client.getBlock).toHaveBeenCalledTimes(3);
 f.s.reorg=true;await expect(scope.client.getBlock({blockNumber:123n})).rejects.toBeInstanceOf(DisplaySnapshotChanged);
});
it.each(['chain','stale','future','hash'])('rejects an invalid %s header before display reads',async mode=>{
 const f=fixture();if(mode==='chain')f.s.chain=1;if(mode==='stale')f.header.timestamp-=121n;if(mode==='future')f.header.timestamp+=63n;if(mode==='hash')f.header.hash='0x'+'00'.repeat(32);
 await expect(displayReadScope(f.client)).rejects.toThrow();expect(f.client.readContract).not.toHaveBeenCalled();
});
it('rejects unpinned, account-specific and overridden calls',async()=>{
 const f=fixture(),scope=await displayReadScope(f.client),q:any={address:f.d.core,abi:[],functionName:'balanceOf'};
 for(const extra of [{},{blockNumber:124n},{blockNumber:123n,account:a(100)},{blockNumber:123n,stateOverride:[]}]){
  expect(()=>scope.client.readContract({...q,...extra})).toThrow();
 }
 expect(f.client.readContract).not.toHaveBeenCalled();
});
it('shows xi and underlying aXi principal while legacy and reward reads are still held',async()=>{
 const f=fixture(),seen:XiSnapshot[]=[];let release!:()=>void,started!:()=>void;
 const entered=new Promise<void>(r=>started=r);f.s.legacyGate=new Promise<void>(r=>release=r);
 const job=readXiDisplay(f.client,f.d,a(100),f.legacy,s=>{seen.push(s);started();});await entered;
 expect(seen[0]).toMatchObject({iaero:100n*E,xi:20n*E,axi:5n*E,axiPrincipal:10n*E,legacyObserved:false,block:123n,at:Number(f.header.timestamp)*1000});
 expect(f.client.readContract.mock.calls.some(([p]:any)=>p.functionName==='earned')).toBe(false);
 release();const full=await job;
 expect(seen.at(-1)).toMatchObject({legacyObserved:true,legacyPrincipal:7n*E,legacyAutoShares:3n*E});
 expect(full).toMatchObject({iaero:100n*E,xi:20n*E,axiPrincipal:10n*E,legacyPrincipal:7n*E,legacyAutoShares:3n*E,cash:2000000n});
 expect(f.client.readContract.mock.calls.every(([p]:any)=>p.blockNumber===123n)).toBe(true);
});
it('does not extend the deadline when reward reads complete late',async()=>{
 const f=fixture();let release!:(n:bigint)=>void,entered!:()=>void;
 const started=new Promise<void>(r=>entered=r);f.s.reward=new Promise<bigint>(r=>release=r);
 const read=f.client.readContract.getMockImplementation()!;
 f.client.readContract.mockImplementation((p:any)=>{if(p.functionName==='earned')entered();return read(p);});
 const job=readXiDisplay(f.client,f.d,a(100),f.legacy,()=>{});await started;f.advance(90000);release(1n);
 expect((await job).at).toBe(Number(f.header.timestamp)*1000);
});
it('publishes nothing after a wrong core runtime',async()=>{
 const f=fixture(),emit=vi.fn();f.s.wrongCore=true;
 await expect(readXiDisplay(f.client,f.d,a(100),f.legacy,emit)).rejects.toThrow('runtime');expect(emit).not.toHaveBeenCalled();
});
it('keeps a failed vault underlying unknown instead of inventing zero',async()=>{
 const f=fixture(),seen:XiSnapshot[]=[];f.s.wrongVault=true;
 const full=await readXiDisplay(f.client,f.d,a(100),f.legacy,s=>seen.push(s));
 expect(seen[0].axiPrincipal).toBeUndefined();expect(seen[0].verificationErrors?.length).toBeGreaterThan(0);
 expect(full.xi).toBe(20n*E);expect(full.axiPrincipal).toBeUndefined();
});
it('excludes legacy amounts after a failed token link proof',async()=>{
 const f=fixture(),seen:XiSnapshot[]=[];f.s.legacyLinks=false;
 const full=await readXiDisplay(f.client,f.d,a(100),f.legacy,s=>seen.push(s));
 expect(seen.at(-1)?.verificationErrors).toContain('Previous principal verification is unavailable.');
 expect(full.legacyObserved).toBe(false);expect(full.legacyPrincipal).toBeUndefined();
});
it('throws after a reorg between principal stages',async()=>{
 const f=fixture(),seen:XiSnapshot[]=[];
 await expect(readXiDisplay(f.client,f.d,a(100),f.legacy,s=>{seen.push(s);f.s.reorg=true;})).rejects.toBeInstanceOf(DisplaySnapshotChanged);
 expect(seen).toHaveLength(1);
});
