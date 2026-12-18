import type {Address} from 'viem';
import type {ReadClient} from '../protocol/streamingClient';
import {pendingTransaction,reviewPendingTransaction} from '../protocol/pendingTransaction';
// A live workflow can outlast its view or wallet generation. Keep network
// selection locked until its actual wallet promise settles.
let activeWorkflows=0,activeRiftWorkflows=0;
const workflowListeners=new Set<()=>void>(),riftListeners=new Set<()=>void>();
export const baseWorkflowActive=()=>activeWorkflows>0;
export const riftWorkflowActive=()=>activeRiftWorkflows>0;
export const walletWorkflowActive=()=>activeWorkflows>0||activeRiftWorkflows>0;
export const subscribeWalletWorkflow=(listener:()=>void)=>{workflowListeners.add(listener);return ()=>{workflowListeners.delete(listener);};};
export const subscribeRiftWorkflow=(listener:()=>void)=>{riftListeners.add(listener);return ()=>{riftListeners.delete(listener);};};
const changed=()=>{for(const listener of workflowListeners)listener();};
const riftChanged=()=>{for(const listener of riftListeners)listener();changed();};
export function acquireRiftWorkflow(){
  let released=false;
  activeRiftWorkflows++;riftChanged();
  return ()=>{if(released)return;released=true;activeRiftWorkflows=Math.max(0,activeRiftWorkflows-1);riftChanged();};
}
export function hasCorruptPendingTransaction(chainId:number,user:Address){
  try{
    const storageKey=`saero:pending:${chainId}:${user.toLowerCase()}`;
    if(!window.localStorage.getItem(storageKey))return false;
    pendingTransaction(chainId,user);
    return false;
  }catch{return true;}
}
// The reviewed per-transaction journal remains the inner lock. This outer lock
// keeps another tab from interleaving a write between steps of one workflow.
export async function walletWorkflow<T>(user:Address,run:()=>Promise<T>,client?:ReadClient):Promise<T>{
  if(riftWorkflowActive())throw Error('Finish the active Rift purchase before starting another wallet request.');
  if(!navigator.locks)throw Error('Update your browser before sending wallet transactions.');
  return navigator.locks.request('iaero:workflow:8453:'+user.toLowerCase(),{ifAvailable:true},async lock=>{
    if(!lock)throw Error('Another tab is processing a wallet workflow. Finish it before continuing.');
    // The owner removed the persistent request block. Only a live workflow
    // holds this lock; a journal left by an earlier page/request must not lock
    // the app. The sender continues tracking the new attempt until it settles.
    activeWorkflows++;changed();
    try{
      if(client){
        let pending;
        try{pending=pendingTransaction(8453,user);}
        catch{throw Error('A saved wallet transaction record could not be read. Check your wallet activity, then use "Clear unreadable record" in the status bar.');}
        if(pending)await reviewPendingTransaction(client,8453,user,true);
      }
      return await run();
    }finally{activeWorkflows--;changed();}
  });
}
export async function clearCorruptPendingTransaction(chainId:number,user:Address){
  if(!navigator.locks)throw Error('Update your browser before managing wallet requests.');
  const storageKey=`saero:pending:${chainId}:${user.toLowerCase()}`;
  return navigator.locks.request(storageKey,{ifAvailable:true},async lock=>{
    if(!lock)throw Error('Another wallet transaction is being confirmed.');
    const raw=window.localStorage.getItem(storageKey);if(!raw)return;
    try{pendingTransaction(chainId,user);}catch{window.localStorage.removeItem(storageKey);window.dispatchEvent(new Event('saero:pending-changed'));return;}
    throw Error('The saved transaction record is readable; review it before dismissing.');
  });
}
