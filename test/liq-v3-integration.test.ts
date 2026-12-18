import {afterEach,describe,it,expect,vi} from 'vitest';
import {decodeFunctionData,type Address,type EIP1193Provider} from 'viem';
import runtime from './fixtures/liq-v3-runtime.json';
import {executeLiveAction} from '../src/live/client';
import {initialLiveState,liveReason} from '../src/live/types';
import {LIQ_CORE_ABI,type LiqDeployment} from '../src/protocol/liq-v3-deployment';
import {pendingTransaction} from '../src/protocol/pendingTransaction';

const d=runtime.deployment as LiqDeployment,user=('0x'+'11'.repeat(20)) as Address,other=('0x'+'22'.repeat(20)) as Address,E=10n**18n,hash=('0x'+'ab'.repeat(32)) as `0x${string}`;
afterEach(()=>vi.unstubAllGlobals());
function fixture(){
 const storage=new Map<string,string>(),events=new EventTarget();
 vi.stubGlobal('window',{localStorage:{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v),removeItem:(k:string)=>storage.delete(k)},dispatchEvent:(e:Event)=>events.dispatchEvent(e)});
 vi.stubGlobal('navigator',{locks:{request:async(_n:string,_o:unknown,run:(lock:object)=>unknown)=>run({name:'test'})}});
 let account=user;
 const request=vi.fn(async({method}:any)=>{if(method==='eth_accounts')return [account];if(method==='eth_chainId')return '0x2105';if(method==='eth_sendTransaction')return hash;throw Error('Unexpected wallet method '+method);});
 const client={getChainId:vi.fn(async()=>8453),getBlock:vi.fn(async()=>({number:100n,hash:'0x'+'cc'.repeat(32),timestamp:BigInt(Math.floor(Date.now()/1000))})),getBytecode:vi.fn(async({address}:any)=>(runtime.codes as Record<string,string>)[address.toLowerCase()]??'0x'),
  readContract:vi.fn(async({address,functionName:fn}:any)=>{if(address.toLowerCase()!==d.core.toLowerCase())throw Error('Unexpected non-core read');if(fn==='stakingToken')return d.LIQ;if(fn==='rewardToken')return d.USDC;if(fn==='LOCK_PERIOD')return 604800n;if(fn==='balanceOf')return 10n*E;if(fn==='unlockTime')return 0n;if(fn==='earned')return 3_000_000n;throw Error('Unexpected core read '+fn);}),
  simulateContract:vi.fn(async(r:any)=>({request:r})),waitForTransactionReceipt:vi.fn(async()=>({status:'success',transactionHash:hash})),getTransactionReceipt:vi.fn(async()=>{throw Error('No old receipt');})} as any;
 const state={...initialLiveState(),address:user,chainId:8453,error:'Legacy /api/contracts failed'};
 const context={client,state,provider:{request} as unknown as EIP1193Provider,onBroadcast:vi.fn(),onConfirmed:vi.fn(),canContinue:()=>true};
 const action=(kind:'liqV3Withdraw'|'liqV3Claim')=>({kind,amount:kind==='liqV3Claim'?3_000_000n:E,liqDeployment:d,title:'Reviewed LIQ action',description:'',source:'LIQ staking',target:'Wallet',approval:false,tokenSymbol:kind==='liqV3Claim'?'USDC':'LIQ',tokenDecimals:kind==='liqV3Claim'?6:18});
 return {context,state,client,request,action,changeAccount:()=>{account=other;}};
}

describe('LIQKU-M02: actual transaction dispatcher during a legacy bootstrap outage',()=>{
 it.each(['liqV3Withdraw','liqV3Claim'] as const)('%s reaches a simulated and journaled wallet request without boot and despite legacy error',async kind=>{
  const f=fixture();expect(f.state.boot).toBeUndefined();expect(liveReason(kind,f.state,true)).toBeUndefined();
  const result=await executeLiveAction({...f.context,action:f.action(kind)});expect(result.hashes).toEqual([hash]);
  expect(f.client.simulateContract).toHaveBeenCalledOnce();
  const sent=f.request.mock.calls.filter(([r])=>r.method==='eth_sendTransaction');expect(sent).toHaveLength(1);
  const tx=(sent[0]![0] as any).params[0];expect(tx.to.toLowerCase()).toBe(d.core.toLowerCase());
  const decoded=decodeFunctionData({abi:LIQ_CORE_ABI,data:tx.data});expect(decoded.functionName).toBe(kind==='liqV3Claim'?'getReward':'withdraw');
  expect(f.context.onConfirmed).toHaveBeenCalledOnce();expect(pendingTransaction(8453,user)).toBeNull();
 });
 it('keeps legacy-dependent writes blocked during that same outage',()=>{const f=fixture();expect(liveReason('legacyWithdraw',f.state,true)).toContain('verified Base');});
 it('still refuses the wrong chain or a disconnected wallet',()=>{const f=fixture();expect(liveReason('liqV3Withdraw',{...f.state,chainId:1},true)).toContain('Base');expect(liveReason('liqV3Claim',{...f.state,address:undefined},false)).toContain('Connect');});
 it('does not bypass V3 runtime verification',async()=>{const f=fixture();f.client.getBytecode.mockResolvedValue('0x6000');await expect(executeLiveAction({...f.context,action:f.action('liqV3Withdraw')})).rejects.toThrow('runtime');expect(f.client.simulateContract).not.toHaveBeenCalled();expect(f.request.mock.calls.some(([r])=>r.method==='eth_sendTransaction')).toBe(false);});
 it('rechecks wallet identity after simulation',async()=>{const f=fixture();f.client.simulateContract.mockImplementation(async(r:any)=>{f.changeAccount();return {request:r};});await expect(executeLiveAction({...f.context,action:f.action('liqV3Withdraw')})).rejects.toThrow('changed');expect(f.request.mock.calls.some(([r])=>r.method==='eth_sendTransaction')).toBe(false);});
 it('does not submit after a reverting simulation',async()=>{const f=fixture();f.client.simulateContract.mockRejectedValue(Error('Simulation reverted'));await expect(executeLiveAction({...f.context,action:f.action('liqV3Claim')})).rejects.toThrow('reverted');expect(f.request.mock.calls.some(([r])=>r.method==='eth_sendTransaction')).toBe(false);});
 it('retains the pending transaction guard',async()=>{const f=fixture();window.localStorage.setItem('saero:pending:8453:'+user.toLowerCase(),JSON.stringify({version:1,attempt:'previous',chainId:8453,user,to:d.core,action:'withdraw',hash}));await expect(executeLiveAction({...f.context,action:f.action('liqV3Withdraw')})).rejects.toThrow('unresolved');expect(f.request.mock.calls.some(([r])=>r.method==='eth_sendTransaction')).toBe(false);});
});
