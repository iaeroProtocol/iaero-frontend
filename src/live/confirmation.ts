import type {BaseClient} from './client';

// A custody wallet can take longer than viem's three-minute receipt watcher.
// Keep the exact broadcast hash under observation independently of new blocks
// and of that watcher's lifetime. This path performs reads only; the reviewed
// sender still owns the journal, replacement refusal and every wallet write.
// [Release B, B3] Base has 200 ms blocks; viem's `base` chain still declares
// 2 s blocks, so its receipt watcher would poll every 1,000 ms. Ask it for
// 400 ms. After the watcher fails (any error other than "not found", which it
// retries itself, e.g. one relay 503 or its own timeout), the fallback loop
// below polls 1 s after the failure and then every 2 s, instead of every 5 s.
// While the watcher is alive the loop keeps its 5 s cadence. Replacement
// refusal and the canonical-block check are unchanged.
export const RECEIPT_POLL_MS=400,FALLBACK_FIRST_MS=1000,FALLBACK_INTERVAL_MS=2000;
const CONFIRMATION_WINDOW_MS=60*60*1000,INTERVAL_MS=5000,READ_TIMEOUT_MS=15000;
type Receipt=Awaited<ReturnType<BaseClient['waitForTransactionReceipt']>>;
export async function waitForTrackedReceipt(source:BaseClient,request:any):Promise<Receipt>{
 if(typeof source.getTransactionReceipt!=='function'||(request.confirmations??1)>1)return source.waitForTransactionReceipt(request);
 let finished=false,replaced=false,fallback=false,fallbackPolls=0,wake:(()=>void)|undefined;
 const stop=new AbortController(),deadline=Date.now()+CONFIRMATION_WINDOW_MS;
 const pause=(ms:number)=>new Promise<void>(resolve=>{
  const done=()=>{clearTimeout(timer);stop.signal.removeEventListener('abort',done);if(wake===done)wake=undefined;resolve();};
  const timer=setTimeout(done,ms);wake=done;stop.signal.addEventListener('abort',done,{once:true});
 });
 const bounded=async<T,>(read:()=>Promise<T>):Promise<T>=>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([read(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('Receipt read timed out')),READ_TIMEOUT_MS);})]);}
  finally{clearTimeout(timer);}
 };
 const interval=()=>!fallback?INTERVAL_MS:fallbackPolls===0?FALLBACK_FIRST_MS:FALLBACK_INTERVAL_MS;
 const polling=(async():Promise<Receipt>=>{
  while(!finished&&Date.now()<deadline){
   const slow=!fallback;
   await pause(Math.min(interval(),deadline-Date.now()));if(finished)throw Error('Receipt observation finished');
   // The watcher failed during a 5 s pause: start the faster cadence now.
   if(slow&&fallback)continue;
   if(fallback)fallbackPolls++;
   let receipt:Receipt;
   try{receipt=await bounded(()=>source.getTransactionReceipt({hash:request.hash}));}catch{continue;}
   if(finished)throw Error('Receipt observation finished');
   if(!receipt)continue;
   if(receipt.transactionHash?.toLowerCase()!==request.hash.toLowerCase())throw Error('Base returned a different transaction receipt. Review the saved transaction before continuing.');
   if(!['success','reverted'].includes(receipt.status))continue;
   if(typeof receipt.blockNumber!=='bigint'||receipt.blockNumber<0n||!/^0x[0-9a-f]{64}$/i.test(receipt.blockHash??'')||/^0x0{64}$/i.test(receipt.blockHash))continue;
   // A preconfirmation or an orphaned receipt cannot release the next batch.
   let block;try{block=await bounded(()=>source.getBlock({blockNumber:receipt.blockNumber}));}catch{continue;}
   if(finished)throw Error('Receipt observation finished');
   if(block.number!==receipt.blockNumber||block.hash?.toLowerCase()!==receipt.blockHash.toLowerCase())continue;
   return receipt;
  }
  throw Error('Base confirmation is still unavailable. The submitted transaction is saved; review its receipt before restarting.');
 })();
 const watched=source.waitForTransactionReceipt({pollingInterval:RECEIPT_POLL_MS,...request,onReplaced:(replacement:any)=>{
  if(finished)return;replaced=true;request.onReplaced?.(replacement);
 }}).catch(error=>{if(replaced)throw error;fallback=true;wake?.();return polling;});
 try{return await Promise.race([watched,polling]);}
 finally{finished=true;stop.abort();}
}
