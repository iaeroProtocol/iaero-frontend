import {afterEach,expect,it,vi} from 'vitest';
import {encodeFunctionData,parseAbi,type Address,type Hash} from 'viem';
import type {BaseClient} from '../src/live/client';
import {submitWithChainRecovery} from '../src/live/submission-recovery';
const user='0x1111111111111111111111111111111111111111' as Address,to='0x2222222222222222222222222222222222222222' as Address;
const hash=(n:number)=>('0x'+n.toString(16).padStart(64,'0')) as Hash;
const abi=parseAbi(['function claimMany(address[],uint256[])','function approve(address,uint256)']);
function fixture(functionName:'claimMany'|'approve'='claimMany'){
 vi.useFakeTimers();let head=100n,resolve!:(h:Hash)=>void,reject!:(e:unknown)=>void;
 const request={account:user,address:to,abi,functionName,args:functionName==='claimMany'?[[to],[604800n]]:[user,5n]},input=encodeFunctionData(request as any);
 const txs:any[]=[],receipts=new Map<Hash,any>(),wallet=new Promise<Hash>((r,j)=>{resolve=r;reject=j;}),submit=vi.fn(()=>wallet);
 const client={
  getBlock:vi.fn(async(r:any={})=>{const n=r.blockNumber??head;return {number:n,hash:hash(Number(n)),transactions:r.includeTransactions?txs.filter(t=>t.blockNumber===n):[]};}),
  getTransactionCount:vi.fn(async(r:any)=>5+txs.filter(t=>t.blockNumber<=r.blockNumber).length),
  getTransactionReceipt:vi.fn(async({hash}:any)=>{if(!receipts.has(hash))throw Error('Receipt not indexed');return receipts.get(hash);}),
 } as unknown as BaseClient;
 const mine=(patch:any={},receiptPatch:any={})=>{head=110n;const tx={hash:hash(txs.length+1),from:user,to,input,value:0n,nonce:5+txs.length,blockNumber:106n,blockHash:hash(106),...patch};txs.push(tx);receipts.set(tx.hash,{transactionHash:tx.hash,from:tx.from,to:tx.to,status:'success',blockNumber:tx.blockNumber,blockHash:tx.blockHash,...receiptPatch});return tx;};
 return {client,request,submit,resolve,reject,mine,receipts,txs};
}
afterEach(()=>vi.useRealTimers());

it.each(['claimMany','approve'] as const)('finishes %s from its exact canonical mined call while the wallet response never returns',async name=>{
 const f=fixture(name);let result:Hash|undefined;const work=submitWithChainRecovery(f.client,f.request,f.submit).then(h=>{result=h;});
 await vi.advanceTimersByTimeAsync(1);expect(f.submit).toHaveBeenCalledTimes(1);const tx=f.mine();await vi.advanceTimersByTimeAsync(10000);await work;
 expect(result).toBe(tx.hash);expect(f.submit).toHaveBeenCalledTimes(1);expect(f.client.getBlock).toHaveBeenCalledWith({blockNumber:106n,includeTransactions:true});expect(vi.getTimerCount()).toBe(0);
 f.resolve(tx.hash);await Promise.resolve();expect(result).toBe(tx.hash);expect(f.submit).toHaveBeenCalledTimes(1);
});
it('keeps the normal wallet response fast and cancels the observer',async()=>{
 const f=fixture(),work=submitWithChainRecovery(f.client,f.request,f.submit);await vi.advanceTimersByTimeAsync(1);f.resolve(hash(3));expect(await work).toBe(hash(3));expect(f.client.getTransactionReceipt).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);
});
it.each(['from','to','input','value','old nonce'])('does not adopt a mined transaction with a different %s',async field=>{
 const f=fixture();let result:Hash|undefined;const work=submitWithChainRecovery(f.client,f.request,f.submit).then(h=>{result=h;},()=>{});await vi.advanceTimersByTimeAsync(1);
 const patch:any=field==='old nonce'?{nonce:4}:field==='value'?{value:1n}:{[field]:field==='input'?'0xdeadbeef':field==='from'?to:user};f.mine(patch);await vi.advanceTimersByTimeAsync(15000);expect(result).toBeUndefined();expect(f.submit).toHaveBeenCalledTimes(1);f.reject(Object.assign(Error('Rejected'),{code:4001}));await work;expect(vi.getTimerCount()).toBe(0);
});
it('skips unrelated account transactions and finds the matching later nonce without downloading every block',async()=>{
 const f=fixture(),work=submitWithChainRecovery(f.client,f.request,f.submit);await vi.advanceTimersByTimeAsync(1);f.mine({input:'0xdeadbeef',blockNumber:103n,blockHash:hash(103)});const wanted=f.mine({blockNumber:109n,blockHash:hash(109)});await vi.advanceTimersByTimeAsync(10000);expect(await work).toBe(wanted.hash);expect(vi.mocked(f.client.getBlock).mock.calls.filter(([r]:any)=>r.includeTransactions)).toHaveLength(2);expect(f.submit).toHaveBeenCalledTimes(1);
});
it.each(['transactionHash','from','to','blockHash'])('does not accept a receipt with the wrong %s',async field=>{
 const f=fixture();let result:Hash|undefined;const work=submitWithChainRecovery(f.client,f.request,f.submit).then(h=>{result=h;},()=>{});await vi.advanceTimersByTimeAsync(1);f.mine({},{[field]:field==='transactionHash'||field==='blockHash'?hash(999):field==='from'?to:user});await vi.advanceTimersByTimeAsync(15000);expect(result).toBeUndefined();f.reject(Error('Wallet closed'));await work;expect(vi.getTimerCount()).toBe(0);
});
it('waits for the matching receipt to be indexed rather than losing its consumed nonce',async()=>{
 const f=fixture(),work=submitWithChainRecovery(f.client,f.request,f.submit);await vi.advanceTimersByTimeAsync(1);const tx=f.mine(),receipt=f.receipts.get(tx.hash);f.receipts.delete(tx.hash);await vi.advanceTimersByTimeAsync(15000);f.receipts.set(tx.hash,receipt);await vi.advanceTimersByTimeAsync(10000);expect(await work).toBe(tx.hash);expect(f.submit).toHaveBeenCalledTimes(1);
});
it('returns the exact reverted hash so the normal receipt handler can report its failure',async()=>{
 const f=fixture(),work=submitWithChainRecovery(f.client,f.request,f.submit);await vi.advanceTimersByTimeAsync(1);const tx=f.mine({},{status:'reverted'});await vi.advanceTimersByTimeAsync(10000);expect(await work).toBe(tx.hash);
});
it('uses the normal wallet request when recovery reads are unavailable',async()=>{
 const f=fixture();vi.mocked(f.client.getTransactionCount).mockRejectedValue(Error('Read unavailable'));const work=submitWithChainRecovery(f.client,f.request,f.submit);await vi.advanceTimersByTimeAsync(1);f.resolve(hash(7));expect(await work).toBe(hash(7));expect(f.submit).toHaveBeenCalledTimes(1);expect(vi.getTimerCount()).toBe(0);
});
it('does not submit if the account changes during recovery preparation',async()=>{
 const f=fixture();await expect(submitWithChainRecovery(f.client,f.request,f.submit,()=>false)).rejects.toThrow('Wallet or network changed');expect(f.submit).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);
});
it('accepts the actual encoded wallet RPC call and honours its explicit nonce',async()=>{
 const f=fixture(),request={account:user,address:to,data:encodeFunctionData(f.request as any),value:'0x0',nonce:'0x5'},work=submitWithChainRecovery(f.client,request,f.submit);await vi.advanceTimersByTimeAsync(1);const tx=f.mine();await vi.advanceTimersByTimeAsync(10000);expect(await work).toBe(tx.hash);expect(f.submit).toHaveBeenCalledTimes(1);
});
it('does not recover an encoded call with a different explicit nonce',async()=>{
 const f=fixture();let result:Hash|undefined;const request={account:user,address:to,data:encodeFunctionData(f.request as any),nonce:'0x6'},work=submitWithChainRecovery(f.client,request,f.submit).then(h=>{result=h;},()=>{});await vi.advanceTimersByTimeAsync(1);f.mine();await vi.advanceTimersByTimeAsync(10000);expect(result).toBeUndefined();f.reject(Error('Wallet closed'));await work;expect(f.submit).toHaveBeenCalledTimes(1);
});
it('ends observation after one hour without repeating an unanswered wallet request',async()=>{
 const f=fixture();let error:any;const work=submitWithChainRecovery(f.client,f.request,f.submit).catch(e=>{error=e;});await vi.advanceTimersByTimeAsync(60*60*1000+10000);await work;expect(error?.message).toContain('wallet response is still unavailable');expect(f.submit).toHaveBeenCalledTimes(1);expect(vi.getTimerCount()).toBe(0);
});
