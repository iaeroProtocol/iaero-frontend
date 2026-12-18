import {useEffect,useState} from 'react';
import {formatUnits} from 'viem';
import {Icon} from '../icons';
import {usePreview} from '../store';
import {fetchBootstrap} from './client';
import {useRetainedRead} from './use-retained-read';
import {formatYieldPercent,yieldPriceTime} from '../protocol-data/yield-display';
import {SERVER_CLOCK_SKEW_MS} from '../protocol-data/yield-freshness';
import {selectIaeroYieldEstimate,selectYieldBootstrap} from './iaero-yield';
import type {ProtocolYieldReport} from './use-protocol-yield';
const usd=(n:string|null,digits=2)=>n===null?'—':'$'+Number(formatUnits(BigInt(n),18)).toLocaleString('en-GB',{minimumFractionDigits:digits,maximumFractionDigits:digits});
const tokens=(n:string|null)=>n===null?'—':Number(formatUnits(BigInt(n),18)).toLocaleString('en-GB',{maximumFractionDigits:0})+' iAERO';
export const PROVIDER_BOOT_REUSE_MS=35000;
export const providerBootFresh=(live:{boot?:unknown;bootReadAt?:number}|undefined,now:number)=>!!live?.boot&&typeof live.bootReadAt==='number'&&now>=live.bootReadAt&&now-live.bootReadAt<PROVIDER_BOOT_REUSE_MS;
export const STAKERS_APY_LABEL='xiAERO stakers’ APY (net, if reinvested weekly)';
export const STAKERS_APY_CAVEAT='Rewards may still await claim, conversion and distribution; costs reduce the payout.';
// One figure for every consumer in the live app: Overview's headline and the
// aXiAERO card (on Stake & claim and Portfolio). The figure is the shared
// report's stakersNetApy; the bootstrap read only reports stream funding.
export function useIaeroYieldEstimate(data:ProtocolYieldReport|undefined,unknown:boolean){
 const {live}=usePreview(),[clock,setClock]=useState(Date.now);
 useEffect(()=>{
  const tick=()=>{if(!document.hidden)setClock(Date.now());};
  const wake=()=>{if(!document.hidden)setClock(Date.now());};
  const timer=setInterval(tick,5000);
  window.addEventListener('focus',wake);document.addEventListener('visibilitychange',wake);
  return()=>{clearInterval(timer);window.removeEventListener('focus',wake);document.removeEventListener('visibilitychange',wake);};
 },[]);
 // The provider already receives /api/contracts on its 30 s poll; while its
 // copy is under 35 s old this card reuses it instead of a second poll.
 const basis=useRetainedRead('public-iaero-yield-basis',0,fetchBootstrap,{pollMs:30000,retryMs:2000,maxAgeMs:120000,maxFutureMs:SERVER_CLOCK_SKEW_MS,observedAt:b=>Date.parse(b.verifiedAt),hold:providerBootFresh(live,Math.max(clock,Date.now()))});
 return selectIaeroYieldEstimate(unknown?undefined:data,selectYieldBootstrap(basis.data,live?.boot),Math.max(clock,Date.now()));
}
export const iaeroYieldNote=(selected:ReturnType<typeof useIaeroYieldEstimate>)=>{
 const r=selected.rate;if(r.reason)return r.reason;
 return (r.stakersBps/100)+'% of protocol income ÷ staked iAERO, at the iAERO price of '+usd(r.priceUsdcWad,4)+' ('+yieldPriceTime(r.priceObservedAt)+')'+(r.fundingActive===false?' · no xiAERO stream funding is active now':'');
};
export function IaeroYieldEstimate({data,unknown}:{data:ProtocolYieldReport|undefined;unknown:boolean}){
 const selected=useIaeroYieldEstimate(data,unknown),rate=selected.rate;
 return <div className="iaero-observed-yield" aria-label={STAKERS_APY_LABEL}><span className="rate-basis">{STAKERS_APY_LABEL}{rate.label==='rolling 7d'?'':' · '+rate.label}</span><strong>{formatYieldPercent(rate.apy)}</strong><p>{iaeroYieldNote(selected)}</p><details className="yield-details"><summary>How the stakers’ APY is calculated <Icon name="chevron" size={15}/></summary><div><p>The stakers’ share ({rate.stakersBps/100}%) of the income the protocol position earned across all observed chains in the window, divided by the market value of all staked xiAERO. That stake includes the iAERO held by aXiAERO once; the legacy pool is excluded. Both are valued at the end of the window: income at the token prices observed for it, the stake at the iAERO price read at that block.</p><dl><div><dt>iAERO price · {yieldPriceTime(rate.priceObservedAt)}</dt><dd>{usd(rate.priceUsdcWad,4)}</dd></div><div><dt>Staked xiAERO</dt><dd>{tokens(rate.totalStaked)}</dd></div><div><dt>Staked value</dt><dd>{usd(rate.capitalUsdcWad)}</dd></div><div><dt>Stakers’ income · {rate.label}</dt><dd>{usd(rate.netIncomeUsdcWad)}</dd></div><div><dt>Simple rate, not reinvested</dt><dd>{formatYieldPercent(rate.apr)}</dd></div></dl><p>The APY is compounded weekly: (1 + 7-day return)<sup>365/7</sup> − 1. It assumes each week’s income is reinvested; aXiAERO does this automatically, while xiAERO holders would have to use their USDC to buy and stake more iAERO themselves. A forecast from past income, not the funded staking APR: income, stake and price change. {STAKERS_APY_CAVEAT}</p></div></details></div>;
}
