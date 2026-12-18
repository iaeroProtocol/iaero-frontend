import {useEffect,useRef} from 'react';
import {Button} from './components';
import {Icon,TokenIcon} from './icons';
import {usePreview} from './store';
import type {OpenPanel} from './screens';
import {BalanceAmount} from './live/exact-amount';

export function LegacyHub({openPanel}:{openPanel:OpenPanel}){
 const s=usePreview(),l=s.live,discovery=useRef('');
 const scope=[l?.address?.toLowerCase(),l?.chainId].join(':');
 useEffect(()=>{
  if(!s.connected||!l?.boot||l.chainId!==8453||l.loading||discovery.current===scope)return;
  discovery.current=scope;
  void s.liveControls?.loadAllLegacy();
 },[s.connected,scope,l?.boot,l?.loading,s.liveControls]);
 return <div className="legacy-hub page-enter">
  <div className="post-heading legacy-heading"><p className="eyebrow">LEGACY STAKING & REWARDS</p><h1>Your old rewards. <br/><span>Still yours.</span></h1><p>Find previous rewards, withdraw your old stake, and move to the new staking experience. Everything you need is here.</p><button className="text-link" onClick={()=>s.go('earn')}><Icon name="arrow" className="back-arrow" size={16}/> Back to new staking</button></div>
  <div className="legacy-reassurance"><Icon name="shield" size={20}/><p><strong>Previous iAERO rewards stay separate from your new stake.</strong> Eligible rewards remain attached to the wallet that earned them. Claiming and withdrawing are separate choices.</p></div>
  {!s.connected&&<div className="legacy-connect"><span><Icon name="wallet" size={20}/> Connect the wallet you used for previous staking.</span><Button onClick={()=>s.setWalletDialog(true)}>Connect wallet</Button></div>}
  <section className="legacy-hub-grid" aria-label="Legacy tools">
   <article className="card legacy-tool"><span className="legacy-tool-icon"><Icon name="gift" size={24}/></span><span className="post-step">01 · REWARDS</span><h2>Find & claim old rewards</h2><p>Check every funded reward week, including tokens that no longer appear in the current list. Claim available rewards or convert received tokens to USDC.</p><Button onClick={()=>openPanel('legacy')} icon="arrow">Find my legacy rewards</Button><small>Includes historical and partially claimed batches.</small></article>
   <article className="card legacy-tool"><span className="legacy-tool-icon"><Icon name="layers" size={24}/></span><span className="post-step">02 · PREVIOUS STAKING</span><h2>Withdraw your old stake</h2><p>Return your previous stiAERO-backed stake to liquid iAERO. Choose a partial or full withdrawal, then stake in xiAERO separately.</p><div className="legacy-tool-balance"><span>Previous iAERO stake</span><strong><BalanceAmount value={s.connected&&l?.known.legacyStake?s.wallet.legacyStake:undefined} symbol="iAERO"/> <small>iAERO</small></strong></div><Button variant="secondary" onClick={()=>openPanel('legacyPrincipal')} icon="arrow">Manage previous stake</Button></article>
   <article className="card legacy-tool"><span className="legacy-tool-icon"><Icon name="swap" size={24}/></span><span className="post-step">03 · PREVIOUS AUTOVAULT</span><h2>Manage your old AutoVault</h2><p>Claim USDC from processed reward weeks and withdraw old shares as iAERO. Rewards awaiting processing remain separate from what is ready to claim.</p><div className="legacy-tool-balance"><span>Previous AutoVault shares</span><strong><BalanceAmount value={s.connected?l?.oldAutoShares:undefined}/> <small>shares</small></strong></div><Button variant="secondary" onClick={()=>openPanel('legacyAuto')} icon="arrow">Open old AutoVault</Button></article>
   <article className="card legacy-tool"><span className="legacy-tool-icon"><TokenIcon token="LIQ" size={28}/></span><span className="post-step">04 · PREVIOUS LIQ STAKING</span><h2>Manage your legacy LIQ</h2><p>Claim original reward tokens and withdraw your old LIQ after its unlock. Check retired-token rewards before changing the old stake.</p><Button variant="secondary" onClick={()=>openPanel('legacyLiq')} icon="arrow">Open legacy LIQ</Button><small>New LIQ staking pays USDC and has a separate position. Future rewards switch at cutover, including for old positions still within their lock.</small></article>
  </section>
  <section className="legacy-next card"><div><span className="eyebrow">READY FOR YOUR NEXT CHAPTER?</span><h2>Put your iAERO back to work.</h2><p>Withdraw your old principal, then choose USDC rewards or auto-compounding in new staking. Your old claims stay here.</p></div><Button onClick={()=>s.go('earn')} icon="arrow">Go to new staking</Button></section>
  <section className="post-faq" aria-label="Legacy questions"><h2>A few things to know.</h2><details><summary>Why can’t I see my old rewards on the new staking page?<Icon name="chevron" size={17}/></summary><p>The new pool streams USDC to xiAERO holders. Previous staking used separate token and weekly reward records, so its claims live in Legacy. Connect the same wallet and choose “Find my legacy rewards”.</p></details><details><summary>Do I need to claim everything before withdrawing?<Icon name="chevron" size={17}/></summary><p>Previous stiAERO rewards remain separately claimable after withdrawal. Old LIQ has different accounting: check and claim retired-token rewards before changing that stake. A full old LIQ withdrawal can remove access to those pending rewards. Each action has its own wallet review.</p></details><details><summary>Why might an old reward be unavailable?<Icon name="chevron" size={17}/></summary><p>A token may be awaiting vault processing, lack a current price or swap route, or have insufficient claim funding. Check availability in the reward review. Unavailable amounts stay unclaimed and do not become zero.</p></details></section>
 </div>;
}
export default LegacyHub;
