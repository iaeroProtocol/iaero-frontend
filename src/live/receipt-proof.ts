import type {Hash} from 'viem';
import type {BaseClient} from './client';

type Receipt=Awaited<ReturnType<BaseClient['waitForTransactionReceipt']>>;
const validHash=(value:unknown):value is Hash=>typeof value==='string'&&/^0x[0-9a-f]{64}$/i.test(value)&&!/^0x0{64}$/i.test(value);

// A fast receipt watcher can return a preconfirmation or an orphaned block.
// Prove the exact receipt before clearing its journal or reporting completion.
// Short read-only repairs preserve the existing retry UI for persistent faults.
export async function canonicalReceipt(source:BaseClient,hash:Hash,initial:Receipt):Promise<Receipt>{
 const bounded=async<T,>(read:()=>Promise<T>):Promise<T>=>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([Promise.resolve().then(read),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('Receipt proof timed out')),15000);})]);}
  finally{clearTimeout(timer);}
 };
 let receipt=initial;
 for(let attempt=0;attempt<4;attempt++){
  if(attempt){
   if(typeof source.getTransactionReceipt!=='function')break;
   await new Promise(resolve=>setTimeout(resolve,400*attempt));
   try{receipt=await bounded(()=>source.getTransactionReceipt({hash}));}catch{continue;}
  }
  if(receipt?.transactionHash?.toLowerCase()!==hash.toLowerCase())
   throw Error('Transaction changed during confirmation. Check the wallet activity before continuing: '+hash);
  if(!['success','reverted'].includes(receipt.status))continue;
  if(typeof receipt.blockNumber!=='bigint'||receipt.blockNumber<0n||!validHash(receipt.blockHash))continue;
  try{
   const block=await bounded(()=>source.getBlock({blockNumber:receipt.blockNumber}));
   if(block.number===receipt.blockNumber&&validHash(block.hash)&&block.hash.toLowerCase()===receipt.blockHash.toLowerCase())return receipt;
  }catch{/* Only exact canonical receipt/header agreement permits completion. */}
 }
 throw Error('The transaction receipt could not be verified against a canonical Base block. Your submitted transaction is saved; retry Base reads or check its confirmation before continuing.');
}
