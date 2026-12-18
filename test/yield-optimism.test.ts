import {describe,it,expect} from 'vitest';
import policy from '../config/protocol-yield.json';
import {yieldReadSources,approvedIncomeRecipients,refreshClaimMetadata} from '../server/yield-engine';
import {parseRpcSources} from '../worker/index';
import {canonicalYieldUsdc} from '../src/protocol-data/yield-price';
import {blankLedger,addClaim,addSnapshot,summariseYield,effectiveClaim,claimValue} from '../src/protocol-data/yield-model';
import {priceYieldAssets} from '../server/yield-prices';
import {marketWorth} from './helpers/iaero-market';

const base='https://base-mainnet.g.alchemy.com/v2/test-only-sentinel',op=policy.chains.find(c=>c.chainId===10)!;
describe('Optimism yield coverage',()=>{
 it('recognises the reviewed Base forwarder without depending on the disabled old staking manifest',()=>{
  const source=policy.chains.find(c=>c.chainId===8453)!,unknown='0x9999999999999999999999999999999999999999';
  const recipients=approvedIncomeRecipients(source,{newStack:{ready:false,addresses:{rewardForwarder:unknown}}});
  expect(recipients).toContain('0x5ceef9c4d123c0d0b52311403a30ce115d973884');expect(recipients).not.toContain(unknown);
 });
 it('recovers the full 70-claim Base forwarder cohort in append-only metadata assessments',async()=>{
  const source=policy.chains.find(c=>c.chainId===8453)!,state=blankLedger('1584'),hash='0x'+'11'.repeat(32),timestamp=Math.floor(Date.now()/1000)-10;
  for(let i=0;i<70;i++)addClaim(state,{id:'v2-'+i,chainId:8453,block:'56256938',blockHash:hash,timestamp,transactionHash:hash,logIndex:i,manager:source.seedGauges[0],recipient:'0x5ceef9c4d123c0d0b52311403a30ce115d973884',token:source.usdc!,amount:'1000000',decimals:6,symbol:'USDC',kind:'fees',programId:null,recipientRecognised:false,valueUsdcWad:null,valuation:'unpriced',providers:1});
  const original=structuredClone(state.claims),ctx={source,clients:[{}],header:async()=>({hash}),read:async(_address:string,sig:string)=>sig.includes('decimals')?6:'USDC'};
  await refreshClaimMetadata(ctx as any,state);
  expect(state.claims).toEqual(original);expect(state.claims.every(c=>effectiveClaim(state,c).recipientRecognised===true&&claimValue(state,c)==='1000000000000000000')).toBe(true);
 });
 it('tracks OP from position creation, including its canonical USDC and ETH identity',()=>{
  expect(op.historyFromBlock).toBe('158516596');expect(op.seedGauges).toHaveLength(2);
  expect(canonicalYieldUsdc({chainId:10,token:op.usdc!,decimals:6})).toBe(true);
  expect(canonicalYieldUsdc({chainId:10,token:op.usdc!,decimals:18})).toBe(false);
  expect(policy.economicAssetAliases['10:0x0000000000000000000000000000000000000000']).toBe('10:0x4200000000000000000000000000000000000006');
 });
 it('uses the existing approved Base Alchemy connection without changing the configured other chains',()=>{
  const existing={'8453':[base],'1':['https://eth-mainnet.g.alchemy.com/v2/other-test-sentinel']};
  const parsed=parseRpcSources(JSON.stringify(existing));expect(parsed[10]).toEqual(['https://opt-mainnet.g.alchemy.com/v2/test-only-sentinel']);expect(parsed[1]).toEqual(existing[1]);
  expect(yieldReadSources([base]).find(c=>c.source.chainId===10)?.urls).toEqual(parsed[10]);
 });
 it('preserves explicit OP configuration and an explicit disabled connection',()=>{
  for(const urls of [[],['https://opt-mainnet.g.alchemy.com/v2/explicit-test-sentinel']])expect(parseRpcSources(JSON.stringify({'8453':[base],'10':urls}))[10]).toEqual(urls);
 });
 it('does not derive remote provider credentials from another host',()=>{
  expect(yieldReadSources(['https://base.example.test/v2/test-only-sentinel']).find(c=>c.source.chainId===10)?.urls).toEqual([]);
 });
 it('keeps APY unavailable until OP history and aligned OP observations are complete',()=>{
  const ids=policy.chains.map(c=>c.chainId),state=blankLedger('1584'),end=Math.floor(Date.now()/1000),start=end-86400,E=10n**18n,hash='0x'+'11'.repeat(32);
  for(const chainId of ids.filter(id=>id!==10))state.cursors[chainId]={block:'2',hash,timestamp:end,fromBlock:'1',providers:1,complete:true,gauges:[]};
  const point=(id:string,timestamp:number,chains:number[],amount:string)=>({id,timestamp,recordedAt:end*1000,backingAero:'1000',tvlUsdcWad:(1000n*E).toString(),assets:amount==='0'?[]:[{chainId:10,token:op.usdc!,decimals:6,symbol:'USDC',amount,valueUsdcWad:(BigInt(amount)*10n**12n).toString()}],pendingComplete:false,observedComplete:true,observationProviders:Object.fromEntries(chains.map(id=>[id,1])),chains,errors:[],iaeroMarket:marketWorth(1000n*E,timestamp)});
  addSnapshot(state,point('old-start',start,ids.filter(id=>id!==10),'0'));addSnapshot(state,point('old-end',end,ids.filter(id=>id!==10),'0'));
  expect(summariseYield(state,end,ids,{}, {startedAt:start}).annualised.earnedApy).toBeNull();
  state.cursors[10]={block:'2',hash,timestamp:end,fromBlock:'1',providers:1,complete:true,gauges:[]};
  expect(summariseYield(state,end,ids,{}, {startedAt:start}).annualised.earnedApy).toBeNull();
  addSnapshot(state,point('new-start',start,ids,'0'));addSnapshot(state,point('new-end',end,ids,'1000000'));
  const result=summariseYield(state,end,ids,{}, {startedAt:start});expect(result.annualised.earnedApy).toBeGreaterThan(0);expect(result.annualised.provisional).toBe(true);expect(result.earnedApy7d).toBeNull();
 });
 it('prices OP tokens through an exact chain/address feed and validated USDC reference',async()=>{
  const now=Math.floor(Date.now()/1000),token='0x1111111111111111111111111111111111111111',asset={chainId:10,token,amount:'1000000000000000000',decimals:18,symbol:'TOKEN',valueUsdcWad:null as string|null};
  const fetcher=async()=>new Response(JSON.stringify({coins:{['optimism:'+token]:{symbol:'TOKEN',price:2,timestamp:now,confidence:.99},[policy.pricing.usdcSource.id]:{symbol:'USDC',price:1,timestamp:now,confidence:.99}}}));
  await priceYieldAssets([asset],policy.pricing,{time:now,fetchImpl:fetcher as typeof fetch});expect(asset.valueUsdcWad).toBe('2000000000000000000');
 });
});
