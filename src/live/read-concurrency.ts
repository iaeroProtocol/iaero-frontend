// Bound metadata fan-out as well as reward preview calls. Large wallets must
// not reserve hundreds of server RPC slots before other balances can load.
export async function mapReadBatches<T,R>(items:readonly T[],run:(item:T,index:number)=>Promise<R>){
 const out:R[]=new Array(items.length);let next=0;
 await Promise.all(Array.from({length:Math.min(4,items.length)},async()=>{
  while(next<items.length){const i=next++;out[i]=await run(items[i],i);}
 }));return out;
}
// Multicall's batchSize counts inner calldata only. ABI tuple/array overhead
// expands it again, then JSON hex doubles it. Keep complete RPC bodies below
// the same-origin proxy's 100,000-byte limit, including large reward selections.
export const MULTICALL_BATCH_BYTES=2048;
