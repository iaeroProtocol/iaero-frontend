import type {Hash} from 'viem';
import type {LiqPosition} from './liq';
import type {LiveState} from './types';
import {transientCurrentReadError} from './current-position-state';

export const DISPLAY_MAX_AGE_MS=120000,PAGE_REFRESH_SKIP_MS=15000,CONFIRMATION_HISTORY=32;

// B4. confirmedHashes.at(-1) is the display epoch: every shared position read
// and wallet preview records it, and is shown only while it is still the last
// confirmed hash, so balances read before a confirmed transaction disappear as
// soon as that transaction is recorded. It must therefore only ever advance
// within an account scope. A new wallet flow starts its own receipt list
// (flowConfirmedHashes, shown in the transaction dialog) and leaves the epoch
// alone: nothing has been confirmed yet, so the balances on screen are still
// the latest. clearAccount resets both with the account.
export const startFlowConfirmations=():Pick<LiveState,'flowConfirmedHashes'>=>({flowConfirmedHashes:[]});
export function recordConfirmation(state:Pick<LiveState,'confirmedHashes'|'flowConfirmedHashes'>,hash:Hash):Pick<LiveState,'confirmedHashes'|'flowConfirmedHashes'|'walletPreview'|'liqPosition'>{
 const add=(list:Hash[]|undefined)=>[...(list??[]).filter(h=>h!==hash),hash];
 // A confirmed transaction ends every display observation made before it.
 return {confirmedHashes:add(state.confirmedHashes).slice(-CONFIRMATION_HISTORY),flowConfirmedHashes:add(state.flowConfirmedHashes),walletPreview:undefined,liqPosition:undefined};
}

// B5. Portfolio's legacy-LIQ row keeps its last good observation until a newer
// one replaces it, the account changes (clearAccount), a transaction is
// confirmed (recordConfirmation) or it is 120 s old, like other display data.
export const liqPositionDeadline=(p:Pick<LiqPosition,'readAtMs'|'timestamp'>)=>Math.min(p.readAtMs,p.timestamp*1000)+DISPLAY_MAX_AGE_MS;
export const visibleLiqPosition=(p:LiqPosition|undefined,now=Date.now())=>p&&Number.isFinite(liqPositionDeadline(p))&&now<liqPositionDeadline(p)?p:undefined;
// A transient outage keeps the last good row (until its deadline); any other
// failure clears it, as the current-position read does.
export const liqPositionAfterFailure=(previous:LiqPosition|undefined,error:unknown,now=Date.now())=>transientCurrentReadError(error)?visibleLiqPosition(previous,now):undefined;

// Item 6. A page change between pages that show the provider's current frame
// does not start another read when a matching one (same account, network,
// wallet generation and confirmation) completed, or started, under 15 s ago.
// Portfolio also needs its legacy-LIQ summary, so only a read that included it
// satisfies Portfolio, and an unfinished read never does. Legacy always reads.
export type ReadMark={kind:'current'|'legacy';liq:boolean;address:string;chainId?:number;generation:number;confirmation:number;startedAt:number};
export type ReadNeed=Omit<ReadMark,'startedAt'>;
export function pageRefreshNeeded(need:ReadNeed,completed:ReadMark|undefined,inflight:ReadMark|undefined,now=Date.now()){
 if(need.kind!=='current')return true;
 const fresh=(mark:ReadMark|undefined):mark is ReadMark=>!!mark&&mark.kind==='current'&&mark.address.toLowerCase()===need.address.toLowerCase()&&mark.chainId===need.chainId&&mark.generation===need.generation&&mark.confirmation===need.confirmation&&now>=mark.startedAt&&now-mark.startedAt<PAGE_REFRESH_SKIP_MS;
 if(fresh(completed)&&(!need.liq||completed.liq))return false;
 if(fresh(inflight)&&!need.liq)return false;
 return true;
}
