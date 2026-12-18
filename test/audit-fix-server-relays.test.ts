// Website audit 17 Nov 2026, B-H1 and B-M2: no open 0x relay, no spam-report
// relay, the recorder's quote fallback on the validated route, and per-caller
// pacing of every upstream 0x quote.
import {describe,it,expect,vi} from 'vitest';
import registry from '../config/base.registry.json';
import policy from '../config/protocol-yield.json';
import * as appReadModule from '../worker/app-api';
import {createAppReadApi,createAppPacing,isolatePacing,ZERO_EX_PACE} from '../worker/app-api';
import {createPagesHandler,type PagesEnv} from '../worker/pages';
import {createCurrentYieldPricer} from '../server/yield-current-prices';
import {blankLedger,type YieldAsset} from '../src/protocol-data/yield-model';

const env={BASE_READ_RPC_URLS:'["https://first.example/private-read","https://second.example/private-read"]',ZERO_EX_API_KEY:'private-quote-credential'};
const pagesEnv={...env,APP_ALLOWED_ORIGINS:'["https://app.example"]',ASSETS:{fetch:vi.fn(async()=>new Response('<main>iAERO</main>'))},YIELD_DB:{} as any} as PagesEnv;
const token='0x1111111111111111111111111111111111111111',boot={sweepReady:true,legacyReady:true,snapshot:{independentProviders:2}};
// A 0x answer that echoes the requested sell side, so every amount is a valid quote.
const zeroEx=()=>vi.fn(async(url:URL)=>Response.json({sellToken:url.searchParams.get('sellToken'),buyToken:url.searchParams.get('buyToken'),sellAmount:url.searchParams.get('sellAmount'),buyAmount:'2500000',minBuyAmount:'2475000',transaction:{to:registry.sweep.swapper,data:'0x1234',value:'0'}}));
const fakeClock=()=>{const sleeps:number[]=[];return {sleeps,pacing:createAppPacing({now:()=>1_000_000,sleep:async ms=>{sleeps.push(ms);}})};};
const sweep=(amount:string|number,extra:Record<string,string>={})=>new Request('https://app.example/api/sweep/quote?'+new URLSearchParams({sellToken:token,sellAmount:String(amount),slippageBps:'100',...extra}));
const value=(amount:string|number)=>new Request('https://app.example/api/rewards/value?'+new URLSearchParams({token,amount:String(amount)}));

describe('retired relays (B-H1, B-M2)',()=>{
 it.each([['/api/0x/quote?chainId=8453&sellToken='+token+'&buyToken='+registry.legacy.USDC+'&sellAmount=1&taker='+token+'&swapFeeRecipient='+token+'&swapFeeBps=1000','GET'],['/api/stats','GET'],['/api/prices/token?addresses='+token,'GET'],['/api/spam-report','POST'],['/api/0x/quote','HEAD']])('%s (%s) is an unknown route: 404 and no outbound request, even with the old origin still configured',async(path,method)=>{
  const outbound=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>Response.json({relayed:true}));
  try{
   const reply=await createPagesHandler()(new Request('https://app.example'+path,{method,...(method==='POST'?{headers:{'content-type':'application/json'},body:'[{"token":"0x1"}]'}:{})}),{...pagesEnv,LEGACY_API_ORIGIN:'https://45fcd96f.iaero-frontend.pages.dev'} as PagesEnv);
   expect(reply.status).toBe(404);expect(outbound).not.toHaveBeenCalled();
  }finally{outbound.mockRestore();}
 });
 it('points the recorder and local adapter at the validated sweep quote route on the app host',()=>{
  expect(registry.sweep.quoteEndpoint).toBe('https://app.iaero.finance/api/sweep/quote');
 });
 it('prices a recorder asset through the validated route: fixed chain, taker and recipient, no fee or destination parameters',async()=>{
  const upstream=zeroEx(),api=createAppReadApi(env,{fetchImpl:upstream as any,inspect:async()=>boot}),forwarded:URL[]=[];
  const fetcher=vi.fn(async(url:string)=>{const u=new URL(url);if(u.origin+u.pathname!==registry.sweep.quoteEndpoint)return new Response('',{status:404});forwarded.push(u);return api(new Request('https://app.example'+u.pathname+u.search));});
  const now=Date.now(),config={usdc:registry.legacy.USDC,weth:registry.legacy.WETH,swapper:registry.sweep.swapper,quoteEndpoint:registry.sweep.quoteEndpoint,aliases:[],pricing:{...policy.pricing,assets:[]},market:{endpoint:'https://api.dexscreener.com',minLiquidityUsdc:10000}};
  const asset:YieldAsset={chainId:8453,token,amount:'3000000000000000000',decimals:18,symbol:'TOKEN',valueUsdcWad:null};
  await createCurrentYieldPricer(blankLedger('audit-quote-route'),config as any,{fetchImpl:fetcher as any,now:()=>now})([asset]);
  expect(asset.valueUsdcWad).toBe((2500000n*10n**12n).toString());
  expect(asset.price).toMatchObject({source:'swap-quote',reference:registry.sweep.quoteEndpoint,carriedForward:false});
  expect(Object.fromEntries(forwarded[0].searchParams)).toEqual({sellToken:token,sellAmount:asset.amount,buyToken:registry.legacy.USDC,slippageBps:'100'});
  const [sent]=upstream.mock.calls[0] as unknown as [URL];
  expect(sent.origin+sent.pathname).toBe('https://api.0x.org/swap/allowance-holder/quote');
  expect(Object.fromEntries(sent.searchParams)).toEqual({chainId:'8453',sellToken:token,sellAmount:asset.amount,buyToken:registry.legacy.USDC,taker:registry.sweep.swapper,recipient:registry.sweep.swapper,slippageBps:'100'});
 });
});

describe('per-caller 0x pacing (B-H1)',()=>{
 it('lets a burst through, queues the next calls up to the limit, then answers 429 RATE_LIMITED with Retry-After; another caller is unaffected',async()=>{
  const upstream=zeroEx(),clock=fakeClock(),api=(caller:string)=>createAppReadApi(env,{fetchImpl:upstream as any,inspect:async()=>boot,caller,pacing:clock.pacing});
  const a=api('198.51.100.1');
  const queued=Math.floor(ZERO_EX_PACE.maxQueueMs/1000*ZERO_EX_PACE.perSecond);
  for(let i=1;i<=ZERO_EX_PACE.burst+queued;i++)expect((await a(sweep(i))).status).toBe(200);
  expect(clock.sleeps).toHaveLength(queued);expect(Math.max(...clock.sleeps)).toBeLessThanOrEqual(ZERO_EX_PACE.maxQueueMs);
  const refused=await a(sweep(10_000));
  expect(refused.status).toBe(429);expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);expect((await refused.json() as any).code).toBe('RATE_LIMITED');
  expect(upstream).toHaveBeenCalledTimes(ZERO_EX_PACE.burst+queued);
  const other=await api('198.51.100.2')(sweep(1));expect(other.status).toBe(200);expect(clock.sleeps).toHaveLength(queued);
 });
 it('counts reward valuations with varying amounts (cache misses) and refuses with a retryable 429, never a final "unavailable"',async()=>{
  const upstream=zeroEx(),clock=fakeClock(),api=createAppReadApi(env,{fetchImpl:upstream as any,inspect:async()=>boot,caller:'198.51.100.3',pacing:clock.pacing});
  const allowed=ZERO_EX_PACE.burst+Math.floor(ZERO_EX_PACE.maxQueueMs/1000*ZERO_EX_PACE.perSecond);
  for(let i=1;i<=allowed;i++){const r=await api(value(i));expect(r.status).toBe(200);expect((await r.json() as any).source).toBe('quote');}
  const refused=await api(value(allowed+1));expect(refused.status).toBe(429);expect(refused.headers.get('retry-after')).toMatch(/^\d+$/);
  expect(upstream).toHaveBeenCalledTimes(allowed);
 });
 it('does not charge cache hits: one upstream quote for many identical valuations',async()=>{
  const upstream=zeroEx(),clock=fakeClock(),api=createAppReadApi(env,{fetchImpl:upstream as any,inspect:async()=>boot,caller:'198.51.100.4',pacing:clock.pacing});
  for(let i=0;i<100;i++)expect((await api(value(5))).status).toBe(200);
  expect(upstream).toHaveBeenCalledTimes(1);expect(clock.sleeps).toHaveLength(0);
 });
 it('the Pages handler passes each Cloudflare caller and the isolate-wide pacing to the read API',async()=>{
  const seen:any[]=[],factory=vi.spyOn(appReadModule,'createAppReadApi').mockImplementation(((_env:unknown,options:any)=>{seen.push(options);return async()=>Response.json({ok:true});}) as any);
  try{
   const handler=createPagesHandler();
   for(const ip of ['198.51.100.10','2001:db8:1:2:3::4']){const r=new Request('https://app.example/api/sweep/quote?sellToken='+token,{headers:{'cf-connecting-ip':ip}});Object.assign(r,{cf:{}});expect((await handler(r,pagesEnv)).status).toBe(200);}
   expect(seen.map(o=>o.caller)).toEqual(['198.51.100.10','2001:db8:1:2::/64']);
   expect(seen.every(o=>o.pacing===isolatePacing)).toBe(true);
  }finally{factory.mockRestore();}
 });
});
