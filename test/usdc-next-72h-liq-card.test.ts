import {describe,expect,it} from 'vitest';
import {createElement} from 'react';
import {readFileSync} from 'node:fs';
import {renderToStaticMarkup} from 'react-dom/server';
import {Context,type Store} from '../src/store';
import {LiqV3Summary} from '../src/live/liq-v3-view';
import {UsdcNext72h} from '../src/live/usdc-next-72h-view';
import {emptyWallet,initialLiveState} from '../src/live/types';
import type {LiqV3Position} from '../src/live/liq-v3';

// The LIQ page's "USDC ready to claim" card. LiqV3Staking renders LiqV3Summary
// with the same observation (useLiqV3Position: the provider's shared read).
const E=10n**18n,P=10n**30n;
// Public Base reads at block 58,554,720 (17 Nov 2026 07:41:59 UTC), as in usdc-next-72h.test.ts.
const AT=1794901319n;
const LIQ={rewardRate:935420953780472684883906799766467n,periodFinish:1795137193n,total:13979365382749412426676509n,precision:P,timestamp:AT};
const pos=(extra:Partial<LiqV3Position>={}):LiqV3Position=>({...LIQ,balance:50000n*E,earned:432100n,stakeReady:true,errors:[],at:Date.now(),...extra});
const store={mode:'live',live:{...initialLiveState(),address:'0x1111111111111111111111111111111111111111',chainId:8453},connected:true,wallet:emptyWallet(),liveControls:{switchToBase:async()=>{}}} as unknown as Store;
const text=(html:string)=>html.replace(/<span style="position:absolute[^"]*">[^<]*<\/span>/g,'').replace(/<[^>]+>/g,' ').replace(/&#x27;|&#39;/g,"'").replace(/&lt;/g,'<').replace(/\s+/g,' ').trim();
function card(p:LiqV3Position|undefined,reading=false){
 const html=renderToStaticMarkup(createElement(Context.Provider,{value:store},createElement(LiqV3Summary,{p,stale:false,reading,onClaim:()=>{},onDetails:()=>{}})));
 const usdc=html.split('USDC ready to claim')[1]?.split('</article>')[0]??'',rest=usdc.split('data-next72-line="liq"')[1];
 return {html,usdc,line:rest===undefined?'':text(rest.slice(rest.indexOf('>')+1).split('<button')[0])};
}

describe('LIQ page: the USDC rewards card shows the next 72 hours',()=>{
 it('shows the LIQ USDC-pool figure under the claimable amount, rounded down to the cent, with the unfunded hours',()=>{
  const c=card(pos());
  expect(text(c.usdc)).toMatch(/^0\.43 /);
  // 0.789168 USDC (usdc-next-72h.test.ts, 17 Nov values) → 0.78; ~65.5 h funded, the last ~7 h are not.
  expect(c.line).toBe('Next 72 h: 0.78 USDC funded (until 20 Nov, 01:13 UTC); the last ~7 h are not funded yet. Assumes your stake and the pool total stay the same. Details in Portfolio');
  expect(c.line).not.toContain('≈'); // the same plain figure as the Portfolio card (owner, 17 Nov)
  expect(c.usdc).toContain('data-exact-amount="0.789168"');
  // Between the claimable amount and the Claim USDC button.
  const order=['data-exact-amount="0.4321"','data-next72-line="liq"','Claim USDC'].map(s=>c.usdc.indexOf(s));
  expect(order.every(i=>i>=0)).toBe(true);expect([...order].sort((a,b)=>a-b)).toEqual(order);
  // The staked-LIQ card is unchanged and carries no line.
  expect(c.html.split('USDC ready to claim')[0]).not.toContain('next72');
 });
 it('is the Portfolio card’s LIQ row, number for number',()=>{
  const portfolio=renderToStaticMarkup(createElement(UsdcNext72h,{xi:{shown:false,reading:false},liq:{shown:true,data:pos(),reading:false},onBase:true}));
  const row=text(portfolio.split('data-next72="liq"')[1]??'');
  expect(row).toContain('0.78 USDC funded');expect(row).toContain('Funded until 20 Nov, 01:13 UTC. The last ~7 h of the 72 are not funded yet.');
  // A stake of a single cent's worth or less shows "< 0.01", never 0.00, on both.
  const tiny=pos({balance:500n*E});
  expect(card(tiny).line).toContain('Next 72 h: < 0.01 USDC funded');
  expect(text(renderToStaticMarkup(createElement(UsdcNext72h,{xi:{shown:false,reading:false},liq:{shown:true,data:tiny,reading:false},onBase:true})))).toContain('< 0.01 USDC funded');
 });
 it('shows an unreadable stream as unavailable, never as 0, and says reading during a first read',()=>{
  const c=card(pos({rewardRate:undefined}));
  expect(c.line).toBe('Next 72 h: unavailable. It is not shown as zero. Details in Portfolio');
  expect(c.line).not.toMatch(/0\.00/);
  expect(card(undefined).line).toBe('Next 72 h: unavailable. It is not shown as zero. Details in Portfolio');
  expect(card(undefined,true).line).toBe('Next 72 h: reading… Details in Portfolio');
 });
 it('shows a zero LIQ stake as 0.00 with the reason (shown, not hidden)',()=>{
  expect(card(pos({balance:0n})).line).toBe('Next 72 h: 0.00 USDC. No LIQ staked in the USDC pool. Details in Portfolio');
 });
 it('words a stream that was never funded, and one funded past the window',()=>{
  expect(card(pos({periodFinish:0n})).line).toBe('Next 72 h: 0.00 USDC funded. The LIQ stream has not been funded yet. Assumes your stake and the pool total stay the same. Details in Portfolio');
  // Funded for 100 h: only the 72 h count. 50,000 / 13,979,365.38 × rate × 259,200 s.
  expect(card(pos({periodFinish:AT+360000n})).line).toBe('Next 72 h: 0.86 USDC funded (all 72 h; the stream runs until 21 Nov, 11:41 UTC). Assumes your stake and the pool total stay the same. Details in Portfolio');
 });
 it('LiqV3Staking renders this card from the page’s own position observation',()=>{
  const view=readFileSync(new URL('../src/live/liq-v3-view.tsx',import.meta.url),'utf8');
  expect(view).toContain("<LiqV3Summary p={p} stale={stale} reading={!!observation.reading} onClaim={()=>act('liqV3Claim')} onDetails={()=>s.go('portfolio')}/>");
  expect(view).toContain('<Next72hLine row={liqNext72h(p)} reading={reading} onDetails={onDetails}/>');
 });
});
