import {afterEach,describe,expect,it,vi} from 'vitest';
import {createPublicClient,encodeFunctionData,getAddress,parseAbi,type Address,type EIP1193Provider,type Hash} from 'viem';
import {base} from 'viem/chains';
import {readFileSync} from 'node:fs';
import {createRelayChainCache,readHttpTransport} from '../src/live/read-http-fetch';
import {walletSender,type ReadClient} from '../src/protocol/streamingClient';
import {createGuardedSender,type BaseClient} from '../src/live/client';
import {readRecoveryBaseline,submitWithChainRecovery} from '../src/live/submission-recovery';
import {receiptReadClient,PROVEN_RECEIPT_REUSE_MS} from '../src/live/receipt-read-client';
import {waitForTrackedReceipt,RECEIPT_POLL_MS} from '../src/live/confirmation';
import {inspectBootstrap} from '../server/bootstrap';
import {createAppReadApi} from '../worker/app-api';
import {initialLiveState,type LiveState} from '../src/live/types';
import {pendingTransaction} from '../src/protocol/pendingTransaction';

// Release B: the transaction path (B1 sender steps, B2 block proofs, B3 receipts).
const user=getAddress('0x0682f4ee106d167ca46ed015918e83f6f4e5b571'),to=getAddress('0x2222222222222222222222222222222222222222');
const hash=(n:number)=>('0x'+n.toString(16).padStart(64,'0')) as Hash;
const ABI=parseAbi(['function claimMany(address[],uint256[])','function approve(address,uint256)']);
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();vi.restoreAllMocks();});

function stubBrowser(log?:string[]){
 const storage=new Map<string,string>();
 vi.stubGlobal('window',{localStorage:{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>{log?.push('journal');storage.set(k,v);},removeItem:(k:string)=>{log?.push('journal-cleared');storage.delete(k);}},dispatchEvent:()=>true});
 vi.stubGlobal('navigator',{locks:{request:async(_k:string,_o:unknown,run:(lock:object)=>unknown)=>{log?.push('lock');return run({});}}});
 return storage;
}
// A JSON-RPC relay stub: answers single and batched calls, recording each HTTP request.
function relay(answer:(call:any)=>unknown){
 const requests:any[]=[];
 const fetcher=vi.fn(async(_input:unknown,init?:RequestInit)=>{
  const body=JSON.parse(String(init?.body));requests.push(body);
  const reply=(call:any)=>{const result=answer(call);if(result instanceof Error)return {jsonrpc:'2.0',id:call.id,error:{code:-32000,message:result.message}};return {jsonrpc:'2.0',id:call.id,result};};
  const status=answer({method:'__status'});if(typeof status==='number')return new Response('unavailable',{status});
  return Response.json(Array.isArray(body)?body.map(reply):reply(body));
 });
 return {fetcher:fetcher as unknown as typeof fetch,requests,mock:fetcher};
}
const block=(n:bigint,h:Hash=hash(Number(n)))=>({number:'0x'+n.toString(16),hash:h,parentHash:hash(1),timestamp:'0x'+Math.floor(Date.now()/1000).toString(16),nonce:'0x0',difficulty:'0x0',gasLimit:'0x1',gasUsed:'0x0',miner:to,extraData:'0x',logsBloom:'0x'+'00'.repeat(256),transactionsRoot:hash(2),stateRoot:hash(3),receiptsRoot:hash(4),sha3Uncles:hash(5),size:'0x1',totalDifficulty:'0x0',transactions:[],uncles:[],baseFeePerGas:'0x1',mixHash:hash(6)});

describe('B1: relay chain ID once per session',()=>{
 const client=(url:string,fetcher:typeof fetch,cache?:ReturnType<typeof createRelayChainCache>)=>createPublicClient({chain:base,transport:readHttpTransport(url,fetcher,cache?{relayChain:cache}:{}),batch:{multicall:false},ccipRead:false});
 it('asks the relay once and serves the successful 8453 answer to later checks',async()=>{
  const r=relay(c=>c.method==='eth_chainId'?'0x2105':undefined),cache=createRelayChainCache(),a=client('https://one.example/api/base',r.fetcher,cache),b=client('https://one.example/api/base',r.fetcher,cache);
  expect(await a.getChainId()).toBe(8453);expect(await b.getChainId()).toBe(8453);expect(await a.getChainId()).toBe(8453);
  expect(r.requests.filter(q=>q.method==='eth_chainId')).toHaveLength(1);expect(cache.size()).toBe(1);
 });
 it('never keeps an error or another chain: the next check asks again',async()=>{
  let mode:'down'|'other'|'base'='down';
  const r=relay(c=>c.method==='__status'?(mode==='down'?503:undefined):c.method==='eth_chainId'?(mode==='other'?'0x1':'0x2105'):undefined),cache=createRelayChainCache(),c=client('https://two.example/api/base',r.fetcher,cache);
  await expect(c.getChainId()).rejects.toThrow();expect(cache.size()).toBe(0);
  mode='other';expect(await c.getChainId()).toBe(1);expect(cache.size()).toBe(0);
  mode='base';expect(await c.getChainId()).toBe(8453);expect(await c.getChainId()).toBe(8453);
  expect(r.mock).toHaveBeenCalledTimes(3);
 });
 it('keeps a separate answer per relay URL, and no cache keeps the original per-check read',async()=>{
  const r=relay(c=>c.method==='eth_chainId'?'0x2105':undefined),cache=createRelayChainCache();
  await client('https://three.example/api/base',r.fetcher,cache).getChainId();await client('https://four.example/api/base',r.fetcher,cache).getChainId();
  expect(r.mock).toHaveBeenCalledTimes(2);
  const plain=client('https://five.example/api/base',r.fetcher);await plain.getChainId();await plain.getChainId();expect(r.mock).toHaveBeenCalledTimes(4);
 });
 it('is wired into the page’s relay client with one module-level session cache',()=>{
  const source=readFileSync(new URL('../src/live/client.ts',import.meta.url),'utf8');
  expect(source).toContain('{codeCache:sessionCodeCache,relayChain:sessionRelayChain}');
 });
 // The two facts the cache relies on, checked against the worker code.
 it('relies on the bootstrap refusing a non-Base RPC before any simulation is forwarded',async()=>{
  const wrong={getChainId:async()=>1,getBlock:vi.fn(),getCode:vi.fn(),readContract:vi.fn()};
  await expect(inspectBootstrap([wrong])).rejects.toThrow('Approved Base read connections are required.');expect(wrong.getBlock).not.toHaveBeenCalled();
  const upstream=vi.fn(async()=>Response.json({jsonrpc:'2.0',id:1,result:'0x'}));
  const api=createAppReadApi({BASE_READ_RPC_URLS:'["https://base-mainnet.g.alchemy.com/v2/release-b-fixture"]'},{inspect:async()=>{throw Error('Approved Base read connections are required.');},fetchImpl:upstream as unknown as typeof fetch});
  const reply=await api(new Request('https://app.example/api/base',{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'eth_call',params:[{from:user,to,data:'0x'},'latest']})}));
  expect(reply.status).toBe(503);expect(upstream).not.toHaveBeenCalled();
 });
});

describe('B1: sender steps before the wallet prompt',()=>{
 function fixture(){
  const log:string[]=[];stubBrowser(log);let account:Address|undefined=user,chain=8453,releaseSimulation!:()=>void;
  const held=new Promise<void>(r=>{releaseSimulation=r;});
  const client={getChainId:vi.fn(async()=>{log.push('relay-chain');return chain;}),simulateContract:vi.fn(async(r:any)=>{log.push('simulate');await held;log.push('simulated');return {request:r};}),
   waitForTransactionReceipt:vi.fn(async({hash}:any)=>({status:'success',transactionHash:hash})),getTransactionReceipt:vi.fn(async()=>{throw Error('none');})} as unknown as ReadClient;
  const identity=vi.fn(async()=>{log.push('wallet');return account;});
  const prepare=vi.fn(async()=>{log.push('prepare');return {prepared:true};});
  const write=vi.fn(async(_request:any,_prepared?:unknown)=>{log.push('write');return hash(9);});
  const send=walletSender(client,write,{chainId:8453},user,identity,prepare);
  return {log,client,identity,prepare,write,send,release:()=>releaseSimulation(),setAccount:(a:Address|undefined)=>{account=a;},setChain:(c:number)=>{chain=c;}};
 }
 it('checks the wallet twice (before the simulation and after the lock), reading the prepared baseline beside the simulation',async()=>{
  const f=fixture(),work=f.send(to,ABI,'approve',[to,1n]);
  await vi.waitFor(()=>expect(f.log).toContain('prepare'));expect(f.log).not.toContain('simulated');expect(f.log).not.toContain('lock');
  f.release();expect(await work).toBe(hash(9));
  expect(f.log).toEqual(['relay-chain','wallet','simulate','prepare','simulated','lock','journal','relay-chain','wallet','write','journal','journal-cleared']);
  expect(f.identity).toHaveBeenCalledTimes(2);expect(f.write.mock.calls[0][1]).toEqual({prepared:true});
  expect(f.write.mock.calls[0][0]).toMatchObject({address:to,functionName:'approve',args:[to,1n],account:user,chainId:8453});
 });
 it.each(['account','network'])('still refuses a wallet %s change during the simulation before any write, and clears the journal',async kind=>{
  const f=fixture(),work=f.send(to,ABI,'approve',[to,1n]);await vi.waitFor(()=>expect(f.log).toContain('simulate'));
  if(kind==='account')f.setAccount(to);else f.setAccount(undefined);f.release();
  await expect(work).rejects.toThrow('Wallet or network changed. Refresh before continuing.');
  expect(f.write).not.toHaveBeenCalled();expect(pendingTransaction(8453,user)).toBeNull();expect(f.log.slice(-2)).toEqual(['wallet','journal-cleared']);
 });
 it('still refuses a relay on another chain after the simulation',async()=>{
  const f=fixture(),work=f.send(to,ABI,'approve',[to,1n]);await vi.waitFor(()=>expect(f.log).toContain('simulate'));f.setChain(1);f.release();
  await expect(work).rejects.toThrow('Wallet or network changed');expect(f.write).not.toHaveBeenCalled();expect(pendingTransaction(8453,user)).toBeNull();
 });
 it('never lets the preparation fail a send, and a failed simulation takes no lock or journal entry',async()=>{
  const f=fixture();f.prepare.mockRejectedValueOnce(Error('baseline down'));const work=f.send(to,ABI,'approve',[to,1n]);f.release();
  expect(await work).toBe(hash(9));expect(f.write.mock.calls[0][1]).toBeUndefined();
  const g=fixture();vi.mocked(g.client.simulateContract).mockRejectedValueOnce(Error('reverted'));
  await expect(g.send(to,ABI,'approve',[to,1n])).rejects.toThrow('reverted');expect(g.log).not.toContain('lock');expect(g.log).not.toContain('journal');expect(g.write).not.toHaveBeenCalled();
 });
});

describe('B1: recovery baseline beside the simulation',()=>{
 function guarded(){
  const log:string[]=[];stubBrowser();let releaseSimulation!:()=>void;const held=new Promise<void>(r=>{releaseSimulation=r;});
  const request=vi.fn(async({method}:any):Promise<any>=>{log.push('wallet:'+method);if(method==='eth_accounts')return [user];if(method==='eth_chainId')return '0x2105';if(method==='eth_sendTransaction')return hash(7);throw Error('Unexpected '+method);});
  const client={getChainId:vi.fn(async()=>8453),
   getBlock:vi.fn(async(r:any={})=>{log.push(r.blockTag==='latest'?'head':'block');return {number:r.blockNumber??500n,hash:hash(Number(r.blockNumber??500n))};}),
   getTransactionCount:vi.fn(async(r:any)=>{log.push('nonce@'+r.blockNumber);return 12;}),
   simulateContract:vi.fn(async(r:any)=>{log.push('simulate');await held;log.push('simulated');return {request:r};}),
   waitForTransactionReceipt:vi.fn(async({hash}:any)=>({status:'success',transactionHash:hash})),getTransactionReceipt:vi.fn(async()=>{throw Error('none');})} as unknown as BaseClient;
  const state:LiveState={...initialLiveState(),address:user,chainId:8453};
  return {log,client,request,state,release:()=>releaseSimulation(),provider:{request,on:()=>{},removeListener:()=>{}} as unknown as EIP1193Provider};
 }
 it('reads the head and its nonce while the simulation runs, completes both before the wallet request, and does not read them again',async()=>{
  const f=guarded(),send=await createGuardedSender({client:f.client,provider:f.provider,state:f.state,onBroadcast:()=>{}});
  const work=send(to,ABI,'approve',[to,1n]);
  await vi.waitFor(()=>expect(f.log).toContain('nonce@500'));expect(f.log).not.toContain('simulated');
  f.release();expect(await work).toBe(hash(7));
  const send0=f.log.indexOf('wallet:eth_sendTransaction');
  expect(f.log.indexOf('head')).toBeLessThan(f.log.indexOf('nonce@500'));expect(f.log.indexOf('nonce@500')).toBeLessThan(send0);
  expect(f.client.getTransactionCount).toHaveBeenCalledTimes(1);expect(f.log.filter(e=>e==='head')).toHaveLength(1);
  // Identity: one when the sender is created, one before the simulation, one after the lock.
  expect(f.log.filter(e=>e==='wallet:eth_accounts')).toHaveLength(3);
 });
 it('uses the prepared baseline for recovery when the wallet response never arrives',async()=>{
  vi.useFakeTimers();const data=encodeFunctionData({abi:ABI,functionName:'approve',args:[to,1n]});let head=100n;const txs:any[]=[],receipts=new Map<Hash,any>();
  const client={getBlock:vi.fn(async(r:any={})=>{const n=r.blockNumber??head;return {number:n,hash:hash(Number(n)),transactions:r.includeTransactions?txs.filter(t=>t.blockNumber===n):[]};}),
   getTransactionCount:vi.fn(async(r:any)=>5+txs.filter(t=>t.blockNumber<=r.blockNumber).length),getTransactionReceipt:vi.fn(async({hash}:any)=>receipts.get(hash))} as unknown as BaseClient;
  const prepared=await readRecoveryBaseline(client,user);expect(prepared).toEqual({user,block:100n,nonce:5});
  vi.mocked(client.getBlock).mockClear();vi.mocked(client.getTransactionCount).mockClear();
  const submit=vi.fn(()=>new Promise<Hash>(()=>{}));
  const work=submitWithChainRecovery(client,{account:user,address:to,data},submit,()=>true,prepared);
  await vi.advanceTimersByTimeAsync(1);expect(submit).toHaveBeenCalledTimes(1);expect(client.getBlock).not.toHaveBeenCalled();expect(client.getTransactionCount).not.toHaveBeenCalled();
  head=110n;const tx={hash:hash(41),from:user,to,input:data,value:0n,nonce:5,blockNumber:106n,blockHash:hash(106)};txs.push(tx);
  receipts.set(tx.hash,{transactionHash:tx.hash,from:user,to,status:'success',blockNumber:106n,blockHash:hash(106)});
  await vi.advanceTimersByTimeAsync(10000);expect(await work).toBe(tx.hash);expect(submit).toHaveBeenCalledTimes(1);
 });
 it('reads a fresh baseline when the prepared one belongs to another account or is malformed',async()=>{
  const client={getBlock:vi.fn(async()=>({number:7n,hash:hash(7)})),getTransactionCount:vi.fn(async()=>3),getTransactionReceipt:vi.fn()} as unknown as BaseClient;
  for(const prepared of [{user:to,block:5n,nonce:1},{user,block:-1n,nonce:1},{user,block:5n,nonce:-1}]){
   vi.mocked(client.getTransactionCount).mockClear();const submit=vi.fn(async()=>hash(3));
   expect(await submitWithChainRecovery(client,{account:user,address:to,data:'0x'},submit,()=>true,prepared as any)).toBe(hash(3));expect(client.getTransactionCount).toHaveBeenCalledWith({address:user,blockNumber:7n});
  }
 });
 it('does not submit if the wallet changed after a prepared baseline',async()=>{
  const client={getBlock:vi.fn(),getTransactionCount:vi.fn(),getTransactionReceipt:vi.fn()} as unknown as BaseClient,submit=vi.fn();
  await expect(submitWithChainRecovery(client,{account:user,address:to,data:'0x'},submit,()=>false,{user,block:5n,nonce:1})).rejects.toThrow('Wallet or network changed');expect(submit).not.toHaveBeenCalled();
 });
});

describe('B2: one block proof per step',()=>{
 it('sends a pair of header reads as one HTTP request and keeps blocks with transactions direct',async()=>{
  const r=relay(c=>c.method==='eth_getBlockByNumber'?block(c.params[0]==='latest'?200n:BigInt(c.params[0])):undefined);
  const c=createPublicClient({chain:base,transport:readHttpTransport('https://six.example/api/base',r.fetcher),batch:{multicall:false},ccipRead:false});
  const [latest,at]=await Promise.all([c.getBlock({blockTag:'latest'}),c.getBlock({blockNumber:150n})]);
  expect([latest.number,at.number]).toEqual([200n,150n]);expect(r.mock).toHaveBeenCalledTimes(1);expect(r.requests[0]).toHaveLength(2);
  await c.getBlock({blockNumber:150n,includeTransactions:true});expect(r.requests[1]).toMatchObject({method:'eth_getBlockByNumber',params:['0x96',true]});
 });
 it('proves the receipt anchor with one HTTP request after a confirmed transaction',async()=>{
  const r=relay(c=>c.method==='eth_getBlockByNumber'?block(c.params[0]==='latest'?210n:BigInt(c.params[0])):undefined);
  const source=createPublicClient({chain:base,transport:readHttpTransport('https://seven.example/api/base',r.fetcher),batch:{multicall:false},ccipRead:false}) as unknown as BaseClient;
  const tracked=receiptReadClient(source);tracked.remember({status:'success',transactionHash:hash(77),blockNumber:205n,blockHash:hash(205)},hash(77));
  expect((await tracked.client.getBlock()).number).toBe(210n);
  expect(r.mock).toHaveBeenCalledTimes(1);expect(r.requests[0].map((q:any)=>q.params[0])).toEqual(['latest','0xcd']);
 });
});

describe('B3: receipt waiting for 200 ms blocks',()=>{
 const good=(h:Hash)=>({status:'success',transactionHash:h,blockNumber:300n,blockHash:hash(300)});
 function source(watch:(request:any)=>Promise<any>){
  const polls:number[]=[],start=Date.now();let receipt:any;
  const s={waitForTransactionReceipt:vi.fn(watch),getTransactionReceipt:vi.fn(async()=>{polls.push(Date.now()-start);if(!receipt)throw Error('not found');return receipt;}),getBlock:vi.fn(async({blockNumber}:any)=>({number:blockNumber,hash:hash(Number(blockNumber))}))} as unknown as BaseClient;
  return {s,polls,setReceipt:(r:any)=>{receipt=r;}};
 }
 it('asks viem’s watcher for a 400 ms polling interval',async()=>{
  const f=source(async r=>good(r.hash));expect(await waitForTrackedReceipt(f.s,{hash:hash(1)})).toMatchObject({transactionHash:hash(1)});
  expect(RECEIPT_POLL_MS).toBe(400);expect(vi.mocked(f.s.waitForTransactionReceipt).mock.calls[0][0]).toMatchObject({hash:hash(1),pollingInterval:400});
 });
 it('polls 1 s after the watcher fails and then every 2 s',async()=>{
  vi.useFakeTimers();const f=source(async()=>{throw Error('HTTP request failed. Status: 503');});let result:any;
  const work=waitForTrackedReceipt(f.s,{hash:hash(2)}).then(r=>{result=r;});
  await vi.advanceTimersByTimeAsync(999);expect(f.polls).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);expect(f.polls).toEqual([1000]);
  await vi.advanceTimersByTimeAsync(4000);expect(f.polls).toEqual([1000,3000,5000]);
  f.setReceipt(good(hash(2)));await vi.advanceTimersByTimeAsync(2000);await work;expect(result).toMatchObject({transactionHash:hash(2)});expect(vi.getTimerCount()).toBe(0);
 });
 it('keeps the 5 s cadence while the watcher is alive, and switches when it fails mid-pause',async()=>{
  vi.useFakeTimers();let fail!:(e:unknown)=>void;const f=source(()=>new Promise((_,reject)=>{fail=reject;}));
  const work=waitForTrackedReceipt(f.s,{hash:hash(3)}).catch(()=>{});
  await vi.advanceTimersByTimeAsync(10000);expect(f.polls).toEqual([5000,10000]);
  await vi.advanceTimersByTimeAsync(2500);fail(Error('timeout'));await vi.advanceTimersByTimeAsync(999);expect(f.polls).toEqual([5000,10000]);
  await vi.advanceTimersByTimeAsync(1);expect(f.polls).toEqual([5000,10000,13500]);await vi.advanceTimersByTimeAsync(2000);expect(f.polls).toEqual([5000,10000,13500,15500]);
  f.setReceipt(good(hash(3)));await vi.advanceTimersByTimeAsync(2000);await work;
 });
 it('keeps replacement refusal and the canonical-block check in the faster fallback',async()=>{
  vi.useFakeTimers();const replaced=source(async r=>{r.onReplaced?.({reason:'replaced'});throw Error('replaced');}),seen=vi.fn();
  await expect(waitForTrackedReceipt(replaced.s,{hash:hash(4),onReplaced:seen})).rejects.toThrow('replaced');expect(seen).toHaveBeenCalledTimes(1);expect(replaced.polls).toEqual([]);
  const orphan=source(async()=>{throw Error('503');});orphan.setReceipt({...good(hash(5)),blockHash:hash(999)});let result:any;
  const work=waitForTrackedReceipt(orphan.s,{hash:hash(5)}).then(r=>{result=r;});await vi.advanceTimersByTimeAsync(5000);
  expect(orphan.polls.length).toBeGreaterThanOrEqual(3);expect(result).toBeUndefined();
  orphan.setReceipt(good(hash(5)));await vi.advanceTimersByTimeAsync(2000);await work;expect(result).toMatchObject({blockHash:hash(300)});
 });
});

describe('B3: the sender’s proven receipt is reused once',()=>{
 function fixture(){
  stubBrowser();const receipts=new Map<Hash,any>(),blockHash=hash(900);
  const receipt=(h:Hash,patch:Record<string,unknown>={})=>({status:'success',transactionHash:h,blockNumber:100n,blockHash,from:user,to,logs:[{address:to,data:'0x',topics:[]}],...patch});
  const source={getChainId:vi.fn(async()=>8453),getBlock:vi.fn(async(r:any={})=>({number:r.blockNumber??100n,hash:blockHash,timestamp:1n})),
   simulateContract:vi.fn(async(r:any)=>({request:r})),getTransactionReceipt:vi.fn(async({hash}:any)=>receipts.get(hash)??(()=>{throw Error('not indexed');})()),
   waitForTransactionReceipt:vi.fn(async({hash}:any)=>receipts.get(hash))} as unknown as BaseClient;
  const tracked=receiptReadClient(source),write=vi.fn(async()=>{const h=hash(10+write.mock.calls.length);receipts.set(h,receipt(h));return h;});
  const send=walletSender(tracked.client as unknown as ReadClient,write,{chainId:8453},user,async()=>user);
  return {source,tracked,receipts,receipt,send};
 }
 it('hands the flow the exact receipt the sender proved canonical, without a second fetch or proof',async()=>{
  const f=fixture(),sent=await f.send(to,ABI,'approve',[to,1n]);
  const proofReads=vi.mocked(f.source.getBlock).mock.calls.length,fetches=vi.mocked(f.source.getTransactionReceipt).mock.calls.length;
  const read=await f.tracked.client.getTransactionReceipt({hash:sent});
  expect(read).toMatchObject({transactionHash:sent,status:'success',blockNumber:100n,blockHash:hash(900),logs:[{address:to}]});
  expect(vi.mocked(f.source.getBlock).mock.calls.length).toBe(proofReads);expect(vi.mocked(f.source.getTransactionReceipt).mock.calls.length).toBe(fetches);
  // Once only: the next read fetches and proves again.
  await f.tracked.client.getTransactionReceipt({hash:sent});expect(vi.mocked(f.source.getTransactionReceipt).mock.calls.length).toBe(fetches+1);expect(vi.mocked(f.source.getBlock).mock.calls.length).toBe(proofReads+1);
 });
 it.each(['another hash','an account reset','an expired proof','a changed receipt block'])('fetches and proves again after %s',async kind=>{
  const f=fixture();let sent=await f.send(to,ABI,'approve',[to,1n]).catch(()=>hash(10));
  if(kind==='another hash'){f.receipts.set(hash(55),f.receipt(hash(55)));sent=hash(55);}
  if(kind==='an account reset')f.tracked.reset();
  if(kind==='an expired proof')vi.spyOn(Date,'now').mockReturnValue(Date.now()+PROVEN_RECEIPT_REUSE_MS+1);
  if(kind==='a changed receipt block')f.tracked.remember(f.receipt(sent,{blockNumber:101n,blockHash:hash(901)}),sent);
  const before=vi.mocked(f.source.getTransactionReceipt).mock.calls.length;
  await f.tracked.client.getTransactionReceipt({hash:sent}).catch(()=>{});expect(vi.mocked(f.source.getTransactionReceipt).mock.calls.length).toBe(before+1);
 });
 it('never reuses a reverted receipt',async()=>{
  const f=fixture();const tx=hash(66);f.receipts.set(tx,f.receipt(tx,{status:'reverted'}));
  await f.tracked.client.waitForTransactionReceipt({hash:tx});const before=vi.mocked(f.source.getTransactionReceipt).mock.calls.length;
  await f.tracked.client.getTransactionReceipt({hash:tx});expect(vi.mocked(f.source.getTransactionReceipt).mock.calls.length).toBe(before+1);
 });
});
