import {describe,expect,it} from 'vitest';
import {stringToHex} from 'viem';
import {createUnsoldAeroPricer} from '../server/yield-aero-pool-prices';
import registry from '../config/base.registry.json';
import type {RealisationContext} from '../server/yield-realised';
import type {UnsoldReward} from '../src/protocol-data/realised-yield';
const token='0x'+'22'.repeat(20),pool='0x'+'33'.repeat(20),factory='0x'+'44'.repeat(20),hubPool='0x'+'55'.repeat(20);
const usdc=registry.legacy.USDC.toLowerCase(),weth=registry.legacy.WETH.toLowerCase();
const asset=():UnsoldReward=>({converter:'0xa397ad9f43967b9ae7ab54e2ddf61cf8c5585bd8',beneficiary:'iAERO',token,symbol:'TOKEN',decimals:6,amount:'2000000',valueUsdcWad:null});
function fixture({registered=true,depth=10000000000n,inverse=false,readFailure=false}={}){
 const calls:{signature:string;block:bigint|undefined}[]=[];
 const ctx={block:123n,read:async(address:string,signature:string,args:unknown[]=[],at?:bigint)=>{
  calls.push({signature,block:at});
  if(readFailure)throw Error('pool outage');
  if(signature.includes('targetFactories'))return [factory];
  if(signature.includes('targetToFactory'))return registered?factory:'0x'+'66'.repeat(20);
  if(signature.includes('factory()'))return factory;
  if(signature.includes('isPool'))return registered;
  if(signature.includes('token0'))return inverse?usdc:token;
  if(signature.includes('token1'))return inverse?token:usdc;
  if(signature.includes('decimals'))return 6;
  if(signature.includes('balanceOf'))return depth;
  if(signature.includes('liquidity'))return 10n**12n;
  if(signature.includes('slot0'))return [inverse?2n**95n:2n**97n,0,0,0,0,true];
  throw Error('unexpected call');
 }} as unknown as RealisationContext;
 const fetcher=(async()=>new Response(JSON.stringify([{chainId:'base',pairAddress:pool,baseToken:{address:token},quoteToken:{address:usdc},liquidity:{usd:999999999},priceUsd:'999999999'}]),{headers:{'content-type':'application/json'}})) as typeof fetch;
 return {ctx,calls,fetcher};
}
describe('finalized Aero estimates for unsold staking rewards',()=>{
 it.each([false,true])('computes the native pool price in either token order, ignoring the discovery API price (inverse=%s)',async inverse=>{
  const f=fixture({inverse}),row=asset();await createUnsoldAeroPricer({fetchImpl:f.fetcher})([row],f.ctx);
  expect(row.valueUsdcWad).toBe((8n*10n**18n).toString());expect(row.poolPrice).toEqual({pool,block:'123'});
  expect(f.calls.every(call=>call.block===123n)).toBe(true);
 });
 it.each([{registered:false},{depth:1000n},{readFailure:true}])('leaves an unverified, shallow or unreadable pool unpriced',async variant=>{
  const f=fixture(variant),row=asset();await createUnsoldAeroPricer({fetchImpl:f.fetcher})([row],f.ctx);
  expect(row.valueUsdcWad).toBeNull();expect(row.poolPrice).toBeUndefined();
 });
 it('requires a separate native WETH/USDC leg before valuing a WETH-quoted token',async()=>{
  const row={...asset(),decimals:18,amount:(10n**18n).toString()};
  const ctx={block:123n,read:async(address:string,signature:string,args:unknown[]=[])=>{
   const hub=address===hubPool;
   if(signature.includes('targetFactories'))return [factory];
   if(signature.includes('targetToFactory')||signature.includes('factory()'))return factory;
   if(signature.includes('isPool'))return true;
   if(signature.includes('token0'))return hub?weth:token;
   if(signature.includes('token1'))return hub?usdc:weth;
   if(signature.includes('decimals'))return address===usdc?6:18;
   if(signature.includes('balanceOf'))return address===usdc?20000n*10n**6n:10n*10n**18n;
   if(signature.includes('slot0')||signature.includes('liquidity'))throw Error('V2');
   if(signature.includes('getReserves'))return hub?[10n*10n**18n,20000n*10n**6n,0n]:[5n*10n**18n,10n*10n**18n,0n];
   if(signature.includes('POOL_TYPE'))return stringToHex('V2_VOLATILE',{size:32});
   throw Error('unexpected call');
  }} as unknown as RealisationContext;
  const fetcher=(async url=>new Response(JSON.stringify([{chainId:'base',pairAddress:String(url).endsWith(weth)?hubPool:pool,baseToken:{address:String(url).endsWith(weth)?weth:token},quoteToken:{address:usdc},liquidity:{usd:100000}}]))) as typeof fetch;
  await createUnsoldAeroPricer({fetchImpl:fetcher})([row],ctx);
  expect(row.valueUsdcWad).toBe((4000n*10n**18n).toString());expect(row.poolPrice).toEqual({pool,viaPool:hubPool,block:'123'});
 });
 it('never converts direct USDC or overwrites an existing price',async()=>{
  const f=fixture(),row={...asset(),valueUsdcWad:'42'};let fetched=false;
  await createUnsoldAeroPricer({fetchImpl:(async()=>{fetched=true;throw Error();}) as typeof fetch})([row],f.ctx);
  expect(row.valueUsdcWad).toBe('42');expect(fetched).toBe(false);
 });
 it('bounds optional estimates without losing token amounts or fabricating a zero price',async()=>{
  const f=fixture(),row=asset();let fetched=false;
  await createUnsoldAeroPricer({budgetMs:0,fetchImpl:(async()=>{fetched=true;throw Error();}) as typeof fetch})([row],f.ctx);
  expect(fetched).toBe(false);expect(row.amount).toBe('2000000');expect(row.valueUsdcWad).toBeNull();expect(f.calls).toEqual([]);
 });
});
