import {useEffect,useRef,useState} from 'react';
import {Button,Dialog,Info} from '../components';
import {Icon,TokenIcon} from '../icons';
import {usePreview} from '../store';
import {tokenText} from '../domain';
import type {WalletField} from './types';
import {BalanceAmount} from './exact-amount';
import {walletDisplayValue} from './wallet-display';
import {useXiConfiguration} from './xiaero-config';
import {connectionLabel} from './position-model';
import {StatusPrices} from './status-prices';
import {clearCorruptPendingTransaction,hasCorruptPendingTransaction} from './session';
import {publicError} from './client';

export const shortAddress=(address?:string)=>address?address.slice(0,6)+'…'+address.slice(-4):'—';

function WalletBalance({field,decimals=18}:{field:WalletField;decimals?:number}){
  const s=usePreview();
  return <BalanceAmount value={s.live?walletDisplayValue(s.live,s.wallet,field):undefined} decimals={decimals} symbol={field==='usdc'?'USDC':field==='aero'?'AERO':field==='liq'?'LIQ':'iAERO'}/>;
}

export function LiveStatus(){
  const s=usePreview(),l=s.live!,healthy=!!l.boot&&!l.error,config=useXiConfiguration(),connection=config.loading?{active:false,label:'Checking staking',message:'Reading the current staking configuration.'}:config.error?{active:false,label:'Staking configuration unavailable',message:config.error}:config.deployment?{active:true,label:'xiAERO configured',message:'xiAERO staking and aXiAERO compounding are selected. Contract links and entry availability are checked before each new staking action.'}:connectionLabel(l.boot);
  const [corruptPending,setCorruptPending]=useState(false),[clearing,setClearing]=useState(false),addrRef=useRef(l.address);
  addrRef.current=l.address;
  useEffect(()=>{
    if(!l.address){setCorruptPending(false);return;}
    const check=()=>setCorruptPending(hasCorruptPendingTransaction(8453,l.address!));
    check();
    window.addEventListener('storage',check);window.addEventListener('saero:pending-changed',check);
    return()=>{window.removeEventListener('storage',check);window.removeEventListener('saero:pending-changed',check);};
  },[l.address]);
  const clearCorrupt=async()=>{
    const target=l.address;if(!target||clearing)return;
    setClearing(true);
    try{await clearCorruptPendingTransaction(8453,target);if(addrRef.current===target)setCorruptPending(false);s.notify('Unreadable saved transaction record cleared.');}
    catch(e){s.notify(publicError(e));}
    finally{setClearing(false);}
  };
  return <div className="live-status-wrap">
    <div className={'live-status connection-strip'+(healthy?' is-healthy':'')}>
      <span className={'live-status-indicator '+(healthy?'verified':'')}/>
      <strong>{l.error?'Base reads interrupted':l.boot?'Connected to Base':'Connecting to Base'}</strong>
      <StatusPrices boot={l.boot}/>
      {healthy?<details className="connection-details"><summary>{l.boot!.snapshot.independentProviders===1?'1 provider':'Contract status'} <Icon name="chevron" size={14}/></summary><div>{l.boot!.snapshot.independentProviders===1&&<p>Alchemy only · independent confirmation pending.</p>}<p>{l.boot!.legacyReady?'Legacy claims and withdrawals connected.':'Previous staking readback is unavailable.'}</p><p>{connection.message}</p><span className={'pill pill-'+(connection.active?'blue':'amber')}>{connection.label}</span></div></details>:<span className="connection-message">{l.error??'Checking deployed contracts with Alchemy.'}</span>}
      <button className="text-link connection-refresh" disabled={l.loading} onClick={()=>{if(!config.deployment||config.error)config.refresh();void s.liveControls!.refresh();}} aria-label="Refresh live contract data"><Icon name="refresh" size={16}/><span>{l.loading?(l.balancesLoading?'Reading balances…':l.rewardsLoading?'Reading rewards…':'Reading…'):'Refresh'}</span></button>
    </div>
    {healthy&&!config.loading&&!config.deployment&&!l.boot!.newStackReady&&<p className="deployment-caption"><span className="deployment-dot"/>{l.boot!.legacyReady&&l.boot!.legacyPaused===false?'Legacy staking and rewards available':(l.boot!.deposit?.verified?'New staking stream pending':connection.label)+' · '+(l.boot!.legacyReady?'legacy claims & withdrawals available':'legacy verification unavailable')}</p>}
    {corruptPending&&<Info tone="amber">A saved wallet transaction record in this browser could not be read. Check your wallet activity before continuing. <button className="text-link" disabled={clearing} onClick={()=>void clearCorrupt()}>{clearing?'Clearing…':'Clear unreadable record'}</button></Info>}
    {l.address&&l.chainId!==8453&&<Info tone="amber">{l.chainId===undefined?'Checking your wallet network…':'Your wallet is on '+(l.chainId===1?'Ethereum':'chain '+l.chainId)+'.'} {l.chainId!==undefined&&<button className="text-link" disabled={l.connecting} onClick={()=>void s.liveControls!.switchToBase()}>{l.connecting?'Switching to Base…':'Switch to Base'} <Icon name="arrow" size={14}/></button>}</Info>}
    {l.boot?.serviceErrors&&Object.keys(l.boot.serviceErrors).length>0&&<details className="live-read-errors"><summary>Some feature reads need attention</summary>{Object.entries(l.boot.serviceErrors).map(([key,message])=><p key={key}>{message}</p>)}</details>}
  </div>;
}

export function LiveWalletDialog(){
  const s=usePreview(),l=s.live!,eth=walletDisplayValue(l,s.wallet,'eth');
  return <Dialog wallet title={s.connected?'Your connected wallet.':'Your wallet. Your position.'} subtitle={s.connected?l.walletName:'Connect a browser wallet to read your actual Base balances.'} onClose={()=>s.setWalletDialog(false)}>
    <div className="demo-wallet-visual live-wallet-visual"><span className="demo-wallet-orbit"/><span className="demo-wallet-token"><TokenIcon token="iAERO" size={74}/></span><span className="demo-wallet-label"><span className="status-dot"/>{s.connected?shortAddress(l.address):'Base · chain 8453'}</span></div>
    {s.connected?<><a className="wallet-full-address" href={'https://basescan.org/address/'+l.address} target="_blank" rel="noreferrer">{l.address}<Icon name="up-right" size={13}/></a><div className="demo-wallet-balances"><div><span>Liquid iAERO</span><strong><WalletBalance field="iaero"/></strong></div><div><span>USDC</span><strong><WalletBalance field="usdc" decimals={6}/></strong></div><div><span>Base ETH</span><strong>{eth===undefined?'—':tokenText(eth,18,6)}</strong></div></div>{l.chainId!==8453&&<Button className="full-width" disabled={l.connecting||l.chainId===undefined} onClick={()=>void s.liveControls!.switchToBase()}>{l.connecting?'Switching to Base…':l.chainId===undefined?'Checking wallet network…':'Switch to Base'}</Button>}<div className="wallet-dialog-actions"><Button variant="secondary" onClick={s.disconnect}>Disconnect</Button><Button onClick={()=>s.setWalletDialog(false)}>Back to the app</Button></div></>:<div className="wallet-options">{l.wallets.length?l.wallets.map(w=><button className="wallet-choice" key={w.id} disabled={l.connecting} onClick={()=>void s.liveControls!.connectWallet(w.id)}><span><Icon name="wallet" size={21}/></span><strong>{w.name}</strong>{l.connecting?<span className="spinner"/>:<Icon name="arrow" size={17}/>}</button>):<Info>No injected wallet was found. Connect a mobile wallet below, or use your wallet’s own browser.</Info>}<button className="wallet-choice" disabled={l.connecting} onClick={()=>void s.liveControls!.connectMobile()}><span><Icon name="globe" size={21}/></span><strong>WalletConnect · mobile & QR</strong><Icon name="arrow" size={17}/></button></div>}
    {l.error&&<p className="form-error" role="alert">{l.error}</p>}
    <p className="wallet-privacy"><Icon name="shield" size={15}/>Connecting reads your address. Each transaction needs a separate wallet confirmation.</p>
  </Dialog>;
}
