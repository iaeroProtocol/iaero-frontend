import {beforeEach,describe,it,expect,vi} from 'vitest';
import config from '../config/axiaero-display.json';
import deploymentJson from '../public/xiaero-config.json';
import {parseHistoryQuery,readAxiaeroHistory,HistoryRequestError} from '../server/axiaero-history';
import {ACCOUNT,PAYER,POOL,DEPLOY,E,USDC,blockHash,fakeChain,moveTx,redeemTx,wrapTx,type Tx} from './axiaero-fixture';

const mocks=vi.hoisted(()=>({scope:undefined as any,verify:vi.fn(async()=>{})}));
vi.mock('../src/live/display-read-scope',()=>({displayReadScope:async()=>mocks.scope,DisplaySnapshotChanged:class extends Error{}}));
vi.mock('../src/live/xiaero-client',async original=>({...await original<typeof import('../src/live/xiaero-client')>(),verifyXiDeployment:mocks.verify}));
import {axiaeroConfigured,axiaeroRate,blockAtOrBefore,loadAxiaeroInsight,parseHistoryReport,readAxiaeroProfit,readAxiaeroSnapshot,readYieldWindows,resetAxiaeroCaches,type AxiSnapshot} from '../src/live/axiaero-read';
import type {XiDeployment} from '../src/live/xiaero-client';

const d=deploymentJson as unknown as XiDeployment,FIRST=BigInt(config.firstCompound.block),FIRST_TS=config.firstCompound.timestamp,WEEK=604800;
// The staking core's creation block (read-only, 12 Nov 2026): start of the block-timing model below.
const CORE=53473982n,CORE_TS=1793737311;
beforeEach(()=>{resetAxiaeroCaches();mocks.verify.mockClear();});

// History responses come from the real server reader over an in-memory chain.
function server(txs:Tx[],options:Parameters<typeof fakeChain>[1]={}){
 const chain=fakeChain(txs,{head:DEPLOY+5000n,...options}),urls:URL[]=[];
 const fetcher=vi.fn(async(url:string)=>{
  const u=new URL(url,'https://app.example');urls.push(u);
  try{return Response.json(await readAxiaeroHistory(chain.rpc,parseHistoryQuery(u.searchParams)));}
  catch(error){return Response.json({error:'failed'},{status:error instanceof HistoryRequestError?error.status:503});}
 });
 return {chain,fetcher,urls};
}
const snap=(block:bigint,shares:bigint,value:[bigint,bigint]=[shares,0n]):AxiSnapshot=>({block,blockHash:blockHash(block),timestamp:1794500000,at:Date.now(),perShare:{receipts:E,usdc:0n},account:{address:ACCOUNT,shares,receipts:value[0],usdc:value[1]}});
const history=():Tx[]=>[wrapTx(DEPLOY+10n,ACCOUNT,ACCOUNT,100n*E,100n*E),wrapTx(DEPLOY+20n,PAYER,ACCOUNT,50n*E,50n*E,5n*USDC)];

describe('aXiAERO profit reads',()=>{
 it('reads the full history once and reproduces the share balance',async()=>{
  const s=server(history()),now=1_000_000;
  const r=await readAxiaeroProfit(snap(DEPLOY+100n,150n*E,[151n*E,USDC]),d,undefined,{now,fetcher:s.fetcher});
  expect(r).toMatchObject({state:'ready',asOfBlock:DEPLOY+100n,holding:{shares:150n*E},basis:{shares:150n*E,receipts:150n*E,usdc:5n*USDC}});
  expect(s.urls[0].searchParams.get('from')).toBe(config.deployment.block);
  expect(s.urls[0].searchParams.has('after')).toBe(false);
  // Inside the refresh interval with an unchanged balance: no new history read.
  expect(await readAxiaeroProfit(snap(DEPLOY+110n,150n*E),d,undefined,{now:now+60000,fetcher:s.fetcher})).toBe(r);
  expect(s.fetcher).toHaveBeenCalledTimes(1);
 });
 it('extends the history from the last block with an anchor, then on a balance change at once',async()=>{
  const s=server([...history(),moveTx(DEPLOY+250n,ACCOUNT,POOL,50n*E)]),now=1_000_000;
  await readAxiaeroProfit(snap(DEPLOY+100n,150n*E),d,undefined,{now,fetcher:s.fetcher});
  await readAxiaeroProfit(snap(DEPLOY+200n,150n*E),d,undefined,{now:now+config.historyRefreshMs,fetcher:s.fetcher});
  expect(Object.fromEntries(s.urls[1].searchParams)).toMatchObject({from:(DEPLOY+101n).toString(),to:(DEPLOY+200n).toString(),after:blockHash(DEPLOY+100n)});
  const r=await readAxiaeroProfit(snap(DEPLOY+260n,100n*E),d,undefined,{now:now+config.historyRefreshMs+1000,fetcher:s.fetcher});
  expect(s.fetcher).toHaveBeenCalledTimes(3);
  // Transfer out of a third: the remaining basis keeps two thirds of each part.
  expect(r).toMatchObject({state:'ready',basis:{shares:100n*E,receipts:100n*E,usdc:5n*USDC-5n*USDC/3n}});
 });
 it('re-reads the full history when a continuation anchor no longer matches',async()=>{
  const s=server(history()),now=1_000_000;
  await readAxiaeroProfit(snap(DEPLOY+100n,150n*E),d,undefined,{now,fetcher:s.fetcher});
  const moved=server(history(),{hashSalt:new Map([[DEPLOY+100n,9]])});
  const r=await readAxiaeroProfit({...snap(DEPLOY+200n,150n*E)},d,undefined,{now:now+config.historyRefreshMs,fetcher:moved.fetcher});
  expect(moved.urls.map(u=>u.searchParams.get('from'))).toEqual([(DEPLOY+101n).toString(),config.deployment.block]);
  expect(r.state).toBe('ready');
 });
 it('shows unavailable, never a partial figure, when the history does not reproduce the balance',async()=>{
  const s=server(history());
  expect(await readAxiaeroProfit(snap(DEPLOY+100n,151n*E),d,undefined,{now:1,fetcher:s.fetcher})).toEqual({state:'unavailable',reason:'Your aXiAERO history could not be read completely.'});
  // A history that removes shares it never saw is incomplete as well.
  const broken=server([redeemTx(DEPLOY+10n,ACCOUNT,ACCOUNT,E,E,0n)]);
  expect((await readAxiaeroProfit(snap(DEPLOY+100n,0n),d,undefined,{now:1,fetcher:broken.fetcher})).state).toBe('unavailable');
 });
 it('refuses a history read at a different block hash',async()=>{
  const s=server(history());
  expect((await readAxiaeroProfit({...snap(DEPLOY+100n,150n*E),blockHash:blockHash(DEPLOY+100n,3)},d,undefined,{now:1,fetcher:s.fetcher})).state).toBe('unavailable');
 });
 it('keeps a complete earlier result briefly through an outage, but not after a confirmed transaction',async()=>{
  const s=server(history()),now=1_000_000;
  await readAxiaeroProfit(snap(DEPLOY+100n,150n*E),d,'0xaa',{now,fetcher:s.fetcher});
  const down=vi.fn(async()=>Response.json({error:'down'},{status:503}));
  expect(await readAxiaeroProfit(snap(DEPLOY+200n,150n*E),d,'0xaa',{now:now+config.historyRefreshMs,fetcher:down})).toMatchObject({state:'ready',retained:true,asOfBlock:DEPLOY+100n});
  expect(await readAxiaeroProfit(snap(DEPLOY+200n,150n*E),d,'0xbb',{now:now+config.historyRefreshMs,fetcher:down})).toMatchObject({state:'unavailable'});
  expect((await readAxiaeroProfit(snap(DEPLOY+300n,150n*E),d,'0xaa',{now:now+config.historyRetainMs,fetcher:down})).state).toBe('unavailable');
  // A changed share balance never shows the earlier holding's profit.
  expect((await readAxiaeroProfit(snap(DEPLOY+300n,140n*E),d,'0xaa',{now:now+config.historyRefreshMs,fetcher:down})).state).toBe('unavailable');
 });
 it('reports a wallet without any aXiAERO history and an unreadable balance',async()=>{
  const s=server(history());
  expect(await readAxiaeroProfit({...snap(DEPLOY+100n,0n),account:{address:POOL,shares:0n,receipts:0n,usdc:0n}},d,undefined,{now:1,fetcher:s.fetcher})).toMatchObject({state:'none'});
  expect(await readAxiaeroProfit({...snap(DEPLOY+100n,0n),account:undefined,accountError:'Your aXiAERO balance or redeem value is unavailable.'},d)).toEqual({state:'unavailable',reason:'Your aXiAERO balance or redeem value is unavailable.'});
 });
 it('validates the history response against the request',()=>{
  const query={account:ACCOUNT as `0x${string}`,from:DEPLOY,to:DEPLOY+10n};
  const good={version:1,chainId:8453,vault:config.vault.toLowerCase(),account:ACCOUNT,fromBlock:DEPLOY.toString(),toBlock:(DEPLOY+10n).toString(),toBlockHash:blockHash(DEPLOY+10n),toTimestamp:1,events:[{kind:'wrap',block:(DEPLOY+1n).toString(),logIndex:1,transaction:'0x'+'1'.repeat(64),shares:'5',receipts:'5',usdc:'0',counterparty:ACCOUNT}]};
  expect(parseHistoryReport(good,query).events[0]).toMatchObject({kind:'wrap',shares:5n});
  for(const bad of [{...good,toBlock:'1'},{...good,vault:PAYER},{...good,events:[{...good.events[0],kind:'mint'}]},{...good,events:[{...good.events[0],block:(DEPLOY+11n).toString()}]},{...good,events:[good.events[0],good.events[0]]},{...good,events:[{...good.events[0],shares:'-1'}]}])
   expect(()=>parseHistoryReport(bad,query)).toThrow();
 });
});

// Base timing since the core's creation: 2-second blocks, then 200 ms blocks
// from block 53556127. It reproduces both configured anchor timestamps exactly.
const SWITCH=CORE+82145n,SWITCH_TS=CORE_TS+164290;
const timeOf=(n:bigint)=>n<=SWITCH?CORE_TS+Number(n-CORE)*2:SWITCH_TS+Math.floor(Number(n-SWITCH)/5);
const blockAt=(t:number)=>SWITCH+BigInt((t-SWITCH_TS)*5);
const hashOf=(n:bigint)=>(n===FIRST?config.firstCompound.blockHash:blockHash(n)) as `0x${string}`;
// previewRedeem grows by 1 wei per block.
const chainClient=(options:{hash?:(n:bigint)=>string;fail?:string}={})=>{
 const reads:bigint[]=[],calls:{fn:string;block:bigint}[]=[];
 const client={getBlock:vi.fn(async({blockNumber}:{blockNumber:bigint})=>{reads.push(blockNumber);return {number:blockNumber,timestamp:BigInt(timeOf(blockNumber)),hash:(options.hash??hashOf)(blockNumber)};}),
  readContract:vi.fn(async({functionName,blockNumber}:{functionName:string;blockNumber:bigint})=>{calls.push({fn:functionName,block:blockNumber});if(functionName===options.fail)throw Error('read failed');return [E+(blockNumber-FIRST),7n];})};
 return {client:client as any,reads,calls};
};
const at=(t:number):AxiSnapshot=>{const block=blockAt(t);return {block,blockHash:blockHash(block),timestamp:timeOf(block),at:Date.now(),perShare:{receipts:E,usdc:0n}};};

describe('aXiAERO yield windows (measured only)',()=>{
 it('uses the verified first compound for growth in the first week, with no 7-day reads',async()=>{
  const c=chainClient(),snap=at(FIRST_TS+2*86400),y=await readYieldWindows(c.client,d,snap);
  expect(y).toEqual({plan:{kind:'growth',since:FIRST_TS,seconds:snap.timestamp-FIRST_TS},realized:{point:{block:FIRST,timestamp:FIRST_TS,receipts:E,usdc:7n}}});
  expect(c.calls.map(r=>r.block)).toEqual([FIRST]);
  // Cached: a refresh 30 s later reads nothing historical.
  const reads=c.client.getBlock.mock.calls.length+c.client.readContract.mock.calls.length;
  await readYieldWindows(c.client,d,at(FIRST_TS+2*86400+30));
  expect(c.client.getBlock.mock.calls.length+c.client.readContract.mock.calls.length).toBe(reads);
 });
 it('annualises only the last full 7 days once they exist, and reuses that start for 15 minutes',async()=>{
  const c=chainClient(),snap=at(FIRST_TS+10*86400),y=await readYieldWindows(c.client,d,snap);
  expect(y.plan).toEqual({kind:'week',target:snap.timestamp-WEEK});
  if(!y.realized||'error' in y.realized)throw Error('no realized start');
  expect(snap.timestamp-y.realized.point.timestamp).toBeGreaterThanOrEqual(WEEK);
  expect(snap.timestamp-y.realized.point.timestamp).toBeLessThanOrEqual(WEEK+120);
  expect(y.realized.point.receipts).toBe(E+(y.realized.point.block-FIRST));
  expect(c.calls.map(r=>r.fn)).toEqual(['previewRedeem']);
  const calls=c.calls.length;await readYieldWindows(c.client,d,at(FIRST_TS+10*86400+600));expect(c.calls.length).toBe(calls);
  await readYieldWindows(c.client,d,at(FIRST_TS+10*86400+1200));expect(c.calls.length).toBe(calls+1);
 });
 it('needs nothing before the first compound and reports a failed read as unavailable',async()=>{
  const c=chainClient();
  expect(await readYieldWindows(c.client,d,at(FIRST_TS-60))).toEqual({plan:{kind:'none',since:FIRST_TS}});
  expect(c.client.getBlock).not.toHaveBeenCalled();
  const wrongFirst=chainClient({hash:n=>n===FIRST?blockHash(1n):hashOf(n)});
  expect((await readYieldWindows(wrongFirst.client,d,at(FIRST_TS+2*86400))).realized).toEqual({error:'The first compound block could not be verified.'});
  resetAxiaeroCaches();
  expect((await readYieldWindows(chainClient({fail:'previewRedeem'}).client,d,at(FIRST_TS+9*86400))).realized).toMatchObject({error:expect.any(String)});
 });
 it('finds the last block at or before a target across 2-second and 200 ms blocks',async()=>{
  const c=chainClient(),low={number:CORE,timestamp:CORE_TS,hash:hashOf(CORE)},head=blockAt(FIRST_TS+86400),high={number:head,timestamp:timeOf(head),hash:blockHash(head)};
  for(const target of [CORE_TS+1000,SWITCH_TS-1,SWITCH_TS+5000,FIRST_TS]){
   const found=await blockAtOrBefore(c.client,target,low,high);
   expect(found.timestamp).toBeLessThanOrEqual(target);expect(target-found.timestamp).toBeLessThanOrEqual(120);
  }
  // Every search ends well inside its read budget.
  expect(c.reads.length).toBeLessThanOrEqual(4*16);
  await expect(blockAtOrBefore(c.client,CORE_TS-1,low,high)).rejects.toThrow();
 });
});

describe('aXiAERO history back-off',()=>{
 const failing=()=>vi.fn(async(_url:string,_init?:RequestInit)=>Response.json({error:'down'},{status:503}));
 it('waits 10 minutes after a failed full read, then doubles up to an hour',async()=>{
  const down=failing(),t=1_000_000,s=snap(DEPLOY+100n,150n*E);
  expect((await readAxiaeroProfit(s,d,undefined,{now:t,fetcher:down})).state).toBe('unavailable');
  const waiting=await readAxiaeroProfit(s,d,undefined,{now:t+30000,fetcher:down});
  expect(waiting).toMatchObject({state:'unavailable'});expect((waiting as any).reason).toMatch(/Next attempt after/);
  expect(down).toHaveBeenCalledTimes(1);
  await readAxiaeroProfit(s,d,undefined,{now:t+config.historyBackoffMs,fetcher:down});expect(down).toHaveBeenCalledTimes(2);
  await readAxiaeroProfit(s,d,undefined,{now:t+config.historyBackoffMs*2.5,fetcher:down});expect(down).toHaveBeenCalledTimes(2);
  await readAxiaeroProfit(s,d,undefined,{now:t+config.historyBackoffMs*3,fetcher:down});expect(down).toHaveBeenCalledTimes(3);
  // 10, 20, 40, then capped at 60 minutes.
  let clock=t+config.historyBackoffMs*3;
  for(const wait of [4,6,6].map(n=>n*config.historyBackoffMs)){await readAxiaeroProfit(s,d,undefined,{now:clock+wait-1,fetcher:down});const calls=down.mock.calls.length;clock+=wait;await readAxiaeroProfit(s,d,undefined,{now:clock,fetcher:down});expect(down).toHaveBeenCalledTimes(calls+1);}
  expect(config.historyBackoffMaxMs).toBe(6*config.historyBackoffMs);
  const ok=server(history());
  expect((await readAxiaeroProfit(s,d,undefined,{now:clock+config.historyBackoffMaxMs,fetcher:ok.fetcher})).state).toBe('ready');
 });
 it('lets a newly confirmed transaction try once inside the back-off',async()=>{
  const down=failing(),s=snap(DEPLOY+100n,150n*E);
  await readAxiaeroProfit(s,d,'0xaa',{now:1,fetcher:down});
  await readAxiaeroProfit(s,d,'0xaa',{now:2,fetcher:down});expect(down).toHaveBeenCalledTimes(1);
  await readAxiaeroProfit(s,d,'0xbb',{now:3,fetcher:down});expect(down).toHaveBeenCalledTimes(2);
  await readAxiaeroProfit(s,d,'0xbb',{now:4,fetcher:down});expect(down).toHaveBeenCalledTimes(2);
 });
 it('retries a block not yet served at the next poll without backing off',async()=>{
  const ok=server(history()),pending=vi.fn(async()=>Response.json({error:'pending'},{status:425}));
  expect((await readAxiaeroProfit(snap(DEPLOY+100n,150n*E),d,undefined,{now:1,fetcher:pending})).state).toBe('unavailable');
  expect((await readAxiaeroProfit(snap(DEPLOY+100n,150n*E),d,undefined,{now:30001,fetcher:ok.fetcher})).state).toBe('ready');
 });
 it('extends a cached history after a failure instead of re-scanning the full range',async()=>{
  const ok=server(history()),t=1_000_000;
  await readAxiaeroProfit(snap(DEPLOY+100n,150n*E),d,undefined,{now:t,fetcher:ok.fetcher});
  const down=failing();
  expect(await readAxiaeroProfit(snap(DEPLOY+200n,150n*E),d,undefined,{now:t+config.historyRefreshMs,fetcher:down})).toMatchObject({state:'ready',retained:true});
  expect(new URL(down.mock.calls[0][0] as unknown as string,'https://app.example').searchParams.get('from')).toBe((DEPLOY+101n).toString());
  const later=t+config.historyRefreshMs+config.historyBackoffMs;
  expect((await readAxiaeroProfit(snap(DEPLOY+300n,150n*E),d,undefined,{now:later,fetcher:ok.fetcher})).state).toBe('ready');
  expect(ok.urls.map(u=>u.searchParams.get('from'))).toEqual([config.deployment.block,(DEPLOY+101n).toString()]);
 });
 it('keeps the cached result when the read provider is behind the cached block',async()=>{
  const ok=server(history());
  const first=await readAxiaeroProfit(snap(DEPLOY+100n,150n*E),d,undefined,{now:1,fetcher:ok.fetcher});
  expect(await readAxiaeroProfit(snap(DEPLOY+90n,150n*E),d,undefined,{now:1+config.historyRefreshMs*3,fetcher:ok.fetcher})).toBe(first);
  expect(ok.fetcher).toHaveBeenCalledTimes(1);
 });
});

describe('aXiAERO snapshot and combined read',()=>{
 const block={number:DEPLOY+100n,hash:blockHash(DEPLOY+100n),timestamp:BigInt(FIRST_TS+3600)};
 const scoped=(fail:Set<string>=new Set())=>({block,at:Date.now(),client:{getBlock:vi.fn(async()=>block),readContract:vi.fn(async({functionName,args}:{functionName:string;args:readonly bigint[]})=>{
  if(fail.has(functionName))throw Error('read failed');
  const values:Record<string,unknown>={balanceOf:150n*E};
  return functionName==='previewRedeem'?[args[0]+args[0]/100000n,args[0]/10n**14n]:values[functionName];
 })}});
 it('reads the conversion price and the wallet holding at one verified block',async()=>{
  mocks.scope=scoped();
  const s=await readAxiaeroSnapshot({} as any,d,ACCOUNT);
  expect(mocks.verify).toHaveBeenCalledWith(mocks.scope.client,d,'vaultCash');
  expect(s).toMatchObject({block:block.number,perShare:{receipts:E+E/100000n,usdc:10000n},account:{shares:150n*E,receipts:150n*E+150n*E/100000n,usdc:1500000n}});
 });
 it('an empty vault (previewRedeem answers 0, 0) is Unavailable, never "1 aXiAERO = 0.000000 xiAERO" (BSX1112-I04)',async()=>{
  mocks.scope=scoped();
  const read=mocks.scope.client.readContract.getMockImplementation();
  mocks.scope.client.readContract.mockImplementation(async(q:any)=>q.functionName==='previewRedeem'?[0n,0n]:read(q));
  await expect(readAxiaeroSnapshot({} as any,d,ACCOUNT)).rejects.toThrow('the vault has no shares');
  // A price with only one part zero is still shown (the USDC part is often 0).
  mocks.scope=scoped();
  mocks.scope.client.readContract.mockImplementation(async(q:any)=>q.functionName==='previewRedeem'?[E,0n]:q.functionName==='balanceOf'?0n:read(q));
  expect((await readAxiaeroSnapshot({} as any,d,ACCOUNT)).perShare).toEqual({receipts:E,usdc:0n});
 });
 it('keeps the public figures when the wallet balance cannot be read, and refuses an unknown deployment',async()=>{
  mocks.scope=scoped(new Set(['balanceOf']));
  const s=await readAxiaeroSnapshot({} as any,d,ACCOUNT);
  expect(s.account).toBeUndefined();expect(s.accountError).toMatch(/unavailable/);expect(s.perShare.receipts).toBeGreaterThan(0n);
  // Only the vault is read: no staking-core funding values.
  mocks.scope=scoped();await readAxiaeroSnapshot({} as any,d,ACCOUNT);
  expect(mocks.scope.client.readContract.mock.calls.every(([p]:any)=>p.address.toLowerCase()===d.vault.toLowerCase())).toBe(true);
  await expect(readAxiaeroSnapshot({} as any,{...d,vault:POOL} as any)).rejects.toThrow(/does not match/);
  expect(axiaeroConfigured({...d,core:POOL} as any)).toBe(false);expect(axiaeroConfigured({...d,vault:d.vault.toLowerCase()} as any)).toBe(true);
  expect(d.codeHashes.vault).toBe(config.vaultCodeHash);
 });
 it('combines snapshot, yield start and profit, and publishes the conversion price',async()=>{
  mocks.scope=scoped();
  const s=server(history());vi.stubGlobal('fetch',s.fetcher);
  try{
   const insight=await loadAxiaeroInsight(chainClient().client,d,ACCOUNT,undefined);
   expect(insight.yields.plan).toEqual({kind:'growth',since:FIRST_TS,seconds:3600});
   expect(insight.yields.realized).toEqual({point:{block:FIRST,timestamp:FIRST_TS,receipts:E,usdc:7n}});
   expect('funding' in insight.yields).toBe(false);
   expect(insight.profit).toMatchObject({state:'ready',basis:{shares:150n*E}});
   expect(axiaeroRate(d.vault)).toMatchObject({block:block.number,perShare:{receipts:E+E/100000n}});
  }finally{vi.unstubAllGlobals();}
 });
});
