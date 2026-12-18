import {describe,it,expect,vi} from 'vitest';
import {getAddress} from 'viem';
import runtime from './fixtures/liq-v3-runtime.json';
import {parseLiqDeployment,verifyLiqCore,type LiqDeployment} from '../src/protocol/liq-v3-deployment';
import {executeLiqV3,readLiqV3,readLiqV3Principal,fetchLiqDeployment} from '../src/live/liq-v3';
const E=10n**18n,d=runtime.deployment as LiqDeployment,user=getAddress('0x'+'11'.repeat(20)),hash=('0x'+'ab'.repeat(32)) as `0x${string}`;
function fixture(){let allowance=0n,paused=false,rewardsDown=false,walletChanged=false;
 const read=vi.fn(async({address,functionName:fn,args=[]}:any)=>{
  if(fn==='stakingToken')return d.LIQ;if(fn==='rewardToken'||fn==='USDC')return d.USDC;if(fn==='LOCK_PERIOD')return 604800n;
  if(fn==='balanceOf')return address.toLowerCase()===d.LIQ.toLowerCase()?100n*E:20n*E;
  if(fn==='unlockTime')return 0n;if(fn==='earned'){if(rewardsDown)throw Error('USDC read unavailable');return 5_000_000n;}if(fn==='paused')return paused;if(fn==='totalStaked')return 1000n*E;if(fn==='allowance')return allowance;
  if(fn==='owner')return d.owner;if(fn==='pendingOwner')return '0x'+'00'.repeat(20);if(fn==='staking')return d.core;if(fn==='WETH')return d.WETH;if(fn==='swapPolicy')return d.policy;if(fn==='retiredReserve'||fn==='liqReserve'||fn==='treasury')return d.owner;
  if(fn==='converter')return d.converter;if(fn==='harvester')return d.harvester;if(fn==='treasuryDistributor')return d.router;if(fn==='bootstrap')return false;if(['requireOracle','allowed','allowedFunders','rewardNotifiers','keepers'].includes(fn))return true;
  throw Error('Unexpected read '+fn);
 });
 const block={number:100n,hash:'0x'+'cc'.repeat(32),timestamp:BigInt(Math.floor(Date.now()/1000))};
 const client={getChainId:async()=>8453,getBlock:vi.fn(async()=>block),getBytecode:vi.fn(async({address}:any)=>(runtime.codes as Record<string,string>)[address.toLowerCase()]??'0x'),readContract:read} as any;
 const send=vi.fn(async(_to:any,_abi:any,fn:string,args:readonly any[]=[])=>{if(fn==='approve')allowance=args[1];return hash;});
 const context={client,state:{address:user,chainId:8453},canContinue:()=>!walletChanged} as any;
 return {client,context,read,send,pause:()=>{paused=true;},rewardsDown:()=>{rewardsDown=true;},changeWallet:()=>{walletChanged=true;},setAllowance:(v:bigint)=>{allowance=v;}};
}
const action=(kind:string,amount=E)=>({kind,amount,liqDeployment:d} as any);
describe('LIQ V3 separate principal and USDC',()=>{
 // Release B, B2: each step's checks read at the block its verification proved.
 it('reads the stake and claim checks at the verified block',async()=>{
  const f=fixture();await executeLiqV3(f.context,action('liqV3Stake'),f.send);expect(f.send.mock.calls.map(c=>c[2])).toEqual(['approve','stake']);
  expect(f.read.mock.calls.filter(([r])=>r.blockNumber!==100n)).toEqual([]);
  expect(f.read.mock.calls.filter(([r])=>['allowance','balanceOf'].includes(r.functionName)&&r.address.toLowerCase()===d.LIQ.toLowerCase()).length).toBe(3);
  const g=fixture();await executeLiqV3(g.context,action('liqV3Claim'),g.send);expect(g.read.mock.calls.filter(([r])=>r.blockNumber!==100n)).toEqual([]);
 });
 it('reads a new-pool summary without funding-route, reward, wallet or legacy scans',async()=>{
  const f=fixture(),p=await readLiqV3Principal(f.client,d,user,true);
  expect(p).toMatchObject({balance:20n*E,unlockTime:0n,paused:false,block:100n});
  expect(p.earned).toBeUndefined();expect(p.wallet).toBeUndefined();expect(p.total).toBeUndefined();
  expect(f.read.mock.calls.every(([r])=>r.address.toLowerCase()===d.core.toLowerCase())).toBe(true);
  expect(f.read.mock.calls.some(([r])=>['earned','owner','treasuryDistributor','totalStaked','rewardNotifiers'].includes(r.functionName))).toBe(false);
 });
 it('rechecks the pinned summary header after its balance getters',async()=>{
  const f=fixture(),original=f.client.getBlock.getMockImplementation();let calls=0;
  f.client.getBlock.mockImplementation(async()=>{const b=await original();return ++calls===3?{...b,hash:'0x'+'dd'.repeat(32)}:b;});
  await expect(readLiqV3Principal(f.client,d,user,true)).rejects.toThrow('snapshot changed');
 });
 it('keeps display readiness separate from the fresh funding gate before approval',async()=>{
  const f=fixture(),base=f.read.getMockImplementation()!;
  f.read.mockImplementation(async r=>r.address.toLowerCase()===d.converter.toLowerCase()&&r.functionName==='paused'?true:base(r));
  expect(await readLiqV3(f.client,d,user)).toMatchObject({balance:20n*E,stakeReady:true});
  await expect(executeLiqV3(f.context,action('liqV3Stake'),f.send)).rejects.toThrow('paused');expect(f.send).not.toHaveBeenCalled();
 });
 it('keeps staging disabled and pins the approved address/runtime/source binding',async()=>{expect(parseLiqDeployment({...d,enabled:false})).toBeNull();expect(()=>parseLiqDeployment({...d,core:user})).toThrow();expect(()=>parseLiqDeployment({...d,sourceSHA256:'0'.repeat(64)})).toThrow();expect(()=>parseLiqDeployment({...d,codeHashes:{...d.codeHashes,core:'0x'+'00'.repeat(32)}})).toThrow();expect(await fetchLiqDeployment(async()=>({ok:true,json:async()=>({deployment:{...d,enabled:false}})}) as any)).toBeNull();});
 it('uses an exact allowance and rechecks the funding path after approval',async()=>{const f=fixture();f.setAllowance(1n);await executeLiqV3(f.context,action('liqV3Stake',3n*E),f.send);expect(f.send.mock.calls.map(c=>[c[2],c[3]])).toEqual([['approve',[d.core,0n]],['approve',[d.core,3n*E]],['stake',[3n*E]]]);});
 it('does not stake if the wallet changes after a completed approval',async()=>{const f=fixture();f.send.mockImplementation(async(_to:any,_abi:any,fn:string)=>{if(fn==='approve')f.changeWallet();return hash;});await expect(executeLiqV3(f.context,action('liqV3Stake'),f.send)).rejects.toThrow('Wallet or network');expect(f.send.mock.calls.some(c=>c[2]==='stake')).toBe(false);});
 it('refuses new stakes when the verified reward route is paused',async()=>{const f=fixture();f.pause();await expect(executeLiqV3(f.context,action('liqV3Stake'),f.send)).rejects.toThrow('paused');expect(f.send).not.toHaveBeenCalled();});
 it('allows principal-only withdrawal when rewards are unavailable and staking is paused',async()=>{const f=fixture();f.rewardsDown();f.pause();await executeLiqV3(f.context,action('liqV3Withdraw'),f.send);expect(f.send).toHaveBeenCalledWith(d.core,expect.anything(),'withdraw',[E]);expect(f.read.mock.calls.some(([r])=>['earned','paused','owner','treasuryDistributor'].includes(r.functionName))).toBe(false);});
 it('claims earned USDC with no unlock-time or remaining-stake requirement',async()=>{const f=fixture();await executeLiqV3(f.context,action('liqV3Claim'),f.send);expect(f.send).toHaveBeenCalledWith(d.core,expect.anything(),'getReward',[]);expect(f.read.mock.calls.some(([r])=>r.functionName==='unlockTime')).toBe(false);});
 it('rejects locked or excessive withdrawals before opening a wallet request',async()=>{const f=fixture(),base=f.read.getMockImplementation()!;f.read.mockImplementation(async r=>r.functionName==='unlockTime'?BigInt(Math.floor(Date.now()/1000)+3600):base(r));await expect(executeLiqV3(f.context,action('liqV3Withdraw'),f.send)).rejects.toThrow('seven-day');expect(f.send).not.toHaveBeenCalled();await expect(executeLiqV3(f.context,action('liqV3Withdraw',21n*E),f.send)).rejects.toThrow('balance changed');});
 it('refuses unexpected code or chain changes for every action',async()=>{const f=fixture();f.client.getBytecode.mockResolvedValue('0x6000');await expect(executeLiqV3(f.context,action('liqV3Withdraw'),f.send)).rejects.toThrow('runtime');expect(f.send).not.toHaveBeenCalled();f.client.getChainId=async()=>1;await expect(verifyLiqCore(f.client,d)).rejects.toThrow('Base');});
 it('shows principal before an optional USDC read completes, retaining unknown rewards as unknown',async()=>{const f=fixture();f.rewardsDown();const progress=vi.fn();const p=await readLiqV3(f.client,d,user,progress);expect(progress).toHaveBeenCalledWith(expect.objectContaining({balance:20n*E}));expect(p.balance).toBe(20n*E);expect(p.earned).toBeUndefined();expect(p.errors.join()).toContain('USDC');});
 it('stops after a confirmed step if the wallet identity changes',async()=>{const f=fixture();f.changeWallet();await expect(executeLiqV3(f.context,action('liqV3Withdraw'),f.send)).rejects.toThrow('Wallet or network');expect(f.send).not.toHaveBeenCalled();});
 it('refuses claims already settled in another window',async()=>{const f=fixture(),base=f.read.getMockImplementation()!;f.read.mockImplementation(async r=>r.functionName==='earned'?0n:base(r));await expect(executeLiqV3(f.context,action('liqV3Claim'),f.send)).rejects.toThrow('No USDC');expect(f.send).not.toHaveBeenCalled();});
});
