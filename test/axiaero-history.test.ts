import {describe,it,expect,vi} from 'vitest';
import {parseHistoryQuery,readAxiaeroHistory,HistoryRequestError,AXIAERO_HISTORY_PATH} from '../server/axiaero-history';
import {createAppReadApi,readApiPaths} from '../worker/app-api';
import {ACCOUNT,PAYER,POOL,VAULT,CORE,DEPLOY,E,USDC,blockHash,ev,fakeChain,moveTx,redeemTx,wrapTx,type Tx} from './axiaero-fixture';

const q=(extra:Record<string,string>={})=>new URLSearchParams({account:ACCOUNT,from:DEPLOY.toString(),to:(DEPLOY+500n).toString(),...extra});
const history=():Tx[]=>[
 wrapTx(DEPLOY+10n,ACCOUNT,ACCOUNT,100n*E,100n*E),
 wrapTx(DEPLOY+20n,PAYER,ACCOUNT,50n*E+E/2n,50n*E,5n*USDC),
 moveTx(DEPLOY+30n,POOL,ACCOUNT,10n*E),
 moveTx(DEPLOY+40n,ACCOUNT,POOL,20n*E),
 redeemTx(DEPLOY+50n,ACCOUNT,PAYER,40n*E,41n*E,3n*USDC/10n),
 // Unrelated holders: never part of this account's history.
 wrapTx(DEPLOY+60n,PAYER,PAYER,7n*E,7n*E,USDC)
];
const read=(txs=history(),options:Parameters<typeof fakeChain>[1]={},query=parseHistoryQuery(q()))=>{const chain=fakeChain(txs,options);return {chain,result:readAxiaeroHistory(chain.rpc,query)};};

describe('aXiAERO history query',()=>{
 it('accepts a full read from the vault deployment block and an anchored continuation',()=>{
  expect(parseHistoryQuery(q())).toEqual({account:ACCOUNT,from:DEPLOY,to:DEPLOY+500n});
  const after=blockHash(DEPLOY+100n);
  expect(parseHistoryQuery(q({from:(DEPLOY+101n).toString(),after}))).toMatchObject({from:DEPLOY+101n,after});
 });
 it.each([
  ['zero account',{account:'0x0000000000000000000000000000000000000000'}],['bad account',{account:'0x1234'}],
  ['start before deployment',{from:(DEPLOY-1n).toString()}],['end before start',{to:(DEPLOY-1n).toString()}],['non-decimal block',{to:'0x10'}],
  ['continuation without anchor',{from:(DEPLOY+5n).toString()}],['anchor on a full read',{after:blockHash(DEPLOY)}],['unknown parameter',{limit:'5'}]
 ])('rejects %s',(_,extra)=>{expect(()=>parseHistoryQuery(q(extra as Record<string,string>))).toThrow();});
});

describe('aXiAERO history reader',()=>{
 it('reads wraps, a wrap paid by another sender, transfers and a redemption in chain order',async()=>{
  const {result}=read(),report=await result;
  expect(report).toMatchObject({version:1,chainId:8453,vault:VAULT.toLowerCase(),account:ACCOUNT,fromBlock:DEPLOY.toString(),toBlock:(DEPLOY+500n).toString(),toBlockHash:blockHash(DEPLOY+500n)});
  expect(report.events.map(e=>[e.kind,e.shares,e.receipts,e.usdc,e.counterparty])).toEqual([
   ['wrap',(100n*E).toString(),(100n*E).toString(),'0',ACCOUNT],
   // The payer's USDC contribution in the same transaction belongs to the receiver's cost.
   ['wrap',(50n*E).toString(),(50n*E+E/2n).toString(),(5n*USDC).toString(),PAYER],
   // Received shares are valued with previewRedeem at their block (fixture: 1.02 xiAERO + 0.01 USDC per share).
   ['transferIn',(10n*E).toString(),(102n*E/10n).toString(),(USDC/10n).toString(),POOL],
   ['transferOut',(20n*E).toString(),'0','0',POOL],
   ['redeem',(40n*E).toString(),(41n*E).toString(),(3n*USDC/10n).toString(),PAYER]
  ]);
 });
 it('values received shares with an archive call at the transfer block',async()=>{
  const {chain,result}=read(undefined,{preview:(shares,block)=>[shares+block-DEPLOY,7n]});
  const report=await result,call=chain.calls.find(c=>c.method==='eth_call')!;
  expect(call.params[1]).toBe('0x'+(DEPLOY+30n).toString(16));
  expect(report.events[2]).toMatchObject({kind:'transferIn',receipts:(10n*E+30n).toString(),usdc:'7'});
 });
 it('splits a log range the provider refuses and still returns every entry once',async()=>{
  const {chain,result}=read(undefined,{maxRange:64n});
  expect((await result).events).toHaveLength(5);
  expect(chain.calls.filter(c=>c.method==='eth_getLogs').length).toBeGreaterThan(2);
 });
 it('stops instead of returning part of a history when the log budget runs out',async()=>{
  const chain=fakeChain(history(),{maxRange:2n});
  await expect(readAxiaeroHistory(chain.rpc,parseHistoryQuery(q()),{maxLogRequests:20,maxEvents:400})).rejects.toMatchObject({status:503});
 });
 it('treats a self-transfer and zero-value transfer as no change',async()=>{
  const {result}=read([wrapTx(DEPLOY+10n,ACCOUNT,ACCOUNT,E,E),moveTx(DEPLOY+11n,ACCOUNT,ACCOUNT,E),moveTx(DEPLOY+12n,POOL,ACCOUNT,0n)]);
  expect((await result).events.map(e=>e.kind)).toEqual(['wrap']);
 });
 it('answers 425 for a block not served yet (retry the same range) and 409 for a changed anchor (re-read in full)',async()=>{
  const chain=fakeChain(history(),{head:DEPLOY+100n});
  await expect(readAxiaeroHistory(chain.rpc,parseHistoryQuery(q()))).rejects.toMatchObject({status:425});
  expect(chain.calls.some(c=>c.method==='eth_getLogs')).toBe(false);
  const moved=fakeChain(history(),{hashSalt:new Map([[DEPLOY+99n,5]])});
  await expect(readAxiaeroHistory(moved.rpc,parseHistoryQuery(q({from:(DEPLOY+100n).toString(),after:blockHash(DEPLOY+99n)})))).rejects.toMatchObject({status:409});
  const same=fakeChain(history());
  expect((await readAxiaeroHistory(same.rpc,parseHistoryQuery(q({from:(DEPLOY+45n).toString(),after:blockHash(DEPLOY+44n)})))).events.map(e=>e.kind)).toEqual(['redeem']);
 });
 it.each<[string,(t:Tx[])=>void]>([
  ['a mint without its Wrapped event',t=>{t[0].logs.pop();}],
  ['a Wrapped event for another receiver',t=>{t[0].logs[2]=ev.wrapped(ACCOUNT,PAYER,100n*E,100n*E);}],
  ['a USDC contribution from a different sender',t=>{t[1].logs[2]=ev.contributed(POOL,5n*USDC);}],
  ['a burn without its Redeemed event',t=>{t[4].logs.pop();}],
  ['a Redeemed event with different shares',t=>{t[4].logs[2]=ev.redeemed(ACCOUNT,PAYER,39n*E,41n*E,0n);}],
  ['a failed receipt',t=>{t[0].status='0x0';}]
 ])('fails closed on %s',async(_,change)=>{
  const txs=history();change(txs);
  const {result}=read(txs);
  await expect(result).rejects.toBeInstanceOf(HistoryRequestError);
 });
 it('rejects a log from another contract or a removed log',async()=>{
  const chain=fakeChain(history()),rpc=async(method:string,params:readonly any[])=>{const value=await chain.rpc(method,params);return method==='eth_getLogs'&&value.length?[{...value[0],removed:true},...value.slice(1)]:value;};
  await expect(readAxiaeroHistory(rpc,parseHistoryQuery(q()))).rejects.toMatchObject({status:502});
  const foreign=async(method:string,params:readonly any[])=>{const value=await chain.rpc(method,params);return method==='eth_getLogs'&&value.length?[{...value[0],address:CORE.toLowerCase()},...value.slice(1)]:value;};
  await expect(readAxiaeroHistory(foreign,parseHistoryQuery(q()))).rejects.toMatchObject({status:502});
 });
});

describe('deployed history route',()=>{
 const env={BASE_READ_RPC_URLS:'["https://first.example/private-read","https://second.example/private-read"]'};
 it('is a read path with strict input validation and no provider text in errors',async()=>{
  expect(readApiPaths.has(AXIAERO_HISTORY_PATH)).toBe(true);
  const fetchImpl=vi.fn(async()=>{throw Error('https://first.example/private-read exploded');});
  const api=createAppReadApi(env,{fetchImpl:fetchImpl as any,inspect:async()=>({})});
  const bad=await api(new Request('https://app.example'+AXIAERO_HISTORY_PATH+'?account=0x1'));
  expect(bad.status).toBe(400);expect(fetchImpl).not.toHaveBeenCalled();
  expect((await api(new Request('https://app.example'+AXIAERO_HISTORY_PATH+'?'+q(),{method:'POST'}))).status).toBe(405);
  const failed=await api(new Request('https://app.example'+AXIAERO_HISTORY_PATH+'?'+q()));
  expect(failed.status).toBe(503);expect(await failed.text()).not.toMatch(/private-read|exploded/);
 });
 it('serves a complete history over the configured read provider',async()=>{
  const chain=fakeChain(history());
  const answer=async(call:any)=>{try{return {jsonrpc:'2.0',id:call.id,result:await chain.rpc(call.method,call.params??[])};}catch{return {jsonrpc:'2.0',id:call.id,error:{code:-32000,message:'failed'}};}};
  const fetchImpl=vi.fn(async(_:unknown,init:RequestInit)=>{const body=JSON.parse(String(init.body));return Response.json(Array.isArray(body)?await Promise.all(body.map(answer)):await answer(body));});
  const api=createAppReadApi(env,{fetchImpl:fetchImpl as any,inspect:async()=>({})});
  const reply=await api(new Request('https://app.example'+AXIAERO_HISTORY_PATH+'?'+q()));
  expect(reply.status).toBe(200);
  const body=await reply.json() as any;
  expect(body.events.map((e:any)=>e.kind)).toEqual(['wrap','wrap','transferIn','transferOut','redeem']);
  expect(chain.calls.every(c=>['eth_chainId','eth_blockNumber','eth_getBlockByNumber','eth_getLogs','eth_getTransactionReceipt','eth_call'].includes(c.method))).toBe(true);
 },20000);
});

describe('aXiAERO wide-range history (> 10,000 blocks)',()=>{
 const wideTo=DEPLOY+25_000n;
 const wideQuery=()=>parseHistoryQuery(new URLSearchParams({account:ACCOUNT,from:DEPLOY.toString(),to:wideTo.toString()}));
 const wideHistory=():Tx[]=>[
  wrapTx(DEPLOY+10n,ACCOUNT,ACCOUNT,100n*E,100n*E),
  wrapTx(DEPLOY+8_000n,PAYER,ACCOUNT,50n*E+E/2n,50n*E,5n*USDC),
  moveTx(DEPLOY+15_000n,POOL,ACCOUNT,10n*E),
  moveTx(DEPLOY+18_000n,ACCOUNT,POOL,20n*E),
  redeemTx(DEPLOY+24_000n,ACCOUNT,PAYER,40n*E,41n*E,3n*USDC/10n),
  wrapTx(DEPLOY+24_500n,PAYER,PAYER,7n*E,7n*E,USDC)
 ];
 function withAssetTransfers(txs:Tx[],opts:{pageSize?:number;head?:bigint;override?:(req:any,res:any)=>any}={}):ReturnType<typeof fakeChain>{
  const chain=fakeChain(txs,{head:opts.head??wideTo+10n,maxRange:10_000n});
  const baseRpc=chain.rpc;
  const pageSize=opts.pageSize??1000;
  const padded=(a:string)=>'0x'+'0'.repeat(24)+a.slice(2).toLowerCase();
  const transferTopic='0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  const rpc=async(method:string,params:readonly any[])=>{
   if(method==='alchemy_getAssetTransfers'){
    chain.calls.push({method,params});
    const req=params[0],from=BigInt(req.fromBlock),to=BigInt(req.toBlock);
    expect(req.contractAddresses).toEqual([VAULT]);
    expect(req.category).toEqual(['erc20']);
    expect(req.excludeZeroValue).toBe(false);
    // Query fakeChain in 10k slices internally without adding to public calls.
    const rows:{blockNum:string;hash:string}[]=[];
    const topicFilter=req.fromAddress?[transferTopic,padded(req.fromAddress)]:[transferTopic,null,padded(req.toAddress)];
    for(let a=from;a<=to;a+=10_000n){
     const b=a+9_999n<to?a+9_999n:to;
     const slice=await fakeChain(txs,{head:opts.head??wideTo+10n}).rpc('eth_getLogs',[{address:VAULT,fromBlock:'0x'+a.toString(16),toBlock:'0x'+b.toString(16),topics:topicFilter}]);
     for(const l of slice)rows.push({blockNum:l.blockNumber,hash:l.transactionHash});
    }
    const start=req.pageKey?Number(req.pageKey):0;
    const chunk=rows.slice(start,start+pageSize);
    const next=start+pageSize<rows.length?String(start+pageSize):undefined;
    const res={transfers:chunk,...(next?{pageKey:next}:{})};
    return opts.override?opts.override(req,res):res;
   }
   return baseRpc(method,params);
  };
  return {...chain,rpc};
 }

 it('uses alchemy_getAssetTransfers + canonical receipts + 1,000-block canonical tail without sending eth_getLogs over >10,000 blocks',async()=>{
  const chain=withAssetTransfers(wideHistory(),{pageSize:2});
  const report=await readAxiaeroHistory(chain.rpc,wideQuery());
  expect(report.events.map(e=>[e.kind,e.shares,e.receipts,e.usdc,e.counterparty])).toEqual([
   ['wrap',(100n*E).toString(),(100n*E).toString(),'0',ACCOUNT],
   ['wrap',(50n*E).toString(),(50n*E+E/2n).toString(),(5n*USDC).toString(),PAYER],
   ['transferIn',(10n*E).toString(),(102n*E/10n).toString(),(USDC/10n).toString(),POOL],
   ['transferOut',(20n*E).toString(),'0','0',POOL],
   ['redeem',(40n*E).toString(),(41n*E).toString(),(3n*USDC/10n).toString(),PAYER]
  ]);
  const getLogsCalls=chain.calls.filter(c=>c.method==='eth_getLogs');
  expect(getLogsCalls).toHaveLength(2);
  expect(getLogsCalls.every(c=>{const f=(c.params as any)[0];return BigInt(f.toBlock)-BigInt(f.fromBlock)+1n<=1_000n;})).toBe(true);
  expect(chain.calls.filter(c=>c.method==='alchemy_getAssetTransfers').length).toBeGreaterThanOrEqual(3);
  // Receipt cache prevents re-fetching wrap/redeem receipts in resolveMove: exactly 5 unique txs fetched once.
  expect(chain.calls.filter(c=>c.method==='eth_getTransactionReceipt')).toHaveLength(5);
 });

 it('catches a brand-new tip wrap via the canonical 1,000-block eth_getLogs tail even if alchemy_getAssetTransfers lags',async()=>{
  const txs=[...wideHistory(),wrapTx(wideTo,ACCOUNT,ACCOUNT,25n*E,25n*E)];
  // Simulate Alchemy transfer indexer lagging behind the tip (omitting wideTo).
  const chain=withAssetTransfers(txs,{override:(_req,res)=>({transfers:res.transfers.filter((t:any)=>BigInt(t.blockNum)<wideTo),...(res.pageKey?{pageKey:res.pageKey}:{})})});
  const report=await readAxiaeroHistory(chain.rpc,wideQuery());
  expect(report.events).toHaveLength(6);
  expect(report.events.at(-1)).toMatchObject({kind:'wrap',block:wideTo.toString(),shares:(25n*E).toString()});
 });

 it('fails closed on spoofed transfer index entries, reverted receipts, or cycling pageKeys',async()=>{
  const spoof=withAssetTransfers(wideHistory(),{override:(_req,res)=>({transfers:[...res.transfers,{blockNum:'0x'+(DEPLOY+24_500n).toString(16),hash:'0x'+'e'.repeat(56)+'00000006'}]})});
  await expect(readAxiaeroHistory(spoof.rpc,wideQuery())).rejects.toMatchObject({status:502});

  const cycle=withAssetTransfers(wideHistory(),{override:(_req,res)=>({...res,pageKey:'loop'})});
  await expect(readAxiaeroHistory(cycle.rpc,wideQuery())).rejects.toMatchObject({status:502});

  const revertedTxs=wideHistory();revertedTxs[0].status='0x0';
  const reverted=withAssetTransfers(revertedTxs);
  await expect(readAxiaeroHistory(reverted.rpc,wideQuery())).rejects.toMatchObject({status:502});

  const capped=withAssetTransfers(wideHistory(),{pageSize:1});
  await expect(readAxiaeroHistory(capped.rpc,wideQuery(),{maxLogRequests:2,maxEvents:400})).rejects.toMatchObject({status:503,capExceeded:true});
 });

 it('falls back to eth_getLogs only when alchemy_getAssetTransfers is unsupported, never on transient Alchemy errors',async()=>{
  // Non-Alchemy RPC (fakeChain throws "unexpected alchemy_getAssetTransfers"): falls back cleanly to eth_getLogs bisection.
  const nonAlchemy=fakeChain(wideHistory(),{head:wideTo+10n,maxRange:10_000n});
  const report=await readAxiaeroHistory(nonAlchemy.rpc,wideQuery());
  expect(report.events).toHaveLength(5);
  expect(nonAlchemy.calls.some(c=>c.method==='eth_getLogs')).toBe(true);

  // Transient Alchemy outage: propagates error without ever blasting Alchemy with >10k eth_getLogs.
  const baseChain=fakeChain(wideHistory(),{head:wideTo+10n,maxRange:10_000n});
  const transientRpc=async(method:string,params:readonly any[])=>{
   if(method==='alchemy_getAssetTransfers'){baseChain.calls.push({method,params});throw Error('HTTP 503 Service Unavailable');}
   return baseChain.rpc(method,params);
  };
  await expect(readAxiaeroHistory(transientRpc,wideQuery())).rejects.toThrow('HTTP 503');
  expect(baseChain.calls.some(c=>c.method==='eth_getLogs')).toBe(false);
 });
});
