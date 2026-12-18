import {useEffect,useRef,useState} from 'react';
import {publicError} from './client';

type Snapshot<T>={key:string;data?:T;error?:string;reading:boolean;observedAt?:number;revision:number};
// hold: while true, polls, revision changes, retries and visibility wake-ups
// are deferred (no read starts); when it clears, one deferred read runs.
type Options<T>={delayMs?:number;pollMs?:number;maxAgeMs?:number;maxFutureMs?:number;observedAt?:(data:T)=>number;problem?:(data:T)=>string|undefined;retryMs?:number;hold?:boolean};
export const retainedReadRequest=(hold:boolean|undefined,deferred:{current:boolean},run:()=>void)=>{if(hold){deferred.current=true;return;}deferred.current=false;run();};
export class InvalidReadResponse extends Error {}
export function useReadExpiry(observedAt:number|undefined,maxAgeMs=120000,maxFutureMs=5000){
 const [,tick]=useState(0),valid=observedAt!==undefined&&Number.isFinite(observedAt),deadline=valid?observedAt+maxAgeMs:undefined;
 useEffect(()=>{if(deadline===undefined||!Number.isFinite(deadline))return;const update=()=>tick(n=>n+1),timer=setTimeout(update,Math.max(1,Math.min(2147483647,deadline-Date.now()+1)));window.addEventListener('focus',update);return()=>{clearTimeout(timer);window.removeEventListener('focus',update);};},[deadline]);
 return observedAt!==undefined&&(!valid||Date.now()>=observedAt+maxAgeMs||observedAt>Date.now()+maxFutureMs);
}

// Public source data can expire before its enclosing response does.
export function useReadDeadline(deadline:number|undefined){
 const [,tick]=useState(0);
 useEffect(()=>{if(deadline===undefined||!Number.isFinite(deadline))return;const update=()=>tick(n=>n+1),timer=setTimeout(update,Math.max(1,Math.min(2147483647,deadline-Date.now()+1)));window.addEventListener('focus',update);return()=>{clearTimeout(timer);window.removeEventListener('focus',update);};},[deadline]);
 return deadline!==undefined&&(!Number.isSafeInteger(deadline)||Date.now()>=deadline);
}
// Display data stays bound to its account, network, contract and input key.
// Refreshes are serialized: a slow read finishes before one queued refresh.
// Errors retain the original observation time, never extending its deadline.
export function useRetainedRead<T>(key:string|undefined,revision:unknown,load:()=>Promise<T>,options:Options<T>={}){
 const [snapshot,setSnapshot]=useState<Snapshot<T>>(),latest=useRef({load,options}),kick=useRef<(()=>void)|undefined>(undefined),requested=useRef({key,revision}),deferred=useRef(false);
 latest.current={load,options};
 const delay=options.delayMs??0,poll=options.pollMs??0;
 useEffect(()=>{
  requested.current={key,revision};if(!key){kick.current=undefined;return;}
  let active=true,running=false,queued=false,failures=0,start:ReturnType<typeof setTimeout>|undefined,retry:ReturnType<typeof setTimeout>|undefined;
  const run=async()=>{
   if(!active)return;if(running){queued=true;return;}running=true;
   do{
    queued=false;setSnapshot(old=>({...(old?.key===key?old:{key,revision:0}),reading:true}));
    const reader=latest.current;let failed=false;
    try{
     const data=await reader.load();if(!active)return;
     const error=reader.options.problem?.(data);failed=!!error;const observedAt=reader.options.observedAt?.(data)??Date.now();
     setSnapshot(old=>error&&old?.key===key&&old.data!==undefined?{...old,error,reading:true}:{key,data,error,reading:true,observedAt,revision:(old?.key===key?old.revision:0)+1});
    }catch(error){failed=true;if(active)setSnapshot(old=>({...((old?.key===key&&!(error instanceof InvalidReadResponse))?old:{key,revision:0}),reading:true,error:publicError(error)}));}
    if(!active)return;
    clearTimeout(retry);
    if(failed&&reader.options.retryMs){const delay=Math.min(30000,reader.options.retryMs*2**Math.min(failures++,4));retry=setTimeout(()=>{if(!document.hidden)request();},delay);}else if(!failed)failures=0;
   }while(active&&queued&&!document.hidden);
   running=false;if(active)setSnapshot(old=>old?.key===key?{...old,reading:false}:old);
  };
  const request=()=>{clearTimeout(retry);if(start){clearTimeout(start);start=undefined;}retainedReadRequest(latest.current.options.hold,deferred,()=>void run());};kick.current=request;
  if(delay)start=setTimeout(request,delay);else request();
  const interval=poll?setInterval(()=>{if(!document.hidden)request();},poll):undefined;
  const visible=()=>{if((poll||queued||latest.current.options.retryMs)&&!document.hidden)request();};document.addEventListener('visibilitychange',visible);
  return()=>{active=false;clearTimeout(start);clearTimeout(retry);clearInterval(interval);document.removeEventListener('visibilitychange',visible);if(kick.current===request)kick.current=undefined;};
 },[key,delay,poll]);
 useEffect(()=>{if(requested.current.key===key&&Object.is(requested.current.revision,revision))return;requested.current={key,revision};kick.current?.();},[key,revision]);
 const hold=!!options.hold;
 useEffect(()=>{if(!hold&&deferred.current)kick.current?.();},[hold]);
 const current=snapshot?.key===key?snapshot:undefined,expired=useReadExpiry(options.maxAgeMs===undefined?undefined:current?.observedAt,options.maxAgeMs,options.maxFutureMs);
 return {data:current?.data,error:current?.error,reading:!!key&&(!current||current.reading),revision:current?.revision??0,expired};
}
