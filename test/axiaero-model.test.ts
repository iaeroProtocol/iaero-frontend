import {describe,it,expect} from 'vitest';
import {annualise,conversionView,costBasis,currentIaeroPrice,growthText,IncompleteHistory,profitView,realizedYield,shareGrowth,signedAmount,usdText,valueWad,windowLabel,yieldWindowPlan,type AxiHistoryEvent} from '../src/live/axiaero-model';
import {annualisedApy,WEEK} from '../src/protocol-data/yield-model';

const E=10n**18n,U=10n**6n,A='0x00000000000000000000000000000000000000a1' as const,B='0x00000000000000000000000000000000000000b2' as const;
let n=0;
const e=(kind:AxiHistoryEvent['kind'],shares:bigint,receipts=0n,usdc=0n,counterparty:`0x${string}`=A):AxiHistoryEvent=>({kind,block:BigInt(100+n),logIndex:n++,transaction:('0x'+'1'.repeat(64)) as `0x${string}`,shares,receipts,usdc,counterparty});

describe('aXiAERO average cost basis',()=>{
 it('adds the xiAERO wrapped and the USDC contributed by a wrap',()=>{
  expect(costBasis([e('wrap',100n*E,100n*E,2n*U)])).toMatchObject({shares:100n*E,receipts:100n*E,usdc:2n*U,realizedReceipts:0n,realizedUsdc:0n,redemptions:0});
 });
 it('credits a wrap paid by another sender to the receiving wallet at its full cost',()=>{
  expect(costBasis([e('wrap',50n*E,51n*E,3n*U,B)])).toMatchObject({shares:50n*E,receipts:51n*E,usdc:3n*U});
 });
 it('removes the average cost of partially redeemed shares and books the difference as realized',()=>{
  const b=costBasis([e('wrap',100n*E,100n*E,4n*U),e('wrap',100n*E,110n*E,0n),e('redeem',50n*E,60n*E,3n*U)]);
  // Average cost per share: 1.05 xiAERO + 0.02 USDC. 50 shares carry 52.5 xiAERO + 1 USDC.
  expect(b).toMatchObject({shares:150n*E,receipts:157n*E+E/2n,usdc:3n*U,realizedReceipts:7n*E+E/2n,realizedUsdc:2n*U,redemptions:1});
 });
 it('clears the whole basis on a full redemption, including rounding remainders',()=>{
  const b=costBasis([e('wrap',3n,10n,7n),e('redeem',1n,4n,3n),e('redeem',2n,7n,5n)]);
  expect(b).toMatchObject({shares:0n,receipts:0n,usdc:0n});
  // 10 xiAERO + 7 USDC paid; 11 xiAERO + 8 USDC received over two exits.
  expect(b.realizedReceipts).toBe(1n);expect(b.realizedUsdc).toBe(1n);
 });
 it('adds received shares at their redeem value and removes average cost on transfer out without realizing',()=>{
  const b=costBasis([e('wrap',100n*E,100n*E,0n),e('transferIn',100n*E,120n*E,10n*U,B),e('transferOut',50n*E,0n,0n,B)]);
  expect(b).toMatchObject({shares:150n*E,receipts:165n*E,usdc:15n*U/2n,realizedReceipts:0n,realizedUsdc:0n,redemptions:0});
 });
 it('flags shares that came back from an address this wallet sent shares to (outside review BSX1112-L02)',()=>{
  const M='0x00000000000000000000000000000000000000c3' as const;
  // The reviewer's case: wrap 100 for 100 xiAERO, supply them to a lending market, withdraw when they redeem for 110 + 5 USDC.
  const b=costBasis([e('wrap',100n*E,100n*E,0n),e('transferOut',100n*E,0n,0n,M),e('transferIn',100n*E,110n*E,5n*U,M)]);
  expect(b).toMatchObject({transfersIn:1,returned:true,redemptions:0});
  const v=profitView(b,{shares:100n*E,receipts:110n*E,usdc:5n*U},2n*E);
  expect(v.unrealized.valueWad).toBe(0n);expect(v.realized).toBeUndefined();expect(v).toMatchObject({returned:true,transfersIn:1});
  // Shares from an address this wallet never sent to: counted from arrival, but not a return.
  expect(costBasis([e('wrap',E,E),e('transferIn',E,E,0n,M)])).toMatchObject({transfersIn:1,returned:false});
  // The return is matched by address, case-insensitively; a redemption is not a send.
  expect(costBasis([e('wrap',2n*E,2n*E),e('transferOut',E,0n,0n,M),e('transferIn',E,E,0n,M.toUpperCase().replace('0X','0x') as `0x${string}`)]).returned).toBe(true);
  expect(costBasis([e('wrap',2n*E,2n*E),e('redeem',E,E,0n,M),e('transferIn',E,E,0n,M)]).returned).toBe(false);
  // Wraps only: neither.
  expect(costBasis([e('wrap',E,E)])).toMatchObject({transfersIn:0,returned:false});
 });
 it('rejects an incomplete or disordered history instead of returning a partial basis',()=>{
  expect(()=>costBasis([e('wrap',E,E),e('redeem',2n*E,2n*E)])).toThrow(IncompleteHistory);
  expect(()=>costBasis([e('transferOut',E)])).toThrow(IncompleteHistory);
  const first=e('wrap',E,E),second=e('wrap',E,E);
  expect(()=>costBasis([second,first])).toThrow(IncompleteHistory);
  expect(()=>costBasis([e('wrap',0n,E)])).toThrow(IncompleteHistory);
  expect(()=>profitView(costBasis([e('wrap',E,E)]),{shares:2n*E,receipts:2n*E,usdc:0n})).toThrow(IncompleteHistory);
 });
});

describe('aXiAERO profit',()=>{
 const price=E*6n/10n;
 it('reports unrealized xiAERO and USDC parts and their total at the current iAERO price',()=>{
  const b=costBasis([e('wrap',100n*E,100n*E,1n*U)]);
  const p=profitView(b,{shares:100n*E,receipts:102n*E,usdc:U/2n},price);
  expect(p.unrealized).toEqual({receipts:2n*E,usdc:-U/2n,valueWad:2n*E*6n/10n-E/2n});
  expect(p.realized).toBeUndefined();
 });
 it('includes realized profit once shares were redeemed',()=>{
  const b=costBasis([e('wrap',10n*E,10n*E),e('redeem',5n*E,6n*E,U)]);
  expect(profitView(b,{shares:5n*E,receipts:5n*E,usdc:0n},price).realized).toEqual({receipts:E,usdc:U,valueWad:E*6n/10n+E});
 });
 it('keeps token amounts without a USD total when the price is unavailable',()=>{
  const p=profitView(costBasis([e('wrap',E,E)]),{shares:E,receipts:E+1n,usdc:0n});
  expect(p.unrealized).toEqual({receipts:1n,usdc:0n});
 });
});

describe('iAERO price for the display',()=>{
 const now=1794480000000;
 const boot=(market:Record<string,unknown>)=>({snapshot:{block:'9',timestamp:100,independentProviders:2},readCoverage:undefined,metrics:{market:{readAtMs:now-1000,asOfBlock:'9',blockTimestamp:100,readProviders:2,aeroPriceUsdcWad:null,iaeroPegWad:null,...market}}}) as any;
 it('uses the direct iAERO market price, else AERO price × peg',()=>{
  expect(currentIaeroPrice(boot({iaeroPriceUsdcWad:'600000000000000000'}),now)).toMatchObject({priceWad:6n*E/10n,expiresAt:now-1000+120000});
  expect(currentIaeroPrice(boot({aeroPriceUsdcWad:(8n*E/10n).toString(),iaeroPegWad:(9n*E/10n).toString()}),now)).toMatchObject({priceWad:72n*E/100n});
 });
 it('refuses an expired, foreign-block, null or zero price',()=>{
  expect(currentIaeroPrice(boot({iaeroPriceUsdcWad:'1'}),now+120000)).toHaveProperty('reason');
  expect(currentIaeroPrice({...boot({iaeroPriceUsdcWad:'1'}),snapshot:{block:'10',timestamp:100,independentProviders:2}},now)).toHaveProperty('reason');
  expect(currentIaeroPrice(boot({iaeroPriceUsdcWad:null,aeroPriceUsdcWad:E.toString(),iaeroPegWad:E.toString()}),now)).toHaveProperty('reason');
  expect(currentIaeroPrice(boot({iaeroPriceUsdcWad:'0'}),now)).toHaveProperty('reason');
  expect(currentIaeroPrice(undefined,now)).toHaveProperty('reason');
 });
 it('values one share as xiAERO × price + USDC and hides a negligible USDC part',()=>{
  expect(valueWad(2n*E,3n*U,E/2n)).toBe(E+3n*E);
  expect(conversionView({receipts:1000012n*E/1000000n,usdc:4n},6n*E/10n)).toMatchObject({usdcShown:false,valueWad:1000012n*E/1000000n*6n/10n+4n*10n**12n});
  expect(conversionView({receipts:E,usdc:1500n}).usdcShown).toBe(true);
  expect(conversionView({receipts:E,usdc:0n}).valueWad).toBeUndefined();
 });
});

describe('aXiAERO realized yield',()=>{
 const first=1794443694,day=86400,P=(t:number,receipts:bigint,usdc=0n)=>({block:BigInt(t),timestamp:t,receipts,usdc});
 it('shows growth since the first compound for the first 7 days, then the last 7 days',()=>{
  expect(yieldWindowPlan(first-60,first)).toEqual({kind:'none',since:first});
  expect(yieldWindowPlan(first+3600,first)).toEqual({kind:'growth',since:first,seconds:3600});
  expect(yieldWindowPlan(first+WEEK-1,first)).toEqual({kind:'growth',since:first,seconds:WEEK-1});
  expect(yieldWindowPlan(first+WEEK,first)).toEqual({kind:'week',target:first});
  expect(yieldWindowPlan(first+10*day,first)).toEqual({kind:'week',target:first+3*day});
 });
 it('never annualises a window shorter than 7 days (a 3-day funding stream would read about 2.3x high)',()=>{
  // One weekly funding worth 0.15% of the share value, paid out over 3 days.
  const start=P(first,E),after2Days=P(first+2*day,E+E*15n/10000n*2n/3n),afterWeek=P(first+WEEK,E+E*15n/10000n);
  expect(realizedYield(after2Days,start,E)).toMatchObject({apy:null,reason:'An annual rate needs a full 7-day window.'});
  expect(realizedYield(P(first+WEEK-1,E*2n),start,E).apy).toBeNull();
  const week=realizedYield(afterWeek,start,E);
  expect(week.apy).toBeCloseTo((Math.pow(1.0015,365/7)-1)*100,6);
  expect(week.apy).toBeCloseTo(annualisedApy(E*15n/10000n,E,WEEK)!,6);
  // What the first-week card would have claimed by annualising the 2-day growth.
  const g=shareGrowth(after2Days,start,E);if(g.growth===null)throw Error(g.reason);
  expect(annualise(g.growth,g.seconds)!/week.apy!).toBeGreaterThan(2.3);
 });
 it('reports plain growth inside the first week',()=>{
  const g=shareGrowth(P(first+10*3600,E+E*26n/100000n),P(first,E),E);
  expect(g).toMatchObject({growth:0.00026,seconds:36000});
  expect(growthText(0.00026)).toBe('+0.026%');expect(growthText(-0.0000001)).toBe('> −0.001%');expect(growthText(0)).toBe('0.000%');
  expect(shareGrowth(P(first,E),P(first,E),E)).toMatchObject({growth:null});
 });
 it('excludes iAERO price moves by valuing both ends at the current price',()=>{
  const start=P(first,E,U),now=P(first+2*day,E+E/100n,U);
  // Same share growth; the USDC part weighs more when iAERO is cheaper. No historical price enters.
  expect(shareGrowth(now,start,E/2n).growth).toBeCloseTo(0.005/1.5,12);
  expect(shareGrowth(now,start,2n*E).growth).toBeCloseTo(0.02/3,12);
  // At 0.50 USDC per iAERO, 1 USDC converts to 2 xiAERO: value per share is unchanged.
  expect(shareGrowth(P(first+2*day,3n*E),start,E/2n).growth).toBeCloseTo(0,12);
 });
 it('labels the window',()=>{expect(windowLabel(WEEK)).toBe('7 days');expect(windowLabel(2*day+3600)).toBe('2 days');expect(windowLabel(36*3600)).toBe('1.5 days');});
});

describe('aXiAERO amount text',()=>{
 it('signs profit amounts and dust without showing a false zero',()=>{
  expect(signedAmount(12345n*10n**14n,18,4)).toBe('+1.2345');
  expect(signedAmount(-5n*10n**5n,6,4)).toBe('−0.5000');
  expect(signedAmount(1n,18,4)).toBe('< +0.0001');
  expect(signedAmount(-1n,6,4)).toBe('> −0.0001');
  expect(signedAmount(0n,6,2)).toBe('0.00');
  expect(usdText(1234567n*10n**16n,2,true)).toBe('+$12,345.67');
  expect(usdText(-E/2n,2,true)).toBe('−$0.50');
  expect(usdText(63n*10n**16n,4)).toBe('$0.6300');
  expect(usdText(1n,2,true)).toBe('< +$0.01');
 });
});
