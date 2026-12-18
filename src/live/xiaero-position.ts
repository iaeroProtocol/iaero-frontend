import {useReadExpiry} from './use-retained-read';
import {useEffect,useRef,useState} from 'react';
import {usePreview} from '../store';
import {publicBaseClient,publicError} from './client';
import {readXiDisplay} from './xiaero-display';
import type {XiDeployment,XiSnapshot} from './xiaero-client';
import type {BaseRegistry} from './types';
import registry from '../../config/base.registry.json';
import {matchingCurrentPositionRead,sameDisplayDeployment} from './current-position-state';

export function useXiPosition(deployment?:XiDeployment,includeLegacy=true){
 const app=usePreview(),live=app.live!,controls=app.liveControls!;
 const [client]=useState(()=>controls.readClient?.()??publicBaseClient());
 const generation=controls.walletGeneration?.()??0,confirmed=live.confirmedHashes?.at(-1);
 const managed=!includeLegacy&&controls.currentPositionsManaged?.()===true,shared=matchingCurrentPositionRead(live,generation),sharedMatches=sameDisplayDeployment(shared?.data?.xiDeployment,deployment),sharedSnapshot=live.chainId===8453&&sharedMatches?shared?.data?.xi:undefined;
 const identity=[live.address?.toLowerCase(),live.chainId,generation].join(':');
 const confirmation=useRef<{identity:string;hash?:string}>({identity});
 if(confirmation.current.identity!==identity)confirmation.current={identity};
 if(confirmed)confirmation.current.hash=confirmed;
 const key=identity+':'+(confirmation.current.hash??'')+':'+(includeLegacy?'with-legacy':'current-only')+':'+(managed?'shared':'individual');
 const [state,setState]=useState<{key:string;deployment?:XiDeployment;snapshot?:XiSnapshot;phase?:'principal'|'full';loading:boolean;error?:string}>({key:'',loading:false});
 useEffect(()=>{
  if(managed)return;
  let current=true,running=false,queued=false;
  const valid=()=>current&&(controls.walletGeneration?.()??0)===generation;
  const run=async()=>{
   if(!deployment||!live.address||live.chainId!==8453||!valid())return;
   if(running){queued=true;return;}running=true;
   do{
    queued=false;
    setState(previous=>previous.key===key&&previous.deployment===deployment?{...previous,loading:true,error:undefined}:{key,deployment,loading:true});
    try{
     const snapshot=await readXiDisplay(client,deployment,live.address,registry.legacy as BaseRegistry['legacy'],principal=>{
      if(valid())setState(previous=>{
       const retained=previous.key===key&&previous.deployment===deployment&&!principal.verificationErrors?.length&&previous.phase==='full'&&previous.snapshot&&Date.now()<previous.snapshot.at+120000;
       return retained?{...previous,loading:true}:{key,deployment,snapshot:principal,phase:'principal',loading:true};
      });
     },{includeLegacy});
     if(valid())setState({key,deployment,snapshot,phase:'full',loading:true});
    }catch(error){if(valid())setState(previous=>{
     return {key,deployment,loading:true,error:publicError(error)};
    });}
   }while(valid()&&queued&&!document.hidden);
   running=false;if(valid())setState(previous=>previous.key===key&&previous.deployment===deployment?{...previous,loading:false}:previous);
  };
  if(deployment&&live.address&&live.chainId===8453)void run();
  else setState({key,deployment,loading:false});
  const tick=()=>{if(!document.hidden)void run();},timer=setInterval(tick,30000);
  document.addEventListener('visibilitychange',tick);
  return()=>{current=false;clearInterval(timer);document.removeEventListener('visibilitychange',tick);};
 },[client,deployment,key,managed]);
 const sameScope=state.key===key&&state.deployment===deployment,expired=useReadExpiry(managed?sharedSnapshot?.at:sameScope?state.snapshot?.at:undefined,120000);
 if(managed)return {key,deployment,snapshot:expired?undefined:sharedSnapshot,loading:!!deployment&&!!live.address&&live.chainId===8453&&(!shared||shared.loading),error:expired?'The last staking observation expired. Refresh to read this position.':shared?.error??shared?.data?.xiError};
 return sameScope?expired?{...state,snapshot:undefined,error:state.error??'The last staking observation expired. Refresh to read this position.'}:state:{key,loading:!!deployment,snapshot:undefined,error:undefined};
}
