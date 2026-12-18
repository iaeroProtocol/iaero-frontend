import {it,expect,vi,afterEach} from 'vitest';
import {readProtocolYield,InvalidProtocolYieldReport} from '../src/live/protocol-yield-read';
const report=()=>({positionId:'1584',readAtMs:Date.now(),summary:{historyComplete:true,receivedValueUsdcWad:'0',receivedPartial:false,pendingValueUsdcWad:'0',pendingPartial:false,receivedApy7d:null,earnedApy7d:null,apyUnavailableReason:null},chains:[],assets:[],claims:[],errors:[],storedClaims:0,storedObservations:0});
afterEach(()=>vi.unstubAllGlobals());
it('shares one validated pending public observation between visible cards',async()=>{
 let finish!:(r:Response)=>void;const fetcher=vi.fn(()=>new Promise<Response>(r=>finish=r));vi.stubGlobal('fetch',fetcher);
 const a=readProtocolYield(),b=readProtocolYield();expect(a).toBe(b);expect(fetcher).toHaveBeenCalledTimes(1);finish(Response.json(report()));expect(await a).toEqual(await b);
});
it('does not keep a completed response as a new observation',async()=>{const fetcher=vi.fn(async()=>Response.json(report()));vi.stubGlobal('fetch',fetcher);await readProtocolYield();await readProtocolYield();expect(fetcher).toHaveBeenCalledTimes(2);});
it('rejects malformed observations and allows a subsequent valid refresh',async()=>{const fetcher=vi.fn().mockResolvedValueOnce(Response.json({positionId:'wrong'})).mockImplementation(async()=>Response.json(report()));vi.stubGlobal('fetch',fetcher);await expect(readProtocolYield()).rejects.toBeInstanceOf(InvalidProtocolYieldReport);expect((await readProtocolYield()).positionId).toBe('1584');});
it('rejects a failed read without turning it into an observation',async()=>{vi.stubGlobal('fetch',vi.fn(async()=>new Response('',{status:503})));await expect(readProtocolYield()).rejects.toThrow('refresh unavailable');});
