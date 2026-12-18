import {describe,expect,it} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {Address,Hash} from 'viem';
import {Context,type Store} from '../src/store';
import {XiaeroEarn} from '../src/live/xiaero-view';
import {emptyWallet,initialLiveState,type LiveState} from '../src/live/types';
import type {XiDeployment,XiSnapshot} from '../src/live/xiaero-client';
import type {CurrentPositions} from '../src/live/current-positions-read';

// The xiAERO "YOUR USDC REWARDS" card on Stake & claim, rendered from the
// provider's shared read (the source the Portfolio card's xiAERO row uses).
const E=10n**18n,P=10n**30n,user='0x1111111111111111111111111111111111111111' as Address,hash=('0x'+'ab'.repeat(32)) as Hash;
// Public Base reads at block 58,554,720 (17 Nov 2026 07:41:59 UTC), as in usdc-next-72h.test.ts.
const AT=1794901319n;
const XI={rewardRate:18435459582852481557053085903668486n,periodFinish:1795146265n,totalStaked:4869324903365750313740446n,precision:P,timestamp:Number(AT)};
const deployment={version:1,enabled:true,chainId:8453,core:'0x00000000000000000000000000000000000000c1',vault:'0x00000000000000000000000000000000000000c2'} as unknown as XiDeployment;
const snap=(extra:Partial<XiSnapshot>={}):XiSnapshot=>({...XI,iaero:0n,xi:10000n*E,axi:5000n*E,axiPrincipal:5025n*E,cash:1234567n,cashVerified:true,block:58554720n,blockHash:hash,at:Date.now(),...extra});
const positions=(xi:XiSnapshot|undefined):CurrentPositions=>({address:user,block:58554720n,blockHash:hash,timestamp:Number(AT),at:Date.now(),wallet:{address:user,block:58554720n,blockHash:hash,timestamp:Number(AT),at:Date.now(),amounts:{}},xiDeployment:deployment,xi,errors:[]});
// xi: null = no xiAERO observation in the shared read.
function card({xi=snap() as XiSnapshot|null,loading=false,connected=true,chainId=8453,read=true}={}){
 const live:LiveState={...initialLiveState(),address:user,chainId,confirmedHashes:[],
  currentPositionRead:read?{address:user,walletChain:chainId,generation:0,loading,data:loading&&!xi?undefined:positions(xi??undefined)}:undefined};
 const store={mode:'live',live,connected,page:'earn',go:()=>{},wallet:emptyWallet(),activities:[],action:null,setAction:()=>{},setWalletDialog:()=>{},notify:()=>{},disabledReason:()=>undefined,
  liveControls:{currentPositionsManaged:()=>true,walletGeneration:()=>0,readClient:()=>({}),activeProvider:()=>undefined,refresh:async()=>{},switchToBase:async()=>{}}} as unknown as Store;
 const html=renderToStaticMarkup(createElement(Context.Provider,{value:store},createElement(XiaeroEarn,{deployment,openPanel:()=>{},streamlined:true})));
 const reward=html.split('class="post-reward-card"')[1]?.split('</article>')[0]??'';
 return {html,reward,text:text(reward),line:text(lineOf(reward,'xi'))};
}
// The line's markup only: from its container's opening tag to the next card element.
const lineOf=(html:string,key:string)=>{const rest=html.split('data-next72-line="'+key+'"')[1];return rest===undefined?'':rest.slice(rest.indexOf('>')+1).split('<p>Ready when')[0];};
const text=(html:string)=>html.replace(/<span style="position:absolute[^"]*">[^<]*<\/span>/g,'').replace(/<[^>]+>/g,' ').replace(/&#x27;|&#39;/g,"'").replace(/&lt;/g,'<').replace(/\s+/g,' ').trim();

describe('Stake & claim: the xiAERO USDC rewards card shows the next 72 hours',()=>{
 it('shows the xiAERO-direct figure under the claimable amount, rounded down to the cent, with the unfunded hours',()=>{
  const c=card();
  expect(c.text).toContain('YOUR USDC REWARDS 1.23 USDC');
  // 9.273753 USDC (usdc-next-72h.test.ts, 17 Nov values) → 9.27; ~68 h funded, the last ~4 h are not.
  expect(c.line).toBe('Next 72 h: 9.27 USDC funded (until 20 Nov, 03:44 UTC); the last ~4 h are not funded yet. Assumes your stake and the pool total stay the same. Details in Portfolio');
  expect(c.line).not.toContain('≈'); // the same plain figure as the Portfolio card (owner, 17 Nov)
  expect(c.reward).toContain('data-exact-amount="9.273753"');
  // Under the amount, above the claim copy and the Claim USDC button.
  const order=['post-reward-amount','data-next72-line="xi"','Ready when you are.','Claim USDC','Your principal stays staked.','USDC stream active'].map(s=>c.reward.indexOf(s));
  expect(order.every(i=>i>=0)).toBe(true);expect([...order].sort((a,b)=>a-b)).toEqual(order);
 });
 it('never mixes aXiAERO into the xiAERO-direct line',()=>{
  const c=card();
  // aXiAERO's own figure is 4.66 (Portfolio row); xiAERO + aXiAERO would be 13.93.
  expect(c.line).toContain('Next 72 h: 9.27 USDC funded');
  expect(c.line).not.toContain('4.66');expect(c.line).not.toContain('13.93');
  // The aXiAERO share count does not change this line.
  expect(card({xi:snap({axi:0n,axiPrincipal:0n})}).line).toBe(c.line);
 });
 it('shows an unreadable stream as unavailable, never as 0',()=>{
  const c=card({xi:snap({rewardRate:undefined,periodFinish:undefined,precision:undefined,cash:undefined,cashVerified:false})});
  expect(c.line).toBe('Next 72 h: unavailable. It is not shown as zero. Details in Portfolio');
  expect(c.line).not.toMatch(/0\.00/);
  // No shared xiAERO observation at all (e.g. a failed principal proof).
  expect(card({xi:null}).line).toContain('Next 72 h: unavailable. It is not shown as zero.');
 });
 it('says reading while the first shared read is in flight',()=>{
  const c=card({xi:null,loading:true});
  expect(c.line).toBe('Next 72 h: reading… Details in Portfolio');
  expect(card({read:false}).line).toContain('Next 72 h: reading…');
 });
 it('shows a zero xiAERO stake as 0.00 with the reason (shown, not hidden)',()=>{
  expect(card({xi:snap({xi:0n,cash:0n})}).line).toBe('Next 72 h: 0.00 USDC. No xiAERO staked directly. Details in Portfolio');
 });
 it('words an ended stream as unfunded for the next 72 h',()=>{
  expect(card({xi:snap({periodFinish:AT-60n})}).line).toBe('Next 72 h: 0.00 USDC funded. The xiAERO stream is not funded right now; none of the next 72 h is funded yet. Assumes your stake and the pool total stay the same. Details in Portfolio');
 });
 it('is absent before a wallet connects and asks for Base on another network',()=>{
  const away=card({connected:false});
  expect(away.reward).not.toContain('data-next72-line');expect(away.text).toContain('Connect for your stream');
  expect(card({chainId:1}).line).toBe('Next 72 h: switch your wallet to Base to read this figure. Details in Portfolio');
 });
});
