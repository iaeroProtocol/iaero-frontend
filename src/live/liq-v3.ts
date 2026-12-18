import {parseAbi,type Address,type Hash} from 'viem';
import {LIQ_CORE_ABI,parseLiqDeployment,verifyLiqCore,verifyLiqDeployment,type LiqDeployment} from '../protocol/liq-v3-deployment';
import type {Action} from '../domain';
import type {ExecutionContext} from './client';
const TOKEN=parseAbi(['function balanceOf(address) view returns(uint256)','function allowance(address,address) view returns(uint256)','function approve(address,uint256) returns(bool)']);
// USDC stream getters of the reviewed LIQStakingUSDC (rewardRate is PRECISION-scaled
// USDC units per second; PRECISION = 1e30). Display reads only; kept beside the
// front-end reader so the Pages worker's LIQ binding is unchanged.
export const LIQ_STREAM_ABI=parseAbi(['function rewardRate() view returns(uint256)','function periodFinish() view returns(uint256)','function rewardsDuration() view returns(uint256)','function PRECISION() view returns(uint256)']);
export const LIQ_STREAM_GETTERS=[['rewardRate','rewardRate'],['periodFinish','periodFinish'],['precision','PRECISION']] as const;
// rewardRate/periodFinish/precision: optional stream facts for display only, read
// at the same block as the balances. Missing stream facts never add an error here.
export type LiqV3Position={balance?:bigint;wallet?:bigint;earned?:bigint;total?:bigint;unlockTime?:bigint;rewardRate?:bigint;periodFinish?:bigint;precision?:bigint;timestamp:bigint;at:number;block?:bigint;blockHash?:Hash;paused?:boolean;stakeReady:boolean;errors:string[]};
export async function fetchLiqDeployment(fetcher:typeof fetch=fetch,signal?:AbortSignal):Promise<LiqDeployment|null>{
 const response=await fetcher('/liq-v3-config.json',{cache:'no-store',signal});if(!response.ok)throw Error('LIQ staking configuration is unavailable.');
 const body=await response.json();return parseLiqDeployment(body.deployment??body);
}
export async function readLiqV3Principal(client:any,d:LiqDeployment,user:Address,summaryOnly=false):Promise<LiqV3Position>{
 const block=await verifyLiqCore(client,d),read=(fn:string,args:unknown[]=[])=>client.readContract({address:d.core,abi:LIQ_CORE_ABI,functionName:fn,args,blockNumber:block.number});
 const p:LiqV3Position={timestamp:block.timestamp,at:Date.now(),block:block.number,blockHash:block.hash,stakeReady:false,errors:[]};
 const jobs=[['balance',()=>read('balanceOf',[user])],['wallet',()=>client.readContract({address:d.LIQ,abi:TOKEN,functionName:'balanceOf',args:[user],blockNumber:block.number})],['unlockTime',()=>read('unlockTime',[user])],['paused',()=>read('paused')],['total',()=>read('totalStaked')]] as const;
 await Promise.all(jobs.filter(([k])=>!summaryOnly||['balance','unlockTime','paused'].includes(k)).map(async([k,run])=>{try{const v=await run();if(k==='paused'?typeof v!=='boolean':typeof v!=='bigint'||v<0n)throw Error();(p as any)[k]=v;}catch{p.errors.push('LIQ '+k+' could not be read.');}}));
 const after=await client.getBlock({blockNumber:block.number});if(after.number!==block.number||after.hash!==block.hash)throw Error('LIQ snapshot changed');
 // This enables opening a review only. executeLiqV3 independently verifies
 // the complete current funding path before any approval and again after it.
 p.stakeReady=p.paused===false;return p;
}
export async function readLiqV3(client:any,d:LiqDeployment,user:Address,onPrincipal?:(p:LiqV3Position)=>void):Promise<LiqV3Position>{
 const p=await readLiqV3Principal(client,d,user);
 onPrincipal?.({...p,errors:[...p.errors]});
 await client.readContract({address:d.core,abi:LIQ_CORE_ABI,functionName:'earned',args:[user],blockNumber:p.block}).then((v:unknown)=>{if(typeof v!=='bigint'||v<0n)throw Error();p.earned=v;}).catch(()=>p.errors.push('USDC rewards could not be read. Your LIQ withdrawal remains separate.'));
 const after=await client.getBlock({blockNumber:p.block});if(after.number!==p.block||after.hash!==p.blockHash)throw Error('LIQ snapshot changed');return p;
}
type Send=(to:Address,abi:readonly unknown[],fn:string,args?:readonly unknown[])=>Promise<Hash>;
export async function executeLiqV3(context:ExecutionContext,action:Action,send:Send){
 const d=parseLiqDeployment(action.liqDeployment);if(!d)throw Error('New LIQ staking is not open.');
 const {client,state}=context,user=state.address;if(!user||state.chainId!==8453)throw Error('Connect your wallet on Base.');
 const keepGoing=()=>{if(context.canContinue&&!context.canContinue())throw Error('Wallet or network changed. Refresh before continuing.');};
 const hashes:Hash[]=[];const write=async(to:Address,abi:readonly unknown[],fn:string,args:readonly unknown[]=[])=>{keepGoing();const h=await send(to,abi,fn,args);hashes.push(h);keepGoing();};
 // [Release B, B2] Each step's checks read at the block its deployment
 // verification proved (after a confirmed step, through the receipt client's
 // anchor check), instead of proving a new head for every read.
 const stakeCheck=async()=>{keepGoing();const fresh=await verifyLiqDeployment(client,d);if(fresh.stakingPaused||fresh.converterPaused)throw Error('New LIQ deposits are paused.');const wallet=await client.readContract({address:d.LIQ,abi:TOKEN,functionName:'balanceOf',args:[user],blockNumber:fresh.block.number});if(action.amount<=0n||action.amount>wallet)throw Error('Your LIQ balance changed. Review the amount.');return fresh.block;};
 if(action.kind==='liqV3Stake'){
  const checked=await stakeCheck();const allowance=await client.readContract({address:d.LIQ,abi:TOKEN,functionName:'allowance',args:[user,d.core],blockNumber:checked.number});
  if(allowance<action.amount){if(allowance>0n)await write(d.LIQ,TOKEN,'approve',[d.core,0n]);await write(d.LIQ,TOKEN,'approve',[d.core,action.amount]);}
  await stakeCheck();await write(d.core,LIQ_CORE_ABI,'stake',[action.amount]);
 }else if(action.kind==='liqV3Withdraw'){
  const block=await verifyLiqCore(client,d);const [balance,unlock]=await Promise.all([client.readContract({address:d.core,abi:LIQ_CORE_ABI,functionName:'balanceOf',args:[user],blockNumber:block.number}),client.readContract({address:d.core,abi:LIQ_CORE_ABI,functionName:'unlockTime',args:[user],blockNumber:block.number})]);
  if(action.amount<=0n||action.amount>balance)throw Error('Your staked LIQ balance changed. Review the amount.');if(block.timestamp<unlock)throw Error('Your LIQ is still within its seven-day lock.');
  await write(d.core,LIQ_CORE_ABI,'withdraw',[action.amount]);
 }else if(action.kind==='liqV3Claim'){
  const block=await verifyLiqCore(client,d);const earned=await client.readContract({address:d.core,abi:LIQ_CORE_ABI,functionName:'earned',args:[user],blockNumber:block.number});if(earned<=0n)throw Error('No USDC rewards are currently ready to claim.');await write(d.core,LIQ_CORE_ABI,'getReward');
 }else throw Error('Unsupported new LIQ action');
 return hashes;
}
