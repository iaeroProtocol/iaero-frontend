import {keccak256,type Address,type Hash} from 'viem';
import policy from '../../config/protocol-yield.json';
import {MULTICALL_BATCH_BYTES} from './read-concurrency';

// Base Multicall3 (exact Sourcify creation/runtime match): the same aggregator
// and runtime hash the current-position read and the LIQ deployment checks
// already prove. Only explicit, sender-independent view getters at a pinned
// block use it; simulations and wallet transactions keep their direct path.
const batch=policy.readBatch as typeof policy.readBatch&{enabled?:boolean};
export const MULTICALL3=batch.address as Address,MULTICALL3_RUNTIME=batch.runtimeHash as Hash;
export type PinnedGetter={address:Address;abi:readonly unknown[];functionName:string;args?:readonly unknown[]};
export type GetterOutcome={ok:true;value:unknown}|{ok:false;error?:unknown};
const same=(a:unknown,b:string)=>typeof a==='string'&&a.toLowerCase()===b.toLowerCase();

// True only when the configured Multicall3 runtime hashes to the accepted value
// at this exact block. Never throws: an unproven aggregator is simply not used.
export function proveMulticall(client:any,block:bigint):Promise<boolean>{
 if(batch.enabled===false||typeof client?.multicall!=='function'||typeof client?.getBytecode!=='function')return Promise.resolve(false);
 return Promise.resolve().then(()=>client.getBytecode({address:MULTICALL3,blockNumber:block}))
  .then((code:unknown)=>typeof code==='string'&&code!=='0x'&&same(keccak256(code as Hash),MULTICALL3_RUNTIME),()=>false);
}

// One explicit aggregate3 eth_call at the pinned block through the proven
// Multicall3 (viem's client.multicall with an explicit multicallAddress; never
// the client's automatic batching). Each member keeps its own success flag and
// is decoded with its own ABI, exactly as readContract would decode it.
// Returns undefined when the aggregator itself is unavailable: unproven code,
// a failed or malformed aggregate, or every member failing (which cannot be
// told apart from an aggregate-level failure). Callers then run their original
// direct reads, which check the same facts, so the aggregator never becomes a
// new prerequisite for a check or an exit.
export async function provenMulticall(client:any,block:bigint,getters:readonly PinnedGetter[],proof?:Promise<boolean>):Promise<GetterOutcome[]|undefined>{
 if(getters.length<2||!await (proof??proveMulticall(client,block)))return undefined;
 let result:unknown;
 try{
  result=await client.multicall({contracts:getters.map(({address,abi,functionName,args=[]})=>({address,abi,functionName,args})),blockNumber:block,multicallAddress:MULTICALL3,allowFailure:true,batchSize:MULTICALL_BATCH_BYTES});
 }catch{return undefined;}
 if(!Array.isArray(result)||result.length!==getters.length||!result.every(r=>r&&typeof r==='object'&&(r.status==='failure'||r.status==='success'&&'result' in r)))return undefined;
 if(result.every(r=>r.status==='failure'))return undefined;
 return result.map(r=>r.status==='success'?{ok:true,value:r.result}:{ok:false});
}

// Outcome per getter, in order: one proven aggregate, or (if the aggregator is
// unavailable) the original direct pinned reads, all started together.
export async function pinnedGetters(client:any,block:bigint,getters:readonly PinnedGetter[]):Promise<GetterOutcome[]>{
 const aggregate=await provenMulticall(client,block,getters);
 if(aggregate)return aggregate;
 const direct=await Promise.allSettled(getters.map(g=>client.readContract({address:g.address,abi:g.abi,functionName:g.functionName,args:g.args??[],blockNumber:block})));
 return direct.map(r=>r.status==='fulfilled'?{ok:true,value:r.value}:{ok:false,error:r.reason});
}

// Settled values aligned with the plan; a skipped (undefined) or failed getter
// is undefined, never a guessed value.
export async function settledGetters(client:any,block:bigint,plan:readonly (PinnedGetter|undefined)[]):Promise<unknown[]>{
 const jobs=plan.flatMap((getter,index)=>getter?[{getter,index}]:[]),out:unknown[]=plan.map(()=>undefined);
 const outcomes=await pinnedGetters(client,block,jobs.map(j=>j.getter));
 jobs.forEach((job,k)=>{const o=outcomes[k];if(o.ok)out[job.index]=o.value;});
 return out;
}
