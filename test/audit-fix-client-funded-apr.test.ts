// D-M1 (= C-L1) and D-M2 (17 Nov 2026 full website audit).
// D-M1: "Funded staking APR —": the iAERO price comes from the bootstrap's
// finalized block, 816-1,210 s behind the head block of the wallet's stream
// snapshot, and a 900 s limit refused it.
// D-M2: every visitor without a wallet saw "Current xiAERO funding is
// unavailable. Refresh before using its rate.", although the bootstrap already
// carries the verified public stream.
import {describe,expect,it} from 'vitest';
import {streamingApr} from '../src/protocol/streamingClient';
import {fundedStreamApr,fundedXiYield,publicXiStream,STREAM_PRICE_MAX_AGE_SECONDS,XI_STREAM_PRECISION} from '../src/live/position-model';
import {initialLiveState,type Bootstrap,type LiveState} from '../src/live/types';
import type {XiDeployment,XiSnapshot} from '../src/live/xiaero-client';

const E=10n**18n,P=10n**30n,CORE='0x44D8172b95a208082327f58c5b42269d48a34847';
// Public Base reads used by the 72 h tests (17 Nov 2026): xiAERO stream and stake.
const RATE=18435459582852481557053085903668486n,STAKED=4869324903365750313740446n,FINISH=1795146265;
// The finalized bootstrap block, and the wallet's head-block snapshot 1,210 s later (the audit's worst lag).
const T=1794900109,HEAD=T+1210,AERO=430164000000000000n,PEG=839623000000000000n,IAERO=Number(AERO*PEG/E)/1e18;
const expected=(rate=RATE,staked=STAKED)=>Number(rate)/1e30/1e6*31536000/(Number(staked)/1e18*IAERO)*100;
function boot(extra:{market?:object;staking?:object}={}):Bootstrap{
 return {snapshot:{block:'58554115',hash:'0x'+'ab'.repeat(32),timestamp:T,independentProviders:2},newStackReady:false,newStack:{configured:false},newStackReason:'Not deployed',
  metrics:{market:{aeroPriceUsdcWad:AERO.toString(),iaeroPegWad:PEG.toString(),blockTimestamp:T,readAtMs:(T+1000)*1000,...extra.market},
   iaeroStaking:{pool:'xiAERO',configured:true,verified:true,address:CORE,codeHash:'0x'+'cd'.repeat(32),totalStaked:STAKED.toString(),stakersBps:8000,rewardRate:RATE.toString(),periodFinish:FINISH,asOfBlock:'58554115',blockTimestamp:T,readProviders:2,...extra.staking}}} as unknown as Bootstrap;
}
const live=(b:Bootstrap|undefined=boot(),address?:`0x${string}`):LiveState=>({...initialLiveState(),boot:b,address});
const deployment={core:CORE} as unknown as XiDeployment;
const wallet={timestamp:HEAD,totalStaked:STAKED,periodFinish:BigInt(FINISH),rewardRate:RATE,precision:P,block:58554720n,at:0} as unknown as XiSnapshot;
const nowMs=(HEAD+5)*1000;

describe('D-M1: a finalized-block price values a head-block stream',()=>{
 it('accepts the measured 816-1,210 s finalized lag and keeps refusing an hour-old or future price',()=>{
  const s={timestamp:HEAD,totalStaked:STAKED,periodFinish:FINISH,rewardRate:RATE,precision:P};
  for(const lag of [816,1210]){expect(fundedStreamApr(s,{iaeroUsd:IAERO,usdcUsd:1,asOf:HEAD-lag})).toBeCloseTo(expected(),6);
   // The reviewed streamingApr alone still refuses it: the cause of "Funded staking APR —".
   const reviewed=streamingApr(s,{iaeroUsd:IAERO,usdcUsd:1,asOf:HEAD-lag});if(lag>900)expect(reviewed).toBeNull();else expect(reviewed).toBeCloseTo(expected(),6);}
  expect(STREAM_PRICE_MAX_AGE_SECONDS).toBe(3600);
  expect(fundedStreamApr(s,{iaeroUsd:IAERO,usdcUsd:1,asOf:HEAD-3601})).toBeNull();
  expect(fundedStreamApr(s,{iaeroUsd:IAERO,usdcUsd:1,asOf:HEAD+61})).toBeNull();
  expect(fundedStreamApr({...s,periodFinish:HEAD-1},{iaeroUsd:IAERO,usdcUsd:1,asOf:HEAD-3601})).toBe(0);
 });
 it('shows the funded APR for a connected wallet whose snapshot is 1,210 s newer than the price',()=>{
  const r=fundedXiYield(live(boot(),'0x1111111111111111111111111111111111111111'),wallet,deployment,nowMs);
  expect(r.apr).toBeCloseTo(expected(),6);expect(r.reason).toBe('Annualized from the active funded xiAERO stream; the rate changes with funding and stake.');
  expect(r.apr!).toBeGreaterThan(30);expect(r.apr!).toBeLessThan(36);
 });
 it('judges the price by its own read: a finalized block more than an hour behind that read is stale',()=>{
  const r=fundedXiYield(live(boot({market:{readAtMs:(T+3601)*1000}}),'0x1111111111111111111111111111111111111111'),wallet,deployment,nowMs);
  expect(r).toEqual({apr:null,reason:'Current xiAERO pricing is unavailable.'});
  expect(fundedXiYield(live(boot({market:{readAtMs:(T-61)*1000}})),wallet,deployment,nowMs).apr).toBeNull();
 });
});

describe('D-M2: visitors without a wallet see the funded APR from public data',()=>{
 it('computes the rate from the bootstrap stream with the core constant PRECISION = 1e30',()=>{
  expect(XI_STREAM_PRECISION).toBe(P);
  expect(publicXiStream(boot(),deployment,nowMs)).toEqual({timestamp:T,totalStaked:STAKED,periodFinish:BigInt(FINISH),rewardRate:RATE,precision:P});
  const r=fundedXiYield(live(),undefined,deployment,nowMs);
  expect(r.apr).toBeCloseTo(expected(),6);expect(r.reason).not.toMatch(/unavailable|Refresh/);
 });
 it('fills a connected wallet whose own snapshot is still loading from the same public stream',()=>{
  expect(fundedXiYield(live(boot(),'0x1111111111111111111111111111111111111111'),undefined,deployment,nowMs).apr).toBeCloseTo(expected(),6);
 });
 it('reports a genuinely ended or unfunded public stream, not an error',()=>{
  expect(fundedXiYield(live(boot({staking:{periodFinish:T-1}})),undefined,deployment,nowMs)).toEqual({apr:0,reason:'The funded xiAERO stream has ended; more funding starts another stream.'});
  expect(fundedXiYield(live(boot({staking:{periodFinish:0,rewardRate:'0'}})),undefined,deployment,nowMs)).toMatchObject({apr:0,reason:'No new-pool protocol stream has been funded yet.'});
 });
 it('never uses an unverified, mismatched, other-block or stale public stream, and shows neutral text without a wallet',()=>{
  for(const staking of [{verified:false},{address:'0x0000000000000000000000000000000000000001'},{asOfBlock:'1'},{blockTimestamp:T-1},{readProviders:1},{rewardRate:'-1'}]){
   const r=fundedXiYield(live(boot({staking})),undefined,deployment,nowMs);
   expect(r.apr).toBeNull();expect(r.reason).toBe('The public xiAERO stream is not available at the moment. It refreshes automatically.');
  }
  expect(fundedXiYield(live(),undefined,deployment,(T+3601)*1000).apr).toBeNull();
  expect(fundedXiYield({...initialLiveState(),boot:undefined},undefined,deployment,nowMs)).toEqual({apr:null,reason:'Reading the public xiAERO stream…'});
  // A connected wallet keeps the existing refresh prompt when neither source is available.
  expect(fundedXiYield(live(boot({staking:{verified:false}}),'0x1111111111111111111111111111111111111111'),undefined,deployment,nowMs).reason).toBe('Current xiAERO funding is unavailable. Refresh before using its rate.');
 });
});
