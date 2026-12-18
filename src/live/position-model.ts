import {formatUnits} from 'viem';
import {walletDisplayValue} from './wallet-display';
import {streamingApr,type StreamingSnapshot} from '../protocol/streamingClient';
import {acceptedReadCoverage} from '../protocol-data/read-coverage';
import {SERVER_CLOCK_SKEW_MS} from '../protocol-data/yield-freshness';
import type {LiveState,Bootstrap} from './types';
import type {DemoWallet} from '../domain';
import type {XiSnapshot,XiDeployment} from './xiaero-client';
import type {LiqV3Position} from './liq-v3';
export type XiPositionScope={enabled:boolean;snapshot?:XiSnapshot;deployment?:XiDeployment};
export function connectionLabel(boot:Bootstrap|undefined){
 if(boot?.newStackReady)return {active:true,label:'Contracts verified',message:'The new USDC staking stream is connected.'};
 if(boot?.newStack?.configured)return {active:false,label:'Verification unavailable',message:boot.newStackReason};
 return {active:false,label:'Awaiting deployment',message:boot?.newStackReason??'Waiting for deployment readback.'};
}
// Common balance reads can finish before the full staking snapshot. Choose one
// observation for each shared asset, preferring a later chain timestamp.
export function observedPrincipal(live:LiveState,wallet:DemoWallet,snapshot?:XiSnapshot){
 const preferXi=!!snapshot&&(live.readAt===undefined||snapshot.timestamp!==undefined&&snapshot.timestamp>live.readAt);
 if(preferXi)return {liquid:snapshot?.iaero??walletDisplayValue(live,wallet,'iaero'),legacy:snapshot?.legacyPrincipal,auto:snapshot?.legacyAutoShares};
 return {liquid:walletDisplayValue(live,wallet,'iaero'),legacy:live.known.legacyStake?wallet.legacyStake:undefined,auto:live.oldAutoShares};
}
export function positionSummary(live:LiveState,wallet:DemoWallet,xi?:XiPositionScope){
 const p=live.newPosition,boot=live.boot,c=boot?.newStack?.addresses;
 const optionalUnknown=(key:string)=>boot?.newStack?.optionalErrors.some(s=>s.startsWith(key));
 const required:(bigint|undefined)[]=xi?.enabled&&xi.snapshot?[xi.snapshot.iaero,xi.snapshot.legacyPrincipal,xi.snapshot.legacyAutoShares]:[live.known.iaero?wallet.iaero:undefined,live.known.legacyStake?wallet.legacyStake:undefined,live.oldAutoShares];
 if(boot?.newStackReady){required.push(p?.stream?.balance);if(c?.streamAutoVault||optionalUnknown('streamAutoVault'))required.push(p?.auto?.shares);if(c?.stakedCollateral||optionalUnknown('stakedCollateral'))required.push(p?.collateral?.principal);}
 if(boot?.newStack?.configured&&!boot.newStackReady)required.push(undefined);
 if(xi?.enabled)required.push(xi.snapshot?.xi,xi.snapshot?.axiPrincipal);
 const known=required.filter((n):n is bigint=>n!==undefined),complete=known.length===required.length;
 // A cold preview is its own incomplete cohort; never fill a failed field in
 // a later multi-position cohort with an earlier liquid-wallet observation.
 const cold=live.readAt===undefined&&!xi?.snapshot?walletDisplayValue(live,wallet,'iaero'):undefined;
 return {complete,total:known.length?known.reduce((n,a)=>n+a,0n):cold,wrappedPrincipal:p?.collateral?.principal};
}

export function liqPositionNote(live:Pick<LiveState,'boot'|'liqPosition'|'loading'>){
 const p=live.liqPosition;if(!live.boot?.liqStakingReady)return 'Verification unavailable';if(p?.balance===undefined)return live.loading?'Reading staked balance…':'Staked balance unavailable';if(p.balance===0n)return 'No LIQ currently staked';
 if(p.unlockTime===undefined||!Number.isSafeInteger(p.unlockTime)||p.unlockTime<0||p.unlockTime>8640000000000)return 'Unlock status unavailable';
 if(p.unlockTime>p.timestamp)return 'Locked until '+new Date(p.unlockTime*1000).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'UTC'})+' UTC';
 return p.paused===true?'Unlocked · contract paused':p.paused===false?'Unlocked · withdrawals available':'Unlocked · contract status unavailable';
}
export function liqV3PositionNote(p:LiqV3Position|undefined,reading=false){
 if(p?.balance===undefined)return reading?'Reading new LIQ stake…':'New LIQ stake unavailable';
 if(p.balance===0n)return 'No LIQ in the new pool';
 if(p.unlockTime===undefined||p.unlockTime<0n||p.unlockTime>8640000000000n)return 'Unlock status unavailable';
 if(p.unlockTime>p.timestamp)return 'Locked until '+new Date(Number(p.unlockTime)*1000).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'UTC'})+' UTC';
 return p.paused===true?'Unlocked · deposits paused':'Unlocked · withdrawals available';
}

// [D-M1, 17 Nov 2026 audit] The iAERO price comes from the bootstrap's
// FINALIZED Base block, which trails the head block of a wallet's stream
// snapshot by 816-1,210 s (measured 17 Nov). streamingApr (a hash-pinned
// reviewed client, left unchanged) refuses a price more than 900 s older than
// the snapshot, so every current price was refused. A price is current while
// its finalized block is at most an hour older than the stream observation it
// values, is not from after it, and (iaeroPrice) trailed its own market read
// by at most an hour. streamingApr's formula is then used as it is.
export const STREAM_PRICE_MAX_AGE_SECONDS=3600;
type StreamPrice={iaeroUsd:number;usdcUsd:number;asOf:number};
export function fundedStreamApr(s:Pick<StreamingSnapshot,'timestamp'|'totalStaked'|'periodFinish'|'rewardRate'|'precision'>,prices?:StreamPrice):number|null{
 const current=!!prices&&Number.isFinite(prices.asOf)&&prices.asOf<=s.timestamp+60&&s.timestamp-prices.asOf<=STREAM_PRICE_MAX_AGE_SECONDS;
 // The age is judged above; the reviewed function's own window holds by construction.
 return streamingApr(s,current?{...prices!,asOf:s.timestamp}:undefined);
}
export const FUNDED_MARKET_READ_MAX_AGE_MS=300000;
// Shared with Earn so Portfolio never invents a second staking-rate calculation.
function iaeroPrice(live:LiveState,now=Date.now()){
 const boot=live.boot,market=boot?.metrics.market;
 try{
  if(!market||!word(market.aeroPriceUsdcWad)||!word(market.iaeroPegWad)||!Number.isFinite(market.blockTimestamp))return undefined;
  if(market.asOfBlock!==undefined&&boot?.snapshot?.block!==undefined&&market.asOfBlock!==boot.snapshot.block)return undefined;
  if(boot?.snapshot?.timestamp!==undefined&&market.blockTimestamp!==boot.snapshot.timestamp)return undefined;
  if(market.readProviders!==undefined&&!acceptedReadCoverage(market.readProviders,boot?.readCoverage))return undefined;
  // [D-M1] Judge the finalized price by its own read: its block may trail
  // the read by the finalized lag, never by more than an hour, never after it,
  // and the read itself expires if live market refreshes stall.
  if(typeof market.readAtMs==='number'&&(!Number.isFinite(market.readAtMs)||now-market.readAtMs>FUNDED_MARKET_READ_MAX_AGE_MS||market.readAtMs>now+SERVER_CLOCK_SKEW_MS||market.blockTimestamp>market.readAtMs/1000+60||market.readAtMs/1000-market.blockTimestamp>STREAM_PRICE_MAX_AGE_SECONDS))return undefined;
  const price=Number(formatUnits(BigInt(market.aeroPriceUsdcWad)*BigInt(market.iaeroPegWad)/10n**18n,18));
  return Number.isFinite(price)&&price>0?{iaeroUsd:price,usdcUsd:1,asOf:market.blockTimestamp}:undefined;
 }catch{return undefined;}
}
export function fundedIaeroYield(live:LiveState,now=Date.now()){
 const stream=live.newPosition?.stream;
 if(!live.boot?.newStackReady)return {apr:null,reason:connectionLabel(live.boot).message};
 const apr=stream&&stream.totalStaked!==undefined?fundedStreamApr(stream as StreamingSnapshot,iaeroPrice(live,now)):null;
 const reason=apr===null?'Current stream funding or pricing is unavailable.':stream!.timestamp>=(stream!.periodFinish??0)?'The funded stream has ended.':stream!.totalStaked===0n?'No iAERO is currently staked in this stream.':'Calculated from funded USDC and eligible iAERO stake.';
 return {apr,reason};
}

// [VERIFIED: StakedIAERO.sol:33 `uint256 public constant PRECISION = 1e30`,
// audit-packages/LIQ_V3_KEEPER_UI_REMEDIATION_20261111_ae47e459_r2/reference/iaero]
// A compile-time constant: the bootstrap reports rewardRate only after the
// core's runtime hash matches the reviewed deployment, so it cannot differ.
export const XI_STREAM_PRECISION=10n**30n;
const PUBLIC_STREAM_MAX_AGE_SECONDS=3600;
const word=(v:unknown):v is string=>typeof v==='string'&&/^\d{1,78}$/.test(v)&&BigInt(v)<2n**256n;
/**
 * [D-M2, 17 Nov 2026 audit] The public xiAERO stream every visitor's bootstrap
 * already carries (metrics.iaeroStaking: verified runtime, totalSupply,
 * rewardRate, periodFinish at the bootstrap's finalized block). It needs no
 * wallet. Undefined unless verified, from this bootstrap's own block, read
 * with accepted coverage, for the configured core, and current.
 */
export function publicXiStream(boot:Bootstrap|undefined,deployment?:XiDeployment,now=Date.now()){
 const b=boot?.metrics.iaeroStaking;
 if(!boot||!b||b.pool!=='xiAERO'||!b.configured||!b.verified||typeof b.address!=='string'||!word(b.totalStaked)||!word(b.rewardRate)||!Number.isSafeInteger(b.periodFinish)||b.periodFinish!<0||!Number.isSafeInteger(b.blockTimestamp)||b.asOfBlock!==boot.snapshot.block||b.blockTimestamp!==boot.snapshot.timestamp||b.readProviders!==boot.snapshot.independentProviders||!acceptedReadCoverage(b.readProviders,boot.readCoverage))return undefined;
 if(deployment&&b.address.toLowerCase()!==deployment.core.toLowerCase())return undefined;
 // The page refreshes its bootstrap every 30 s; an hour-old block is not current.
 if(b.blockTimestamp>now/1000+60||now/1000-b.blockTimestamp>PUBLIC_STREAM_MAX_AGE_SECONDS)return undefined;
 return {timestamp:b.blockTimestamp,totalStaked:BigInt(b.totalStaked),periodFinish:BigInt(b.periodFinish!),rewardRate:BigInt(b.rewardRate),precision:XI_STREAM_PRECISION};
}
// The wallet's own snapshot when complete; otherwise the public stream (D-M2).
export function fundedXiYield(live:LiveState,snapshot?:XiSnapshot,deployment?:XiDeployment,now=Date.now()){
 const own=snapshot&&snapshot.timestamp!==undefined&&snapshot.totalStaked!==undefined&&snapshot.periodFinish!==undefined&&snapshot.rewardRate!==undefined&&snapshot.precision!==undefined&&snapshot.precision>0n?snapshot:undefined;
 const stream=own??publicXiStream(live.boot,deployment,now);
 if(!stream||stream.timestamp===undefined||stream.totalStaked===undefined||stream.periodFinish===undefined||stream.rewardRate===undefined||stream.precision===undefined||stream.precision<=0n)return {apr:null,reason:live.address?'Current xiAERO funding is unavailable. Refresh before using its rate.':live.boot?'The public xiAERO stream is not available at the moment. It refreshes automatically.':'Reading the public xiAERO stream…'};
 if(!Number.isSafeInteger(stream.timestamp)||!Number.isSafeInteger(Number(stream.periodFinish)))return {apr:null,reason:'Current xiAERO funding timestamp is unavailable.'};
 const apr=fundedStreamApr({timestamp:stream.timestamp,totalStaked:stream.totalStaked,periodFinish:Number(stream.periodFinish),rewardRate:stream.rewardRate,precision:stream.precision},iaeroPrice(live,now));
 return {apr,reason:stream.periodFinish===0n?'No new-pool protocol stream has been funded yet.':stream.timestamp>=Number(stream.periodFinish)?'The funded xiAERO stream has ended; more funding starts another stream.':apr===null?'Current xiAERO pricing is unavailable.':stream.totalStaked===0n?'No iAERO is currently staked in xiAERO.':'Annualized from the active funded xiAERO stream; the rate changes with funding and stake.'};
}
