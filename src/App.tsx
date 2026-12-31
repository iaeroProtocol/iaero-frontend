import {AsyncSection,RecoveryControls} from './async-section';
import {LegacyHelpBanner,PostCutoverStaking} from './post-cutover-staking';
import {useEffect,useState,useSyncExternalStore} from 'react';
import {hasTransactionWindow,subscribeTransactionWindows,transactionWindowSnapshot,type TransactionWindow} from './transaction-windows';
import type {SweepIntent} from './live/sweep-view';
import {Button,Dialog,Info} from './components';
import {BrandMark,Icon,TokenIcon,type IconName} from './icons';
import type {OpenPanel} from './screens';
import {usePreview} from './store';
import type {Page} from './domain';
import {RiftBackground} from './live/rift-background';
import {LiveProvider} from './live/provider';
import {LiveStatus,LiveWalletDialog,shortAddress} from './live/shell-views';
import {riftWorkflowActive,subscribeRiftWorkflow} from './live/session';

const loadOverview=()=>import('./live/overview-dashboard');
const loadLiqV3=()=>import('./post-cutover-liq');
const loadPortfolio=()=>import('./post-cutover-portfolio');
const loadLegacyHub=()=>import('./post-cutover-legacy');
const loadNativeGet=()=>import('./live/rift-view');
const loadLiq=()=>import('./live/liq-view');
const loadDeposit=()=>import('./live/deposit-view');
const loadTransactionDialog=()=>import('./live/views').then(m=>({default:m.LiveTransactionDialog}));
const loadLegacyDialog=()=>import('./live/views').then(m=>({default:m.LiveLegacyDialog}));
const loadSweepDialog=()=>import('./live/views').then(m=>({default:m.LiveSweepDialog}));
const loadMigrationDialog=()=>import('./live/migration-view').then(m=>({default:m.LiveMigrationDialog}));

const pages:{key:Page;label:string;mobileLabel?:string;icon:IconName}[]=[{key:'earn',label:'Stake & claim',mobileLabel:'Stake',icon:'layers'},{key:'overview',label:'Overview',icon:'globe'},{key:'liq',label:'LIQ',icon:'coin'},{key:'get',label:'Get iAERO',mobileLabel:'Get',icon:'swap'},{key:'portfolio',label:'Portfolio',icon:'wallet'}];
const SWEEPER_URL='https://sweeper.iaero.finance';
const HOME_URL='https://iaero.finance/?from=app';
const productionSite=import.meta.env.VITE_APP_STAGE==='production';

export function App(){return <LiveProvider><AppShell/></LiveProvider>;}

function AppShell(){
 const s=usePreview(),[panel,setPanel]=useState<Parameters<OpenPanel>[0]|null>(null),[liqIntent,setLiqIntent]=useState<SweepIntent>();
 useEffect(()=>{
  const viewport=window.visualViewport;
  const resize=()=>document.documentElement.style.setProperty('--visual-viewport-height',(viewport?.height??window.innerHeight)+'px');
  resize();viewport?.addEventListener('resize',resize);
  return()=>{viewport?.removeEventListener('resize',resize);document.documentElement.style.removeProperty('--visual-viewport-height');};
 },[]);
 useEffect(()=>{document.querySelector('meta[name="theme-color"]')?.setAttribute('content',s.theme==='dark'?'#0a111e':'#f6f7f9');},[s.theme]);
 const retained=JSON.parse(useSyncExternalStore(subscribeTransactionWindows,transactionWindowSnapshot,transactionWindowSnapshot)) as TransactionWindow[];
 const riftActive=useSyncExternalStore(subscribeRiftWorkflow,riftWorkflowActive,()=>false);
 const openPanel:OpenPanel=p=>{
  if(hasTransactionWindow()){s.notify('Reopen or close your transaction status card before starting another flow.');return;}
  if(p==='liq'){s.go('liq');return;}
  if(p==='liqSweep'||p==='liqCompound')setLiqIntent(undefined);
  if(['legacy','legacyLiq','legacyPrincipal','legacyAuto','migration'].includes(p))s.go('legacy');
  setPanel(p);
 };
 const finishAction=()=>{
  if(s.action?.migrationDeployment||panel==='migration'){s.go('legacy');setPanel('migration');}
  else if(s.action?.kind.startsWith('liq')&&!s.action.kind.startsWith('liqV3')){s.go('legacy');setPanel('legacyLiq');}
  else if(s.action?.kind.startsWith('legacy')||s.action?.kind.startsWith('oldAuto')){s.go('legacy');setPanel('legacy');}
  else{if(s.action?.kind.startsWith('liq'))s.go('liq');setPanel(null);}
 };
 return <div className="app post-cutover-app">
  <RiftBackground/>
  <a className="skip-link" href="#main-content" onClick={e=>{e.preventDefault();const main=document.getElementById('main-content');main?.focus({preventScroll:true});main?.scrollIntoView({block:'start'});}}>Skip to content</a>
  {!productionSite&&<div className="preview-ribbon"><div><span className="preview-tag"><span/>LOCAL · LIVE BASE</span><span className="preview-description">Actual balances · Wallet-confirmed actions</span><span className="post-local-label">Post-cutover preview</span></div></div>}
  <header className="site-header"><div className="header-inner"><a className="brand" href={HOME_URL} aria-label="iAERO home" title="iAERO homepage"><BrandMark/><span>iAERO<span className="wordmark-period">.</span></span></a>
   <nav className="desktop-nav" aria-label="Main navigation">{pages.map(p=><a key={p.key} href={'#'+p.key} aria-current={s.page===p.key?'page':undefined} className={s.page===p.key?'active':''} onClick={e=>{e.preventDefault();s.go(p.key);}}>{p.label}</a>)}<a href={SWEEPER_URL} target="_blank" rel="noopener noreferrer" aria-label="Token Sweeper (opens in a new tab)">Sweeper <Icon name="up-right" size={12}/></a></nav>
   <div className="header-actions"><a className="docs-link home-header-link" href={HOME_URL}>Home</a><a className="docs-link" href="https://docs.iaero.finance" target="_blank" rel="noreferrer">Docs <Icon name="up-right" size={13}/></a><button className="icon-button theme-toggle" aria-label={s.theme==='light'?'Switch to dark theme':'Switch to light theme'} onClick={s.toggleTheme}><Icon name={s.theme==='light'?'moon':'sun'} size={18}/></button><button className={'wallet-button '+(s.connected?'wallet-connected':'')} onClick={()=>s.setWalletDialog(true)}><Icon name="wallet" size={17}/><span>{s.connected?shortAddress(s.live?.address):'Connect wallet'}</span>{s.connected&&<span className="wallet-connected-dot"/>}</button></div>
  </div></header>
  <main className="main-container" id="main-content" tabIndex={-1}>
   <LegacyHelpBanner/><LiveStatus/>
   {(s.page==='earn'||retained.some(w=>w.page==='earn'))&&<div className="retained-route" hidden={s.page!=='earn'} inert={retained.some(w=>w.page==='earn')}><PostCutoverStaking openPanel={openPanel}/></div>}
   {s.page==='overview'&&<AsyncSection name="Protocol overview" loader={loadOverview} componentProps={{openPanel}} loading={<div className="card section-unavailable" role="status">Loading protocol overview…</div>}/>}
   {(s.page==='deposit'||retained.some(w=>w.page==='deposit'))&&<div className="retained-route" hidden={s.page!=='deposit'} inert={retained.some(w=>w.page==='deposit')}><AsyncSection name="Deposits" loader={loadDeposit} loading={<div className="card section-unavailable">Loading deposit availability…</div>}/></div>}
   {s.page==='legacy'&&<AsyncSection name="Legacy staking and rewards" loader={loadLegacyHub} componentProps={{openPanel}} loading={<div className="card section-unavailable" role="status">Loading legacy staking & rewards…</div>}/>}
   {(s.page==='liq'||retained.some(w=>w.page==='liq'))&&<div className="retained-route" hidden={s.page!=='liq'} inert={retained.some(w=>w.page==='liq')}><AsyncSection name="LIQ staking" loader={loadLiqV3} componentProps={{openPanel}} loading={<div className="card section-unavailable" role="status">Loading LIQ staking…</div>}/></div>}
   {(s.page==='get'||retained.some(w=>w.page==='get')||riftActive)&&<div className="retained-route" hidden={s.page!=='get'} inert={s.page!=='get'||retained.some(w=>w.page==='get')}><AsyncSection name="Get iAERO routes" loader={loadNativeGet} componentProps={{openPanel}} loading={<div className="card live-launch-panel" role="status">Loading your cross-chain routes…</div>}/></div>}
   {s.page==='portfolio'&&<AsyncSection name="Portfolio" loader={loadPortfolio} loading={<div className="card section-unavailable" role="status">Loading your portfolio…</div>}/>}
  </main>
  <footer className="site-footer"><div className="footer-inner"><div><BrandMark className="footer-mark"/><span>iAERO</span><small>A more liquid future.</small></div><nav aria-label="Resources"><a href={HOME_URL}>Home</a><a href="https://docs.iaero.finance" target="_blank" rel="noreferrer">Documentation <Icon name="up-right" size={12}/></a><a href="https://x.com/iaeroProtocol" target="_blank" rel="noreferrer">X / Twitter <Icon name="up-right" size={12}/></a><a href="https://discord.gg/YypP6DG3" target="_blank" rel="noreferrer">Discord <Icon name="up-right" size={12}/></a><a href={SWEEPER_URL} target="_blank" rel="noreferrer">Token Sweeper <Icon name="up-right" size={12}/></a><button onClick={()=>s.go('legacy')}>Legacy staking & rewards</button></nav><span className="footer-copyright">© 2026 iAERO</span></div><div className="footer-preview">Base network · Every transaction requires your wallet confirmation.</div></footer>
  <nav className="mobile-nav" aria-label="Mobile navigation">{pages.map(p=><a key={p.key} href={'#'+p.key} aria-label={p.label} aria-current={s.page===p.key?'page':undefined} className={s.page===p.key?'active':''} onClick={e=>{e.preventDefault();s.go(p.key);}}><Icon name={p.icon} size={20}/><span>{p.mobileLabel??p.label}</span></a>)}<a href={SWEEPER_URL} target="_blank" rel="noopener noreferrer" aria-label="Token Sweeper (opens in a new tab)"><Icon name="spark" size={20}/><span>Sweeper</span></a></nav>
  {s.toast&&<div className="toast" role="status"><span><Icon name="check" size={17}/></span><p>{s.toast}</p><button className="icon-button" aria-label="Dismiss notification" onClick={s.dismissToast}><Icon name="close" size={15}/></button></div>}
  {s.walletDialog&&<LiveWalletDialog/>}
  {s.action&&<AsyncSection key={s.action.kind+s.action.amount.toString()+s.action.epoch+s.action.tokenAddress} name="Transaction review" loader={loadTransactionDialog} componentProps={{action:s.action,onLiqFlow:(destination:'USDC'|'axi',tokens:`0x${string}`[],hashes?:`0x${string}`[])=>{setLiqIntent({mode:destination==='USDC'?'USDC':'iAERO',claimFirst:hashes===undefined,source:'liq',claimTokens:tokens,receivedClaimHashes:hashes,compoundTo:destination==='axi'?'axi':undefined});s.setAction(null);setPanel(destination==='USDC'?'liqSweep':'liqCompound');},onMigrate:()=>{s.setAction(null);s.go('legacy');setPanel('migration');},onDone:finishAction}} loading={<Dialog title={s.action.title} onClose={()=>s.setAction(null)}><p role="status">Loading transaction review…</p></Dialog>} renderError={retry=><Dialog title="Transaction review could not load." onClose={()=>s.setAction(null)}><RecoveryControls name="Transaction review" retry={retry}/></Dialog>}/>}
  {panel&&!s.action&&<HelpPanel panel={panel} liqIntent={liqIntent} onClose={()=>setPanel(null)} openPanel={openPanel}/>}
 </div>;
}

function HelpPanel({panel,onClose,openPanel,liqIntent}:{panel:Parameters<OpenPanel>[0];onClose:()=>void;openPanel:OpenPanel;liqIntent?:SweepIntent}){
 const s=usePreview();
 if(['sweep','compound','claimSweep','claimCompound','liqSweep','liqCompound'].includes(panel))return <AsyncSection key={panel} name="Token sweep" loader={loadSweepDialog} componentProps={{intent:panel.startsWith('liq')&&liqIntent?liqIntent:{mode:['sweep','claimSweep','liqSweep'].includes(panel)?'USDC':'iAERO',claimFirst:!['sweep','compound'].includes(panel),source:panel.startsWith('liq')?'liq':'legacy',compoundTo:panel==='liqCompound'?'axi':undefined},onClose,onMigrate:()=>openPanel('migration')}} loading={<Dialog title="Opening your sweep" onClose={onClose}><div className="sweep-loading" role="status"><span className="spinner"/>Loading token controls…</div></Dialog>} renderError={retry=><Dialog title="Sweep controls could not load." onClose={onClose}><RecoveryControls name="Token sweep" retry={retry}/></Dialog>}/>;
 if(panel==='migration')return <AsyncSection name="Migration guide" loader={loadMigrationDialog} componentProps={{onClose,onClaim:()=>openPanel('legacy'),onContinue:()=>{onClose();s.go('earn');}}} loading={<Dialog title="Migration guide" onClose={onClose}><p role="status">Loading migration guide…</p></Dialog>} renderError={retry=><Dialog title="Migration guide could not load." onClose={onClose}><RecoveryControls name="Migration guide" retry={retry}/></Dialog>}/>;
 if(['legacy','legacyPrincipal','legacyAuto'].includes(panel))return <AsyncSection name="Legacy rewards" loader={loadLegacyDialog} componentProps={{initialSection:panel==='legacyPrincipal'?'principal':panel==='legacyAuto'?'auto':'rewards',onClose,onMigrate:()=>openPanel('migration')}} loading={<Dialog title="Previous rewards" onClose={onClose}><p role="status">Loading legacy rewards…</p></Dialog>} renderError={retry=><Dialog title="Legacy rewards could not load." onClose={onClose}><RecoveryControls name="Legacy rewards" retry={retry}/></Dialog>}/>;
 if(panel==='legacyLiq'||panel==='liq')return <AsyncSection name="LIQ staking and rewards" loader={loadLiq} componentProps={{onClose,legacyOnly:true,onSweep:(mode:'USDC'|'stake')=>openPanel(mode==='USDC'?'liqSweep':'liqCompound')}} loading={<Dialog title="LIQ staking" onClose={onClose}><p role="status">Loading your LIQ controls…</p></Dialog>} renderError={retry=><Dialog title="LIQ controls could not load." onClose={onClose}><RecoveryControls name="LIQ staking and rewards" retry={retry}/></Dialog>}/>;
 return <Dialog title="Liquid iAERO. Your way to earn." subtitle="Permanent-lock backing. Current staking. Rewards you control." onClose={onClose} className="how-dialog"><div className="learn-steps"><div><TokenIcon token="iAERO" size={42}/><span><h3>Start with liquid iAERO</h3><p>Get iAERO through the available market or deposit routes. iAERO remains transferable.</p></span></div><div><TokenIcon token="xiAERO" size={42}/><span><h3>Choose xiAERO or aXiAERO</h3><p>Stake iAERO for xiAERO and claim funded USDC separately. Choose aXiAERO to hold a compounding share of that same pool.</p></span></div><div><TokenIcon token="USDC" size={42}/><span><h3>Claim or withdraw when you choose</h3><p>USDC rewards stream while funded. Principal withdrawal, share redemption and USDC claims have separate wallet reviews.</p></span></div></div><Info>Deposits are not redeemable: deposited AERO goes into a permanent-lock stake held by the protocol vault, and your iAERO cannot be exchanged back for it. Eligible rewards from previous staking remain available in Legacy.</Info><Button className="full-width" icon="arrow" onClick={()=>{onClose();s.go('earn');}}>Go to Stake & claim</Button></Dialog>;
}
