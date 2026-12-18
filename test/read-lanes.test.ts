import {describe,it,expect,vi} from 'vitest';
import {createReadRpcFetch} from '../server/read-rpc-fetch';
import {BACKGROUND_LANE,INTERACTIVE_LANE,createReadLanes} from '../worker/app-api';

// Release A, item 1: split interactive and background pacing lanes.
const url='https://base-mainnet.g.alchemy.com/v2/lane-fixture',call=(method='eth_getCode')=>({method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method,params:[]})});
function clock(){
 let time=0;const starts:{lane:string;at:number}[]=[];
 const fetcher=(lane:string)=>vi.fn(async()=>{starts.push({lane,at:time});return Response.json({jsonrpc:'2.0',id:1,result:'0x'});});
 return {now:()=>time,sleep:async(ms:number)=>{time+=ms;},starts,fetcher,advance:(ms:number)=>{time+=ms;}};
}

describe('owner lane rates',()=>{
 it('defaults to 300 CU/s with a 1,200-CU burst for /api/base and 100/400 for server reads',()=>{
  expect(INTERACTIVE_LANE).toEqual({cuPerSecond:300,burstCu:1200});
  expect(BACKGROUND_LANE).toEqual({cuPerSecond:100,burstCu:400});
 });
 it('keeps the previous arithmetic exactly when no rate is given (10 ms per CU, 4,000 ms burst)',async()=>{
  const c=clock(),api=createReadRpcFetch({alchemyBurst:true,fetchImpl:c.fetcher('default') as any,now:c.now,sleep:c.sleep,states:new Map()});
  for(let i=0;i<22;i++)await api(url,call());
  expect(c.starts.slice(0,20).every(s=>s.at===0)).toBe(true);expect(c.starts.slice(20).map(s=>s.at)).toEqual([200,400]);
 });
 it('allows 60 code reads (1,200 CU) at once on the interactive lane, then one every 66.7 ms',async()=>{
  const c=clock(),api=createReadRpcFetch({alchemyBurst:true,alchemyCuPerSecond:300,alchemyBurstCu:1200,fetchImpl:c.fetcher('i') as any,now:c.now,sleep:c.sleep,states:new Map()});
  for(let i=0;i<62;i++)await api(url,call());
  expect(c.starts.slice(0,60).every(s=>s.at===0)).toBe(true);
  expect(c.starts[60].at).toBeCloseTo(20000/300,6);expect(c.starts[61].at).toBeCloseTo(40000/300,6);
 });
 it('charges the documented eth_call weight (26 CU) at the interactive rate',async()=>{
  const c=clock(),api=createReadRpcFetch({alchemyBurst:true,alchemyCuPerSecond:300,alchemyBurstCu:1200,fetchImpl:c.fetcher('i') as any,now:c.now,sleep:c.sleep,states:new Map()});
  for(let i=0;i<47;i++)await api(url,call('eth_call'));
  // floor(1200 / 26) = 46 calls fit in the burst; the 47th waits (47*26 - 1200) CU at 300 CU/s.
  expect(c.starts.slice(0,46).every(s=>s.at===0)).toBe(true);expect(c.starts[46].at).toBeCloseTo((47*26-1200)*1000/300,6);
 });
 it('still refuses to queue an interactive read beyond 15 s, without moving the reservation',async()=>{
  const times=new Map([['alchemy:/v2/lane-fixture',100000]]),fetcher=vi.fn();
  const api=createReadRpcFetch({alchemyBurst:true,alchemyCuPerSecond:300,alchemyBurstCu:1200,fetchImpl:fetcher as any,now:()=>0,sleep:async()=>{},states:new Map(),startTimes:times,maxQueueMs:15000});
  await expect(api(url,call())).rejects.toThrow('busy');expect(times.get('alchemy:/v2/lane-fixture')).toBe(100000);expect(fetcher).not.toHaveBeenCalled();
 });
 it.each([[0,400],[-1,400],[Number.NaN,400],[100,-1],[100,Number.POSITIVE_INFINITY]])('rejects invalid pacing (%s CU/s, %s CU burst)',(rate,burst)=>{
  expect(()=>createReadRpcFetch({alchemyCuPerSecond:rate,alchemyBurstCu:burst})).toThrow('Invalid read pacing');
 });
});

describe('separate lane state',()=>{
 it('does not let a background backlog delay an interactive read, and keeps background at 100/400',async()=>{
  const c=clock(),fetcher=vi.fn(async()=>{c.starts.push({lane:'?',at:c.now()});return Response.json({result:'0x'});}),startTimes={interactive:new Map<string,number>(),background:new Map<string,number>()};
  const lanes=createReadLanes(fetcher as any,{startTimes,now:c.now,sleep:c.sleep});
  // 20 code reads use the whole 400-CU background burst; the 21st waits 200 ms.
  for(let i=0;i<21;i++)await lanes.background(url,call());
  expect(c.starts.at(-1)?.at).toBe(200);expect(startTimes.background.get('alchemy:/v2/lane-fixture')).toBe(4200);
  // An interactive read starts at once: its reservation map is separate.
  const before=c.now();await lanes.interactive(url,call());expect(c.starts.at(-1)?.at).toBe(before);
  expect(startTimes.interactive.get('alchemy:/v2/lane-fixture')).toBeCloseTo(before+20000/300,6);
  expect(startTimes.background.get('alchemy:/v2/lane-fixture')).toBe(4200);
 });
 it('shares only numeric reservations per lane across invocations and keys them per RPC source',async()=>{
  const c=clock(),fetcher=vi.fn(async()=>Response.json({result:'0x'})),startTimes={interactive:new Map<string,number>(),background:new Map<string,number>()};
  const first=createReadLanes(fetcher as any,{startTimes,now:c.now,sleep:c.sleep}),second=createReadLanes(fetcher as any,{startTimes,now:c.now,sleep:c.sleep});
  for(let i=0;i<60;i++)await first.interactive(url,call());
  // Another invocation's interactive lane inherits the debt, not a pending queue.
  await second.interactive(url,call());expect(c.now()).toBeCloseTo(20000/300,6);
  // A different source has its own reservation.
  await second.interactive('https://base-mainnet.g.alchemy.com/v2/other-source',call());expect(c.now()).toBeCloseTo(20000/300,6);
  expect([...startTimes.interactive.keys()].sort()).toEqual(['alchemy:/v2/lane-fixture','alchemy:/v2/other-source']);
  expect([...startTimes.interactive.values()].every(v=>typeof v==='number')).toBe(true);expect(startTimes.background.size).toBe(0);
 });
 it('keeps the method allowlist and Retry-After handling on both lanes',async()=>{
  for(const lane of ['interactive','background'] as const){
   const c=clock(),replies=[new Response('limited',{status:429,headers:{'retry-after':'2'}})],fetcher=vi.fn(async()=>{c.starts.push({lane,at:c.now()});return replies.shift()??Response.json({result:'0x'});});
   const lanes=createReadLanes(fetcher as any,{startTimes:{interactive:new Map(),background:new Map()},now:c.now,sleep:c.sleep});
   await expect(lanes[lane](url,call('eth_sendRawTransaction'))).rejects.toThrow('Read-only');
   // The retry waits for Retry-After (2 s) plus its own spacing; burst credit never shortens it.
   const spacing=20*1000/(lane==='interactive'?300:100);
   expect((await lanes[lane](url,call())).status).toBe(200);expect(c.starts).toHaveLength(2);expect(c.starts[1].at).toBeCloseTo(2000+spacing,6);
  }
 });
});
