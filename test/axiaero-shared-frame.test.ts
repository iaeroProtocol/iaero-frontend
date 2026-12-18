import {beforeEach,describe,expect,it,vi} from 'vitest';
import config from '../config/axiaero-display.json';
import deploymentJson from '../public/xiaero-config.json';
import {parseHistoryQuery,readAxiaeroHistory,HistoryRequestError} from '../server/axiaero-history';
import {ACCOUNT,DEPLOY,E,USDC,blockHash,fakeChain,wrapTx,type Tx} from './axiaero-fixture';
import {axiSnapshotFromPositions,axiaeroRate,loadAxiaeroInsightFromPositions,resetAxiaeroCaches} from '../src/live/axiaero-read';
import {axiaeroSource,visibleInsight} from '../src/live/axiaero-view';
import {initialLiveState,type LiveState} from '../src/live/types';
import type {CurrentPositions} from '../src/live/current-positions-read';
import type {XiDeployment} from '../src/live/xiaero-client';
import type {Hash} from 'viem';

// Release A, item 5: the aXiAERO card reuses the provider's shared frame.
const d=deploymentJson as unknown as XiDeployment,BEFORE_COMPOUND=config.firstCompound.timestamp-10;
beforeEach(()=>resetAxiaeroCaches());
function frame(block:bigint,extra:Partial<CurrentPositions>={},axi:CurrentPositions['axiaero']={perShare:[11n*E/10n,3n*USDC/100n],shares:150n*E,receipts:151n*E,usdc:USDC}):CurrentPositions{
 return {address:ACCOUNT as `0x${string}`,block,blockHash:blockHash(block),timestamp:BEFORE_COMPOUND,at:1000,wallet:{address:ACCOUNT as `0x${string}`,block,blockHash:blockHash(block),timestamp:BEFORE_COMPOUND,at:1000,amounts:{}},xiDeployment:d,axiaero:axi,errors:[],...extra};
}
function history(txs:Tx[]){
 const chain=fakeChain(txs,{head:DEPLOY+5000n}),urls:URL[]=[];
 const fetcher=vi.fn(async(url:string)=>{const u=new URL(url,'https://app.example');urls.push(u);try{return Response.json(await readAxiaeroHistory(chain.rpc,parseHistoryQuery(u.searchParams)));}catch(error){return Response.json({error:'failed'},{status:error instanceof HistoryRequestError?error.status:503});}});
 return {fetcher,urls};
}
const txs=():Tx[]=>[wrapTx(DEPLOY+10n,ACCOUNT,ACCOUNT,150n*E,150n*E)];

describe('aXiAERO snapshot from the shared frame',()=>{
 it('uses the frame’s own block number, hash, time and proven values',()=>{
  const data=frame(DEPLOY+100n),snap=axiSnapshotFromPositions(data,d)!;
  expect(snap).toEqual({block:DEPLOY+100n,blockHash:blockHash(DEPLOY+100n),timestamp:BEFORE_COMPOUND,at:1000,perShare:{receipts:11n*E/10n,usdc:3n*USDC/100n},account:{address:ACCOUNT,shares:150n*E,receipts:151n*E,usdc:USDC},accountError:undefined});
 });
 it('applies the same conversion-price rules as the card’s own read',()=>{
  expect(()=>axiSnapshotFromPositions(frame(DEPLOY,{},{perShare:[0n,0n],shares:0n,receipts:0n,usdc:0n}),d)).toThrow('the vault has no shares');
  expect(()=>axiSnapshotFromPositions(frame(DEPLOY,{},{perShare:undefined,shares:1n,receipts:1n,usdc:0n}),d)).toThrow('The aXiAERO conversion price is unavailable.');
  expect(()=>axiSnapshotFromPositions(frame(DEPLOY,{},{perShare:[1n],shares:1n,receipts:1n,usdc:0n}),d)).toThrow('conversion price is unavailable');
  expect(()=>axiSnapshotFromPositions(frame(DEPLOY,{},{perShare:[-1n,0n],shares:1n,receipts:1n,usdc:0n}),d)).toThrow('conversion price is unavailable');
 });
 it('shows an unavailable account rather than a partial one',()=>{
  const snap=axiSnapshotFromPositions(frame(DEPLOY,{},{perShare:[E,0n],shares:5n*E,receipts:undefined,usdc:undefined}),d)!;
  expect(snap.account).toBeUndefined();expect(snap.accountError).toBe('Your aXiAERO balance or redeem value is unavailable.');
 });
 it('carries nothing for a frame without the vault and USDC facts, another deployment or no header hash',()=>{
  expect(axiSnapshotFromPositions(frame(DEPLOY,{axiaero:undefined}),d)).toBeUndefined();
  expect(axiSnapshotFromPositions(frame(DEPLOY),{...d,vault:'0x0000000000000000000000000000000000000bad'} as XiDeployment)).toBeUndefined();
  expect(axiSnapshotFromPositions(frame(DEPLOY,{blockHash:'0x1234' as Hash}),d)).toBeUndefined();
 });
});

describe('profit from the shared frame keeps the same-block rule',()=>{
 it('reads the history to the frame’s block and accepts it only at the frame’s hash',async()=>{
  const h=history(txs()),data=frame(DEPLOY+100n);
  const insight=await loadAxiaeroInsightFromPositions({} as any,d,data,undefined,{fetcher:h.fetcher});
  expect(h.urls[0].searchParams.get('to')).toBe((DEPLOY+100n).toString());
  expect(insight.profit).toMatchObject({state:'ready',asOfBlock:DEPLOY+100n,holding:{shares:150n*E,receipts:151n*E,usdc:USDC},basis:{shares:150n*E}});
  expect(insight.snapshot.blockHash).toBe(blockHash(DEPLOY+100n));
  expect(axiaeroRate(d.vault)).toMatchObject({block:DEPLOY+100n,perShare:{receipts:11n*E/10n}});
 });
 it('refuses a history whose end block hash differs from the frame’s',async()=>{
  const h=history(txs()),data=frame(DEPLOY+100n,{blockHash:('0x'+'9'.repeat(64)) as Hash});
  const insight=await loadAxiaeroInsightFromPositions({} as any,d,data,undefined,{fetcher:h.fetcher});
  expect(insight.profit).toMatchObject({state:'unavailable',reason:'The aXiAERO history was read at a different block.'});
 });
 it('refuses a history that does not reproduce the frame’s share balance',async()=>{
  const h=history(txs()),data=frame(DEPLOY+100n,{},{perShare:[E,0n],shares:151n*E,receipts:151n*E,usdc:0n});
  const insight=await loadAxiaeroInsightFromPositions({} as any,d,data,undefined,{fetcher:h.fetcher});
  expect(insight.profit).toMatchObject({state:'unavailable'});expect(JSON.stringify(insight.profit,(_,v)=>typeof v==='bigint'?v.toString():v)).not.toContain('basis');
 });
 it('fails rather than guessing when the frame does not carry the card’s facts',async()=>{
  await expect(loadAxiaeroInsightFromPositions({} as any,d,frame(DEPLOY,{axiaero:undefined}))).rejects.toThrow('does not match the current staking deployment');
 });
});

describe('where the card’s snapshot comes from',()=>{
 const hashA=('0x'+'a1'.repeat(32)) as Hash,hashB=('0x'+'b2'.repeat(32)) as Hash;
 const live=(read:LiveState['currentPositionRead'],confirmed:Hash[]=[hashA]):LiveState=>({...initialLiveState(),address:ACCOUNT as `0x${string}`,chainId:8453,confirmedHashes:confirmed,currentPositionRead:read});
 const read=(extra:Partial<NonNullable<LiveState['currentPositionRead']>>={})=>({address:ACCOUNT as `0x${string}`,walletChain:8453,generation:3,confirmation:hashA,loading:false,data:frame(DEPLOY),...extra});
 it('reuses a matching shared frame that carries the aXiAERO facts',()=>{
  const source=axiaeroSource(live(read()),3,d,ACCOUNT,true);expect(source.mode).toBe('shared');
 });
 it('waits for the provider while its read is in flight, instead of reading twice',()=>{
  expect(axiaeroSource(live(read({loading:true,data:frame(DEPLOY,{axiaero:undefined})})),3,d,ACCOUNT,true).mode).toBe('pending');
  expect(axiaeroSource(live(undefined),3,d,ACCOUNT,true).mode).toBe('pending');
 });
 it('reads for itself when the shared frame is finished without the facts, or does not match',()=>{
  expect(axiaeroSource(live(read({data:frame(DEPLOY,{axiaero:undefined})})),3,d,ACCOUNT,true).mode).toBe('own');
  expect(axiaeroSource(live(read({error:'Base unavailable',data:undefined})),3,d,ACCOUNT,true).mode).toBe('own');
  expect(axiaeroSource(live(read({data:frame(DEPLOY,{xiDeployment:{...d,core:'0x0000000000000000000000000000000000000bad'} as XiDeployment})})),3,d,ACCOUNT,true).mode).toBe('own');
  // Another wallet generation or a newer confirmation never reuses the frame.
  expect(axiaeroSource(live(read()),4,d,ACCOUNT,true).mode).toBe('pending');
  expect(axiaeroSource(live(read(),[hashA,hashB]),3,d,ACCOUNT,true).mode).toBe('pending');
 });
 it('keeps its own read when disconnected, off Base or on an unmanaged page',()=>{
  expect(axiaeroSource(live(read()),3,d,undefined,true).mode).toBe('own');
  expect(axiaeroSource(live(read()),3,d,ACCOUNT,false).mode).toBe('own');
  expect(axiaeroSource({...live(read()),chainId:1},3,d,ACCOUNT,true).mode).toBe('own');
 });
});

describe('the card never shows a reading from before a confirmation',()=>{
 const hashA=('0x'+'a1'.repeat(32)) as Hash,hashB=('0x'+'b2'.repeat(32)) as Hash;
 const loaded=(confirmation?:Hash)=>({snapshot:axiSnapshotFromPositions(frame(DEPLOY),d)!,yields:{plan:{kind:'none' as const,since:0}},confirmation});
 it('shows a reading only under the confirmation it was loaded for, and says it is reading otherwise',()=>{
  expect(visibleInsight(loaded(hashA),hashA,false)).toMatchObject({stale:false,insight:{confirmation:hashA}});
  expect(visibleInsight(loaded(hashA),hashB,false)).toEqual({insight:undefined,stale:true});
  expect(visibleInsight(loaded(undefined),hashA,false)).toEqual({insight:undefined,stale:true});
  expect(visibleInsight(loaded(),undefined,true)).toEqual({insight:undefined,stale:false});
  expect(visibleInsight(undefined,hashA,false)).toEqual({insight:undefined,stale:false});
 });
});
