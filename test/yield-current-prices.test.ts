import {describe,it,expect,vi} from 'vitest';
import {createCurrentYieldPricer,finalizePendingPrices,type CurrentPriceFailure} from '../server/yield-current-prices';
import {blankLedger,addSnapshot,validateLedger,type YieldAsset} from '../src/protocol-data/yield-model';
import {yieldPriceNote} from '../src/protocol-data/yield-display';
import {validYieldPrice,freshYieldPrice} from '../src/protocol-data/yield-price';
import policy from '../config/protocol-yield.json';
import {historyHealth} from '../worker/health';
const address=(n:string)=>'0x'+n.repeat(40),token=address('1'),usdc=address('2'),pairAddress=address('3'),now=1793000000000,E18=10n**18n;
const config={usdc,weth:address('4'),swapper:address('5'),quoteEndpoint:'https://quotes.example/api',aliases:[],pricing:{...policy.pricing,usdcSource:{id:'base:'+usdc,symbol:'USDC'},assets:[]},market:{endpoint:'https://api.dexscreener.com',minLiquidityUsdc:10000}};
const asset=(amount='2',patch:Partial<YieldAsset>={}):YieldAsset=>({chainId:8453,token,amount,decimals:0,symbol:'TOKEN',valueUsdcWad:null,...patch});
const pair=(patch:Record<string,unknown>={})=>({chainId:'base',pairAddress,baseToken:{address:token,symbol:'TOKEN'},quoteToken:{address:usdc,symbol:'USDC'},priceNative:'3.25',priceUsd:'999999',liquidity:{usd:100000,quote:50000},...patch});
function saved(age=60,patch:Partial<YieldAsset>={}){const s=blankLedger('prices');addSnapshot(s,{id:'priced',timestamp:now/1000-1200,recordedAt:now-60000,backingAero:'100',tvlUsdcWad:'1000',assets:[asset('2',{valueUsdcWad:(6n*E18).toString(),price:{source:'market-reference',observedAt:now/1000-age,reference:'base:'+pairAddress,carriedForward:false},...patch})],pendingComplete:true,chains:[8453],errors:[]});return s;}
const fail=vi.fn(async()=>new Response('',{status:503}));
describe('shared current reward valuations',()=>{
 it.each(['http','transport','invalid-json'] as const)('reports only fixed public diagnostics for a quote %s failure',async reason=>{
  const events:CurrentPriceFailure[]=[],privateUrl='https://private-provider.example/secret-key',payload='private-response-payload';
  const fetcher=async(url:string)=>{
   if(url.includes('quotes.example')){
    if(reason==='http')return new Response(payload+' '+privateUrl,{status:403});
    if(reason==='invalid-json')return new Response(payload+' '+privateUrl,{status:200});
    throw Object.assign(Error(privateUrl),{provider:privateUrl,body:payload});
   }
   return url.includes('dexscreener')?Response.json([pair()]):Response.json({coins:{}});
  };
  const a=asset();await createCurrentYieldPricer(blankLedger('diagnostics'),config,{fetchImpl:fetcher as any,now:()=>now,onFailure:event=>events.push(event)})([a]);
  expect(events.length).toBeGreaterThan(0);
  for(const event of events){
   expect(event).toEqual({source:'swap-quote',reason,token,symbol:'TOKEN',...(reason==='transport'?{}:{status:reason==='http'?403:200})});
   expect(Object.keys(event).sort()).toEqual((reason==='transport'?['source','reason','token','symbol']:['source','reason','token','symbol','status']).sort());
  }
  expect(JSON.stringify(events)).not.toMatch(/https?:\/\/|secret-key|private-response-payload|provider|body/);
  expect(a.valueUsdcWad).toBe((650n*E18/100n).toString());expect(a.price?.source).toBe('market-reference');
 });
 it('keeps the exact fallback result when the optional diagnostic callback throws',async()=>{
  const onFailure=vi.fn(()=>{throw Error('logger-private-error');}),fetcher=async(url:string)=>url.includes('quotes.example')?new Response('',{status:403}):url.includes('dexscreener')?Response.json([pair()]):Response.json({coins:{}});
  const a=asset();await createCurrentYieldPricer(blankLedger('throwing-diagnostics'),config,{fetchImpl:fetcher as any,now:()=>now,onFailure})([a]);
  expect(onFailure).toHaveBeenCalledTimes(1);expect(a.valueUsdcWad).toBe((650n*E18/100n).toString());expect(a.price).toEqual({source:'market-reference',observedAt:now/1000,reference:'base:'+pairAddress,carriedForward:false});
 });
 it('reports a market HTTP failure using the same fixed public fields',async()=>{
  const events:CurrentPriceFailure[]=[],a=asset(),fetcher=async(url:string)=>new Response('unlogged-response',{status:url.includes('quotes.example')?403:503});
  await createCurrentYieldPricer(saved(),config,{fetchImpl:fetcher as any,now:()=>now,onFailure:event=>events.push(event)})([a]);
  expect(events).toEqual([{source:'swap-quote',reason:'http',token,symbol:'TOKEN',status:403},{source:'market-reference',reason:'http',token,symbol:'TOKEN',status:503}]);
  expect(a.price).toMatchObject({observedAt:now/1000-60,carriedForward:true});
 });
 it('applies the same expiry to saved ratios and cached aligned price observations',()=>{expect(freshYieldPrice(now/1000-1800,1800,60,now/1000)).toBe(true);expect(freshYieldPrice(now/1000-1801,1800,60,now/1000)).toBe(false);expect(freshYieldPrice(now/1000+61,1800,60,now/1000)).toBe(false);});
 it('reports partial pricing to global monitoring even if all chain reads completed',()=>{const h=historyHealth({readAtMs:now,summary:{historyComplete:true,independentCoverageComplete:false,pendingPartial:true},errors:[]},{complete:true,readAtMs:now},true,now);expect(h.healthy).toBe(false);expect(h.status).toBe('partial');expect(h.pricedPendingComplete).toBe(false);});
 it('uses a canonical-USDC market reference when trading quotes refuse the token',async()=>{const fetcher=vi.fn(async(url:string)=>url.includes('quotes.example')?new Response('',{status:422}):url.includes('dexscreener')?Response.json([pair()]):Response.json({coins:{}})),a=asset();const price=createCurrentYieldPricer(blankLedger('p'),config,{fetchImpl:fetcher as any,now:()=>now});await price([a]);expect(a.valueUsdcWad).toBe((650n*E18/100n).toString());expect(a.price?.source).toBe('market-reference');expect(fetcher.mock.calls.filter(([u])=>u.includes('quotes.example'))).toHaveLength(2);expect(yieldPriceNote([a],now/1000)).toContain('does not imply that a swap is available');});
 it('retries an amount-specific VEIL 422 at the original reference unit and preserves its ratio math and provenance',async()=>{
  const veil='0x767a739d1a152639e9ea1d8c1bd55fdc5b217d7f',quantity=11068956167595561443747n,unit=10n**18n;
  const a=asset(quantity.toString(),{token:veil,symbol:'VEIL',decimals:18});
  const fetcher=vi.fn(async(url:string)=>{
   const u=new URL(url);expect(u.hostname).toBe('quotes.example');expect(u.searchParams.get('sellToken')).toBe(veil);
   const amount=u.searchParams.get('sellAmount');
   return amount===quantity.toString()?new Response('',{status:422}):Response.json({sellToken:veil,buyToken:config.usdc,sellAmount:unit.toString(),buyAmount:'1619'});
  });
  await createCurrentYieldPricer(blankLedger('reference-retry'),config,{fetchImpl:fetcher as any,now:()=>now})([a]);
  expect(fetcher.mock.calls.map(([url])=>new URL(url).searchParams.get('sellAmount'))).toEqual([quantity.toString(),unit.toString()]);
  expect(a.amount).toBe(quantity.toString());expect(a.valueUsdcWad).toBe((1619n*10n**12n*quantity/unit).toString());
  expect(a.price).toEqual({source:'swap-quote',observedAt:now/1000,reference:config.quoteEndpoint,carriedForward:false});
 });
 it.each([401,403,429])('keeps HTTP %i as a hard denial without a reference-unit retry',async status=>{
  const fetcher=vi.fn(async(url:string)=>url.includes('quotes.example')?new Response('',{status}):url.includes('dexscreener')?Response.json([pair()]):Response.json({coins:{}})),a=asset();
  await createCurrentYieldPricer(blankLedger('hard-denial'),config,{fetchImpl:fetcher as any,now:()=>now})([a]);
  expect(fetcher.mock.calls.filter(([url])=>url.includes('quotes.example'))).toHaveLength(1);expect(a.price?.source).toBe('market-reference');
 });
 it('bounds amount and unit quote requests when both return 422 across every collection phase',async()=>{
  const fetcher=vi.fn(async(url:string)=>new Response('',{status:url.includes('quotes.example')?422:503}));
  const price=createCurrentYieldPricer(blankLedger('unsupported-reference'),config,{fetchImpl:fetcher as any,now:()=>now});
  for(let i=0;i<5;i++){const a=asset();await price([a]);expect(a.valueUsdcWad).toBeNull();expect(a.price).toBeUndefined();}
  expect(fetcher.mock.calls.filter(([url])=>url.includes('quotes.example')).map(([url])=>new URL(url).searchParams.get('sellAmount'))).toEqual(['2','1','2','1']);
 });
 it('quotes a token once per collection and reuses its ratio for aligned balances and unit-price rows',async()=>{const fetcher=vi.fn(async(url:string)=>{const u=new URL(url);return Response.json({sellAmount:u.searchParams.get('sellAmount'),buyAmount:'6000000'});}),price=createCurrentYieldPricer(blankLedger('p'),config,{fetchImpl:fetcher as any,now:()=>now}),a=asset(),b=asset('3'),unit=asset('1');await price([a]);await price([b,unit]);expect([a,b,unit].map(x=>x.valueUsdcWad)).toEqual([6n*E18,9n*E18,3n*E18].map(String));expect(fetcher).toHaveBeenCalledTimes(1);});
 it('uses the deepest qualifying pair and never treats the USD field as USDC',async()=>{const fetcher=async(url:string)=>url.includes('dexscreener')?Response.json([pair({priceNative:'4',liquidity:{usd:20000,quote:10000}}),pair({priceNative:'7',liquidity:{usd:200000,quote:100000}})]):new Response('',{status:503}),a=asset();await createCurrentYieldPricer(blankLedger('p'),config,{fetchImpl:fetcher as any,now:()=>now})([a]);expect(a.valueUsdcWad).toBe((14n*E18).toString());});
 it.each(['chain','token','symbol','quote','liquidity','price','pair'])('rejects a market reference with mismatched %s',async mode=>{const p=pair();if(mode==='chain')p.chainId='ethereum';if(mode==='token')p.baseToken.address=address('6');if(mode==='symbol')p.baseToken.symbol='FAKE';if(mode==='quote')p.quoteToken.address=address('7');if(mode==='liquidity')p.liquidity.quote=1;if(mode==='price')p.priceNative='NaN';if(mode==='pair')p.pairAddress='invalid';const fetcher=async(url:string)=>url.includes('dexscreener')?Response.json([p]):new Response('',{status:503}),a=asset();await createCurrentYieldPricer(blankLedger('p'),config,{fetchImpl:fetcher as any,now:()=>now})([a]);expect(a.valueUsdcWad).toBeNull();});
 it('uses a durable recent price with current quantities and retains its original age across restarts',async()=>{const state=saved(),original=JSON.stringify(state),a=asset('5');await createCurrentYieldPricer(state,config,{fetchImpl:fail,now:()=>now})([a]);expect(a.valueUsdcWad).toBe((15n*E18).toString());expect(a.price?.observedAt).toBe(now/1000-60);expect(a.price?.carriedForward).toBe(true);expect(yieldPriceNote([a],now/1000)).toContain('Current token balances are used');expect(JSON.stringify(state)).toBe(original);state.snapshots.push({...state.snapshots[0],id:'carried',recordedAt:now,assets:[a]});const b=asset('8');await createCurrentYieldPricer(state,config,{fetchImpl:fail,now:()=>now+60000})([b]);expect(b.price?.observedAt).toBe(a.price?.observedAt);});
 it.each([policy.pricing.maxAgeSeconds+1,-61])('refuses expired or future saved prices (age %s seconds)',async age=>{const a=asset();await createCurrentYieldPricer(saved(age),config,{fetchImpl:fail,now:()=>now})([a]);expect(a.valueUsdcWad).toBeNull();});
 it('does not accept an old unprovenanced value or a same-symbol price on another chain',async()=>{for(const patch of [{price:undefined},{chainId:1},{decimals:18},{symbol:'OTHER'}]){const a=asset();await createCurrentYieldPricer(saved(60,patch),config,{fetchImpl:fail,now:()=>now})([a]);expect(a.valueUsdcWad).toBeNull();}});
 it('prefers a fresh valid quote over an older saved value',async()=>{const a=asset(),fetcher=async(url:string)=>Response.json({sellAmount:new URL(url).searchParams.get('sellAmount'),buyAmount:'2000000'});await createCurrentYieldPricer(saved(),config,{fetchImpl:fetcher as any,now:()=>now})([a]);expect(a.valueUsdcWad).toBe((2n*E18).toString());expect(a.price?.carriedForward).toBe(false);expect(a.price?.observedAt).toBe(now/1000);});
 it('uses a newer validated saved ratio instead of an older valid feed before aligned rows are saved',async()=>{
  const state=saved(300),before=JSON.stringify(state),a=asset('5');
  const fetcher=async(url:string)=>url.includes('llama')?Response.json({coins:{
   [config.pricing.usdcSource.id]:{symbol:'USDC',price:2,timestamp:now/1000,confidence:.99},
   ['base:'+token]:{symbol:'TOKEN',price:4,timestamp:now/1000-900,confidence:.99},
  }}):new Response('',{status:503});
  const proofs=await createCurrentYieldPricer(state,config,{fetchImpl:fetcher as any,now:()=>now})([a]);
  expect(a.valueUsdcWad).toBe((15n*E18).toString());expect(a.price).toEqual({...state.snapshots[0].assets[0].price,carriedForward:true});
  expect(proofs.has('8453:'+token)).toBe(false);expect(JSON.stringify(state)).toBe(before);
 });
 it('retains a newer feed and its USD/USDC proof instead of an older saved market ratio',async()=>{
  const a=asset('5'),fetcher=async(url:string)=>url.includes('llama')?Response.json({coins:{
   [config.pricing.usdcSource.id]:{symbol:'USDC',price:2,timestamp:now/1000,confidence:.99},
   ['base:'+token]:{symbol:'TOKEN',price:4,timestamp:now/1000-10,confidence:.99},
  }}):new Response('',{status:503});
  const proofs=await createCurrentYieldPricer(saved(300),config,{fetchImpl:fetcher as any,now:()=>now})([a]);
  expect(a.valueUsdcWad).toBe((10n*E18).toString());expect(a.price).toMatchObject({source:'price-feed',observedAt:now/1000-10,carriedForward:false});
  expect(proofs.get('8453:'+token)).toMatchObject({priceUsdWad:(4n*E18).toString(),usdcPriceUsdWad:(2n*E18).toString(),kind:'current-estimate'});
 });
 it('does not replace a newer same-run ratio with an already-valued older row',async()=>{
  const fetcher=async(url:string)=>Response.json({sellAmount:new URL(url).searchParams.get('sellAmount'),buyAmount:'6000000'});
  const price=createCurrentYieldPricer(blankLedger('current'),config,{fetchImpl:fetcher as any,now:()=>now});await price([asset()]);
  const a=asset('5',{valueUsdcWad:(5n*E18).toString(),price:{source:'price-feed',observedAt:now/1000-100,reference:'base:'+token,carriedForward:false}});
  await price([a]);expect(a.valueUsdcWad).toBe((15n*E18).toString());expect(a.price?.observedAt).toBe(now/1000);expect(a.price?.source).toBe('swap-quote');
 });
 it('keeps existing incoming-source priority when a saved ratio has the same observedAt',async()=>{
  const a=asset(),fetcher=async(url:string)=>url.includes('llama')?Response.json({coins:{
   [config.pricing.usdcSource.id]:{symbol:'USDC',price:1,timestamp:now/1000,confidence:.99},
   ['base:'+token]:{symbol:'TOKEN',price:2,timestamp:now/1000-60,confidence:.99},
  }}):new Response('',{status:503});
  const proofs=await createCurrentYieldPricer(saved(60),config,{fetchImpl:fetcher as any,now:()=>now})([a]);
  expect(a.valueUsdcWad).toBe((4n*E18).toString());expect(a.price?.source).toBe('price-feed');expect(proofs.has('8453:'+token)).toBe(true);
 });
 it('preserves price provenance in immutable ledger validation and rejects corrupt metadata',()=>{const state=saved();expect(()=>validateLedger(state,'prices')).not.toThrow();state.snapshots[0].assets[0].price!.source='made-up' as any;expect(()=>validateLedger(state,'prices')).toThrow('yield_price_provenance_invalid');expect(validYieldPrice({source:'swap-quote',observedAt:1,reference:'x',carriedForward:false})).toBe(true);});
 it('does not call an unapproved market host',async()=>{const fetcher=vi.fn(async()=>new Response('',{status:422})),a=asset();await createCurrentYieldPricer(blankLedger('p'),{...config,market:{...config.market,endpoint:'https://unapproved.example'}},{fetchImpl:fetcher,now:()=>now})([a]);expect(a.valueUsdcWad).toBeNull();expect(fetcher.mock.calls).toHaveLength(3);});
});


describe('publication-time pending prices',()=>{
 const expiredAge=policy.pricing.maxAgeSeconds+1;
 it('uses a newer aligned price for current quantities without mutating receipts, archived observations or price age',()=>{const state=saved(60),a=asset('5',{valueUsdcWad:'1',price:{source:'price-feed',observedAt:now/1000-expiredAge,reference:'old',carriedForward:false}}),before=JSON.stringify({state,a}),r=finalizePendingPrices([a],state.snapshots,policy.pricing,now);expect(r.assets[0].valueUsdcWad).toBe((15n*E18).toString());expect(r.assets[0].price).toEqual({...state.snapshots[0].assets[0].price,carriedForward:true});expect(r.changedKeys).toEqual(['8453:'+token]);expect(JSON.stringify({state,a})).toBe(before);});
 it('prefers a newer aligned ratio before the early quote expires',()=>{const a=asset('5',{valueUsdcWad:'1',price:{source:'price-feed',observedAt:now/1000-1700,reference:'early',carriedForward:false}});expect(finalizePendingPrices([a],saved(60).snapshots,policy.pricing,now).assets[0].price?.observedAt).toBe(now/1000-60);});
 it.each([{age:expiredAge,patch:{}},{age:-61,patch:{}},{age:60,patch:{chainId:1}},{age:60,patch:{decimals:18}},{age:60,patch:{symbol:'FAKE'}}])('does not refresh an expired value from an invalid or mismatched ratio %j',({age,patch})=>{const a=asset('5',{valueUsdcWad:'1',price:{source:'price-feed',observedAt:now/1000-expiredAge,reference:'old',carriedForward:false}}),r=finalizePendingPrices([a],saved(age,patch).snapshots,policy.pricing,now);expect(r.assets[0].valueUsdcWad).toBeNull();expect(r.assets[0].price).toBeUndefined();});
 it('keeps a newer current estimate and canonical USDC values unchanged',()=>{const a=asset('5',{valueUsdcWad:'1',price:{source:'price-feed',observedAt:now/1000,reference:'new',carriedForward:false}}),u=asset('1000000',{token:policy.chains[0].usdc!,decimals:6,symbol:'USDC',valueUsdcWad:E18.toString()});const r=finalizePendingPrices([a,u],saved(60).snapshots,policy.pricing,now);expect(r.assets).toEqual([a,u]);expect(r.changedKeys).toEqual([]);});
 it('marks monitoring partial when prices expire after an otherwise successful collection',()=>{const h=historyHealth({readAtMs:now,summary:{historyComplete:true,pendingPartial:false},assets:saved(expiredAge).snapshots[0].assets,errors:[]},{complete:true,readAtMs:now},true,now);expect(h.pricedPendingComplete).toBe(false);expect(h.healthy).toBe(false);expect(h.status).toBe('partial');});
});

describe('WETH-quoted reward market references',()=>{
 const wrappedPair=()=>pair({quoteToken:{address:config.weth,symbol:'WETH'},priceNative:'0.85',priceUsd:'999999999',liquidity:{usd:900000,quote:100}});
 const wethPair=()=>pair({pairAddress:address('9'),baseToken:{address:config.weth,symbol:'WETH'},priceNative:'2400',priceUsd:'1'});
 function fetcherFor(rows:any[]= [wrappedPair()],wethRows:any[]=[wethPair()]){return vi.fn(async(url:string)=>{if(url.includes('dexscreener'))return Response.json(new URL(url).pathname.endsWith(config.weth)?wethRows:rows);return new Response('',{status:422});});}
 it('prices a WETH-quoted reward through a separately validated WETH/USDC market and records both references',async()=>{const a=asset(),fetcher=fetcherFor();await createCurrentYieldPricer(blankLedger('cross'),config,{fetchImpl:fetcher as any,now:()=>now})([a]);expect(a.valueUsdcWad).toBe((4080n*E18).toString());expect(a.price).toMatchObject({source:'market-reference',observedAt:now/1000,carriedForward:false});expect(a.price?.reference).toBe('base:'+pairAddress+' via base:'+address('9'));expect(validYieldPrice(a.price)).toBe(true);});
 it('reuses one WETH ratio when the WETH wallet balance and other reward rows are priced later',async()=>{const fetcher=fetcherFor(),price=createCurrentYieldPricer(blankLedger('cross'),config,{fetchImpl:fetcher as any,now:()=>now}),a=asset(),b=asset('3'),weth=asset('1000000000000000000',{token:config.weth,symbol:'WETH',decimals:18});await price([a]);await price([b,weth]);expect(b.valueUsdcWad).toBe((6120n*E18).toString());expect(weth.valueUsdcWad).toBe((2400n*E18).toString());expect(fetcher.mock.calls.filter(([u])=>u.includes('dexscreener')&&new URL(u).pathname.endsWith(config.weth))).toHaveLength(1);});
 it.each(['quote-address','quote-symbol','quote-depth','weth-address','weth-symbol','weth-quote','weth-depth','weth-price','weth-pair','weth-chain'])('rejects a cross price with invalid %s',mode=>{const wrapped=wrappedPair(),weth=wethPair();if(mode==='quote-address')wrapped.quoteToken.address=address('8');if(mode==='quote-symbol')wrapped.quoteToken.symbol='FAKE';if(mode==='quote-depth')wrapped.liquidity.quote=1;if(mode==='weth-address')weth.baseToken.address=address('8');if(mode==='weth-symbol')weth.baseToken.symbol='FAKE';if(mode==='weth-quote')weth.quoteToken.address=address('8');if(mode==='weth-depth')weth.liquidity.quote=1;if(mode==='weth-price')weth.priceNative='0';if(mode==='weth-pair')weth.pairAddress='invalid';if(mode==='weth-chain')weth.chainId='ethereum';const a=asset();return createCurrentYieldPricer(blankLedger('cross'),config,{fetchImpl:fetcherFor([wrapped],[weth]) as any,now:()=>now})([a]).then(()=>expect(a.valueUsdcWad).toBeNull());});
 it('keeps a valid direct USDC pair preferred and never uses the USD field or unrelated quote-token peg',async()=>{const a=asset(),fetcher=fetcherFor([wrappedPair(),pair({priceNative:'3'})]);await createCurrentYieldPricer(blankLedger('cross'),config,{fetchImpl:fetcher as any,now:()=>now})([a]);expect(a.valueUsdcWad).toBe((6n*E18).toString());expect(fetcher.mock.calls.some(([u])=>u.includes('dexscreener')&&new URL(u).pathname.endsWith(config.weth))).toBe(false);});
 it('does not revive an expired WETH ratio after its sources stop responding',async()=>{let time=now,failed=false;const valid=fetcherFor(),fetcher=(url:string)=>failed?Promise.resolve(new Response('',{status:503})):valid(url),price=createCurrentYieldPricer(blankLedger('cross'),config,{fetchImpl:fetcher as any,now:()=>time}),a=asset();await price([a]);failed=true;time+=(policy.pricing.maxAgeSeconds+1)*1000;const b=asset('3');await price([b]);expect(b.valueUsdcWad).toBeNull();expect(a.price?.observedAt).toBe(now/1000);});
});
it('dates a cross market reference at the earlier token-pair read even when the WETH lookup takes longer',async()=>{let time=now;const fetcher=async(url:string)=>{if(!url.includes('dexscreener'))return new Response('',{status:422});const weth=new URL(url).pathname.endsWith(config.weth);if(weth)time+=15000;return Response.json(weth?[pair({pairAddress:address('9'),baseToken:{address:config.weth,symbol:'WETH'},priceNative:'2400'})]:[pair({quoteToken:{address:config.weth,symbol:'WETH'},priceNative:'0.85',liquidity:{usd:900000,quote:100}})]);};const a=asset();await createCurrentYieldPricer(blankLedger('cross-time'),config,{fetchImpl:fetcher as any,now:()=>time})([a]);expect(a.valueUsdcWad).toBe((4080n*E18).toString());expect(time).toBe(now+15000);expect(a.price?.observedAt).toBe(now/1000);});

it('retries one failed token price in a later collection phase without caching failure for the whole run',async()=>{
 let failed=true;const market=vi.fn(async(url:string)=>url.includes('dexscreener')&&!failed?Response.json([pair()]):new Response('',{status:503}));
 const price=createCurrentYieldPricer(blankLedger('transient'),config,{fetchImpl:market as any,now:()=>now}),first=asset();
 await price([first]);expect(first.valueUsdcWad).toBeNull();failed=false;const aligned=asset('3');await price([aligned]);
 expect(aligned.valueUsdcWad).toBe((975n*E18/100n).toString());expect(aligned.price?.source).toBe('market-reference');
 const count=market.mock.calls.filter(([u])=>u.includes('dexscreener')).length;await price([asset('5')]);
 expect(market.mock.calls.filter(([u])=>u.includes('dexscreener'))).toHaveLength(count);
});
it('bounds unsuccessful price retries across multiple aligned collections',async()=>{
 const market=vi.fn(async()=>new Response('',{status:503})),price=createCurrentYieldPricer(blankLedger('bounded'),config,{fetchImpl:market as any,now:()=>now});
 for(let i=0;i<5;i++)await price([asset(String(i+1))]);
 expect(market.mock.calls.filter(([u]:any)=>u.includes('dexscreener'))).toHaveLength(2);
});
 it('evicts an expired successful attempt and permits only one new live quote without changing old observations',async()=>{
  let time=now,quotes=0;
  const fetcher=vi.fn(async(url:string)=>url.includes('quotes.example')?Response.json({sellAmount:new URL(url).searchParams.get('sellAmount'),buyAmount:++quotes===1?'6000000':'12000000'}):new Response('',{status:503}));
  const price=createCurrentYieldPricer(blankLedger('aged-success'),config,{fetchImpl:fetcher as any,now:()=>time}),first=asset();
  await price([first]);const original=structuredClone(first);time+=(policy.pricing.maxAgeSeconds+1)*1000;const aligned=asset('3');await price([aligned]);
  expect(aligned.valueUsdcWad).toBe((12n*E18).toString());expect(aligned.price?.observedAt).toBe(time/1000);expect(quotes).toBe(2);
  time+=(policy.pricing.maxAgeSeconds+1)*1000;const expired=asset('1');await price([expired]);expect(expired.valueUsdcWad).toBeNull();expect(quotes).toBe(2);expect(first).toEqual(original);
 });
