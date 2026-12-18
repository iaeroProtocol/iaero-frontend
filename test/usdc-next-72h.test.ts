import {describe,expect,it} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {NEXT_WINDOW_SECONDS,axiNext72h,liqNext72h,usdcNext72h,xiNext72h} from '../src/live/usdc-next-72h';
import {UsdcDown,UsdcNext72h,openHours,streamTiming} from '../src/live/usdc-next-72h-view';
import type {XiSnapshot} from '../src/live/xiaero-client';
import type {LiqV3Position} from '../src/live/liq-v3';

const E=10n**18n,U=10n**6n,P=10n**30n,H=3600n;
// Public Base reads at block 58,554,720 (17 Nov 2026 07:41:59 UTC).
const AT=1794901319n;
const XI={rewardRate:18435459582852481557053085903668486n,periodFinish:1795146265n,totalStaked:4869324903365750313740446n,precision:P,timestamp:Number(AT)};
const LIQ={rewardRate:935420953780472684883906799766467n,periodFinish:1795137193n,total:13979365382749412426676509n,precision:P,timestamp:AT};
const xiSnap=(extra:Partial<XiSnapshot>={}):XiSnapshot=>({...XI,xi:10000n*E,axi:5000n*E,axiPrincipal:5025n*E,cash:1234567n,cashVerified:true,block:58554720n,at:Number(AT)*1000,...extra});
const liqPos=(extra:Partial<LiqV3Position>={}):LiqV3Position=>({...LIQ,balance:50000n*E,earned:432100n,stakeReady:true,errors:[],at:Number(AT)*1000,...extra});
const ready=(r:ReturnType<typeof usdcNext72h>)=>{if(r.state!=='ready')throw Error('expected a ready figure');return r;};
// Visible text: drop the screen-reader copies of exact amounts first.
const text=(html:string)=>html.replace(/<span style="position:absolute[^"]*">[^<]*<\/span>/g,'').replace(/<[^>]+>/g,' ').replace(/&#x27;|&#39;/g,"'").replace(/\s+/g,' ');

describe('USDC funded over the next 72 hours',()=>{
 it('is stake / totalStaked × rewardRate / PRECISION × funded seconds, rounded down to a USDC base unit',()=>{
  // 1 of 7 staked units, 1 USDC base unit per second (PRECISION-scaled), full window:
  // 259,200 / 7 = 37,028.57… → 37,028.
  const r=ready(usdcNext72h(1n,{totalStaked:7n,rewardRate:P,periodFinish:1000n+NEXT_WINDOW_SECONDS,precision:P,timestamp:1000}));
  expect(r).toMatchObject({funded:37028n,fundedSeconds:259200n,openSeconds:0n,estimate:0n,at:1000n});
  // The PRECISION read from the contract is the divisor, not an assumed constant.
  expect(ready(usdcNext72h(1n,{totalStaked:7n,rewardRate:P,periodFinish:1000n+NEXT_WINDOW_SECONDS,precision:P/10n,timestamp:1000})).funded).toBe(370285n);
  // Never rounds a fraction up: 3 base units over 72 h shared 1/259,201 → 0.
  expect(ready(usdcNext72h(1n,{totalStaked:259201n*3n,rewardRate:3n*P,periodFinish:NEXT_WINDOW_SECONDS,precision:P,timestamp:0})).funded).toBe(0n);
 });
 it('matches the observed xiAERO and LIQ streams (17 Nov 2026)',()=>{
  const xi=ready(xiNext72h(xiSnap()).result),liq=ready(liqNext72h(liqPos()).result);
  // 10,000 of 4,869,324.90 xiAERO at ≈ $1,593/day for the funded ≈ 68.0 h.
  expect(xi).toMatchObject({funded:9273753n,fundedSeconds:244946n,openSeconds:14254n,estimate:539662n,periodFinish:1795146265n});
  // 50,000 of 13,979,365.38 LIQ at ≈ $81/day for the funded ≈ 65.5 h.
  expect(liq).toMatchObject({funded:789168n,fundedSeconds:235874n,openSeconds:23326n,estimate:78042n,periodFinish:1795137193n});
 });
 it('funds nothing once the stream has ended and leaves the whole window open, with no estimate',()=>{
  for(const periodFinish of [AT,AT-1n,0n]){
   const r=ready(usdcNext72h(10n*E,{...XI,periodFinish}));
   expect(r).toMatchObject({funded:0n,fundedSeconds:0n,openSeconds:NEXT_WINDOW_SECONDS,estimate:0n});
  }
 });
 it('splits a partly funded window into funded hours and an estimate for the rest',()=>{
  const s={totalStaked:100n*E,rewardRate:10n*U*P,precision:P,timestamp:AT,periodFinish:AT+60n*H};
  const r=ready(usdcNext72h(25n*E,s));
  // 25% of 10 USDC/s: 60 h funded = 540,000 USDC; the open 12 h at the same rate = 108,000 USDC.
  expect(r).toMatchObject({fundedSeconds:60n*H,openSeconds:12n*H,funded:540000n*U,estimate:108000n*U});
  // A stream longer than the window counts only 72 h.
  expect(ready(usdcNext72h(25n*E,{...s,periodFinish:AT+100n*H}))).toMatchObject({fundedSeconds:72n*H,openSeconds:0n,funded:648000n*U,estimate:0n});
 });
 it('is zero for no stake, and zero for an empty pool only when the stake is also zero',()=>{
  expect(ready(usdcNext72h(0n,XI))).toMatchObject({funded:0n,estimate:0n});
  expect(ready(usdcNext72h(0n,{...XI,totalStaked:0n}))).toMatchObject({funded:0n,estimate:0n});
  expect(usdcNext72h(1n,{...XI,totalStaked:0n}).state).toBe('unavailable');
  expect(usdcNext72h(XI.totalStaked+1n,XI).state).toBe('unavailable');
 });
 it('is unavailable, never zero, when any stream or position fact is missing or invalid',()=>{
  expect(usdcNext72h(undefined,XI).state).toBe('unavailable');
  expect(usdcNext72h(E,undefined).state).toBe('unavailable');
  for(const bad of [{rewardRate:undefined},{periodFinish:undefined},{precision:undefined},{precision:0n},{totalStaked:undefined},{timestamp:undefined},{timestamp:1.5},{timestamp:-1},{rewardRate:-1n},{periodFinish:2n**256n},{periodFinish:8640000000001n}])
   expect(usdcNext72h(E,{...XI,...bad} as any).state,JSON.stringify(bad,(_k,v)=>typeof v==='bigint'?v.toString():v)).toBe('unavailable');
  // USDC not verified: the reader leaves the stream facts out of the snapshot.
  expect(xiNext72h(xiSnap({rewardRate:undefined,periodFinish:undefined,precision:undefined,cash:undefined})).result.state).toBe('unavailable');
  expect(liqNext72h(liqPos({rewardRate:undefined})).result.state).toBe('unavailable');
  expect(liqNext72h(undefined).result.state).toBe('unavailable');
  expect(xiNext72h(undefined).result.state).toBe('unavailable');
 });
 it('converts aXiAERO with the vault previewRedeem receipts, not the share count',()=>{
  const s=xiSnap(),axi=axiNext72h(s);
  expect(axi.stake).toBe(5025n*E);expect(axi.claimable).toBeUndefined();
  expect(axi.result).toEqual(usdcNext72h(5025n*E,{...XI}));
  expect(ready(axi.result).funded).not.toBe(ready(usdcNext72h(5000n*E,XI)).funded);
  // A failed preview leaves the shares visible elsewhere but this figure unknown.
  expect(axiNext72h(xiSnap({axiPrincipal:undefined})).result.state).toBe('unavailable');
  expect(ready(axiNext72h(xiSnap({axi:0n,axiPrincipal:0n})).result).funded).toBe(0n);
 });
 it('carries claimable USDC from earned() for xiAERO and LIQ',()=>{
  expect(xiNext72h(xiSnap()).claimable).toBe(1234567n);
  expect(liqNext72h(liqPos()).claimable).toBe(432100n);
 });
});

describe('next-72-hours display',()=>{
 const html=(props:Partial<Parameters<typeof UsdcNext72h>[0]>={})=>renderToStaticMarkup(createElement(UsdcNext72h,{xi:{shown:true,data:xiSnap(),reading:false},liq:{shown:true,data:liqPos(),reading:false},onBase:true,...props}));
 const row=(markup:string,key:string)=>text(markup.split('data-next72="'+key+'"')[1]?.split('data-next72=')[0]??'');
 it('rounds displayed USDC down to the cent and keeps the exact amount accessible',()=>{
  const m=renderToStaticMarkup(createElement(UsdcDown,{value:1009999n}));
  expect(m).toContain('>1.00<');expect(m).toContain('1.009999 USDC');
  expect(renderToStaticMarkup(createElement(UsdcDown,{value:9999n}))).toContain('&lt; 0.01');
  expect(renderToStaticMarkup(createElement(UsdcDown,{value:0n}))).toContain('>0.00<');
 });
 it('labels each position, the funded time, the unfunded hours, the estimate and the assumption',()=>{
  const m=html(),t=text(m);
  expect(t).toContain('Your USDC over the next 72 hours');
  expect(row(m,'xi')).toContain('xiAERO staked directly');expect(row(m,'xi')).toContain('9.27 USDC funded');
  expect(row(m,'xi')).toContain('Funded until 20 Nov, 03:44 UTC. The last ~4 h of the 72 are not funded yet.');
  expect(row(m,'xi')).toContain('Estimate only');expect(row(m,'xi')).toContain('0.53 USDC');expect(row(m,'xi')).toContain('They are not funded yet.');
  expect(row(m,'xi')).toContain('Claimable now: 1.23 USDC');
  expect(row(m,'axi')).toContain('aXiAERO auto-compounding');expect(row(m,'axi')).toContain('The vault compounds it into xiAERO; any part not yet compounded is paid to you in USDC when you redeem.');expect(row(m,'axi')).not.toContain('not paid to your wallet');
  expect(row(m,'axi')).not.toContain('Claimable now');
  expect(row(m,'liq')).toContain('LIQ in the USDC pool');expect(row(m,'liq')).toContain('0.78 USDC funded');
  expect(row(m,'liq')).toContain('Funded until 20 Nov, 01:13 UTC. The last ~7 h of the 72 are not funded yet.');
  expect(row(m,'liq')).toContain('Claimable now: 0.43 USDC');
  expect(t).toContain('Hours after that are not funded yet.');expect(t).toContain('not a promise');
  expect(t).toContain('These figures assume your stake and each pool’s total stake stay as they are now. If others stake or withdraw, your share changes.');
  expect(t).toContain('Read at block time 17 Nov, 07:41 UTC.');
  // The rows as shown, each rounded down to the cent: 9.27 + 4.66 (aXiAERO) + 0.78.
  const axi=ready(axiNext72h(xiSnap()).result).funded,total=9270000n+(axi-axi%10000n)+780000n;
  expect(total).toBe(14710000n);
  const cents=total/10000n;expect(t).toContain('Total funded '+(cents/100n).toString()+'.'+(cents%100n).toString().padStart(2,'0')+' USDC');
  expect(row(m,'axi')).toContain(((axi/10000n)/100n).toString()+'.'+((axi/10000n)%100n).toString().padStart(2,'0')+' USDC funded');
  expect(t).toContain('that goes to your aXiAERO shares, not your wallet');
 });
 it('shows an ended stream as unfunded for the whole window, with no estimate',()=>{
  const t=text(html({xi:{shown:true,data:xiSnap({periodFinish:AT-60n}),reading:false}}));
  expect(t).toContain('The xiAERO stream is not funded right now (its last funding ran until 17 Nov, 07:40 UTC). None of the next 72 hours is funded yet.');
  expect(row(html({xi:{shown:true,data:xiSnap({periodFinish:AT-60n}),reading:false}}),'xi')).not.toContain('Estimate only');
  expect(row(html({xi:{shown:true,data:xiSnap({periodFinish:AT-60n}),reading:false}}),'xi')).toContain('0.00 USDC funded');
 });
 it('shows a failed read as unavailable, never as zero, and withholds the total',()=>{
  const m=html({liq:{shown:true,data:liqPos({rewardRate:undefined,earned:undefined}),reading:false}}),liq=row(m,'liq');
  expect(liq).toContain('Unavailable');expect(liq).toContain('It is not shown as zero.');expect(liq).toContain('Claimable now: unavailable');
  expect(liq).not.toMatch(/\d\.\d\d USDC funded/);
  expect(text(m)).toContain('Total funded Unavailable');
  const reading=html({xi:{shown:true,data:undefined,reading:true}});
  expect(row(reading,'xi')).toContain('Reading…');expect(row(reading,'axi')).toContain('Reading…');expect(row(reading,'xi')).not.toContain('0.00');
 });
 it('states zero stakes plainly and hides pools without a deployment',()=>{
  const m=html({xi:{shown:true,data:xiSnap({xi:0n,axi:0n,axiPrincipal:0n}),reading:false},liq:{shown:false,reading:false}});
  expect(row(m,'xi')).toContain('No xiAERO staked directly.');expect(row(m,'xi')).toContain('0.00 USDC funded');expect(row(m,'xi')).not.toContain('Funded until');
  expect(row(m,'axi')).toContain('No aXiAERO held.');
  expect(m).not.toContain('data-next72="liq"');
  expect(renderToStaticMarkup(createElement(UsdcNext72h,{xi:{shown:false,reading:false},liq:{shown:false,reading:false},onBase:true}))).toBe('');
 });
 it('words the stream timing honestly at each boundary',()=>{
  const base={state:'ready' as const,funded:0n,estimate:0n,at:AT};
  expect(streamTiming({...base,periodFinish:0n,fundedSeconds:0n,openSeconds:NEXT_WINDOW_SECONDS},'LIQ')).toBe('The LIQ stream has not been funded yet, so none of the next 72 hours is funded.');
  expect(streamTiming({...base,periodFinish:AT+NEXT_WINDOW_SECONDS,fundedSeconds:NEXT_WINDOW_SECONDS,openSeconds:0n},'LIQ')).toContain('Funded for all of the next 72 hours');
  expect(openHours(1n)).toBe(1);expect(openHours(3600n)).toBe(1);expect(openHours(3601n)).toBe(2);
 });
});
