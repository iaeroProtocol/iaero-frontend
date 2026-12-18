import {encodeFunctionData,type Address,type Hash} from 'viem';
import type {BaseClient} from './client';

const INTERVAL_MS=5000,READ_TIMEOUT_MS=15000,WINDOW_MS=60*60*1000;
const same=(a:unknown,b:string)=>typeof a==='string'&&a.toLowerCase()===b.toLowerCase();
const validHash=(v:unknown):v is Hash=>typeof v==='string'&&/^0x[0-9a-f]{64}$/i.test(v)&&!/^0x0{64}$/i.test(v);
const validCount=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;

// [Release B, B1] The recovery baseline: the latest head, then this account's
// mined nonce at exactly that block (two dependent reads, as before). The
// sender reads it beside its simulation, inside the cross-tab wallet workflow
// lock, and it is complete before the wallet request. An unavailable read
// returns undefined; it never prevents the wallet request.
export type RecoveryBaseline={user:Address;block:bigint;nonce:number};
export async function readRecoveryBaseline(client:BaseClient,user:Address):Promise<RecoveryBaseline|undefined>{
 if(typeof client.getTransactionCount!=='function'||typeof client.getTransactionReceipt!=='function')return undefined;
 const bounded=async<T,>(read:()=>Promise<T>):Promise<T>=>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([Promise.resolve().then(read),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('Submission proof read timed out')),READ_TIMEOUT_MS);})]);}
  finally{clearTimeout(timer);}
 };
 try{
  const head=await bounded(()=>client.getBlock({blockTag:'latest'}));
  if(typeof head.number==='bigint'&&head.number>=0n){const nonce=await bounded(()=>client.getTransactionCount({address:user,blockNumber:head.number}));if(validCount(nonce))return {user,block:head.number,nonce};}
 }catch{/* An unavailable recovery read must not prevent the normal wallet request. */}
 return undefined;
}
const preparedFor=(prepared:RecoveryBaseline|undefined,user:Address)=>prepared&&same(prepared.user,user)&&typeof prepared.block==='bigint'&&prepared.block>=0n&&validCount(prepared.nonce)?{block:prepared.block,nonce:prepared.nonce}:undefined;

// Keep the normal wallet submission path. If its response never arrives, find
// the exact mined call using this account's nonce history instead of submitting
// again. This also covers approvals/swaps; it does not infer success from balances.
// `prepared`: a baseline for this same account that the sender already read
// before this wallet request. Without a usable one, it is read here as before.
export async function submitWithChainRecovery(client:BaseClient,request:any,submit:()=>Promise<Hash>,current=()=>true,prepared?:RecoveryBaseline):Promise<Hash>{
 if(typeof client.getTransactionCount!=='function'||typeof client.getTransactionReceipt!=='function')return submit();
 const user=request.account as Address,to=request.address as Address;
 const data=request.data??encodeFunctionData(request)+(request.dataSuffix?.slice(2)??''),value=BigInt(request.value??0);
 const nonce=request.nonce===undefined?undefined:Number(BigInt(request.nonce));
 if(nonce!==undefined&&!validCount(nonce))throw Error('The transaction nonce is invalid.');
 const stop=new AbortController();let finished=false;
 const bounded=async<T,>(read:()=>Promise<T>):Promise<T>=>{
  if(stop.signal.aborted)throw Error('Submission observation finished');
  let timer:ReturnType<typeof setTimeout>|undefined,abort:(()=>void)|undefined;
  try{return await Promise.race([Promise.resolve().then(read),new Promise<never>((_,reject)=>{
   abort=()=>reject(Error('Submission observation finished'));stop.signal.addEventListener('abort',abort,{once:true});
   timer=setTimeout(()=>reject(Error('Submission proof read timed out')),READ_TIMEOUT_MS);
  })]);}finally{clearTimeout(timer);if(abort)stop.signal.removeEventListener('abort',abort);}
 };
 const pause=()=>new Promise<void>(resolve=>{const done=()=>{clearTimeout(timer);stop.signal.removeEventListener('abort',done);resolve();};const timer=setTimeout(done,INTERVAL_MS);stop.signal.addEventListener('abort',done,{once:true});});
 let baseline:{block:bigint;nonce:number}|undefined=preparedFor(prepared,user);
 if(!baseline)try{
  const head=await bounded(()=>client.getBlock({blockTag:'latest'}));
  if(typeof head.number==='bigint'&&head.number>=0n){const nonce=await bounded(()=>client.getTransactionCount({address:user,blockNumber:head.number}));if(validCount(nonce))baseline={block:head.number,nonce};}
 }catch{/* An unavailable recovery read must not prevent the normal wallet request. */}
 if(!current()){stop.abort();throw Error('Wallet or network changed. Refresh before continuing.');}
 if(!baseline){stop.abort();return submit();}
 const first=baseline,deadline=Date.now()+WINDOW_MS;let cursor=first.nonce;
 const observing=(async():Promise<Hash>=>{
  while(!finished&&Date.now()<deadline){
   await pause();if(finished)throw Error('Submission observation finished');
   if(!current())throw Error('Wallet or network changed. Refresh before continuing.');
   try{
    const head=await bounded(()=>client.getBlock({blockTag:'latest'}));if(typeof head.number!=='bigint'||head.number<first.block)continue;
    const count=await bounded(()=>client.getTransactionCount({address:user,blockNumber:head.number}));if(!validCount(count))continue;
    if(count<cursor)cursor=first.nonce;
    // At most four mined account blocks per poll. Binary search avoids
    // downloading every Base block while a custody approval is outstanding.
    for(let checked=0;checked<4&&cursor<count;checked++){
     let low=first.block,high=head.number;
     while(low<high){const middle=(low+high)/2n,n=await bounded(()=>client.getTransactionCount({address:user,blockNumber:middle}));if(!validCount(n))throw Error('Invalid account nonce proof');if(n>cursor)high=middle;else low=middle+1n;}
     const block=await bounded(()=>client.getBlock({blockNumber:low,includeTransactions:true}));
     if(block.number!==low||!validHash(block.hash)||!Array.isArray(block.transactions)||block.transactions.some(t=>typeof t!=='object'||!t))throw Error('Incomplete transaction block');
     const matches=block.transactions.filter(t=>same(t.from,user)&&same(t.to,to)&&t.nonce>=first.nonce&&(nonce===undefined||t.nonce===nonce)&&same(t.input,data)&&t.value===value);
     for(const tx of matches){
      if(!validHash(tx.hash)||!same(tx.blockHash??block.hash,block.hash)||tx.blockNumber!==low)continue;
      const receipt=await bounded(()=>client.getTransactionReceipt({hash:tx.hash}));
      if(!same(receipt.transactionHash,tx.hash)||!same(receipt.from,user)||!same(receipt.to,to)||receipt.blockNumber!==low||!same(receipt.blockHash,block.hash)||!['success','reverted'].includes(receipt.status))continue;
      const canonical=await bounded(()=>client.getBlock({blockNumber:low}));
      if(canonical.number===low&&same(canonical.hash,block.hash)&&current())return tx.hash;
     }
     // A matching mined call whose receipt is not yet indexed is retried;
     // it must not be skipped simply because its nonce has been consumed.
     if(matches.length)break;
     const consumed=await bounded(()=>client.getTransactionCount({address:user,blockNumber:low}));
     if(!validCount(consumed)||consumed<=cursor||consumed>count)throw Error('Inconsistent account nonce proof');cursor=consumed;
    }
   }catch{/* Retry read-only proofs; never repeat the wallet request. */}
  }
  throw Error('The wallet response is still unavailable. Check your wallet activity before starting a new transaction.');
 })();
 try{return await Promise.race([Promise.resolve().then(submit),observing]);}
 finally{finished=true;stop.abort();}
}
