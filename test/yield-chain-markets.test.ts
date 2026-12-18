import {expect,it,vi} from 'vitest';
import {createCurrentYieldPricer} from '../server/yield-current-prices';
import {blankLedger,type YieldAsset} from '../src/protocol-data/yield-model';
import policy from '../config/protocol-yield.json';
const E=10n**18n,now=Date.now(),time=Math.floor(now/1000),token='0xAa07A0e9209e16aC99708C3EC70159c6eF3128A3',quote=policy.currentChainMarketReferences[0],pool='0x'+'12'.repeat(32),usd='base:'+policy.chains[0].usdc!,usdG='robinhood:'+quote.quoteToken;
const config={usdc:policy.chains[0].usdc!,weth:'0x4200000000000000000000000000000000000006',swapper:'0x1111111111111111111111111111111111111111',quoteEndpoint:'https://quotes.example',aliases:[],pricing:policy.pricing,market:policy.currentMarketReference,markets:policy.currentChainMarketReferences};
const asset=(amount='2000000000000000000'):YieldAsset=>({chainId:4663,token,symbol:'ORBIO',decimals:18,amount,valueUsdcWad:null});
const pair=()=>({chainId:'robinhood',pairAddress:pool,baseToken:{address:token,symbol:'ORBIO'},quoteToken:{address:quote.quoteToken,symbol:'USDG'},priceNative:'0.03',priceUsd:'999999',liquidity:{usd:600000,quote:90000}});
function reader(p=pair(),patch:Record<string,unknown>={}){return vi.fn(async(url:string)=>url.includes('dexscreener')?Response.json([p]):Response.json({coins:{[usd]:{symbol:'USDC',price:.8,timestamp:time,confidence:.99},[usdG]:{symbol:'USDG',price:1.2,timestamp:time,confidence:.99,...patch}}}));}
it('converts a six-decimal USDG-quoted reward into USDC using both validated prices without assuming a peg',async()=>{const a=asset();await createCurrentYieldPricer(blankLedger('robinhood'),config,{fetchImpl:reader() as any,now:()=>now})([a]);expect(a.valueUsdcWad).toBe((9n*E/100n).toString());expect(a.price).toMatchObject({source:'market-reference',observedAt:time,reference:'robinhood:'+pool+' via '+usdG,carriedForward:false});});
it('reuses one quote-asset reference for repeated amounts and accepts 32-byte pool IDs',async()=>{const fetcher=reader(),price=createCurrentYieldPricer(blankLedger('robinhood'),config,{fetchImpl:fetcher as any,now:()=>now}),a=asset(),b=asset('3000000000000000000');await price([a]);await price([b]);expect(b.valueUsdcWad).toBe((135n*E/1000n).toString());expect(fetcher).toHaveBeenCalledTimes(2);});
it.each(['chain','base-address','base-symbol','quote-address','quote-symbol','liquidity','quote-depth','pool','price'])('refuses invalid %s market data',async mode=>{const p=pair();if(mode==='chain')p.chainId='base';if(mode==='base-address')p.baseToken.address=config.weth;if(mode==='base-symbol')p.baseToken.symbol='FAKE';if(mode==='quote-address')p.quoteToken.address=config.usdc;if(mode==='quote-symbol')p.quoteToken.symbol='USDC';if(mode==='liquidity')p.liquidity.usd=100;if(mode==='quote-depth')p.liquidity.quote=100;if(mode==='pool')p.pairAddress='invalid';if(mode==='price')p.priceNative='NaN';const a=asset();await createCurrentYieldPricer(blankLedger('robinhood'),config,{fetchImpl:reader(p) as any,now:()=>now})([a]);expect(a.valueUsdcWad).toBeNull();});
it.each([{timestamp:time-policy.pricing.maxAgeSeconds-1},{timestamp:time+61},{confidence:.5},{symbol:'FAKE'}])('rejects stale, future, low-confidence or mismatched USDG evidence %j',async patch=>{const a=asset();await createCurrentYieldPricer(blankLedger('robinhood'),config,{fetchImpl:reader(pair(),patch) as any,now:()=>now})([a]);expect(a.valueUsdcWad).toBeNull();});
it('retains the older USDG/USDC source timestamp rather than the market fetch time',async()=>{const a=asset();await createCurrentYieldPricer(blankLedger('robinhood'),config,{fetchImpl:reader(pair(),{timestamp:time-600}) as any,now:()=>now})([a]);expect(a.price?.observedAt).toBe(time-600);});
it('does not use a market configured with an unknown or incorrectly scaled quote token',async()=>{const a=asset(),fetcher=reader();await createCurrentYieldPricer(blankLedger('robinhood'),{...config,markets:[{...quote,quoteDecimals:18}]},{fetchImpl:fetcher as any,now:()=>now})([a]);expect(a.valueUsdcWad).toBeNull();expect(fetcher.mock.calls.some(([u])=>u.includes('dexscreener'))).toBe(false);});
it('preserves the earlier pair observation when the quote feed takes longer',async()=>{let clock=now;const fetcher=reader(),a=asset();await createCurrentYieldPricer(blankLedger('robinhood'),config,{fetchImpl:async(u:any,o:any)=>{if(String(u).includes('llama'))clock+=15000;return fetcher(u);},now:()=>clock})([a]);expect(a.price?.observedAt).toBe(time);});

it('recovers a quote-asset feed during the second aligned phase without retaining its failed promise',async()=>{
 let recovered=false,quoteReads=0;
 const valid=reader(),fetcher=async(url:string)=>{
  if(url.includes('llama')&&url.includes(encodeURIComponent(usdG))){quoteReads++;if(!recovered)return Response.json({coins:{}});}
  return valid(url);
 },price=createCurrentYieldPricer(blankLedger('quote-retry'),config,{fetchImpl:fetcher as any,now:()=>now}),first=asset();
 await price([first]);expect(first.valueUsdcWad).toBeNull();recovered=true;const second=asset();await price([second]);
 expect(second.valueUsdcWad).toBe((9n*E/100n).toString());expect(quoteReads).toBe(2);
 await price([asset()]);expect(quoteReads).toBe(2);
});
