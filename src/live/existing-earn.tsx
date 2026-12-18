import {BaseActionButton} from './base-action-button';
import {useState} from 'react';
import {Button,Info,Pill,SegmentedTabs} from '../components';
import {Icon,TokenIcon} from '../icons';
import type {OpenPanel} from '../screens';
import {usePreview} from '../store';
import {BalanceAmount} from './exact-amount';
import {PartialAmount,chosenAmount} from './partial-amount';
import {RewardTools} from './reward-tools';

export function ExistingEarn({openPanel}:{openPanel:OpenPanel}){
 const s=usePreview(),l=s.live!,[mode,setMode]=useState<'stake'|'withdraw'>('stake'),[text,setText]=useState('');
 const liquid=l.known.iaero?s.wallet.iaero:undefined,principal=l.known.legacyStake?s.wallet.legacyStake:undefined;
 const withdrawable=principal===undefined||l.legacyReceipts===undefined?undefined:principal<l.legacyReceipts?principal:l.legacyReceipts;
 const staking=mode==='stake',kind=staking?'legacyStake':'legacyWithdraw',maximum=staking?liquid:withdrawable,picked=chosenAmount(text,maximum),reason=s.disabledReason(kind);
 const available=l.boot?.legacyReady&&l.boot.legacyPaused===false,contract=l.boot?.registry.legacy.epochDistributor;
 const review=()=>{
  if(!s.connected)return s.setWalletDialog(true);
  if(reason||picked.error)return;
  s.setAction({kind,amount:picked.amount,title:staking?'Stake iAERO':'Withdraw staked iAERO',description:staking?'Approve unlimited iAERO allowance if needed, then stake the reviewed amount in the current staking pool.':'Withdraw exactly the reviewed iAERO principal. Previously earned rewards remain separately claimable.',source:staking?'Your wallet':'Current iAERO staking',target:staking?'Current iAERO staking':'Your wallet',approval:staking,tokenSymbol:'iAERO',tokenDecimals:18});
 };
 return <div className="page-enter">
  <div className="page-title"><div><p className="eyebrow">PUT YOUR POSITION TO WORK</p><h1>Stake your iAERO.</h1><p>Earn protocol rewards through the current staking pool.</p></div><Pill tone={available?'blue':'amber'}>{available?'Current staking pool':l.boot?.legacyPaused?'Staking paused':'Checking staking pool'}</Pill></div>
  <RewardTools openPanel={openPanel}/>
  <div className="earn-grid">
   <article className="card staking-card" aria-label="Current iAERO staking">
    <div className="staking-card-header"><TokenIcon token="iAERO" size={40}/><div><span className="small muted">CURRENT POOL</span><h2>iAERO staking</h2></div></div>
    <p className="small muted">Stake iAERO to receive stiAERO receipts. Rewards are claimed separately in their original tokens.</p>
    <SegmentedTabs className="route-tabs" id="existing-stake-mode" label="Current staking action" value={mode} options={[{value:'stake',label:'Stake iAERO'},{value:'withdraw',label:'Withdraw'}]} onChange={value=>{setMode(value);setText('');}}/>
    <section role="tabpanel" id="existing-stake-mode-panel" aria-labelledby={'existing-stake-mode-'+mode}>
     <div className="live-wallet-balance"><span>{staking?'iAERO in your wallet':'Available to withdraw'}</span><strong><BalanceAmount value={maximum} symbol="iAERO"/> <small>iAERO</small></strong></div>
     <PartialAmount label={staking?'iAERO to stake':'iAERO to withdraw'} value={text} onChange={setText} maximum={maximum}/>
     {s.connected&&reason&&<Info tone="amber">{reason}</Info>}
     {s.connected&&text&&picked.error&&<p className="form-error" role="alert">{picked.error}</p>}
     {!staking&&principal!==undefined&&l.legacyReceipts!==undefined&&l.legacyReceipts<principal&&<Info tone="amber">Your stiAERO receipt balance limits the amount you can withdraw. Restore your receipts to withdraw the rest.</Info>}
     <BaseActionButton className="full-width" icon="arrow" disabled={s.connected&&(!!reason||!!picked.error)} onClick={review}>{!s.connected?'Connect your wallet':staking?'Review stake':'Review withdrawal'}</BaseActionButton>
     <p className="form-footnote"><Icon name="shield" size={14}/>Review the amount before confirming in your wallet. Rewards stay separate from principal.</p>
    </section>
   </article>
   <aside className="earn-aside">
    <article className="card stream-funding"><h2>Your staking position</h2><dl><div><dt>Staked iAERO</dt><dd><BalanceAmount value={principal} symbol="iAERO"/> iAERO</dd></div><div><dt>stiAERO receipts</dt><dd><BalanceAmount value={l.legacyReceipts} symbol="stiAERO"/> stiAERO</dd></div></dl><Button className="full-width" variant="secondary" onClick={()=>s.connected?openPanel('legacy'):s.setWalletDialog(true)}>Manage staking rewards</Button><p className="small muted">Claim rewards without withdrawing your stake. Previous AutoVault positions remain available here too.</p></article>
    <Button className="full-width" variant="secondary" onClick={()=>openPanel('liq')}>Manage LIQ staking</Button>
    <p className="small muted">This pool remains available while the new staking distributor is prepared.</p>
    {contract&&<a className="contract-link" href={'https://basescan.org/address/'+contract} target="_blank" rel="noreferrer">View current staking contract <Icon name="up-right" size={12}/></a>}
   </aside>
  </div>
 </div>;
}
