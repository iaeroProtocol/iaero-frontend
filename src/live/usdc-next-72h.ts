import type {XiSnapshot} from './xiaero-client';
import type {LiqV3Position} from './liq-v3';

// The window the owner asked for. Both USDC pools also stream each funding
// over 259,200 s (rewardsDuration, read 17 Nov 2026), but this figure does not
// depend on that: it only counts what is already funded inside the window.
export const NEXT_WINDOW_SECONDS=259200n;

// One stream as observed in one pinned block. rewardRate is USDC base units
// per second scaled by PRECISION (1e30 in both reviewed sources).
export type StreamObservation={totalStaked?:bigint;rewardRate?:bigint;periodFinish?:bigint;precision?:bigint;timestamp?:bigint|number};
export type Next72h=
 |{state:'unavailable'}
 |{state:'ready';
  /** USDC base units (6 decimals) already funded for this stake inside the window, rounded down. */
  funded:bigint;
  /** Seconds of the window covered by the current stream. */
  fundedSeconds:bigint;
  /** Seconds of the window that no funding covers yet. */
  openSeconds:bigint;
  /** The same share of the stream's current rate over the open seconds. An estimate, not funded. Zero once the stream has ended. */
  estimate:bigint;
  periodFinish:bigint;
  /** The block timestamp the window starts from. */
  at:bigint};

const MAX_TIME=8640000000000n;
const uint=(v:unknown):v is bigint=>typeof v==='bigint'&&v>=0n&&v<2n**256n;
const blockTime=(v:unknown)=>typeof v==='number'?Number.isSafeInteger(v)&&v>=0?BigInt(v):undefined:uint(v)?v:undefined;

/**
 * funded = stake / totalStaked × rewardRate / PRECISION × min(72 h, max(0, periodFinish − now)),
 * computed as one integer division, so it rounds down to a whole USDC base unit.
 * Any missing or inconsistent input is unavailable, never zero.
 */
export function usdcNext72h(stake:bigint|undefined,s:StreamObservation|undefined):Next72h{
 const at=blockTime(s?.timestamp);
 if(!s||!uint(stake)||!uint(s.totalStaked)||!uint(s.rewardRate)||!uint(s.periodFinish)||!uint(s.precision)||s.precision===0n||at===undefined)return {state:'unavailable'};
 // Beyond any displayable date; a reviewed stream never ends this far away.
 if(s.periodFinish>MAX_TIME||at>MAX_TIME)return {state:'unavailable'};
 // A stake larger than the whole pool cannot come from one consistent frame.
 if(stake>s.totalStaked)return {state:'unavailable'};
 const remaining=s.periodFinish>at?s.periodFinish-at:0n;
 const fundedSeconds=remaining<NEXT_WINDOW_SECONDS?remaining:NEXT_WINDOW_SECONDS,openSeconds=NEXT_WINDOW_SECONDS-fundedSeconds;
 const share=(seconds:bigint)=>stake===0n||s.totalStaked===0n?0n:stake*s.rewardRate!*seconds/(s.totalStaked!*s.precision!);
 return {state:'ready',funded:share(fundedSeconds),fundedSeconds,openSeconds,estimate:fundedSeconds>0n?share(openSeconds):0n,periodFinish:s.periodFinish,at};
}

export type Next72hRow={key:'xi'|'axi'|'liq';result:Next72h;stake?:bigint;claimable?:bigint;stream:'xi'|'liq'};
function xiStream(x:XiSnapshot|undefined):StreamObservation|undefined{
 return x&&{totalStaked:x.totalStaked,rewardRate:x.rewardRate,periodFinish:x.periodFinish,precision:x.precision,timestamp:x.timestamp};
}
/** xiAERO held directly: its own balance in the core. */
export function xiNext72h(x:XiSnapshot|undefined):Next72hRow{
 return {key:'xi',stream:'xi',stake:x?.xi,claimable:x?.cash,result:usdcNext72h(x?.xi,xiStream(x))};
}
/**
 * aXiAERO: the xiAERO the shares redeem for, from the vault's own
 * previewRedeem(shares) at the same block (XiSnapshot.axiPrincipal). The vault
 * stakes that xiAERO in the same core, so this is its share of the same stream.
 * That USDC goes to the vault for the shares; nothing is claimable to the wallet.
 */
export function axiNext72h(x:XiSnapshot|undefined):Next72hRow{
 return {key:'axi',stream:'xi',stake:x?.axiPrincipal,result:usdcNext72h(x?.axiPrincipal,xiStream(x))};
}
/** LIQ staked in the USDC pool. */
export function liqNext72h(p:LiqV3Position|undefined):Next72hRow{
 return {key:'liq',stream:'liq',stake:p?.balance,claimable:p?.earned,
  result:usdcNext72h(p?.balance,p&&{totalStaked:p.total,rewardRate:p.rewardRate,periodFinish:p.periodFinish,precision:p.precision,timestamp:p.timestamp})};
}
