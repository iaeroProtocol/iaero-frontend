import {useCallback,useEffect,useState} from 'react';
import {parseReviewedXiDeployment,type XiDeployment} from './xiaero-client';
import {publicError} from './client';
import {sameDisplayDeployment} from './current-position-state';
import {walletWorkflowActive} from './session';

type XiConfigState={loading:boolean;deployment?:XiDeployment;error?:string;at?:number};
const CONFIG_TTL_MS=60000;
let cached:XiConfigState|undefined;
let pending:Promise<XiConfigState>|undefined;
const listeners=new Set<()=>void>();
const notify=()=>listeners.forEach(fn=>fn());

export function resetXiConfigurationCache(){
  cached=undefined;
  pending=undefined;
}

function loadXiConfiguration(force=false):Promise<XiConfigState>{
  if(!force&&cached&&!cached.loading&&!cached.error&&cached.at!==undefined&&Date.now()-cached.at<CONFIG_TTL_MS){
    return Promise.resolve(cached);
  }
  if(!force&&pending)return pending;
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
  if(force){cached={...cached,loading:true,error:undefined};notify();}
  const job=fetch('/xiaero-config.json',{cache:'no-store',signal:controller.signal}).then(async response=>{
    if(!response.ok)throw Error('Staking deployment configuration unavailable');
    return parseReviewedXiDeployment(await response.json());
  }).then(deployment=>{
    const resolved=deployment&&cached?.deployment&&sameDisplayDeployment(deployment,cached.deployment)?cached.deployment:deployment??undefined;
    const next:XiConfigState={loading:false,deployment:resolved,at:Date.now()};
    cached=next;
    return next;
  }).catch(error=>{
    const next:XiConfigState={loading:false,deployment:walletWorkflowActive()?cached?.deployment:undefined,error:controller.signal.aborted?'Staking configuration timed out. Retry the connection.':publicError(error)};
    cached=next;
    return next;
  }).finally(()=>{
    clearTimeout(timer);
    if(pending===job)pending=undefined;
    notify();
  });
  pending=job;
  return job;
}

export function useXiConfiguration(){
  const [state,setState]=useState<XiConfigState>(()=>cached&&!cached.error&&cached.at!==undefined&&Date.now()-cached.at<CONFIG_TTL_MS?cached:{loading:true});
  const refresh=useCallback(()=>{void loadXiConfiguration(true);},[]);
  useEffect(()=>{
    const sync=()=>{if(cached)setState(cached);};
    listeners.add(sync);
    if(cached&&!cached.error&&cached.at!==undefined&&Date.now()-cached.at<CONFIG_TTL_MS)setState(cached);
    else void loadXiConfiguration(false);
    return()=>{listeners.delete(sync);};
  },[]);
  return {loading:state.loading,deployment:state.deployment,error:state.error,refresh};
}
