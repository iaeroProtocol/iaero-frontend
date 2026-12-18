import {describe,expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import type {Address,Hash} from 'viem';
import {CONFIRMATION_HISTORY,liqPositionAfterFailure,liqPositionDeadline,pageRefreshNeeded,recordConfirmation,startFlowConfirmations,visibleLiqPosition,type ReadMark} from '../src/live/display-retention';
import {matchingCurrentPositionRead} from '../src/live/current-position-state';
import {walletDisplayValue} from '../src/live/wallet-display';
import {emptyWallet,initialLiveState,type LiveState} from '../src/live/types';
import type {LiqPosition} from '../src/live/liq';
import type {CurrentPositions} from '../src/live/current-positions-read';
import type {XiDeployment,XiSnapshot} from '../src/live/xiaero-client';
import {sharedXiRead,supersededSharedFrame,visibleSharedXi} from '../src/live/xiaero-view';
import {providerBootFresh,PROVIDER_BOOT_REUSE_MS} from '../src/live/iaero-yield-view';

const user='0x1111111111111111111111111111111111111111' as Address,h=(n:number)=>('0x'+n.toString(16).padStart(64,'0')) as Hash;
const now=Date.parse('2026-11-13T09:00:00Z'),ts=Math.floor(now/1000)-2;
const deployment={version:1,enabled:true,chainId:8453,core:'0x00000000000000000000000000000000000000c1',vault:'0x00000000000000000000000000000000000000c2'} as unknown as XiDeployment;
const xi={iaero:1n,xi:2n,axi:3n,block:10n,blockHash:h(10),timestamp:ts,at:now} as XiSnapshot;
const data=(extra:Partial<CurrentPositions>={}):CurrentPositions=>({address:user,block:10n,blockHash:h(10),timestamp:ts,at:now,wallet:{address:user,block:10n,blockHash:h(10),timestamp:ts,at:now,amounts:{iaero:7n}},xiDeployment:deployment,xi,errors:[],...extra});
function displayed(confirmation:Hash|undefined,confirmed:Hash[]|undefined):LiveState{
 return {...initialLiveState(),address:user,chainId:8453,confirmedHashes:confirmed,
  currentPositionRead:{address:user,walletChain:8453,generation:2,confirmation,loading:false,data:data()},
  walletPreview:{address:user,walletChain:8453,confirmation,at:now,block:10n,blockHash:h(10),timestamp:ts,amounts:{iaero:7n}}};
}

describe('B4: a new flow keeps earlier confirmations',()=>{
 it('keeps displays bound to an earlier confirmed transaction when another flow starts',()=>{
  const before=displayed(h(1),[h(1)]),started={...before,...startFlowConfirmations()};
  expect(matchingCurrentPositionRead(started,2)?.data?.xi).toBe(xi);
  expect(walletDisplayValue(started,emptyWallet(),'iaero',now)).toBe(7n);
  expect(started.flowConfirmedHashes).toEqual([]);expect(started.confirmedHashes).toEqual([h(1)]);
  // The defect: resetting the epoch hid valid balances before anything new confirmed.
  const reset={...before,confirmedHashes:[]};
  expect(matchingCurrentPositionRead(reset,2)).toBeUndefined();expect(walletDisplayValue(reset,emptyWallet(),'iaero',now)).toBeUndefined();
 });
 it('still hides every pre-transaction balance as soon as the new flow confirms',()=>{
  const started={...displayed(h(1),[h(1)]),...startFlowConfirmations(),liqPosition:{balance:5n,timestamp:ts,readAtMs:now,rewards:[],errors:[]} as LiqPosition};
  const confirmed={...started,...recordConfirmation(started,h(2))};
  expect(confirmed.confirmedHashes).toEqual([h(1),h(2)]);expect(confirmed.flowConfirmedHashes).toEqual([h(2)]);
  expect(matchingCurrentPositionRead(confirmed,2)).toBeUndefined();
  expect(confirmed.walletPreview).toBeUndefined();expect(walletDisplayValue({...confirmed,walletPreview:started.walletPreview},emptyWallet(),'iaero',now)).toBeUndefined();
  expect(confirmed.liqPosition).toBeUndefined();
 });
 it('keeps a bounded, ordered history whose last entry is the newest confirmation',()=>{
  let s:Pick<LiveState,'confirmedHashes'|'flowConfirmedHashes'>={};
  for(let i=1;i<=CONFIRMATION_HISTORY+5;i++)s={...s,...recordConfirmation(s,h(i))};
  expect(s.confirmedHashes).toHaveLength(CONFIRMATION_HISTORY);expect(s.confirmedHashes?.at(-1)).toBe(h(CONFIRMATION_HISTORY+5));
  s={...s,...recordConfirmation(s,h(10))};expect(s.confirmedHashes?.at(-1)).toBe(h(10));expect(s.confirmedHashes?.filter(x=>x===h(10))).toHaveLength(1);
 });
 it('the provider resets only the flow list, and the dialog lists only the flow’s receipts',()=>{
  const provider=readFileSync(new URL('../src/live/provider.tsx',import.meta.url),'utf8'),views=readFileSync(new URL('../src/live/views.tsx',import.meta.url),'utf8');
  expect(provider).not.toMatch(/confirmedHashes:\[\]/);expect(provider).toContain('...startFlowConfirmations()');expect(provider).toContain('...recordConfirmation(s,activity.hash!)');
  expect(views).toContain('l.flowConfirmedHashes!.length} confirmed step(s) remain complete');expect(views).not.toContain('l.confirmedHashes!.length');
 });
});

describe('B5: the legacy LIQ row',()=>{
 const position=(readAtMs:number,timestamp=Math.floor(readAtMs/1000)):LiqPosition=>({balance:5n,timestamp,readAtMs,rewards:[],errors:[]});
 it('expires 120 s after the older of its read time and block time',()=>{
  const p=position(now);expect(liqPositionDeadline(p)).toBe(now+120000);
  expect(visibleLiqPosition(p,now+119999)).toBe(p);expect(visibleLiqPosition(p,now+120000)).toBeUndefined();
  expect(liqPositionDeadline(position(now,ts-30))).toBe((ts-30)*1000+120000);
 });
 it('keeps the last good row through a transient outage only, and never past its deadline',()=>{
  const p=position(now),transient=Object.assign(new Error('fetch failed'),{name:'HttpRequestError'});
  expect(liqPositionAfterFailure(p,transient,now+1000)).toBe(p);
  expect(liqPositionAfterFailure(p,transient,now+120000)).toBeUndefined();
  expect(liqPositionAfterFailure(p,Error('The read connection is not on Base.'),now+1000)).toBeUndefined();
  expect(liqPositionAfterFailure(undefined,transient,now)).toBeUndefined();
 });
 it('the provider no longer blanks the row on every refresh and starts its read beside the current frame',()=>{
  const provider=readFileSync(new URL('../src/live/provider.tsx',import.meta.url),'utf8');
  const reset=provider.slice(provider.indexOf('setLive(s=>({...s,loading:true'),provider.indexOf('// Only the first observation in an account scope'));
  expect(reset).not.toContain('liqPosition');
  const current=provider.slice(provider.indexOf('if(!includeLegacyRewards){\n        const address'),provider.indexOf('const pinned=await accountReadScope(client,boot);\n      const liqRead'));
  expect(current.indexOf('const liqJob=')).toBeGreaterThan(-1);expect(current.indexOf('const liqJob=')).toBeLessThan(current.indexOf('await walletDisplay'));
  expect(provider).toContain('liqPositionDeadline(position)-Date.now()');
 });
});

describe('item 6: page changes reuse a fresh matching frame',()=>{
 const need={kind:'current' as const,liq:false,address:user,chainId:8453,generation:2,confirmation:1};
 const mark=(extra:Partial<ReadMark>={}):ReadMark=>({...need,startedAt:now,...extra});
 it('skips a refresh under 15 s after a matching completed or in-flight read',()=>{
  expect(pageRefreshNeeded(need,mark(),undefined,now+14999)).toBe(false);
  expect(pageRefreshNeeded(need,undefined,mark(),now+1000)).toBe(false);
  expect(pageRefreshNeeded(need,mark(),undefined,now+15000)).toBe(true);
 });
 it.each([
  ['another account',{address:'0x2222222222222222222222222222222222222222' as Address}],
  ['another network',{chainId:1}],['another wallet generation',{generation:3}],['a newer confirmation',{confirmation:2}],['a legacy read',{kind:'legacy' as const}],
 ])('always refreshes after %s',(_name,extra)=>{
  expect(pageRefreshNeeded(need,mark(extra as Partial<ReadMark>),mark(extra as Partial<ReadMark>),now+1000)).toBe(true);
 });
 it('needs a read that included the legacy-LIQ summary for Portfolio, and always reads for Legacy',()=>{
  expect(pageRefreshNeeded({...need,liq:true},mark(),undefined,now+1000)).toBe(true);
  expect(pageRefreshNeeded({...need,liq:true},undefined,mark({liq:true}),now+1000)).toBe(true);
  expect(pageRefreshNeeded({...need,liq:true},mark({liq:true}),undefined,now+1000)).toBe(false);
  expect(pageRefreshNeeded({...need,kind:'legacy'},mark(),mark(),now+1000)).toBe(true);
 });
 it('defers the 30 s poll during any wallet workflow and resumes with one refresh',()=>{
  const provider=readFileSync(new URL('../src/live/provider.tsx',import.meta.url),'utf8');
  expect(provider).toContain('if(sending.current||walletWorkflowActive()){deferredPoll.current=true;return;}');
  expect(provider).toContain('subscribeWalletWorkflow(resume)');
  // A legacy read clears the current frame, so it also forgets the completed mark.
  expect(provider).toContain('inflightRead.current=mark;if(!mark)completedRead.current=undefined;');expect(provider).toContain('deferredPoll.current=false;if(!document.hidden&&activeRead.current===null)void refresh();');
 });
});

describe('XiaeroEarn reads the shared frame',()=>{
 const live=(extra:Partial<LiveState>={}):LiveState=>({...initialLiveState(),address:user,chainId:8453,confirmedHashes:[h(1)],currentPositionRead:{address:user,walletChain:8453,generation:2,confirmation:h(1),loading:false,data:data()},...extra});
 it('uses the matching account, network, generation, confirmation and deployment only',()=>{
  expect(sharedXiRead(live(),2,deployment).xi).toBe(xi);
  expect(sharedXiRead(live(),3,deployment).xi).toBeUndefined();
  expect(sharedXiRead(live({confirmedHashes:[h(1),h(2)]}),2,deployment).xi).toBeUndefined();
  expect(sharedXiRead(live({chainId:1}),2,deployment).xi).toBeUndefined();
  expect(sharedXiRead(live(),2,{...deployment,vault:'0x00000000000000000000000000000000000000c9'} as XiDeployment).xi).toBeUndefined();
 });
 it('hides a frame superseded by a resolved earlier request until a newer one arrives',()=>{
  const first=live(),shared=sharedXiRead(first,2,deployment),floor={epoch:4,data:shared.read?.data};
  expect(visibleSharedXi(shared,floor,4)).toBeUndefined();expect(visibleSharedXi(shared,floor,5)).toBe(xi);
  const newer=sharedXiRead(live({currentPositionRead:{...first.currentPositionRead!,data:data()}}),2,deployment);
  expect(visibleSharedXi(newer,floor,4)).toBe(xi);
 });
 // Release B, L1: manual recovery invalidates after awaiting its review. A
 // frame the provider commits during that await must be the one hidden.
 it('hides the frame on screen when a recovery resolves, not the frame from the click',async()=>{
  const first=live(),atClick=sharedXiRead(first,2,deployment),latest={current:atClick as ReturnType<typeof sharedXiRead>|undefined};
  let resolve!:()=>void;const review=new Promise<void>(r=>{resolve=r;});
  const recover=async()=>{await review;return supersededSharedFrame(4,latest);};const pending=recover();
  // The provider commits a frame read before the recovered transaction while the review is awaited.
  const committed=sharedXiRead(live({currentPositionRead:{...first.currentPositionRead!,data:data()}}),2,deployment);latest.current=committed;
  resolve();const floor=await pending;
  expect(visibleSharedXi(committed,floor,4)).toBeUndefined();
  // The pre-fix floor (the click-time frame) left that frame on screen.
  expect(visibleSharedXi(committed,{epoch:4,data:atClick.read?.data},4)).toBe(xi);
  const newer=sharedXiRead(live({currentPositionRead:{...first.currentPositionRead!,data:data()}}),2,deployment);expect(visibleSharedXi(newer,floor,4)).toBe(xi);
  const view=readFileSync(new URL('../src/live/xiaero-view.tsx',import.meta.url),'utf8');
  expect(view).toContain('const sharedNow=useRef(shared);sharedNow.current=shared;');
  expect(view).toContain('if(managed)setSharedFloor(supersededSharedFrame(epoch,sharedNow));');
  expect(view).not.toContain('setSharedFloor({epoch,data:shared?.read?.data})');
 });
 it('keeps reviewXi and the transaction path on the view’s own reads',()=>{
  const view=readFileSync(new URL('../src/live/xiaero-view.tsx',import.meta.url),'utf8');
  expect(view).toContain('await reviewXi(client, deployment, live.address, kind, n, source)');expect(view).toContain('await executeXi(client, accepted.value, observedSend, current,');
  expect(view).toContain('if (managed||!live.address||operation.current) return;');
 });
});

describe('the yield estimate reuses the provider’s bootstrap',()=>{
 it('holds its own /api/contracts poll only while the provider’s copy is fresh',()=>{
  expect(providerBootFresh({boot:{},bootReadAt:now},now+PROVIDER_BOOT_REUSE_MS-1)).toBe(true);
  expect(providerBootFresh({boot:{},bootReadAt:now},now+PROVIDER_BOOT_REUSE_MS)).toBe(false);
  expect(providerBootFresh({boot:undefined,bootReadAt:now},now)).toBe(false);
  expect(providerBootFresh({boot:{}},now)).toBe(false);expect(providerBootFresh(undefined,now)).toBe(false);
  expect(providerBootFresh({boot:{},bootReadAt:now+10000},now)).toBe(false);
 });
});
