import {useEffect,useState,useCallback} from 'react';
import {usePreview} from '../store';
import {Button,Info,SegmentedTabs} from '../components';
import {Icon,TokenIcon} from '../icons';
import {BaseActionButton} from './base-action-button';
import {BalanceAmount} from './exact-amount';
import {PartialAmount,chosenAmount} from './partial-amount';
import {publicBaseClient,publicError} from './client';
import {useRetainedRead,useReadExpiry} from './use-retained-read';
import {fetchLiqDeployment,readLiqV3,readLiqV3Principal,type LiqV3Position} from './liq-v3';
import type {LiqDeployment} from '../protocol/liq-v3-deployment';
import type {OpenPanel} from '../screens';
import {matchingCurrentPositionRead,sameDisplayDeployment} from './current-position-state';
import {walletWorkflowActive} from './session';
import {liqNext72h} from './usdc-next-72h';
import {Next72hLine} from './usdc-next-72h-view';
type LiqConfigState={loading:boolean;deployment?:LiqDeployment;error?:string;at?:number};
const LIQ_CONFIG_TTL_MS=60000;
let cachedLiqConfig:LiqConfigState|undefined;
let pendingLiqConfig:Promise<LiqConfigState>|undefined;
const liqConfigListeners=new Set<()=>void>();
const notifyLiqConfig=()=>liqConfigListeners.forEach(fn=>fn());
export function resetLiqConfigurationCache(){cachedLiqConfig=undefined;pendingLiqConfig=undefined;}
function loadLiqConfiguration(force=false):Promise<LiqConfigState>{
 if(!force&&cachedLiqConfig&&!cachedLiqConfig.loading&&!cachedLiqConfig.error&&cachedLiqConfig.at!==undefined&&Date.now()-cachedLiqConfig.at<LIQ_CONFIG_TTL_MS)return Promise.resolve(cachedLiqConfig);
 if(!force&&pendingLiqConfig)return pendingLiqConfig;
 const c=new AbortController(),timer=setTimeout(()=>c.abort(),10000);
 if(force){cachedLiqConfig={...cachedLiqConfig,loading:true,error:undefined};notifyLiqConfig();}
 const job=fetchLiqDeployment(fetch,c.signal).then(d=>{const resolved=d&&cachedLiqConfig?.deployment&&sameDisplayDeployment(d,cachedLiqConfig.deployment)?cachedLiqConfig.deployment:d??undefined;const next:LiqConfigState={loading:false,deployment:resolved,at:Date.now()};cachedLiqConfig=next;return next;}).catch(e=>{const next:LiqConfigState={loading:false,deployment:walletWorkflowActive()?cachedLiqConfig?.deployment:undefined,error:publicError(e)};cachedLiqConfig=next;return next;}).finally(()=>{clearTimeout(timer);if(pendingLiqConfig===job)pendingLiqConfig=undefined;notifyLiqConfig();});
 pendingLiqConfig=job;return job;
}
export function useLiqConfiguration(){
 const [state,setState]=useState<LiqConfigState>(()=>cachedLiqConfig&&!cachedLiqConfig.error&&cachedLiqConfig.at!==undefined&&Date.now()-cachedLiqConfig.at<LIQ_CONFIG_TTL_MS?cachedLiqConfig:{loading:true});
 const refresh=useCallback(()=>{void loadLiqConfiguration(true);},[]);
 useEffect(()=>{
  const sync=()=>{if(cachedLiqConfig)setState(cachedLiqConfig);};
  liqConfigListeners.add(sync);
  if(cachedLiqConfig&&!cachedLiqConfig.error&&cachedLiqConfig.at!==undefined&&Date.now()-cachedLiqConfig.at<LIQ_CONFIG_TTL_MS)setState(cachedLiqConfig);
  else void loadLiqConfiguration(false);
  return()=>{liqConfigListeners.delete(sync);};
 },[]);
 return {loading:state.loading,deployment:state.deployment,error:state.error,refresh};
}
export function useLiqV3Position(d?:LiqDeployment,summaryOnly=false){
 const s=usePreview(),l=s.live!,[client]=useState(()=>s.liveControls?.readClient?.()??publicBaseClient()),[revision,setRevision]=useState(0),[principal,setPrincipal]=useState<{scope?:string;p:LiqV3Position}>();
 const managed=s.liveControls?.currentPositionsManaged?.()===true,shared=matchingCurrentPositionRead(l,s.liveControls?.walletGeneration?.()??0),sharedData=l.chainId===8453&&sameDisplayDeployment(shared?.data?.liqDeployment,d)?shared?.data?.liq:undefined;
 const scope=d&&l.address&&l.chainId===8453?[d.core,l.address.toLowerCase(),l.chainId,s.liveControls?.walletGeneration?.(),summaryOnly?'summary':'full'].join(':'):undefined;
 const observation=useRetainedRead<LiqV3Position>(managed?undefined:scope,[revision,l.confirmedHashes?.join(',')].join(':'),()=>summaryOnly?readLiqV3Principal(client,d!,l.address!,true):readLiqV3(client,d!,l.address!,p=>setPrincipal({scope,p})),{pollMs:30000,retryMs:2000,maxAgeMs:120000,observedAt:p=>p.at});
 const progressive=principal&&principal.scope===scope?principal.p:undefined,candidate=managed?sharedData:observation.expired?progressive:observation.data??progressive,expired=useReadExpiry(candidate?.at,120000);
 if(managed)return {data:expired?undefined:sharedData,reading:!!d&&!!l.address&&l.chainId===8453&&(!shared||shared.loading),expired,error:expired?'The LIQ observation expired. Refresh to read this position.':shared?.error??shared?.data?.liqError,refresh:()=>void s.liveControls?.refresh()};
 return {...observation,expired:candidate?expired:observation.expired,data:expired?undefined:candidate,refresh:()=>setRevision(n=>n+1)};
}
// The staked LIQ and USDC rewards cards. The next-72-hours line is this
// position's row of the Portfolio card, from the same observation (p).
export function LiqV3Summary({p,stale,reading,onClaim,onDetails}:{p?:LiqV3Position;stale:boolean;reading:boolean;onClaim:()=>void;onDetails?:()=>void}){
 return <section className="liq-v3-summary" aria-label="Your LIQ and rewards"><article className="card"><TokenIcon token="LIQ" size={30}/><span>Your staked LIQ</span><strong><BalanceAmount value={p?.balance} symbol="LIQ"/></strong><small>LIQ</small></article><article className="card"><TokenIcon token="USDC" size={30}/><span>USDC ready to claim</span><strong><BalanceAmount value={p?.earned} decimals={6} symbol="USDC"/></strong><small>USDC</small><Next72hLine row={liqNext72h(p)} reading={reading} onDetails={onDetails}/><BaseActionButton disabled={stale||!p?.earned} onClick={onClaim}>Claim USDC</BaseActionButton></article></section>;
}
export function LiqV3Staking({openPanel}:{openPanel:OpenPanel}){
 const s=usePreview(),l=s.live!,configuration=useLiqConfiguration(),d=configuration.deployment,position=useLiqV3Position(d);
 const [tab,setTab]=useState<'stake'|'withdraw'>('stake'),[text,setText]=useState('');
 const observation=position;
 const p=observation.data,locked=p?.unlockTime===undefined||p.unlockTime>p.timestamp,picked=chosenAmount(text,tab==='stake'?p?.wallet:p?.balance),stale=observation.expired||!!observation.error;
 const refresh=()=>{position.refresh();if(!d)configuration.refresh();};
 const act=(kind:'liqV3Stake'|'liqV3Withdraw'|'liqV3Claim')=>{
  if(!d)return;const claim=kind==='liqV3Claim',stake=kind==='liqV3Stake';
  s.setAction({kind,amount:claim?p?.earned??0n:picked.amount,title:claim?'Claim LIQ USDC rewards':stake?'Stake LIQ for USDC':'Withdraw your LIQ',description:claim?'Claim the USDC currently earned by this wallet. Your LIQ stays staked and its unlock date stays the same.':stake?'Approve the exact LIQ amount if needed, then stake. Adding LIQ starts a new seven-day lock on your entire position.':'Withdraw only the reviewed LIQ amount after unlock. Your earned USDC stays available to claim separately, including after a full withdrawal.',source:stake?'Your wallet':'USDC rewards staking',target:stake?'LIQ staking':'Your wallet',approval:stake,tokenSymbol:claim?'USDC':'LIQ',tokenDecimals:claim?6:18,liqDeployment:d});
 };
 return <div className="post-liq page-enter liq-v3-page"><div className="post-heading post-heading-compact"><p className="eyebrow">LIQ · USDC REWARDS</p><h1>Your LIQ. <br/><span>Rewards made simple.</span></h1><p>Stake LIQ. Earn USDC. Claim when you choose.</p></div>
  {configuration.loading?<section className="card post-connection" role="status"><span className="spinner"/><p>Checking LIQ staking…</p></section>:!d?<section className="card liq-v3-opening" role="status"><TokenIcon token="LIQ" size={44}/><div><h2>{configuration.error?'LIQ staking connection unavailable':'USDC staking is getting ready.'}</h2><p>{configuration.error??'The new LIQ pool will open after the migration checks are complete. You can manage your existing LIQ stake and original reward tokens in Legacy.'}</p></div><Button variant="secondary" onClick={()=>openPanel('legacyLiq')}>Manage legacy LIQ <Icon name="arrow" size={16}/></Button>{configuration.error&&<Button variant="ghost" onClick={configuration.refresh}>Try again</Button>}</section>:<>
  {!s.connected?<section className="card post-connection"><TokenIcon token="LIQ" size={48}/><h2>One stake. USDC rewards.</h2><p>Connect your wallet to see your LIQ, earned USDC and unlock date.</p><Button onClick={()=>s.setWalletDialog(true)}>Connect wallet</Button><p className="small muted">LIQ deposits lock for seven days. Rewards can be claimed at any time.</p></section>:l.chainId!==8453?<section className="card post-connection"><h2>Continue on Base.</h2><Button disabled={l.connecting} onClick={()=>void s.liveControls!.switchToBase()}>Switch to Base</Button></section>:<>
  <LiqV3Summary p={p} stale={stale} reading={!!observation.reading} onClaim={()=>act('liqV3Claim')} onDetails={()=>s.go('portfolio')}/>
  <div className="liq-v3-workspace"><section className="card liq-v3-form"><div className="post-section-heading"><h2>Manage your stake</h2><Button variant="ghost" disabled={observation.reading} onClick={refresh}><Icon name="refresh" size={15}/>{observation.reading?'Reading…':'Refresh'}</Button></div>
   <SegmentedTabs className="route-tabs" id="liq-v3-mode" label="LIQ staking action" value={tab} options={[{value:'stake',label:'Stake LIQ'},{value:'withdraw',label:'Withdraw LIQ'}]} onChange={v=>{setTab(v);setText('');}}/>
   <div role="tabpanel" id="liq-v3-mode-panel" aria-labelledby={'liq-v3-mode-'+tab}><div className="liq-v3-available"><span>{tab==='stake'?'In your wallet':'Your staked balance'}</span><strong><BalanceAmount value={tab==='stake'?p?.wallet:p?.balance} symbol="LIQ"/> LIQ</strong></div><PartialAmount value={text} onChange={setText} maximum={tab==='stake'?p?.wallet:p?.balance} label={tab==='stake'?'LIQ to stake':'LIQ to withdraw'}/>
   {tab==='stake'?<p className="form-footnote"><Icon name="info" size={15}/>Every deposit renews the seven-day lock on your entire position. Your USDC remains separately claimable.</p>:<p className="form-footnote"><Icon name="shield" size={15}/>Withdraw your LIQ after unlock. USDC claims are separate and stay available after a full withdrawal.</p>}
   {tab==='withdraw'&&locked&&p?.balance!==undefined&&p.balance>0n&&<Info>Your position unlocks {p.unlockTime===undefined?'when its unlock date can be read':new Date(Number(p.unlockTime)*1000).toLocaleString('en-GB',{timeZone:'UTC'})+' UTC'}. You can claim USDC while LIQ is locked.</Info>}
   <BaseActionButton className="full-width" disabled={stale||!!picked.error||(tab==='stake'?!p?.stakeReady:locked)} onClick={()=>act(tab==='stake'?'liqV3Stake':'liqV3Withdraw')}>{tab==='stake'?'Review LIQ stake':p?.unlockTime===undefined?(observation.reading?'Reading lock status…':'Lock status unavailable'):locked?'LIQ is still locked':'Review LIQ withdrawal'}</BaseActionButton>
   {tab==='stake'&&p&&!p.stakeReady&&<p className="small muted" role="status">{p.paused===true?'New deposits are currently paused.':'Deposit availability is still being read.'} Existing principal and claims remain separate.</p>}
   {text&&picked.error&&<p className="form-error" role="alert">{picked.error}</p>}
   </div></section><aside className="card liq-v3-details"><h2>Your unlock date</h2><div className="liq-v3-lock-icon"><Icon name="shield" size={30}/></div><strong>{p?.unlockTime===undefined?(observation.reading?'Reading…':'Unavailable'):p.unlockTime===0n?'No active lock':locked?new Date(Number(p.unlockTime)*1000).toLocaleString('en-GB',{timeZone:'UTC'})+' UTC':'Unlocked'}</strong><p>Adding LIQ resets the whole position’s seven-day lock. Partial withdrawals after unlock keep the existing date.</p><dl><div><dt>Reward token</dt><dd>USDC</dd></div><div><dt>Claim while locked</dt><dd>Yes</dd></div><div><dt>Claim after withdrawal</dt><dd>Yes</dd></div></dl></aside></div>
  {(observation.error||observation.expired)&&<Info tone="amber">{observation.error??'This position read expired. Refresh before reviewing a transaction.'} <button className="text-link" onClick={refresh}>Refresh LIQ</button></Info>}{p?.errors.map(e=><p className="small muted" role="status" key={e}>{e}</p>)}
  </>}
  <section className="post-faq" aria-label="LIQ staking questions"><details><summary>How do USDC rewards work?<Icon name="chevron" size={17}/></summary><p>Protocol rewards are converted to USDC and streamed to the pool’s stakers over time. Rewards depend on actual funding; there is no guaranteed return. Claiming USDC does not withdraw your LIQ or extend its lock.</p></details><details><summary>Can I withdraw if USDC claims are unavailable?<Icon name="chevron" size={17}/></summary><p>Yes. Once your lock expires, LIQ principal has its own withdrawal transaction. USDC rewards remain recorded for a later, separate claim.</p></details></section>
  </>}
  <section className="card liq-v3-legacy"><div><span className="eyebrow">PREVIOUS LIQ STAKING</span><h2>Looking for your old reward tokens?</h2><p>Your previous LIQ position and original token claims are in Legacy. Check retired-token rewards before changing that old stake.</p></div><Button variant="secondary" onClick={()=>openPanel('legacyLiq')} icon="arrow">Open legacy LIQ</Button></section>
 </div>;
}
