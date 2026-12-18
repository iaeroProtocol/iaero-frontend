import {afterEach,expect,it,vi} from 'vitest';
const hooks=vi.hoisted(()=>({factory:vi.fn()}));
vi.mock('../server/yield-current-prices',async importOriginal=>({...await importOriginal<typeof import('../server/yield-current-prices')>(),createCurrentYieldPricer:(...args:unknown[])=>hooks.factory(...args)}));
import {createYieldService} from '../server/yield-engine';
import {blankLedger} from '../src/protocol-data/yield-model';
import type {CurrentPriceFailure} from '../server/yield-current-prices';
afterEach(()=>vi.restoreAllMocks());
it('wires only the fixed public diagnostic fields into the recorder event',async()=>{
 const now=1794517905000,token='0x'+'11'.repeat(20),warning=vi.spyOn(console,'warn').mockImplementation(()=>{});
 hooks.factory.mockImplementation((_state:unknown,_config:unknown,options:{onFailure:(event:CurrentPriceFailure)=>void})=>async()=>{
  expect(_config).toMatchObject({valueEndpoint:'https://iaero-frontend.pages.dev/api/rewards/value'});
  options.onFailure(Object.assign({source:'swap-quote' as const,reason:'http' as const,token,symbol:'VEIL',status:403},{url:'https://private-provider.example/secret-key',error:Error('private-error'),payload:'private-response'}));
  return new Map();
 });
 const state=blankLedger('diagnostic-event'),store={load:async()=>state,update:async<T>(update:(s:typeof state)=>Promise<T>)=>update(state)};
 const service=createYieldService(store,{sources:()=>[],automaticCatchup:false});
 await service.syncProtocolYield([],async()=>({snapshot:{timestamp:now/1000},metrics:{backingAero:'100',market:{tvlUsdcWad:'1000'}}}));
 expect(warning).toHaveBeenCalledTimes(1);
 expect(JSON.parse(warning.mock.calls[0][0])).toEqual({event:'YIELD_CURRENT_PRICE_FAILURE',source:'swap-quote',reason:'http',token,symbol:'VEIL',status:403});
 expect(warning.mock.calls[0][0]).not.toMatch(/https?:\/\/|secret-key|private-error|private-response/);
});
