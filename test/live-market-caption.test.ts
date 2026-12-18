import {describe,expect,it} from 'vitest';
import {isLiveMarketFresh,marketCaptionTimeMs} from '../src/live/market-caption';
import {readCoverage} from '../src/protocol-data/read-coverage';

describe('LiveProtocolStats finalized block caption timestamp (audit L2 + R1/R2)',()=>{
 it('uses finalized blockTimestamp (in ms) instead of server poll readAtMs',()=>{
  const blockTimestamp=1797523200; // 16:00 UTC finalized block
  const readAtMs=blockTimestamp*1000+15*60*1000; // 16:15 UTC server poll
  expect(marketCaptionTimeMs({blockTimestamp,readAtMs})).toBe(blockTimestamp*1000);
 });
 it('falls back to readAtMs when blockTimestamp is absent, non-positive, out of Date range, or ms-as-seconds, and fails closed on invalid readAtMs',()=>{
  const readAtMs=1797524100000;
  expect(marketCaptionTimeMs({readAtMs})).toBe(readAtMs);
  expect(marketCaptionTimeMs({blockTimestamp:0,readAtMs})).toBe(readAtMs);
  expect(marketCaptionTimeMs({blockTimestamp:-5,readAtMs})).toBe(readAtMs);
  expect(marketCaptionTimeMs({blockTimestamp:Number.MAX_SAFE_INTEGER,readAtMs})).toBe(readAtMs);
  expect(marketCaptionTimeMs({blockTimestamp:1797523200000,readAtMs})).toBe(readAtMs);
  expect(marketCaptionTimeMs({blockTimestamp:1797523200000,readAtMs:Number.NaN})).toBeUndefined();
  expect(marketCaptionTimeMs({blockTimestamp:1797523200000,readAtMs:Number.MAX_SAFE_INTEGER})).toBeUndefined();
  expect(marketCaptionTimeMs({blockTimestamp:Number.MAX_SAFE_INTEGER,readAtMs:Number.MAX_SAFE_INTEGER})).toBeUndefined();
  expect(marketCaptionTimeMs({readAtMs:Number.NaN})).toBeUndefined();
  expect(marketCaptionTimeMs(undefined)).toBeUndefined();
 });
 it('binds market metrics to valid bootstrap snapshot block and timestamp (F-2 + F2-1)',()=>{
  const now=1797524100000;
  const boot={snapshot:{block:'71689991',hash:'0x00' as const,timestamp:1797523200,independentProviders:2},readCoverage:readCoverage(2)};
  const baseMarket={asOfBlock:'71689991',blockTimestamp:1797523200,readAtMs:now-5000,readProviders:2} as any;
  expect(isLiveMarketFresh(baseMarket,boot,false,now)).toBe(true);
  expect(isLiveMarketFresh({...baseMarket,asOfBlock:'71689990'},boot,false,now)).toBe(false);
  expect(isLiveMarketFresh({...baseMarket,blockTimestamp:1797523199},boot,false,now)).toBe(false);
  expect(isLiveMarketFresh(baseMarket,boot,true,now)).toBe(false);
  expect(isLiveMarketFresh({...baseMarket,readAtMs:Number.MAX_SAFE_INTEGER},boot,false,now)).toBe(false);
  // Audit R2 F2-1: reject missing boot, missing snapshot, non-numeric/empty block, and invalid/ms-as-seconds matching timestamps
  expect(isLiveMarketFresh({readAtMs:now-1000,readProviders:2} as any,undefined,false,now)).toBe(false);
  expect(isLiveMarketFresh(baseMarket,{readCoverage:readCoverage(2)} as any,false,now)).toBe(false);
  expect(isLiveMarketFresh({...baseMarket,asOfBlock:''},{...boot,snapshot:{...boot.snapshot,block:''}},false,now)).toBe(false);
  expect(isLiveMarketFresh({...baseMarket,asOfBlock:'abc'},{...boot,snapshot:{...boot.snapshot,block:'abc'}},false,now)).toBe(false);
  expect(isLiveMarketFresh({...baseMarket,blockTimestamp:0},{...boot,snapshot:{...boot.snapshot,timestamp:0}},false,now)).toBe(false);
  expect(isLiveMarketFresh({...baseMarket,blockTimestamp:1797523200000},{...boot,snapshot:{...boot.snapshot,timestamp:1797523200000}},false,now)).toBe(false);
 });
});
