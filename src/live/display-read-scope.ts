import {yieldContractReader} from '../../server/yield-read-client';
import policy from '../../config/protocol-yield.json';
import {MULTICALL_BATCH_BYTES} from './read-concurrency';
import type {BaseClient} from './client';

export class DisplaySnapshotChanged extends Error{
 constructor(){super('The principal snapshot changed. Refresh to read current balances.');}
}
const key=(value:unknown)=>JSON.stringify(value,(_,v)=>typeof v==='bigint'?v.toString():v);
// One display refresh only. This client is never exposed to transaction code.
// Completed pinned getters may be shared; explicit header rechecks never are.
export async function displayReadScope(client:BaseClient){
 const [chain,block]=await Promise.all([client.getChainId(),client.getBlock()]);
 const now=Date.now(),timestamp=Number(block.timestamp);
 if(chain!==8453)throw Error('The read connection is not on Base.');
 if(typeof block.number!=='bigint'||block.number<0n||!/^0x[\da-f]{64}$/i.test(block.hash??'')||/^0x0{64}$/i.test(block.hash??'')||!Number.isSafeInteger(timestamp)||timestamp>now/1000+60||now/1000-timestamp>120)throw Error('A current principal header is unavailable.');
 const read=yieldContractReader([{...client,getCode:client.getBytecode} as any],8453,{...policy.readBatch,batchSize:MULTICALL_BATCH_BYTES}),getters=new Map<string,Promise<any>>(),codes=new Map<string,Promise<any>>();
 const memo=(cache:Map<string,Promise<any>>,id:string,run:()=>Promise<any>)=>{
  let value=cache.get(id);if(!value){value=run();cache.set(id,value);const owned=value;void value.catch(()=>{if(cache.get(id)===owned)cache.delete(id);});}return value;
 };
 const code=(p:any)=>{
  if(p.blockNumber!==block.number)throw Error('Display runtime reads must use their original block.');
  return memo(codes,p.address.toLowerCase()+':'+p.blockNumber,()=>client.getBytecode(p));
 };
 const scoped={...client,getChainId:async()=>chain,getBlock:async(p?:any)=>{
  if(!p)return block;
  if(p.blockNumber!==block.number)throw Error('Display header reads must use their original block.');
  const after=await client.getBlock(p);
  if(after.number!==block.number||after.hash?.toLowerCase()!==block.hash?.toLowerCase()||after.timestamp!==block.timestamp)throw new DisplaySnapshotChanged();
  return after;
 },getBytecode:code,getCode:code,readContract:(p:any)=>{
  if(p.blockNumber!==block.number||p.account!==undefined||p.stateOverride!==undefined)throw Error('Only pinned display getters are supported.');
  return memo(getters,key([p.address.toLowerCase(),p.functionName,p.abi,p.args??[],p.blockNumber]),()=>read(p));
 }} as unknown as BaseClient;
 return {client:scoped,block,at:Math.min(now,timestamp*1000)};
}
