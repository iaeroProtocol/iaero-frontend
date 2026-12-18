import {afterEach,describe,it,expect,vi} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import config from '../config/axiaero-display.json';
import deploymentJson from '../public/xiaero-config.json';

const fixture=vi.hoisted(()=>({app:{} as any,protocol:{data:undefined,unknown:true} as any}));
vi.mock('../src/store',()=>({usePreview:()=>fixture.app}));
vi.mock('../src/live/use-protocol-yield',()=>({useProtocolYield:()=>({...fixture.protocol,error:false,refresh:()=>{}})}));
vi.mock('react',async original=>({...await original<typeof import('react')>(),useSyncExternalStore:(_subscribe:unknown,get:()=>unknown)=>get()}));
import {AxiaeroForecast,AxiaeroInsight,AxiaeroRateNote,ProfitPanel,YieldPanel,conversionText} from '../src/live/axiaero-view';
import {IaeroYieldEstimate} from '../src/live/iaero-yield-view';
import {annualisedApy} from '../src/protocol-data/yield-model';
import {formatYieldPercent} from '../src/protocol-data/yield-display';
import {withBasis} from './helpers/iaero-market';
import {readFileSync} from 'node:fs';
import * as model from '../src/live/axiaero-model';
import {publishAxiaeroRate,type AxiInsight,type ProfitResult} from '../src/live/axiaero-read';
import {costBasis,type AxiHistoryEvent} from '../src/live/axiaero-model';
import type {XiDeployment} from '../src/live/xiaero-client';

const E=10n**18n,U=10n**6n,d=deploymentJson as unknown as XiDeployment,FIRST_TS=config.firstCompound.timestamp;
const price={priceWad:6n*E/10n,readAtMs:Date.now(),expiresAt:Date.now()+120000},noPrice={reason:'The current iAERO price is unavailable or expired.'};
const text=(element:ReturnType<typeof createElement>)=>renderToStaticMarkup(element).replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');
const ev=(kind:AxiHistoryEvent['kind'],i:number,shares:bigint,receipts:bigint,usdc:bigint):AxiHistoryEvent=>({kind,block:BigInt(i),logIndex:i,transaction:('0x'+'1'.repeat(64)) as `0x${string}`,shares,receipts,usdc,counterparty:'0x00000000000000000000000000000000000000a1'});
const ready=(events:AxiHistoryEvent[],holding:{shares:bigint;receipts:bigint;usdc:bigint}):ProfitResult=>({state:'ready',asOfBlock:5n,asOfTimestamp:FIRST_TS+7200,holding,basis:costBasis(events),fetchedAt:1});
const profit=(p:ProfitResult|undefined,extra:Partial<Parameters<typeof ProfitPanel>[0]>={})=>text(createElement(ProfitPanel,{profit:p,price,connected:true,onBase:true,reading:false,...extra}));

describe('aXiAERO profit display states',()=>{
 it('asks to connect or switch network before reading a wallet',()=>{
  expect(profit(undefined,{connected:false})).toContain('Connect your wallet');
  expect(profit(undefined,{onBase:false})).toContain('Switch to Base');
 });
 it('shows reading, unavailable and empty states without a number',()=>{
  expect(profit(undefined,{reading:true})).toContain('Reading your history');
  const failed=profit({state:'unavailable',reason:'Your aXiAERO history could not be read completely.'});
  expect(failed).toContain('Unavailable');expect(failed).toContain('No partial figure is shown.');expect(failed).not.toMatch(/\$\d/);
  expect(profit({state:'none',asOfBlock:1n,asOfTimestamp:1})).toContain('No aXiAERO yet');
 });
 it('says when shares came back to the wallet, or arrived by transfer, and says nothing for wraps only (BSX1112-L02)',()=>{
  const away=(kind:AxiHistoryEvent['kind'],i:number,shares:bigint,receipts:bigint,usdc:bigint,counterparty:`0x${string}`):AxiHistoryEvent=>({...ev(kind,i,shares,receipts,usdc),counterparty});
  const M='0x00000000000000000000000000000000000000c3' as const,P='0x00000000000000000000000000000000000000d4' as const;
  const back=renderToStaticMarkup(createElement(ProfitPanel,{profit:ready([ev('wrap',1,100n*E,100n*E,0n),away('transferOut',2,100n*E,0n,0n,M),away('transferIn',3,100n*E,110n*E,5n*U,M)],{shares:100n*E,receipts:110n*E,usdc:5n*U}),price,connected:true,onBase:true,reading:false}));
  expect(back).toContain('data-axi-returned');expect(back).toContain('growth they earned while away is not included');expect(back).not.toContain('data-axi-transfer-in');
  const bought=renderToStaticMarkup(createElement(ProfitPanel,{profit:ready([away('transferIn',1,10n*E,10n*E,0n,P)],{shares:10n*E,receipts:11n*E,usdc:0n}),price,connected:true,onBase:true,reading:false}));
  expect(bought).toContain('data-axi-transfer-in');expect(bought).toContain('count from their value when they arrived');expect(bought).not.toContain('data-axi-returned');
  const wrapped=renderToStaticMarkup(createElement(ProfitPanel,{profit:ready([ev('wrap',1,E,E,0n)],{shares:E,receipts:2n*E,usdc:0n}),price,connected:true,onBase:true,reading:false}));
  expect(wrapped).not.toContain('data-axi-returned');expect(wrapped).not.toContain('data-axi-transfer-in');
 });
 it('shows the unrealized total at today’s price with signed xiAERO and USDC parts',()=>{
  const out=profit(ready([ev('wrap',1,100n*E,100n*E,U)],{shares:100n*E,receipts:102n*E,usdc:U/2n}));
  expect(out).toContain('+$0.70');expect(out).toContain('+2.0000 xiAERO');expect(out).toContain('−0.5000 USDC');
  expect(out).toContain('Total at today’s iAERO price');expect(out).not.toContain('Realized');
  expect(out).toContain('100.0000 xiAERO + 1.0000 USDC');
 });
 it('adds realized profit after a redemption',()=>{
  const out=profit(ready([ev('wrap',1,10n*E,10n*E,0n),ev('redeem',2,5n*E,6n*E,U)],{shares:5n*E,receipts:5n*E,usdc:0n}));
  expect(out).toContain('Realized');expect(out).toContain('+1.0000 xiAERO · +1.0000 USDC ≈ +$1.60');
 });
 it('keeps token parts but no USD total when the iAERO price is unavailable',()=>{
  const out=profit(ready([ev('wrap',1,E,E,0n)],{shares:E,receipts:2n*E,usdc:0n}),{price:noPrice});
  expect(out).toContain('—');expect(out).toContain(noPrice.reason);expect(out).toContain('+1.0000 xiAERO');
 });
 it('refuses a history that does not match the current balance',()=>{
  expect(profit(ready([ev('wrap',1,E,E,0n)],{shares:2n*E,receipts:2n*E,usdc:0n}))).toContain('Unavailable');
 });
});

describe('aXiAERO measured yield display states',()=>{
 const snapshot=(timestamp:number,perShare=E+E/1000n)=>({block:10n,blockHash:('0x'+'2'.repeat(64)) as `0x${string}`,timestamp,at:Date.now(),perShare:{receipts:perShare,usdc:0n}});
 const start={block:1n,timestamp:FIRST_TS,receipts:E,usdc:0n};
 const yieldText=(insight:AxiInsight|undefined,extra:Partial<Parameters<typeof YieldPanel>[0]>={})=>text(createElement(YieldPanel,{insight,price,reading:false,...extra}));
 it('shows measured growth since the first compound, not annualized, for the first 7 days',()=>{
  const out=yieldText({snapshot:snapshot(FIRST_TS+10*3600,E+E*26n/100000n),yields:{plan:{kind:'growth',since:FIRST_TS,seconds:36000},realized:{point:start}}});
  expect(out).toContain('Measured · growth per share since 12 Nov, not annualized +0.026%');
  expect(out).toContain('a measured annual rate is shown only for a full 7 days, from 19 Nov, 00:34 UTC');
  const two=yieldText({snapshot:snapshot(FIRST_TS+2*86400),yields:{plan:{kind:'growth',since:FIRST_TS,seconds:2*86400},realized:{point:start}}});
  expect(two).toContain('+0.100%');expect(two).not.toMatch(/\d+\.\d\d%/);
 });
 it('shows the measured, annualized last 7 days once they exist',()=>{
  const out=yieldText({snapshot:snapshot(FIRST_TS+10*86400,E+E*15n/10000n),yields:{plan:{kind:'week',target:FIRST_TS+3*86400},realized:{point:{...start,timestamp:FIRST_TS+3*86400}}}});
  expect(out).toMatch(/Measured · realized aXiAERO APY, last 7 days 8\.\d\d%/);expect(out).toContain('over the last 7 days');
 });
 it('says not enough history before the first compound and unavailable on a failed read',()=>{
  expect(yieldText({snapshot:snapshot(FIRST_TS-60),yields:{plan:{kind:'none',since:FIRST_TS}}})).toContain('Not enough history yet');
  const failed=yieldText({snapshot:snapshot(FIRST_TS+86400),yields:{plan:{kind:'growth',since:FIRST_TS,seconds:86400},realized:{error:'The first compound block could not be verified.'}}});
  expect(failed).toContain('Unavailable');expect(failed).toContain('The first compound block could not be verified.');
  const noPriceOut=yieldText({snapshot:snapshot(FIRST_TS+86400),yields:{plan:{kind:'growth',since:FIRST_TS,seconds:86400},realized:{point:start}}},{price:noPrice});
  expect(noPriceOut).toContain('Unavailable');expect(noPriceOut).not.toMatch(/\d+\.\d+%/);
  expect(yieldText(undefined,{reading:true})).toContain('Reading…');
 });
 it('puts the forecast first and keeps the measured figure separate',()=>{
  const out=yieldText({snapshot:snapshot(FIRST_TS+86400),yields:{plan:{kind:'growth',since:FIRST_TS,seconds:86400},realized:{point:start}}},{forecast:createElement('p',null,'FORECAST')});
  expect(out.indexOf('FORECAST')).toBeLessThan(out.indexOf('Measured ·'));
 });
 it('styles the measured figure as a rate, or quietly while pending, with classes the stylesheet defines',()=>{
  const html=(insight:AxiInsight|undefined,extra:Partial<Parameters<typeof YieldPanel>[0]>={})=>renderToStaticMarkup(createElement(YieldPanel,{insight,price,reading:false,...extra}));
  const value=html({snapshot:snapshot(FIRST_TS+86400),yields:{plan:{kind:'growth',since:FIRST_TS,seconds:86400},realized:{point:start}}});
  expect(value).toContain('class="axi-forward axi-measured"');expect(value).not.toContain('axi-measured-pending');
  for(const pending of [html(undefined,{reading:true}),html({snapshot:snapshot(FIRST_TS-60),yields:{plan:{kind:'none',since:FIRST_TS}}}),html({snapshot:snapshot(FIRST_TS+86400),yields:{plan:{kind:'growth',since:FIRST_TS,seconds:86400},realized:{error:'x'}}})])expect(pending).toContain('class="axi-forward axi-measured axi-measured-pending"');
  const css=readFileSync('src/live/axiaero.css','utf8');
  expect(css).toMatch(/\.axi-measured>strong\{color:var\(--blue\)\}/);expect(css).toMatch(/\.axi-measured\.axi-measured-pending>strong\{font-size:15px;color:var\(--ink\)\}/);
 });
});

describe('aXiAERO forecast is the staking yield estimate',()=>{
 // Same inputs as the Overview: one shared protocol report and bootstrap.
 const now=1794500000000,seconds=7*86400;
 const inputs=()=>({data:{readAtMs:now,positionId:'1584',asOfTimestamp:now/1000,assets:[],summary:{annualised:withBasis({windowStart:now/1000-seconds,windowEnd:now/1000,windowSeconds:seconds,earnedApy:annualisedApy(5000n*E,5623404n*E,seconds),earnedIncomeUsdcWad:(5000n*E).toString(),capitalUsdcWad:(5623404n*E).toString(),earnedUnavailableReason:null,earnedPriceObservedAt:now/1000},4864537n*E)}} as any,
  boot:{verifiedAt:new Date(now).toISOString(),registry:{legacy:{iAERO:'0x0000000000000000000000000000000000000001',epochDistributor:'0x0000000000000000000000000000000000000002'}},legacyReady:true,newStackReady:false,snapshot:{block:'123',timestamp:now/1000-60,independentProviders:2},metrics:{iaeroStaking:{pool:'xiAERO',configured:true,verified:true,address:'0x44D8172b95a208082327f58c5b42269d48a34847',codeHash:'0x'+'11'.repeat(32),totalStaked:(4864537n*E).toString(),stakersBps:8000,rewardRate:'1',periodFinish:now/1000+86400,asOfBlock:'123',blockTimestamp:now/1000-60,readProviders:2},market:{iaeroPriceUsdcWad:(608n*E/1000n).toString(),iaeroDecimals:18,readAtMs:now,readProviders:2,asOfBlock:'123',blockTimestamp:now/1000-60}}} as any});
 const parts=(html:string)=>({figure:/<strong[^>]*>([^<]*)<\/strong>/.exec(html)?.[1],note:/<\/strong><p>([^<]*)<\/p>/.exec(html)?.[1]});
 const both=(data:any,unknown:boolean,boot:any)=>{
  fixture.app={live:{boot}};fixture.protocol={data,unknown};
  return {overview:parts(renderToStaticMarkup(createElement(IaeroYieldEstimate,{data,unknown}))),axi:parts(renderToStaticMarkup(createElement(AxiaeroForecast)))};
 };
 afterEach(()=>{vi.useRealTimers();});
 it('shows the report’s one stakers’ figure and note on Overview and the aXiAERO card',()=>{
  vi.useFakeTimers();vi.setSystemTime(now);
  const {data,boot}=inputs(),r=both(data,false,boot);
  expect(r.overview.figure).toMatch(/^\d+\.\d\d%$/);expect(r.axi).toEqual(r.overview);
  expect(r.axi.figure).toBe(formatYieldPercent(data.summary.annualised.stakersNetApy));
  // A later browser price never changes either figure.
  boot.metrics.market.iaeroPriceUsdcWad=(E/10n).toString();expect(both(data,false,boot)).toEqual(r);
  const card=text(createElement(AxiaeroForecast)),overview=text(createElement(IaeroYieldEstimate,{data,unknown:false}));
  expect(card).toContain('xiAERO stakers’ APY (net, if reinvested weekly) · forecast, same as Overview');expect(overview).toContain('xiAERO stakers’ APY (net, if reinvested weekly)');
  expect(card).not.toMatch(/staking yield|staking APR|swap costs/);
  // The caveat is Overview's own sentence, verbatim; the old contradiction is gone.
  const caveat='Rewards may still await claim, conversion and distribution; costs reduce the payout.';
  expect(card).toContain('aXiAERO compounds automatically, so its compounding applies. '+caveat);expect(overview).toContain(caveat);
  expect(overview).toContain('compounded weekly');expect(overview).not.toContain('does not imply automatic compounding');
 });
 it('is unavailable exactly when Overview is, with the same reason',()=>{
  vi.useFakeTimers();vi.setSystemTime(now);
  const {data,boot}=inputs(),noNet=structuredClone(data);noNet.summary.annualised.stakersNetApy=null;
  for(const [d,unknown,b] of [[undefined,true,boot],[data,true,boot],[{...data,readAtMs:now-3600000},false,boot],[noNet,false,boot]] as const){
   const r=both(d,unknown,b);expect(r.axi.figure).toBe('—');expect(r.axi).toEqual(r.overview);
  }
 });
 it('expires the figure at the same price deadline as Overview',()=>{
  vi.useFakeTimers();vi.setSystemTime(now);
  const {data,boot}=inputs();data.summary.annualised.earnedPriceObservedAt=now/1000-7200;expect(both(data,false,boot).axi.figure).not.toBe('—');
  data.summary.annualised.earnedPriceObservedAt=now/1000-7201;
  const expired=both(data,false,boot);expect(expired.axi).toEqual(expired.overview);expect(expired.axi.figure).toBe('—');
 });
 it('no longer contains the notified-USDC forecast',()=>{
  expect('forwardEstimate' in model).toBe(false);
  for(const file of ['src/live/axiaero-model.ts','src/live/axiaero-read.ts','src/live/axiaero-view.tsx','config/axiaero-display.json'])expect(readFileSync(file,'utf8')).not.toMatch(/totalNotified|rewardRate|periodFinish|lastNotifiedAt/);
 });
});

describe('aXiAERO conversion display',()=>{
 it('states the xiAERO per share, the USDC part only when material, and the USD value',()=>{
  expect(conversionText({receipts:1000012n*10n**12n,usdc:4n},6n*E/10n)).toMatchObject({main:'1 aXiAERO = 1.000012 xiAERO',usdc:undefined,usd:'≈ $0.6000'});
  expect(conversionText({receipts:E,usdc:2500n}).usdc).toBe('+ 0.0025 USDC');
  expect(conversionText({receipts:E,usdc:0n}).usd).toBeUndefined();
 });
 const app=(connected:boolean)=>({connected,live:{chainId:8453,address:connected?'0x00000000000000000000000000000000000000a1':undefined,boot:{snapshot:{block:'9',timestamp:1,independentProviders:2},metrics:{market:{iaeroPriceUsdcWad:(6n*E/10n).toString(),readAtMs:Date.now(),asOfBlock:'9',blockTimestamp:1,readProviders:2}}}},liveControls:{readClient:()=>({}),walletGeneration:()=>1}});
 it('renders the card for visitors with public figures loading and a connect prompt for profit',()=>{
  fixture.app=app(false);
  const out=text(createElement(AxiaeroInsight,{deployment:d}));
  expect(out).toContain('Conversion price · now');expect(out).toContain('Connect your wallet');expect(out).toContain('How these figures are calculated');expect(out).toContain('1 xiAERO = 1 staked iAERO');
  expect(renderToStaticMarkup(createElement(AxiaeroInsight,{deployment:{...d,vault:'0x00000000000000000000000000000000000000c3'} as any}))).toBe('');
 });
 it('shows the published conversion price next to an aXiAERO balance',()=>{
  fixture.app=app(true);
  expect(renderToStaticMarkup(createElement(AxiaeroRateNote,{deployment:d}))).toBe('');
  publishAxiaeroRate(d.vault,{perShare:{receipts:E+E/100000n,usdc:0n},block:2n,at:Date.now()});
  expect(text(createElement(AxiaeroRateNote,{deployment:d}))).toContain('1 aXiAERO = 1.000010 xiAERO · ≈ $0.6000');
  publishAxiaeroRate(d.vault,{perShare:{receipts:2n*E,usdc:0n},block:1n,at:Date.now()});
  expect(text(createElement(AxiaeroRateNote,{deployment:d}))).toContain('1.000010');
 });
});
