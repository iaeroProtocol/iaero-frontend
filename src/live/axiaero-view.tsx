import {useState,useSyncExternalStore,type ReactNode} from 'react';
import config from '../../config/axiaero-display.json' with {type:'json'};
import {Icon,TokenIcon} from '../icons';
import {usePreview} from '../store';
import {tokenText} from '../domain';
import {formatYieldPercent} from '../protocol-data/yield-display';
import {SERVER_CLOCK_SKEW_MS} from '../protocol-data/yield-freshness';
import {publicBaseClient} from './client';
import {useProtocolYield} from './use-protocol-yield';
import {iaeroYieldNote,useIaeroYieldEstimate,STAKERS_APY_CAVEAT,STAKERS_APY_LABEL} from './iaero-yield-view';
import {useReadDeadline,useReadExpiry,useRetainedRead} from './use-retained-read';
import {axiaeroConfigured,axiaeroRate,loadAxiaeroInsight,loadAxiaeroInsightFromPositions,subscribeAxiaeroRate,type AxiInsight,type ProfitResult} from './axiaero-read';
import {matchingCurrentPositionRead,sameDisplayDeployment} from './current-position-state';
import type {CurrentPositions} from './current-positions-read';
import {subscribeWalletWorkflow,walletWorkflowActive} from './session';
import type {LiveState} from './types';
import {conversionView,currentIaeroPrice,growthText,IncompleteHistory,profitView,realizedYield,shareGrowth,signedAmount,sinceLabel,usdText,utcTime,windowLabel,type IaeroPrice,type ProfitView} from './axiaero-model';
import type {XiDeployment} from './xiaero-client';
import './axiaero.css';

// Read-only aXiAERO figures: conversion price, the wallet's profit and the
// share-value yield. No wallet request, approval or transaction is made here.
function useIaeroPrice(){
 const {live}=usePreview(),price=currentIaeroPrice(live?.boot);
 useReadDeadline('priceWad' in price?price.expiresAt:undefined);
 return price;
}
const priceOf=(price:IaeroPrice|{reason:string})=>'priceWad' in price?price.priceWad:undefined;
const tone=(value:bigint|undefined)=>value===undefined||value===0n?undefined:value>0n?'axi-up':'axi-down';

export function conversionText(perShare:{receipts:bigint;usdc:bigint},priceWad?:bigint){
 const view=conversionView(perShare,priceWad);
 return {main:'1 aXiAERO = '+tokenText(view.receipts,18,6)+' xiAERO',usdc:view.usdcShown?'+ '+tokenText(view.usdc,6,4)+' USDC':undefined,usd:view.valueWad===undefined?undefined:'≈ '+usdText(view.valueWad,4),view};
}

// Compact conversion note next to an aXiAERO balance. It shows the latest
// observation published by the aXiAERO card on the same page.
export function AxiaeroRateNote({deployment}:{deployment?:XiDeployment}){
 const vault=axiaeroConfigured(deployment)?deployment.vault:undefined;
 const rate=useSyncExternalStore(subscribeAxiaeroRate,()=>axiaeroRate(vault),()=>undefined),expired=useReadExpiry(rate?.at,120000),price=useIaeroPrice();
 if(!vault||!rate||expired)return null;
 const text=conversionText(rate.perShare,priceOf(price));
 return <span className="axi-rate-note" data-axi-rate>{text.main}{text.usdc?' '+text.usdc:''}{text.usd?' · '+text.usd:''}</span>;
}

export function ProfitPanel({profit,price,connected,onBase,reading}:{profit:ProfitResult|undefined;price:IaeroPrice|{reason:string};connected:boolean;onBase:boolean;reading:boolean}){
 const heading=<span className="rate-basis">Your profit · unrealized</span>;
 if(!connected)return <article className="axi-metric" aria-label="Your aXiAERO profit">{heading}<strong className="axi-figure axi-quiet">Connect your wallet</strong><p>Your profit is calculated from your wallet’s aXiAERO history on Base.</p></article>;
 if(!onBase)return <article className="axi-metric" aria-label="Your aXiAERO profit">{heading}<strong className="axi-figure axi-quiet">Switch to Base</strong><p>aXiAERO lives on Base.</p></article>;
 if(!profit)return <article className="axi-metric" aria-label="Your aXiAERO profit">{heading}<strong className="axi-figure axi-quiet">{reading?'Reading your history…':'Unavailable'}</strong>{!reading&&<p>Your aXiAERO history could not be read. Refresh to try again.</p>}</article>;
 if(profit.state==='unavailable')return <article className="axi-metric" aria-label="Your aXiAERO profit">{heading}<strong className="axi-figure axi-quiet">Unavailable</strong><p>{profit.reason} No partial figure is shown.</p></article>;
 if(profit.state==='none')return <article className="axi-metric" aria-label="Your aXiAERO profit">{heading}<strong className="axi-figure axi-quiet">No aXiAERO yet</strong><p>This wallet has no aXiAERO history. Join auto-compounding to start.</p></article>;
 let view:ProfitView;
 try{view=profitView(profit.basis,profit.holding,priceOf(price));}
 catch(error){return <article className="axi-metric" aria-label="Your aXiAERO profit">{heading}<strong className="axi-figure axi-quiet">Unavailable</strong><p>{error instanceof IncompleteHistory?error.message:'Your profit could not be calculated.'} No partial figure is shown.</p></article>;}
 const u=view.unrealized,r=view.realized;
 return <article className="axi-metric" aria-label="Your aXiAERO profit">{heading}
  <strong className={'axi-figure '+(tone(u.valueWad)??'')} data-axi-profit>{u.valueWad===undefined?'—':usdText(u.valueWad,2,true)}</strong>
  <p>{u.valueWad===undefined?'reason' in price?price.reason:'':'Total at today’s iAERO price'}</p>
  {view.returned?<p className="axi-transfer-note" data-axi-returned>Some of your shares left this wallet and came back (for example from a lending market or another wallet of yours). They count from their value when they came back, so growth they earned while away is not included.</p>
   :view.transfersIn?<p className="axi-transfer-note" data-axi-transfer-in>Shares received by transfer count from their value when they arrived.</p>:null}
  <dl className="axi-breakdown">
   <div><dt>xiAERO part</dt><dd className={tone(u.receipts)}>{signedAmount(u.receipts,18,4)} xiAERO</dd></div>
   <div><dt>USDC part</dt><dd className={tone(u.usdc)}>{signedAmount(u.usdc,6,4)} USDC</dd></div>
   {r&&<div data-axi-realized><dt>Realized</dt><dd className={tone(r.valueWad)}>{signedAmount(r.receipts,18,4)} xiAERO · {signedAmount(r.usdc,6,4)} USDC{r.valueWad===undefined?'':' ≈ '+usdText(r.valueWad,2,true)}</dd></div>}
  </dl>
  <details className="axi-basis"><summary>Cost basis and value <Icon name="chevron" size={14}/></summary><dl className="axi-breakdown">
   <div><dt>Your shares</dt><dd>{tokenText(view.shares,18,6)} aXiAERO</dd></div>
   <div><dt>Redeem value now</dt><dd>{tokenText(view.current.receipts,18,4)} xiAERO + {tokenText(view.current.usdc,6,4)} USDC</dd></div>
   <div><dt>Average cost basis</dt><dd>{tokenText(view.basis.receipts,18,4)} xiAERO + {tokenText(view.basis.usdc,6,4)} USDC</dd></div>
  </dl></details>
  <small>{profit.retained?'Refresh delayed · ':''}As of {utcTime(profit.asOfTimestamp)} · {view.events} on-chain {view.events===1?'entry':'entries'}</small>
 </article>;
}

// The forecast is Overview's headline itself (the xiAERO stakers' APY): same
// selector, report figure, freshness rules and unavailable states. Nothing is
// re-derived here.
export function AxiaeroForecast(){
 const {data,unknown}=useProtocolYield({summaryOnly:true}),selected=useIaeroYieldEstimate(data,unknown);
 return <div className="axi-estimate"><span className="rate-basis">{STAKERS_APY_LABEL} · forecast, same as Overview</span>
  <strong className={'axi-figure'+(selected.rate.apy===null?' axi-quiet':' axi-rate')} data-axi-forward>{formatYieldPercent(selected.rate.apy)}</strong>
  <p>{iaeroYieldNote(selected)}</p>
  <p>aXiAERO compounds automatically, so its compounding applies. {STAKERS_APY_CAVEAT}</p>
 </div>;
}

const ANNUAL_FROM=config.firstCompound.timestamp+config.yieldWindowSeconds;
// Measured from the vault itself: growth in value per share.
export function YieldPanel({insight,price,reading,forecast}:{insight:AxiInsight|undefined;price:IaeroPrice|{reason:string};reading:boolean;forecast?:ReactNode}){
 const priceWad=priceOf(price),yields=insight?.yields,since=sinceLabel(config.firstCompound.timestamp);
 const growthLabel='Measured · growth per share since '+since+', not annualized',weekLabel='Measured · realized aXiAERO APY, last 7 days';
 let label='Measured · realized aXiAERO yield',figure:string,note:string,pending=true;
 if(!insight||!yields){figure=reading?'Reading…':'Unavailable';note=reading?'Reading the share value history.':'The share value history is unavailable.';}
 else if(yields.plan.kind==='none'){figure='Not enough history yet';note='A measured figure appears after the first compound.';}
 else if(!yields.realized||'error' in yields.realized){label=yields.plan.kind==='growth'?growthLabel:weekLabel;figure='Unavailable';note=yields.realized&&'error' in yields.realized?yields.realized.error:'The share value history is unavailable.';}
 else if(priceWad===undefined){label=yields.plan.kind==='growth'?growthLabel:weekLabel;figure='Unavailable';note='reason' in price?price.reason:'';}
 else{
  const s=insight.snapshot,now={block:s.block,timestamp:s.timestamp,receipts:s.perShare.receipts,usdc:s.perShare.usdc};
  if(yields.plan.kind==='growth'){
   // Inside the first week the growth is shown as it is: annualising part of a
   // 3-day funding stream would overstate the yield.
   label=growthLabel;
   const g=shareGrowth(now,yields.realized.point,priceWad);
   if(g.growth===null){figure='Unavailable';note=g.reason;}
   else{figure=growthText(g.growth);pending=false;note='Change in redeem value per share over '+windowLabel(g.seconds)+', both ends valued at today’s iAERO price. Each weekly funding pays out over about 3 days, so a measured annual rate is shown only for a full 7 days, from '+utcTime(ANNUAL_FROM)+'.';}
  }else{
   label=weekLabel;
   const r=realizedYield(now,yields.realized.point,priceWad,config.yieldWindowSeconds);
   if(r.apy===null){figure='Unavailable';note=r.reason;}
   else{figure=formatYieldPercent(r.apy);pending=false;note='Growth in redeem value per share over the last '+windowLabel(r.seconds)+', both ends valued at today’s iAERO price, compounded to a year. Past result, not a promise.';}
  }
 }
 return <article className="axi-metric" aria-label="aXiAERO yield">{forecast}
  <div className={'axi-forward axi-measured'+(pending?' axi-measured-pending':'')}><span className="rate-basis">{label}</span>
   <strong data-axi-yield>{figure}</strong><p>{note}</p>
  </div>
 </article>;
}

// Where the card's snapshot comes from. On pages whose positions the provider
// manages, a connected wallet's card reuses the provider's shared frame (same
// account, network, wallet generation, last confirmation and deployment):
// 'shared' when that frame carries the aXiAERO facts, 'pending' while the
// provider is still reading it. Otherwise ('own') the card reads its own
// pinned snapshot, as before.
export type AxiSource={mode:'shared';data:CurrentPositions}|{mode:'pending'}|{mode:'own'};
export function axiaeroSource(live:Pick<LiveState,'address'|'chainId'|'confirmedHashes'|'currentPositionRead'>,generation:number,deployment:XiDeployment,user:string|undefined,managed:boolean):AxiSource{
 if(!user||!managed||live.chainId!==8453)return {mode:'own'};
 const read=matchingCurrentPositionRead(live,generation),data=read?.data;
 if(data?.axiaero&&sameDisplayDeployment(data.xiDeployment,deployment))return {mode:'shared',data};
 return !read||read.loading?{mode:'pending'}:{mode:'own'};
}

// A reading is shown only under the confirmation it was loaded for: after a
// confirmed transaction the card says "Reading…" until a newer read lands,
// never the figures from before it (also while a workflow defers its reads).
type LoadedInsight=AxiInsight&{confirmation?:string};
export function visibleInsight(data:LoadedInsight|undefined,confirmation:string|undefined,expired:boolean){
 const stale=!!data&&data.confirmation!==confirmation;
 return {insight:expired||stale?undefined:data,stale};
}

export function AxiaeroInsight({deployment,variant='earn'}:{deployment:XiDeployment;variant?:'earn'|'portfolio'}){
 const app=usePreview(),live=app.live!,controls=app.liveControls!;
 const [client]=useState(()=>controls.readClient?.()??publicBaseClient());
 const supported=axiaeroConfigured(deployment),onBase=live.chainId===8453,user=app.connected&&onBase?live.address:undefined;
 const generation=controls.walletGeneration?.()??0,confirmation=live.confirmedHashes?.at(-1);
 const key=supported?['axiaero',deployment.vault.toLowerCase(),user?.toLowerCase()??'',user?generation:0].join(':'):undefined;
 // No card reads while a wallet workflow runs; one deferred read follows it.
 const busy=useSyncExternalStore(subscribeWalletWorkflow,walletWorkflowActive,walletWorkflowActive);
 const source=axiaeroSource(live,generation,deployment,user,controls.currentPositionsManaged?.()===true);
 const revision=source.mode==='shared'?'shared:'+source.data.blockHash+':'+source.data.at+':'+(confirmation??''):'own:'+(confirmation??'');
 const read=useRetainedRead(key,revision,async():Promise<LoadedInsight>=>({...await (source.mode==='shared'?loadAxiaeroInsightFromPositions(client,deployment,source.data,confirmation):loadAxiaeroInsight(client,deployment,user,confirmation)),confirmation}),{pollMs:source.mode==='own'?30000:0,retryMs:2000,maxAgeMs:120000,maxFutureMs:SERVER_CLOCK_SKEW_MS,observedAt:v=>v.snapshot.at,hold:busy||source.mode==='pending'});
 const price=useIaeroPrice();
 if(!supported)return null;
 const shown=visibleInsight(read.data,confirmation,read.expired),reading=read.reading||shown.stale;
 const insight=shown.insight,snapshot=insight?.snapshot,text=snapshot?conversionText(snapshot.perShare,priceOf(price)):undefined;
 return <section className={'card axi-insight axi-insight-'+variant} aria-label="aXiAERO conversion, profit and yield">
  <header className="axi-insight-head"><div><span className="axi-insight-label"><TokenIcon token="aXiAERO" size={24}/>aXiAERO · AUTO-COMPOUNDING</span><h2>Your aXiAERO, in numbers.</h2></div><span className="axi-insight-asof">{snapshot?'Base block '+snapshot.block.toString()+' · '+utcTime(snapshot.timestamp):reading?'Reading Base…':'Base reads unavailable'}</span></header>
  <div className="axi-insight-grid">
   <article className="axi-metric" aria-label="aXiAERO conversion price"><span className="rate-basis">Conversion price · now</span>
    <strong className="axi-figure" data-axi-conversion>{text?text.main:reading?'Reading…':'Unavailable'}</strong>
    {text?.usdc&&<p className="axi-usdc-part">{text.usdc} per share, waiting to be compounded</p>}
    <p>{text?text.usd?text.usd+' per aXiAERO at today’s iAERO price':'USD value unavailable · '+('reason' in price?price.reason:''):reading?'Reading on-chain conversion price…':'The conversion price could not be read.'}</p>
    <small>1 xiAERO = 1 staked iAERO. Redeeming returns the xiAERO and reserves the USDC part for you.</small>
   </article>
   <ProfitPanel profit={insight?.profit} price={price} connected={app.connected} onBase={onBase} reading={reading}/>
   <YieldPanel insight={insight} price={price} reading={reading} forecast={<AxiaeroForecast/>}/>
  </div>
  {read.error&&<p className="axi-insight-status" role="status">{insight?'Refresh delayed. Showing the last reading.':read.error}</p>}
  <details className="yield-details axi-insight-details"><summary>How these figures are calculated <Icon name="chevron" size={15}/></summary><div>
   <p><strong>Conversion price.</strong> What one aXiAERO redeems for at the block shown: the vault’s previewRedeem(1 aXiAERO), in xiAERO plus USDC not yet compounded{text&&!text.view.usdcShown?' (now '+tokenText(text.view.usdc,6,6)+' USDC per share)':''}. The USD value uses the site’s current iAERO market price; 1 xiAERO = 1 staked iAERO.</p>
   <p><strong>Your profit.</strong> Unrealized = what your shares redeem for now − their average cost. Cost is built from your on-chain aXiAERO history since the vault’s deployment: a wrap to your wallet adds the xiAERO wrapped plus any USDC contributed in that transaction; shares received by transfer add their redeem value at that block, so growth earned while shares were outside this wallet (lent out, or in another wallet) is not counted; redemptions and transfers out remove the average cost of the shares they remove. Realized = xiAERO + USDC received on redemption − the cost removed. USD totals value xiAERO at today’s iAERO price and USDC at $1. If any part of the history cannot be read, no profit is shown.</p>
   <p><strong>xiAERO stakers’ APY (forecast).</strong> The same figure and calculation as Overview’s headline: the 80% staker share of the income earned by the protocol position across all observed chains over the last 7 days, divided by the market value of all staked xiAERO, both valued at the end of that window (the iAERO price read at that block), compounded weekly: (1 + 7-day return)<sup>365/7</sup> − 1. Weekly compounding assumes the income is reinvested; aXiAERO does that automatically, so it applies to it. Rewards may still await claim, conversion and distribution; costs reduce the payout. A forecast: income, stake and price change.</p>
   <p><strong>Measured yield.</strong> V = xiAERO per share × today’s iAERO price + USDC per share. Using today’s price at both ends removes iAERO price moves. Each weekly funding pays out over about 3 days, so a shorter window would overstate an annual rate. Until 7 days after the first compound ({utcTime(config.firstCompound.timestamp)}) the card shows the plain growth V now ÷ V at the first compound − 1, not annualized. From {utcTime(ANNUAL_FROM)} it shows the last 7 days: (V now ÷ V 7 days ago)<sup>365 days ÷ window</sup> − 1.</p>
  </div></details>
 </section>;
}
