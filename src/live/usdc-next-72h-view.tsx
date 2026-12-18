import {formatUnits} from 'viem';
import {tokenText} from '../domain';
import {Icon,TokenIcon} from '../icons';
import {BalanceAmount} from './exact-amount';
import {axiNext72h,liqNext72h,xiNext72h,type Next72h,type Next72hRow} from './usdc-next-72h';
import type {XiSnapshot} from './xiaero-client';
import type {LiqV3Position} from './liq-v3';
import './usdc-next-72h.css';

// Read-only display. `shown` hides a pool the site has no deployment for;
// `reading` distinguishes a first read from a failed one. Neither becomes zero.
export type Next72hSource<T>={shown:boolean;data?:T;reading:boolean};
type Props={xi:Next72hSource<XiSnapshot>;liq:Next72hSource<LiqV3Position>;onBase:boolean};

const hiddenExact={position:'absolute',width:1,height:1,padding:0,margin:-1,overflow:'hidden',clipPath:'inset(50%)',whiteSpace:'nowrap',border:0} as const;
const CENT=10000n;
/** USDC shown to the cent, rounded down so a funded figure is never overstated. */
export function UsdcDown({value}:{value:bigint}){
 const exact=formatUnits(value,6),cents=value-value%CENT;
 return <span className="balance-amount" title={exact+' USDC'} data-exact-amount={exact}><span aria-hidden="true">{value>0n&&cents===0n?'< 0.01':tokenText(cents,6,2)}</span><span style={hiddenExact}>{exact} USDC</span></span>;
}
export const utcTime=(seconds:bigint)=>new Date(Number(seconds)*1000).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'UTC'})+' UTC';
/** Whole hours not yet funded, rounded up so the unfunded part is never understated. */
export const openHours=(seconds:bigint)=>Number((seconds+3599n)/3600n);

export function streamTiming(result:Extract<Next72h,{state:'ready'}>,pool:string){
 if(result.periodFinish===0n)return 'The '+pool+' stream has not been funded yet, so none of the next 72 hours is funded.';
 if(result.fundedSeconds===0n)return 'The '+pool+' stream is not funded right now (its last funding ran until '+utcTime(result.periodFinish)+'). None of the next 72 hours is funded yet.';
 if(result.openSeconds===0n)return 'Funded for all of the next 72 hours (the '+pool+' stream runs until '+utcTime(result.periodFinish)+').';
 return 'Funded until '+utcTime(result.periodFinish)+'. The last ~'+openHours(result.openSeconds)+' h of the 72 are not funded yet.';
}

const COPY={
 xi:{title:'xiAERO staked directly',token:'xiAERO',pool:'xiAERO',none:'No xiAERO staked directly.',stake:(v:bigint)=><>Your <BalanceAmount value={v} symbol="xiAERO"/> xiAERO</>,where:'Accrues as USDC you claim separately.'},
 axi:{title:'aXiAERO auto-compounding',token:'aXiAERO',pool:'xiAERO',none:'No aXiAERO held.',stake:(v:bigint)=><>Your shares redeem for <BalanceAmount value={v} symbol="xiAERO"/> xiAERO</>,where:'Goes to the aXiAERO vault for your shares. The vault compounds it into xiAERO; any part not yet compounded is paid to you in USDC when you redeem.'},
 liq:{title:'LIQ in the USDC pool',token:'LIQ',pool:'LIQ',none:'No LIQ staked in the USDC pool.',stake:(v:bigint)=><>Your <BalanceAmount value={v} symbol="LIQ"/> LIQ staked</>,where:'Accrues as USDC you claim separately.'},
} as const;

function Row({row,reading}:{row:Next72hRow;reading:boolean}){
 const copy=COPY[row.key],r=row.result,held=r.state==='ready'&&row.stake!==undefined&&row.stake>0n;
 return <div className="next72-row" data-next72={row.key} data-state={r.state}>
  <TokenIcon token={copy.token} size={34}/>
  <div className="next72-main">
   <strong>{copy.title}</strong>
   <small>{r.state!=='ready'?(reading?'Reading this position…':'This figure could not be read. It is not shown as zero.'):held?<>{copy.stake(row.stake!)} · {copy.where}</>:copy.none}</small>
   {r.state==='ready'&&held&&<small className="next72-timing">{streamTiming(r,copy.pool)}</small>}
   {r.state==='ready'&&held&&r.estimate>0n&&<small className="next72-estimate">Estimate only: if those hours were funded at the stream’s current rate, they would add about <UsdcDown value={r.estimate}/> USDC. They are not funded yet.</small>}
   {row.key!=='axi'&&<small className="next72-claimable">Claimable now: {row.claimable===undefined?(reading?'reading…':'unavailable'):<><BalanceAmount value={row.claimable} decimals={6} symbol="USDC"/> USDC</>}</small>}
  </div>
  <span className="next72-figure">{r.state==='ready'?<><UsdcDown value={r.funded}/><small>USDC funded</small></>:<span className="next72-unavailable">{reading?'Reading…':'Unavailable'}</span>}</span>
 </div>;
}

/** The compact form of streamTiming: the same facts, sized for a claim card. */
export function compactTiming(result:Extract<Next72h,{state:'ready'}>,pool:string):{approx:boolean;tail:string}{
 if(result.periodFinish===0n)return {approx:false,tail:'. The '+pool+' stream has not been funded yet.'};
 if(result.fundedSeconds===0n)return {approx:false,tail:'. The '+pool+' stream is not funded right now; none of the next 72 h is funded yet.'};
 if(result.openSeconds===0n)return {approx:true,tail:' (all 72 h; the stream runs until '+utcTime(result.periodFinish)+').'};
 return {approx:true,tail:' (until '+utcTime(result.periodFinish)+'); the last ~'+openHours(result.openSeconds)+' h are not funded yet.'};
}

/**
 * One position's Portfolio row (the same Next72hRow and rounding) as one line
 * under a claim card's amount. Unavailable is never shown as 0. A zero stake
 * shows 0.00 with the reason, as the Portfolio row does.
 */
export function Next72hLine({row,reading,onBase=true,onDetails}:{row:Next72hRow;reading:boolean;onBase?:boolean;onDetails?:()=>void}){
 const copy=COPY[row.key],r=row.result,held=r.state==='ready'&&row.stake!==undefined&&row.stake>0n;
 const details=onDetails&&<a href="#portfolio" onClick={e=>{e.preventDefault();onDetails();}}>Details in Portfolio</a>;
 let line;
 if(r.state!=='ready')line=<>Next 72 h: <span className="next72-unavailable">{!onBase?'switch your wallet to Base to read this figure.':reading?'reading…':'unavailable. It is not shown as zero.'}</span></>;
 else if(!held)line=<>Next 72 h: <UsdcDown value={0n}/> USDC. {copy.none}</>;
 else{
  const timing=compactTiming(r,copy.pool);
  line=<>Next 72 h: <UsdcDown value={r.funded}/> USDC funded{timing.tail}</>;
 }
 return <div className="next72-line" data-next72-line={row.key} data-state={r.state}>
  <p><Icon name="clock" size={12}/><span>{line}</span></p>
  {(held||details)&&<p className="next72-line-note">{held&&'Assumes your stake and the pool total stay the same. '}{details}</p>}
 </div>;
}

export function UsdcNext72h({xi,liq,onBase}:Props){
 const rows=[...(xi.shown?[{row:xiNext72h(xi.data),reading:xi.reading},{row:axiNext72h(xi.data),reading:xi.reading}]:[]),...(liq.shown?[{row:liqNext72h(liq.data),reading:liq.reading}]:[])];
 if(!rows.length)return null;
 const ready=rows.map(r=>r.row.result).filter((r):r is Extract<Next72h,{state:'ready'}>=>r.state==='ready');
 // The total adds the figures as shown (each rounded down to the cent), so the rows always add up to it.
 const complete=ready.length===rows.length,total=ready.reduce((n,r)=>n+r.funded-r.funded%CENT,0n);
 const compounded=rows.find(r=>r.row.key==='axi')?.row.result,inVault=compounded?.state==='ready'?compounded.funded:0n;
 const asOf=ready.length?ready.reduce((n,r)=>r.at>n?r.at:n,0n):undefined;
 return <section className="card next72" aria-label="Your USDC over the next 72 hours">
  <div className="next72-head">
   <div><span className="next72-label"><TokenIcon token="USDC" size={26}/>NEXT 72 HOURS</span><h2>Your USDC over the next 72 hours</h2><p>The USDC already funded for your positions, from each pool’s current stream.</p></div>
   <div className="next72-total">{complete?<><span>Total funded</span><strong><UsdcDown value={total}/> <small>USDC</small></strong>{inVault>0n&&<small>Includes <UsdcDown value={inVault}/> USDC that goes to your aXiAERO shares, not your wallet</small>}</>:<><span>Total funded</span><strong className="next72-unavailable">{rows.some(r=>r.reading&&r.row.result.state!=='ready')?'Reading…':'Unavailable'}</strong><small>Shown only when every position below could be read.</small></>}</div>
  </div>
  {!onBase&&<p className="next72-note" role="status">Switch your wallet to Base to read these figures.</p>}
  <div className="next72-rows">{rows.map(({row,reading})=><Row key={row.key} row={row} reading={reading}/>)}</div>
  <div className="next72-notes">
   <p><Icon name="clock" size={14}/><span><strong>Funded hours</strong> are covered by USDC already sent to the pool’s staking contract, released second by second until the time shown.</span></p>
   <p><Icon name="info" size={14}/><span><strong>Hours after that are not funded yet.</strong> Today the protocol’s harvest funds each pool about once a day, and each funding restarts that pool’s 72-hour stream. The next amount is not known in advance, so any estimate above is not a promise.</span></p>
   <p><Icon name="shield" size={14}/><span>These figures assume your stake and each pool’s total stake stay as they are now. If others stake or withdraw, your share changes.{asOf!==undefined&&<> Read at block time {utcTime(asOf)}.</>}</span></p>
  </div>
 </section>;
}
