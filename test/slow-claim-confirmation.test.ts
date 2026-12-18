import {afterEach,expect,it,vi} from 'vitest';
import {getAddress,type Address,type Hash} from 'viem';
import registry from '../config/base.registry.json';
import {receiptReadClient} from '../src/live/receipt-read-client';
import {walletSender,type ReadClient} from '../src/protocol/streamingClient';
import {pendingTransaction,reviewPendingTransaction} from '../src/protocol/pendingTransaction';
import {sendRewardClaims} from '../src/live/rewards';
import {legacyConfig,type BaseClient} from '../src/live/client';
import type {Bootstrap} from '../src/live/types';

const user=getAddress('0x0682f4ee106d167ca46ed015918e83f6f4e5b571'),epoch=1792627200n;
const hash=(n:number)=>('0x'+n.toString(16).padStart(64,'0')) as Hash,blockHash=hash(900);
function fixture(){
 vi.useFakeTimers();
 const storage=new Map<string,string>();
 vi.stubGlobal('window',{localStorage:{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v),removeItem:(k:string)=>storage.delete(k)},dispatchEvent:()=>true});
 vi.stubGlobal('navigator',{locks:{request:async(_key:string,_options:unknown,run:(lock:object)=>unknown)=>run({})}});
 const receipts=new Map<Hash,any>(),writes:any[]=[];let account:Address=user;
 const source={getChainId:vi.fn(async()=>8453),getBlock:vi.fn(async(r:any={})=>({number:r.blockNumber??100n,hash:blockHash,timestamp:epoch})),getBalance:vi.fn(async()=>10n**18n),
  readContract:vi.fn(async(r:any)=>r.functionName==='paused'?false:r.functionName==='previewClaimsForEpoch'?r.args[1].map(()=>10n):100000n),
  simulateContract:vi.fn(async(r:any)=>({request:r})),getTransactionReceipt:vi.fn(async({hash}:any)=>{if(!receipts.has(hash))throw Error('Receipt not indexed yet');return receipts.get(hash);}),
  waitForTransactionReceipt:vi.fn(async({hash}:any)=>{if(hash!==hashOfFirst)return receipt(hash);await new Promise(r=>setTimeout(r,180000));throw Error('Timed out waiting for transaction receipt');})} as unknown as BaseClient;
 const hashOfFirst=hash(1),receipt=(h:Hash,patch:Record<string,unknown>={})=>({status:'success',transactionHash:h,blockNumber:100n,blockHash,from:user,to:registry.legacy.epochDistributor,...patch});
 const tracked=receiptReadClient(source),boot={registry} as unknown as Bootstrap;
 const write=vi.fn(async(request:any)=>{writes.push(request);return hash(writes.length);});
 const send=walletSender(tracked.client as unknown as ReadClient,write,legacyConfig(boot),user,async()=>account);
 const rows=Array.from({length:101},(_,i)=>({token:registry.legacy.USDC as Address,epoch:epoch-BigInt(i)*604800n,amount:10n,symbol:'USDC',decimals:6}));
 return {source,tracked,receipts,writes,write,send,rows,receipt,hashOfFirst,setAccount:(value:Address)=>{account=value;}};
}
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});

for(const status of ['success','reverted'])it.each(['zero block hash','missing block hash','missing block height','orphaned block'])('keeps a fast '+status+' %s receipt unresolved',async defect=>{
 const f=fixture(),bad=f.receipt(f.hashOfFirst,{status,...(defect==='zero block hash'?{blockHash:hash(0)}:defect==='missing block hash'?{blockHash:null}:defect==='missing block height'?{blockNumber:null}:{blockHash:hash(901)})});
 vi.mocked(f.source.waitForTransactionReceipt).mockResolvedValue(bad as any);f.receipts.set(f.hashOfFirst,bad);
 let result:Hash|undefined,error:any;const work=f.send(registry.legacy.epochDistributor as Address,[],'claimMany',[]).then(h=>{result=h;},e=>{error=e;});
 await vi.advanceTimersByTimeAsync(3000);await work;
 expect(result).toBeUndefined();expect(error).toBeDefined();expect(f.writes).toHaveLength(1);
 expect(pendingTransaction(8453,user)?.hash).toBe(f.hashOfFirst);expect(vi.getTimerCount()).toBe(0);
});
it.each(['zero block hash','orphaned block'])('returns the corrected canonical receipt after a fast %s response',async defect=>{
 const f=fixture();vi.mocked(f.source.waitForTransactionReceipt).mockResolvedValue(f.receipt(f.hashOfFirst,{blockHash:defect==='zero block hash'?hash(0):hash(901)}) as any);f.receipts.set(f.hashOfFirst,f.receipt(f.hashOfFirst));
 const work=f.tracked.client.waitForTransactionReceipt({hash:f.hashOfFirst});await vi.advanceTimersByTimeAsync(3000);
 expect(await work).toMatchObject({transactionHash:f.hashOfFirst,blockNumber:100n,blockHash});expect(f.tracked.anchor()).toEqual({number:100n,hash:blockHash});expect(vi.getTimerCount()).toBe(0);
});
it('does not finish a fast wallet request until its canonical block can be checked',async()=>{
 const f=fixture();vi.mocked(f.source.waitForTransactionReceipt).mockResolvedValue(f.receipt(f.hashOfFirst) as any);let release!:(v:any)=>void;
 vi.mocked(f.source.getBlock).mockImplementation(()=>new Promise(r=>release=r));let result:Hash|undefined;
 const work=f.send(registry.legacy.epochDistributor as Address,[],'claimMany',[]).then(h=>{result=h;});
 await vi.advanceTimersByTimeAsync(100);expect(result).toBeUndefined();expect(pendingTransaction(8453,user)?.hash).toBe(f.hashOfFirst);
 release({number:100n,hash:blockHash,timestamp:epoch});await work;expect(result).toBe(f.hashOfFirst);expect(f.writes).toHaveLength(1);expect(pendingTransaction(8453,user)).toBeNull();expect(vi.getTimerCount()).toBe(0);
});
it('does not clear a saved request through an orphaned direct receipt read',async()=>{
 const f=fixture();window.localStorage.setItem('saero:pending:8453:'+user.toLowerCase(),JSON.stringify({version:1,attempt:'reload',chainId:8453,user,to:registry.legacy.epochDistributor,action:'claimMany',hash:f.hashOfFirst}));
 f.receipts.set(f.hashOfFirst,f.receipt(f.hashOfFirst,{blockHash:hash(901)}));let error:any;
 const work=reviewPendingTransaction(f.tracked.client,8453,user,false).catch(e=>{error=e;});await vi.advanceTimersByTimeAsync(3000);await work;
 expect(error?.message).toContain('No exact final receipt');expect(pendingTransaction(8453,user)?.hash).toBe(f.hashOfFirst);expect(f.write).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);
});
it('clears a canonical fast revert without reporting a successful claim',async()=>{
 const f=fixture();vi.mocked(f.source.waitForTransactionReceipt).mockResolvedValue(f.receipt(f.hashOfFirst,{status:'reverted'}) as any);
 await expect(f.send(registry.legacy.epochDistributor as Address,[],'claimMany',[])).rejects.toThrow('Transaction reverted');expect(pendingTransaction(8453,user)).toBeNull();expect(f.writes).toHaveLength(1);expect(vi.getTimerCount()).toBe(0);
});
it('lets a fast preconfirmation acquire its canonical block before completing the same request',async()=>{
 const f=fixture(),preconfirmation=f.receipt(f.hashOfFirst,{blockHash:hash(0)});vi.mocked(f.source.waitForTransactionReceipt).mockResolvedValue(preconfirmation as any);f.receipts.set(f.hashOfFirst,preconfirmation);
 setTimeout(()=>f.receipts.set(f.hashOfFirst,f.receipt(f.hashOfFirst)),1800);let result:Hash|undefined;
 const work=f.send(registry.legacy.epochDistributor as Address,[],'claimMany',[]).then(h=>{result=h;});
 await vi.advanceTimersByTimeAsync(1500);expect(result).toBeUndefined();expect(pendingTransaction(8453,user)?.hash).toBe(f.hashOfFirst);
 await vi.advanceTimersByTimeAsync(1500);await work;expect(result).toBe(f.hashOfFirst);expect(f.writes).toHaveLength(1);expect(pendingTransaction(8453,user)).toBeNull();expect(vi.getTimerCount()).toBe(0);
});
it('stops later batches if the wallet changes during fast receipt proof',async()=>{
 const f=fixture(),confirmed=vi.fn();vi.mocked(f.source.waitForTransactionReceipt).mockImplementation(async({hash}:any)=>f.receipt(hash) as any);let release!:(v:any)=>void;
 const read=vi.mocked(f.source.getBlock).getMockImplementation()!;let held=false;vi.mocked(f.source.getBlock).mockImplementation((r:any)=>{if(f.writes.length&&!held){held=true;return new Promise(done=>release=done);}return read(r);});let error:any;
 const work=sendRewardClaims({client:f.tracked.client,distributor:registry.legacy.epochDistributor as Address,user,rows:f.rows,send:f.send,onConfirmed:confirmed}).catch(e=>{error=e;});
 await vi.advanceTimersByTimeAsync(100);expect(f.writes).toHaveLength(1);f.setAccount(getAddress('0x2222222222222222222222222222222222222222'));
 release({number:100n,hash:blockHash,timestamp:epoch});await work;expect(error?.message).toContain('Wallet or network changed');expect(f.writes).toHaveLength(1);expect(confirmed).toHaveBeenCalledTimes(1);expect(vi.getTimerCount()).toBe(0);
});

it.each([240000,300000,600000])('continues batches 2 and 3 exactly once after a %i ms Fireblocks confirmation',async delayMs=>{
 const f=fixture(),batches:number[]=[],confirmed=vi.fn();let result:any,error:unknown;
 const work=sendRewardClaims({client:f.tracked.client,distributor:registry.legacy.epochDistributor as Address,user,rows:f.rows,send:f.send,onBatch:n=>batches.push(n),onConfirmed:confirmed}).then(r=>{result=r;},e=>{error=e;});
 await vi.advanceTimersByTimeAsync(delayMs);
 expect(error).toBeUndefined();expect(result).toBeUndefined();expect(f.writes).toHaveLength(1);expect(pendingTransaction(8453,user)?.hash).toBe(f.hashOfFirst);
 f.receipts.set(f.hashOfFirst,f.receipt(f.hashOfFirst));await vi.advanceTimersByTimeAsync(10000);await work;
 expect(error).toBeUndefined();expect(batches).toEqual([1,2,3]);expect(f.writes.map(r=>r.args[0].length)).toEqual([50,50,1]);expect(result.hashes).toEqual([hash(1),hash(2),hash(3)]);expect(confirmed).toHaveBeenCalledTimes(3);expect(pendingTransaction(8453,user)).toBeNull();expect(vi.getTimerCount()).toBe(0);
});

it('recovers a stuck receipt watcher from an exact canonical receipt without repeating the wallet write',async()=>{
 const f=fixture();vi.mocked(f.source.waitForTransactionReceipt).mockImplementation(()=>new Promise(()=>{}));
 const work=f.send(registry.legacy.epochDistributor as Address,[], 'claimMany',[]);
 await vi.advanceTimersByTimeAsync(10000);expect(f.writes).toHaveLength(1);f.receipts.set(f.hashOfFirst,f.receipt(f.hashOfFirst));await vi.advanceTimersByTimeAsync(10000);
 expect(await work).toBe(f.hashOfFirst);expect(f.write).toHaveBeenCalledTimes(1);expect(pendingTransaction(8453,user)).toBeNull();
});

it('keeps the hash and stops later batches when the fallback observes a reverted claim',async()=>{
 const f=fixture();let error:any;const work=f.send(registry.legacy.epochDistributor as Address,[],'claimMany',[]).catch(e=>{error=e;});
 await vi.advanceTimersByTimeAsync(190000);f.receipts.set(f.hashOfFirst,f.receipt(f.hashOfFirst,{status:'reverted'}));await vi.advanceTimersByTimeAsync(10000);await work;
 expect(error?.message).toContain('Transaction reverted');expect(f.writes).toHaveLength(1);expect(pendingTransaction(8453,user)).toBeNull();
});

it('does not accept a receipt for another transaction or clear the pending journal',async()=>{
 const f=fixture();let error:any;const work=f.send(registry.legacy.epochDistributor as Address,[],'claimMany',[]).catch(e=>{error=e;});
 await vi.advanceTimersByTimeAsync(190000);f.receipts.set(f.hashOfFirst,f.receipt(hash(2)));await vi.advanceTimersByTimeAsync(10000);await work;
 expect(error).toBeDefined();expect(f.writes).toHaveLength(1);expect(pendingTransaction(8453,user)?.hash).toBe(f.hashOfFirst);
});

it('preserves replacement detection and never advances to the next wallet request',async()=>{
 const f=fixture();vi.mocked(f.source.waitForTransactionReceipt).mockImplementation(async(r:any)=>{r.onReplaced?.({reason:'cancelled'});return f.receipt(hash(2)) as any;});
 await expect(f.send(registry.legacy.epochDistributor as Address,[],'claimMany',[])).rejects.toThrow('changed during confirmation');
 expect(pendingTransaction(8453,user)).toMatchObject({hash:f.hashOfFirst,replaced:true});expect(f.writes).toHaveLength(1);expect(vi.getTimerCount()).toBe(0);
});

it('retains an unresolved submitted hash after the long confirmation window without signing another transaction',async()=>{
 const f=fixture();let error:any;const work=f.send(registry.legacy.epochDistributor as Address,[],'claimMany',[]).catch(e=>{error=e;});
 await vi.advanceTimersByTimeAsync(60*60*1000+20000);await work;
 expect(error?.message).toContain('submitted transaction is saved');expect(f.writes).toHaveLength(1);expect(pendingTransaction(8453,user)?.hash).toBe(f.hashOfFirst);expect(vi.getTimerCount()).toBe(0);
});

it('does not advance on an orphaned receipt and waits for a matching canonical header',async()=>{
 const f=fixture();let result:Hash|undefined;const work=f.send(registry.legacy.epochDistributor as Address,[],'claimMany',[]).then(h=>{result=h;});
 await vi.advanceTimersByTimeAsync(190000);f.receipts.set(f.hashOfFirst,f.receipt(f.hashOfFirst,{blockHash:hash(901)}));await vi.advanceTimersByTimeAsync(10000);
 expect(result).toBeUndefined();expect(f.writes).toHaveLength(1);expect(pendingTransaction(8453,user)?.hash).toBe(f.hashOfFirst);
 f.receipts.set(f.hashOfFirst,f.receipt(f.hashOfFirst));await vi.advanceTimersByTimeAsync(10000);await work;expect(result).toBe(f.hashOfFirst);
});

it('continues from an RPC watcher failure and transient receipt errors without repeating the submitted batch',async()=>{
 const f=fixture();vi.mocked(f.source.waitForTransactionReceipt).mockImplementation(async({hash}:any)=>{if(hash===f.hashOfFirst)throw Error('RPC temporarily unavailable');return f.receipt(hash) as any;});
 let result:any,error:any;const work=sendRewardClaims({client:f.tracked.client,distributor:registry.legacy.epochDistributor as Address,user,rows:f.rows,send:f.send}).then(r=>{result=r;},e=>{error=e;});
 await vi.advanceTimersByTimeAsync(310000);expect(error).toBeUndefined();expect(f.writes).toHaveLength(1);expect(pendingTransaction(8453,user)?.hash).toBe(f.hashOfFirst);
 f.receipts.set(f.hashOfFirst,f.receipt(f.hashOfFirst));await vi.advanceTimersByTimeAsync(10000);await work;
 expect(error).toBeUndefined();expect(result.hashes).toEqual([hash(1),hash(2),hash(3)]);expect(f.writes).toHaveLength(3);expect(pendingTransaction(8453,user)).toBeNull();expect(vi.getTimerCount()).toBe(0);
});

it('does not open batch 2 after the wallet changes while batch 1 awaits its receipt',async()=>{
 const f=fixture(),confirmed=vi.fn();let error:any;
 const work=sendRewardClaims({client:f.tracked.client,distributor:registry.legacy.epochDistributor as Address,user,rows:f.rows,send:f.send,onConfirmed:confirmed}).catch(e=>{error=e;});
 await vi.advanceTimersByTimeAsync(310000);f.setAccount(getAddress('0x2222222222222222222222222222222222222222'));f.receipts.set(f.hashOfFirst,f.receipt(f.hashOfFirst));await vi.advanceTimersByTimeAsync(10000);await work;
 expect(error?.message).toContain('Wallet or network changed');expect(f.writes).toHaveLength(1);expect(confirmed).toHaveBeenCalledTimes(1);expect(pendingTransaction(8453,user)).toBeNull();expect(vi.getTimerCount()).toBe(0);
});

it('stops all later claim batches when the delayed first batch reverts',async()=>{
 const f=fixture(),confirmed=vi.fn();let error:any;
 const work=sendRewardClaims({client:f.tracked.client,distributor:registry.legacy.epochDistributor as Address,user,rows:f.rows,send:f.send,onConfirmed:confirmed}).catch(e=>{error=e;});
 await vi.advanceTimersByTimeAsync(310000);f.receipts.set(f.hashOfFirst,f.receipt(f.hashOfFirst,{status:'reverted'}));await vi.advanceTimersByTimeAsync(10000);await work;
 expect(error?.message).toContain('Transaction reverted');expect(f.writes).toHaveLength(1);expect(confirmed).not.toHaveBeenCalled();expect(pendingTransaction(8453,user)).toBeNull();expect(vi.getTimerCount()).toBe(0);
});
