import {scrubReadResponse} from './read-rpc-policy.ts';

// Simulations keep the full contract verification gate. Ordinary display and
// receipt reads attest Base in their own RPC round trip, without waiting on
// unrelated contracts, market getters or a shared bootstrap lease.
export function needsContractVerification(canonical:string){
 const value=JSON.parse(canonical),calls:any[]=Array.isArray(value)?value:[value];
 return calls.some(call=>{
  if(call.method==='eth_estimateGas'||call.method==='eth_simulateV1')return true;
  if(call.method!=='eth_call')return false;
  const tx=call.params?.[0];
  return !tx||typeof tx!=='object'||Array.isArray(tx)||call.params.length>2||Object.keys(tx).some(key=>!['to','data','input'].includes(key));
 });
}
export class RedirectRefusedError extends Error{}
export class TransientRpcError extends Error{}
export async function readBoundedJson(response:Response,maxBytes=4_000_000):Promise<any>{
 const reader=response.body?.getReader();
 if(!reader)return response.json();
 const decoder=new TextDecoder();
 let size=0,text='';
 try{
  for(;;){
   const chunk=await reader.read();
   if(chunk.done)break;
   size+=chunk.value.byteLength;
   if(size>maxBytes){await reader.cancel();throw Error('Upstream response too large');}
   text+=decoder.decode(chunk.value,{stream:true});
  }
  text+=decoder.decode();
 }finally{reader.releaseLock();}
 return JSON.parse(text);
}
export async function relayBaseDisplayRead(fetcher:typeof fetch,url:string,canonical:string,signal:AbortSignal){
 const value=JSON.parse(canonical),batch=Array.isArray(value),calls:any[]=batch?value:[value];
 let id:string;do{id='iaero-chain:'+crypto.randomUUID();}while(calls.some(call=>call.id===id));
 const body=JSON.stringify([{jsonrpc:'2.0',id,method:'eth_chainId',params:[]},...calls]);
 const response=await fetcher(url,{method:'POST',headers:{'content-type':'application/json'},body,signal,redirect:'manual'});
 if(response.status>=300&&response.status<400){await response.body?.cancel();throw new RedirectRefusedError('Base unavailable');}
 if(response.status===429||response.status>=500){await response.body?.cancel();throw new TransientRpcError('Base unavailable');}
 if(!response.ok){await response.body?.cancel();throw Error('Base unavailable');}
 const replies:unknown=await readBoundedJson(response,4_000_000);
 if(!Array.isArray(replies))throw Error('Base chain attestation unavailable');
 const proof=replies.filter(reply=>reply?.id===id);
 if(proof.length!==1||proof[0].error||proof[0].result!=='0x2105')throw Error('Read connection must be on Base');
 const result=replies.filter(reply=>reply?.id!==id);
 if(result.length!==calls.length||result.some(reply=>!reply||typeof reply!=='object'))throw Error('Incomplete Base read response');
 return scrubReadResponse(batch?result:result[0]);
}
