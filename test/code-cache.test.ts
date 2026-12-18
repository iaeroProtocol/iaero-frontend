import {describe,expect,it,vi} from 'vitest';
import {createPublicClient,keccak256,type Address} from 'viem';
import {base,mainnet} from 'viem/chains';
import {CODE_STABLE_FROM,createCodeCache,readHttpTransport} from '../src/live/read-http-fetch';
import {verifyXiDeployment,type XiDeployment} from '../src/live/xiaero-client';

// Release A, item 4: session cache of non-empty runtime code.
const A='0x1111111111111111111111111111111111111111',B='0x2222222222222222222222222222222222222222';
const at=(n:bigint)=>'0x'+n.toString(16),N=CODE_STABLE_FROM+1000n,CODE='0x6080604052';

describe('code cache rules',()=>{
 it('serves the same or a later block, and latest/pending, from the first-seen block',()=>{
  const c=createCodeCache();c.remember(8453,A,at(N),CODE);
  expect(c.read(8453,A,at(N))).toBe(CODE);expect(c.read(8453,A,at(N+5n))).toBe(CODE);
  expect(c.read(8453,A.toUpperCase().replace('0X','0x'),at(N+5n))).toBe(CODE);
  expect(c.read(8453,A,'latest')).toBe(CODE);expect(c.read(8453,A,'pending')).toBe(CODE);
 });
 it('is never used for an earlier block or another tag',()=>{
  const c=createCodeCache();c.remember(8453,A,at(N),CODE);
  expect(c.read(8453,A,at(N-1n))).toBeUndefined();
  for(const tag of ['earliest','safe','finalized',undefined,{blockHash:'0x'+'11'.repeat(32)}])expect(c.read(8453,A,tag)).toBeUndefined();
  expect(c.read(8453,B,at(N))).toBeUndefined();
 });
 it.each([['empty code','0x'],['an EIP-7702 delegation','0xef0100'+'22'.repeat(20)],['an upper-case delegation','0xEF0100'+'22'.repeat(20)],['malformed code','0x123'],['a non-string',null]])('never caches %s',(_name,code)=>{
  const c=createCodeCache();c.remember(8453,A,at(N),code);expect(c.size()).toBe(0);expect(c.read(8453,A,at(N))).toBeUndefined();
 });
 it('never caches or serves another chain, or a block before EIP-6780 applied',()=>{
  const c=createCodeCache();
  c.remember(1,A,at(N),CODE);c.remember(undefined,A,at(N),CODE);c.remember(8453,A,at(CODE_STABLE_FROM-1n),CODE);c.remember(8453,A,'latest',CODE);
  expect(c.size()).toBe(0);
  c.remember(8453,A,at(N),CODE);expect(c.read(1,A,at(N))).toBeUndefined();expect(c.read(undefined,A,at(N))).toBeUndefined();
 });
 it('moves the first-seen block earlier only for identical code, and drops conflicting answers',()=>{
  const c=createCodeCache();c.remember(8453,A,at(N),CODE);c.remember(8453,A,at(N-10n),CODE);expect(c.read(8453,A,at(N-10n))).toBe(CODE);
  c.remember(8453,A,at(N+1n),'0x6001');expect(c.read(8453,A,at(N+2n))).toBeUndefined();expect(c.size()).toBe(0);
 });
 it('stays bounded',()=>{
  const c=createCodeCache(2);for(const x of ['1','2','3'])c.remember(8453,'0x'+x.repeat(40),at(N),CODE);
  expect(c.size()).toBe(2);expect(c.read(8453,'0x'+'1'.repeat(40),at(N))).toBeUndefined();
 });
});

describe('code cache at the read transport',()=>{
 // viem shares HTTP batch schedulers by URL; each fixture uses its own URL.
 let fixtureId=0;
 function setup(chain:any,answer:(address:string,block:string)=>string=()=>CODE){
  const bodies:any[]=[],cache=createCodeCache();
  const fetcher=vi.fn(async(_u:any,init:any)=>{const body=JSON.parse(init.body);bodies.push(body);const reply=(r:any)=>({jsonrpc:'2.0',id:r.id,result:r.method==='eth_getCode'?answer(r.params[0],r.params[1]):'0x'});return Response.json(Array.isArray(body)?body.map(reply):reply(body));});
  const client=createPublicClient({chain,transport:readHttpTransport('http://localhost/api/base?code-cache='+(++fixtureId),fetcher as typeof fetch,{codeCache:cache})});
  const codeCalls=()=>bodies.flat().filter((r:any)=>r.method==='eth_getCode').length;
  return {client,cache,fetcher,codeCalls};
 }
 it('downloads unchanged code once per session, but asks again for an earlier block',async()=>{
  const f=setup(base);
  expect(await f.client.getBytecode({address:A,blockNumber:N})).toBe(CODE);
  expect(await f.client.getBytecode({address:A,blockNumber:N+7n})).toBe(CODE);expect(f.codeCalls()).toBe(1);
  expect(await f.client.getBytecode({address:A,blockNumber:N-1n})).toBe(CODE);expect(f.codeCalls()).toBe(2);
 });
 it('never caches an empty or delegated account on the transport either',async()=>{
  const f=setup(base,address=>address.toLowerCase()===A?'0x':'0xef0100'+'33'.repeat(20));
  await f.client.getBytecode({address:A,blockNumber:N});await f.client.getBytecode({address:A,blockNumber:N});
  await f.client.getBytecode({address:B,blockNumber:N});await f.client.getBytecode({address:B,blockNumber:N});
  expect(f.codeCalls()).toBe(4);expect(f.cache.size()).toBe(0);
 });
 it('does not cache a client configured for another chain, or one without a chain',async()=>{
  for(const chain of [mainnet,undefined]){
   const f=setup(chain);await f.client.getBytecode({address:A,blockNumber:N});await f.client.getBytecode({address:A,blockNumber:N});expect(f.codeCalls()).toBe(2);
  }
 });
 it('leaves the comparison with the accepted hash to the caller on every check',async()=>{
  // A cached, unchanged runtime that does not match the deployment still fails.
  const names=['core','vault','converter','policy','oracle','iAERO','USDC','owner'] as const;
  const d={version:1,enabled:true,chainId:8453,...Object.fromEntries(names.map((n,i)=>[n,('0x'+(i+1).toString(16).padStart(40,'0')) as Address])),codeHashes:Object.fromEntries(names.slice(0,7).map(n=>[n,keccak256('0x6001')]))} as XiDeployment;
  const cache=createCodeCache();for(const n of names.slice(0,7))cache.remember(8453,d[n],at(N),n==='core'?'0x6002':'0x6001');
  const client:any={getChainId:async()=>8453,getBlock:async()=>({number:N,hash:'0x'+'cc'.repeat(32),timestamp:1n}),getBytecode:vi.fn(async(r:any)=>cache.read(8453,r.address,at(r.blockNumber))),readContract:vi.fn()};
  await expect(verifyXiDeployment(client,d,'core')).rejects.toThrow('Staking runtime does not match the accepted deployment');
  expect(client.readContract).not.toHaveBeenCalled();
 });
});
