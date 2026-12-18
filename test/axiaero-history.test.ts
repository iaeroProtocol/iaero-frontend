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
