import {useSyncExternalStore,type ComponentProps,type ReactNode} from 'react';
import {subscribeTransactionWindows,transactionWindowSnapshot} from '../transaction-windows';
import {Button} from '../components';
import {usePreview} from '../store';
import {subscribeWalletWorkflow,walletWorkflowActive} from './session';

type Props=ComponentProps<typeof Button>&{plain?:boolean;switchDisabled?:boolean;switchOnlyWhenDisabled?:boolean;switchContent?:(label:string)=>ReactNode};
// Selecting a network is a separate action. Never reuse the transaction or
// form-submit handler until the wallet is back on Base and its checks rerun.
export function BaseActionButton({plain=false,switchDisabled=false,switchOnlyWhenDisabled=false,switchContent,...props}:Props){
 const trackedWindow=useSyncExternalStore(subscribeTransactionWindows,transactionWindowSnapshot,transactionWindowSnapshot)!=='[]';
 const app=usePreview(),workflowBusy=useSyncExternalStore(subscribeWalletWorkflow,walletWorkflowActive,walletWorkflowActive);
 const needsBase=app.mode==='live'&&app.connected&&!!app.live&&app.live.chainId!==8453&&(!switchOnlyWhenDisabled||!!props.disabled);
 let button=app.mode==='live'&&app.connected&&app.live?.chainId===8453&&trackedWindow?{...props,disabled:true}:props;
 if(needsBase){
  const locked=switchDisabled||workflowBusy,label=app.live!.chainId===undefined?'Checking wallet network…':app.live!.connecting?'Switching to Base…':'Switch to Base';
  button={...props,type:'button',disabled:locked||!!app.live!.connecting||app.live!.chainId===undefined,
   ...(!locked?{children:switchContent?switchContent(label):label,iconLeft:undefined,icon:plain?undefined:'globe','aria-label':label,'aria-describedby':undefined,title:label,style:{...props.style,whiteSpace:'normal' as const}}:{}),
   onClick:event=>{event.preventDefault();event.stopPropagation();if(!locked&&!app.live!.connecting&&app.live!.chainId!==undefined)void app.liveControls?.switchToBase();}};
 }
 if(plain){const {variant,icon,iconLeft,...native}=button;return <button {...native} data-base-action="true"/>;}
 return <Button {...button} data-base-action="true"/>;
}
