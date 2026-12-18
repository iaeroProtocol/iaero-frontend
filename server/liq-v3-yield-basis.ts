import {keccak256,parseAbi} from 'viem';
import type {Bootstrap} from '../src/live/types.ts';
import {parseLiqDeployment,LIQ_CORE_ABI} from '../src/protocol/liq-v3-deployment.ts';
const routeAbi=parseAbi(['function treasuryDistributor() view returns(address)']);
/** Change only the estimate's denominator. Legacy reads and wallet actions retain their own bindings. */
export async function withLiqV3YieldBasis(boot:Bootstrap,clients:any[],configuration:unknown):Promise<Bootstrap>{
 const deployment=parseLiqDeployment((configuration as any)?.deployment);
 if(!deployment)return boot;
 const base={...boot,liqYieldVersion:'v3-usdc' as const,metrics:{...boot.metrics,liqStaking:undefined},liqStakingReady:false};
 try{
  if(!clients.length||clients.length!==boot.snapshot.independentProviders)throw Error('Unverified LIQ read coverage');
  const block=BigInt(boot.snapshot.block),same=(a:unknown,b:unknown)=>typeof a==='string'&&typeof b==='string'?a.toLowerCase()===b.toLowerCase():a===b;
  const values=await Promise.all(clients.map(async client=>{
   if(await client.getChainId()!==8453)throw Error('Wrong LIQ chain');
   const before=await client.getBlock({blockNumber:block});
   if(before.number!==block||!same(before.hash,boot.snapshot.hash)||Number(before.timestamp)!==boot.snapshot.timestamp)throw Error('LIQ snapshot mismatch');
   const code=await client.getBytecode({address:deployment.core,blockNumber:block});
   if(!code||!same(keccak256(code),deployment.codeHashes.core))throw Error('LIQ core runtime mismatch');
   const read=(functionName:string)=>client.readContract({address:deployment.core,abi:LIQ_CORE_ABI,functionName,blockNumber:block});
   const [total,paused,token,reward,router]=await Promise.all([read('totalStaked'),read('paused'),read('stakingToken'),read('rewardToken'),client.readContract({address:deployment.harvester,abi:routeAbi,functionName:'treasuryDistributor',blockNumber:block})]);
   if(typeof total!=='bigint'||total<0n||total>=2n**256n||typeof paused!=='boolean'||!same(token,deployment.LIQ)||!same(reward,deployment.USDC)||!same(router,deployment.router))throw Error('LIQ pool or reward route mismatch');
   const after=await client.getBlock({blockNumber:block});if(after.number!==block||!same(after.hash,before.hash))throw Error('LIQ snapshot changed');
   return {totalStaked:total.toString(),paused};
  }));
  if(values.some(v=>v.totalStaked!==values[0].totalStaked||v.paused!==values[0].paused))throw Error('LIQ providers disagree');
  return {...base,liqStakingReady:true,metrics:{...boot.metrics,liqStaking:values[0]}};
 }catch{return base;}
}

/** One shared deadline for all extra LIQ reads, including per-call transport signals. */
export function liqYieldReadFetch(fetcher:typeof fetch,signal:AbortSignal=AbortSignal.timeout(18000)):typeof fetch{return ((input:any,init?:RequestInit)=>fetcher(input,{...init,signal:init?.signal?AbortSignal.any([signal,init.signal]):signal})) as typeof fetch;}
