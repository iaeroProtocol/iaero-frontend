import '../overview-dashboard.css';
import {Button,Info,OrbitalScene} from '../components';
import {Icon,TokenIcon} from '../icons';
import {usePreview} from '../store';
import type {OpenPanel} from '../screens';
import {BalanceAmount} from './exact-amount';
import {liqV3PositionNote} from './position-model';
import {useLiqConfiguration,useLiqV3Position} from './liq-v3-view';
import {ProtocolYieldCard} from './protocol-yield-view';
import {LiqYieldCard} from './liq-yield-view';
import {ProtocolTransparency} from './transparency';
import {LiveProtocolStats} from './views';
import {useXiConfiguration} from './xiaero-config';
import {useXiPosition} from './xiaero-position';
import {walletDisplayValue} from './wallet-display';
import {postCutoverOverview} from './overview-model-current';

export function OverviewDashboard({openPanel}:{openPanel:OpenPanel}){
 const s=usePreview(),l=s.live!,config=useXiConfiguration(),xi=useXiPosition(config.deployment,false),liqConfig=useLiqConfiguration(),liq=useLiqV3Position(liqConfig.deployment,true);
 const current=xi.snapshot,liquid=current?current.iaero:walletDisplayValue(l,s.wallet,'iaero');
 const {principal,cash}=postCutoverOverview(liquid,current),liqNote=liqV3PositionNote(liq.data,liq.reading||liqConfig.loading);
 const xiScope={enabled:true,snapshot:current,deployment:config.deployment};
 return <div className="page-enter overview-dashboard post-overview">
  <section className="hero dashboard-hero" aria-label="iAERO protocol overview"><div className="hero-grid"/><div className="hero-copy"><div className="hero-eyebrow"><span className="hero-eyebrow-line"/>LIQUID BY DESIGN</div><h1>Stay liquid. <br/><span>Earn in USDC.</span></h1><p>Your positions, rewards and protocol. <br/>One clear overview.</p></div><OrbitalScene/><span className="dashboard-hero-signature" aria-hidden="true">AERO-POWERED. BASE-BUILT.</span></section>
  <div className="dashboard-heading"><div><p className="eyebrow">YOUR iAERO, AT A GLANCE</p><h2>Your position.</h2></div><span className="dashboard-wallet-caption">{s.connected?xi.loading?'Refreshing current positions…':'Wallet & current staking · Base':'Connect to see your balances'}</span></div>
  <section className="dashboard-summary" aria-label="Your overview">
   <article className="card dashboard-balance" aria-label="Your current iAERO principal"><span className="dashboard-token-label"><TokenIcon token="iAERO" size={28}/>{!s.connected||principal.complete?'Your current iAERO':'Known current iAERO subtotal'}</span><div className="dashboard-amount" data-overview-value>{s.connected?<BalanceAmount value={principal.total} symbol="iAERO"/>:<strong>—</strong>}<span>iAERO</span></div><p>Wallet + xiAERO + aXiAERO underlying</p><Button variant="secondary" onClick={()=>s.connected?s.go('portfolio'):s.setWalletDialog(true)}>View positions</Button></article>
   <article className="card dashboard-balance" aria-label="Your staked LIQ"><span className="dashboard-token-label"><TokenIcon token="LIQ" size={28}/>Your staked LIQ</span><div className="dashboard-amount" data-overview-value>{s.connected?<BalanceAmount value={liq.data?.balance} symbol="LIQ"/>:<strong>—</strong>}<span>LIQ</span></div><p title={s.connected?liqNote:undefined}>{s.connected?liqNote.replace(' · withdrawals available','').replace('Locked until ','Unlocks ').replace(/, \d{2}:\d{2}/,''):'Stake & unlock status'}</p><Button variant="secondary" onClick={()=>s.connected?s.go('liq'):s.setWalletDialog(true)}>Manage LIQ</Button></article>
   <article className="card dashboard-rewards" aria-label="Your current claimable USDC"><span className="dashboard-token-label"><TokenIcon token="USDC" size={28}/>{!s.connected||cash.complete?'Available USDC':'Known USDC subtotal'}</span><div className="dashboard-amount" data-overview-value><strong>{s.connected?<BalanceAmount value={cash.total} decimals={6} symbol="USDC"/>:'—'}</strong><span>USDC</span></div><p>xiAERO rewards + reserved exit USDC</p><Button className="dashboard-review" onClick={()=>s.connected?s.go('earn'):s.setWalletDialog(true)} icon="arrow">{s.connected?'Manage & claim':'Connect your wallet'}</Button><small>Compounding continues inside aXiAERO.</small></article>
  </section>
  {(config.error||xi.error)&&<Info tone="amber">{config.error??xi.error} <button className="text-link" onClick={()=>{if(!config.deployment||config.error)config.refresh();void s.liveControls?.refresh();}}>Retry staking connection</button></Info>}
  {(liqConfig.error||liq.error||liq.expired)&&<Info tone="amber">{liqConfig.error??liq.error??'The LIQ observation expired.'} <button className="text-link" onClick={()=>{if(!liqConfig.deployment||liqConfig.error)liqConfig.refresh();liq.refresh();}}>Refresh LIQ balance</button></Info>}
  {s.connected&&!principal.complete&&<p className="dashboard-read-notice" role="status"><Icon name="info" size={16}/>Some current balances are still unavailable. Only verified amounts enter the subtotal.</p>}
  <div className="dashboard-heading"><div><p className="eyebrow">THE INCOME BEHIND YOUR TOKENS</p><h2>Yield, clearly separated.</h2></div><span className="dashboard-wallet-caption">Protocol income and funded staking</span></div>
  <section className="dashboard-yield-grid" aria-label="Overview yield rates"><ProtocolYieldCard dashboard xi={xiScope}/><LiqYieldCard compact dashboard onManage={()=>s.go('liq')}/></section>
  <div className="dashboard-heading"><div><p className="eyebrow">PERMANENT BACKING. LIQUID POSSIBILITIES.</p><h2>The protocol, in view.</h2></div></div>
  <div className="dashboard-markets"><LiveProtocolStats/></div>
  <div className="dashboard-learn-row"><span>Permanent backing. Liquid iAERO.</span><button className="text-link" onClick={()=>openPanel('how')}>How it works <Icon name="up-right" size={15}/></button></div>
  <ProtocolTransparency xi={xiScope} currentOnly/>
 </div>;
}
export default OverviewDashboard;
