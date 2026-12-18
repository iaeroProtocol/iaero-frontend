import {describe,expect,it,vi} from 'vitest';
import policy from '../config/protocol-yield.json';
import registry from '../config/base.registry.json';
import {createCurrentYieldPricer,type CurrentPriceFailure} from '../server/yield-current-prices';
import {blankLedger,type YieldAsset} from '../src/protocol-data/yield-model';

const endpoint='https://iaero-frontend.pages.dev/api/rewards/value',origin='https://iaero-frontend.pages.dev';
const token='0x767a739d1a152639e9ea1d8c1bd55fdc5b217d7f',other='0x'+'11'.repeat(20);
const amount=11068956167595561443747n,E=10n**18n,now=Date.parse('2026-11-12T21:32:00Z');
const config={usdc:registry.legacy.USDC,weth:registry.legacy.WETH,swapper:registry.sweep.swapper,quoteEndpoint:'https://quotes.example/api',valueEndpoint:endpoint,
 aliases:[] as {chainId:number;token:string;baseToken:string;decimals:number}[],pricing:policy.pricing,market:policy.currentMarketReference};
const asset=(patch:Partial<YieldAsset>={}):YieldAsset=>({chainId:8453,token,amount:amount.toString(),decimals:18,symbol:'VEIL',valueUsdcWad:null,...patch});
const response=(patch:Record<string,unknown>={})=>({token,amount:amount.toString(),valueWad:(17n*E).toString(),source:'quote',quotedAt:now-45000,...patch});
function fixture(options:{value?:unknown;status?:number;valueFailure?:boolean;rawValue?:boolean;marketValue?:boolean;valueEndpoint?:string}={}){
 const events:CurrentPriceFailure[]=[];
 const fetcher=vi.fn(async(url:string,init?:RequestInit)=>{
  const u=new URL(url);
  if(u.origin===origin&&u.pathname==='/api/rewards/value'){
   if(options.valueFailure)throw Error('https://private-provider.example/private-key');
   return Response.json(options.value??response(),{status:options.status??200});
  }
  if(u.hostname==='quotes.example')return options.rawValue?Response.json({sellToken:u.searchParams.get('sellToken'),buyToken:config.usdc,sellAmount:u.searchParams.get('sellAmount'),buyAmount:'1234567'}):new Response('',{status:403});
  if(u.hostname==='api.dexscreener.com'&&options.marketValue)return Response.json([{chainId:'base',pairAddress:other,baseToken:{address:token,symbol:'VEIL'},quoteToken:{address:config.usdc,symbol:'USDC'},priceNative:'0.002',priceUsd:'999999',liquidity:{usd:100000,quote:50000}}]);
  if(u.hostname==='coins.llama.fi')return Response.json({coins:{}});
  return new Response('',{status:503});
 });
 const price=createCurrentYieldPricer(blankLedger('value-api'),{...config,...(options.valueEndpoint===undefined?{}:{valueEndpoint:options.valueEndpoint})},{fetchImpl:fetcher as any,now:()=>now,onFailure:event=>events.push(event)});
 return {fetcher,events,price,requests:()=>fetcher.mock.calls.filter(([url])=>new URL(url).origin===origin)};
}

describe('current Pages valuation adapter',()=>{
 it.each(['quote','reference'])('prefers a valid %s value and preserves its original amount and millisecond observation',async source=>{
  const f=fixture({value:response({source})}),a=asset();await f.price([a]);
  expect(a.amount).toBe(amount.toString());expect(a.valueUsdcWad).toBe((17n*E).toString());
  expect(a.price).toEqual({source:'swap-quote',observedAt:(now-45000)/1000,reference:endpoint,carriedForward:false});
  expect(f.fetcher).toHaveBeenCalledTimes(1);expect(f.events).toEqual([]);
  const [url,init]=f.fetcher.mock.calls[0],u=new URL(url);
  expect(u.origin+u.pathname).toBe(endpoint);expect(Object.fromEntries(u.searchParams)).toEqual({token,amount:amount.toString(),decimals:'18'});
  expect(init).toMatchObject({headers:{accept:'application/json',origin},cache:'no-store',redirect:'manual'});
  expect(Object.keys(init!.headers!)).toEqual(['accept','origin']);
 });
 it('uses a fresh cached TokenValue timestamp without re-stamping it at fetch completion',async()=>{
  const f=fixture({value:response({quotedAt:now-60000})}),a=asset();await f.price([a]);expect(a.price?.observedAt).toBe(now/1000-60);
 });
 it('keeps genuine positive sub-unit values positive',async()=>{
  const f=fixture({value:response({valueWad:'1'})}),a=asset();await f.price([a]);expect(a.valueUsdcWad).toBe('1');
 });
 it.each([
  {id:'wrong-token',patch:{token:other}},{id:'numeric-token',patch:{token:1}},
  {id:'wrong-amount',patch:{amount:'1'}},{id:'numeric-amount',patch:{amount:Number(amount)}},{id:'noncanonical-amount',patch:{amount:'0'+amount}},
  {id:'non-USDC-peg',patch:{source:'usdc'}},{id:'foreign-source',patch:{source:'price-feed'}},
  {id:'unavailable',patch:{source:'unavailable',valueWad:null}},{id:'null-quote',patch:{valueWad:null}},
  {id:'zero',patch:{valueWad:'0'}},{id:'negative',patch:{valueWad:'-1'}},{id:'numeric-value',patch:{valueWad:17}},
  {id:'overflow',patch:{valueWad:(2n**256n).toString()}},{id:'exponent',patch:{valueWad:'1e18'}},{id:'leading-zero',patch:{valueWad:'017'}},
  {id:'expired-ms',patch:{quotedAt:now-policy.pricing.maxAgeSeconds*1000-1}},{id:'future-ms',patch:{quotedAt:now+60001}},
  {id:'seconds-instead-of-ms',patch:{quotedAt:now/1000}},{id:'string-time',patch:{quotedAt:String(now)}},{id:'unsafe-time',patch:{quotedAt:Number.MAX_SAFE_INTEGER+1}},
 ])('rejects $id without inferring a zero price',async({patch})=>{
  const f=fixture({value:response(patch)}),a=asset();await f.price([a]);
  expect(a.valueUsdcWad).toBeNull();expect(a.price).toBeUndefined();
  expect(f.events).toContainEqual({source:'valuation-api',reason:'invalid-response',token,symbol:'VEIL',status:200});
  expect(f.requests()).toHaveLength(1);
 });
 it.each([
  'https://app.iaero.finance/api/rewards/value','http://iaero-frontend.pages.dev/api/rewards/value',
  'https://foreign.example/api/rewards/value','https://user:password@iaero-frontend.pages.dev/api/rewards/value',
  'https://iaero-frontend.pages.dev/api/rewards/value?key=private','https://iaero-frontend.pages.dev/api/rewards/value#private',
  'https://iaero-frontend.pages.dev/api/0x/quote','https://iaero-frontend.pages.dev/api/rewards/value/',
  'https://iaero-frontend.pages.dev:8443/api/rewards/value',
 ])('never fetches an unpinned valuation endpoint %s',async valueEndpoint=>{
  const f=fixture({valueEndpoint}),a=asset();await f.price([a]);
  expect(f.requests()).toHaveLength(0);expect(f.fetcher.mock.calls.every(([url])=>['quotes.example','api.dexscreener.com','coins.llama.fi'].includes(new URL(url).hostname))).toBe(true);
  expect(f.events).toContainEqual({source:'valuation-api',reason:'invalid-response',token,symbol:'VEIL'});
 });
 it.each(['http','transport','invalid-response'] as const)('keeps the old quote fallback after a valuation %s failure',async reason=>{
  const f=fixture({status:reason==='http'?403:200,valueFailure:reason==='transport',value:reason==='invalid-response'?response({token:other}):undefined,rawValue:true}),a=asset();
  await f.price([a]);expect(a.valueUsdcWad).toBe((1234567n*10n**12n).toString());expect(a.price?.reference).toBe(config.quoteEndpoint);
  expect(f.events).toContainEqual({source:'valuation-api',reason,token,symbol:'VEIL',...(reason==='transport'?{}:{status:reason==='http'?403:200})});
  expect(JSON.stringify(f.events)).not.toMatch(/https?:\/\/|private-key|provider/);expect(f.requests()).toHaveLength(1);
 });
 it('keeps the market fallback after a legitimate 200/unavailable response',async()=>{
  const f=fixture({value:response({source:'unavailable',valueWad:null}),marketValue:true}),a=asset();await f.price([a]);
  expect(a.valueUsdcWad).toBe((amount*2n*10n**15n/E).toString());expect(a.price?.source).toBe('market-reference');
 });
 it('rejects malformed JSON and refuses a redirect before using the old fallback',async()=>{
  for(const mode of ['json','redirect']){
   const events:CurrentPriceFailure[]=[],fetcher=vi.fn(async(url:string)=>new URL(url).origin===origin?new Response(mode==='json'?'private https://private.example/key':'',{status:mode==='json'?200:302,headers:mode==='redirect'?{location:'https://private.example/key'}:{}}):new Response('',{status:403}));
   const price=createCurrentYieldPricer(blankLedger('bad-value'),config,{fetchImpl:fetcher as any,now:()=>now,onFailure:event=>events.push(event)}),a=asset();await price([a]);
   expect(a.valueUsdcWad).toBeNull();expect(events[0]).toEqual({source:'valuation-api',reason:mode==='json'?'invalid-response':'http',token,symbol:'VEIL',status:mode==='json'?200:302});
   expect((fetcher.mock.calls[0] as unknown as [string,RequestInit])[1].redirect).toBe('manual');expect(JSON.stringify(events)).not.toContain('private');
  }
 });
 it('preserves fallback if its optional valuation diagnostic callback throws',async()=>{
  const fetcher=vi.fn(async(url:string)=>new URL(url).origin===origin?new Response('',{status:403}):new URL(url).hostname==='quotes.example'?Response.json({sellToken:token,buyToken:config.usdc,sellAmount:amount.toString(),buyAmount:'1234567'}):new Response('',{status:503}));
  const a=asset(),onFailure=vi.fn(()=>{throw Error('private-logger-error');});
  await createCurrentYieldPricer(blankLedger('logger'),config,{fetchImpl:fetcher as any,now:()=>now,onFailure})([a]);
  expect(onFailure).toHaveBeenCalledTimes(1);expect(a.valueUsdcWad).toBe((1234567n*10n**12n).toString());
 });
 it('bounds valuation requests by the same two price attempts across every phase',async()=>{
  const f=fixture({value:response({source:'unavailable',valueWad:null})});
  for(let i=0;i<5;i++){const a=asset();await f.price([a]);expect(a.valueUsdcWad).toBeNull();}
  expect(f.requests()).toHaveLength(2);
 });
 it('validates the mapped Base token for a reviewed cross-chain alias without rewriting its identity',async()=>{
  const original='0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',a=asset({chainId:1,token:original,symbol:'WETH'});
  const fetcher=vi.fn(async(url:string)=>{const u=new URL(url);expect(u.searchParams.get('token')).toBe(config.weth);return Response.json(response({token:config.weth}));});
  await createCurrentYieldPricer(blankLedger('alias'),{...config,aliases:[{chainId:1,token:original,baseToken:config.weth,decimals:18}]},{fetchImpl:fetcher as any,now:()=>now})([a]);
  expect(a).toMatchObject({chainId:1,token:original,amount:amount.toString(),valueUsdcWad:(17n*E).toString()});expect(fetcher).toHaveBeenCalledTimes(1);
 });
 it('does not call the Base valuation API for a token without a reviewed cross-chain alias',async()=>{
  const f=fixture(),a=asset({chainId:1});await f.price([a]);expect(f.requests()).toHaveLength(0);expect(a.valueUsdcWad).toBeNull();
 });
 it('does not accept a forged reference source when token decimals are unknown',async()=>{
  const f=fixture({value:response({source:'reference'})}),a=asset({decimals:null});await f.price([a]);
  expect(new URL(f.requests()[0][0]).searchParams.has('decimals')).toBe(false);expect(a.valueUsdcWad).toBeNull();
  expect(f.events).toContainEqual({source:'valuation-api',reason:'invalid-response',token,symbol:'VEIL',status:200});
 });
 it('accepts exact canonical USDC only with its six-decimal amount value',async()=>{
  const quantity=1234567n,a=asset({token:config.usdc,symbol:'USDC',amount:quantity.toString(),decimals:6});
  const f=fixture({value:response({token:config.usdc,amount:quantity.toString(),valueWad:(quantity*10n**12n).toString(),source:'usdc'})});
  await f.price([a]);expect(a.valueUsdcWad).toBe((quantity*10n**12n).toString());expect(f.fetcher).toHaveBeenCalledTimes(1);
 });
 it.each(['quote','reference','usdc'])('rejects a forged canonical USDC value with source %s before its unchanged exact-unit fallback',async source=>{
  const quantity=1234567n,a=asset({token:config.usdc,symbol:'USDC',amount:quantity.toString(),decimals:6});
  const f=fixture({value:response({token:config.usdc,amount:quantity.toString(),valueWad:(99n*E).toString(),source})});
  await f.price([a]);expect(a.valueUsdcWad).toBe((quantity*10n**12n).toString());
  expect(f.events).toContainEqual({source:'valuation-api',reason:'invalid-response',token:config.usdc,symbol:'USDC',status:200});
 });
});
