import {acceptedReadCoverage} from '../protocol-data/read-coverage';
import {SERVER_CLOCK_SKEW_MS} from '../protocol-data/yield-freshness';
import type {Bootstrap} from './types';

const MAX_DATE_MS=8_640_000_000_000_000;
const MAX_DATE_SECONDS=8_640_000_000_000;

export function marketCaptionTimeMs(m:{blockTimestamp?:number;readAtMs:number}|undefined):number|undefined{
  if(!m||!Number.isSafeInteger(m.readAtMs)||m.readAtMs<=0||m.readAtMs>MAX_DATE_MS)return undefined;
  const ts=m.blockTimestamp;
  if(typeof ts==='number'&&Number.isSafeInteger(ts)&&ts>0&&ts<=MAX_DATE_SECONDS){
    const tsMs=ts*1000;
    if(tsMs<=m.readAtMs+SERVER_CLOCK_SKEW_MS)return tsMs;
  }
  return m.readAtMs;
}

export function isLiveMarketFresh(
  data:Bootstrap['metrics']['market']|undefined,
  boot:Pick<Bootstrap,'snapshot'|'readCoverage'>|undefined,
  expired:boolean,
  now=Date.now(),
):boolean{
  const block=boot?.snapshot?.block;
  const ts=boot?.snapshot?.timestamp;
  return !!data
    &&!expired
    &&typeof block==='string'
    &&/^\d+$/.test(block)
    &&typeof ts==='number'
    &&Number.isSafeInteger(ts)
    &&ts>0
    &&ts<=MAX_DATE_SECONDS
    &&Number.isSafeInteger(data.readAtMs)
    &&data.readAtMs>0
    &&data.readAtMs<=MAX_DATE_MS
    &&data.asOfBlock===block
    &&data.blockTimestamp===ts
    &&ts*1000<=data.readAtMs+SERVER_CLOCK_SKEW_MS
    &&acceptedReadCoverage(data.readProviders,boot?.readCoverage)
    &&now-data.readAtMs<=120000
    &&data.readAtMs<=now+SERVER_CLOCK_SKEW_MS;
}
