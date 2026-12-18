// Per-caller pacing (website audit 17 Nov 2026, B-H1 and B-M1).
//
// A virtual-time token bucket (GCRA) per caller: `perSecond` units per second
// sustained with a `burst` allowance. A request that would exceed the bucket
// waits in its own invocation (its own timer) for at most `maxQueueMs`; beyond
// that it is refused with PaceExceeded, so the route answers 429 and the
// caller's excess never reaches the shared upstream (0x, the paid RPC lanes).
// Only a number per caller crosses Worker invocations: no promise, queue or
// other I/O object is shared between requests. The state is per isolate (as
// the existing per-IP request limit is), bounded to `maxCallers` keys; idle
// callers go first, then the least recently seen.
export type CallerPace={perSecond:number;burst:number;maxQueueMs:number};
export class PaceExceeded extends Error{
 readonly retryAfterSeconds:number;
 constructor(retryAfterSeconds:number){super('Caller pacing limit reached.');this.retryAfterSeconds=retryAfterSeconds;}
}
type Sleep=(ms:number,signal?:AbortSignal|null)=>Promise<void>;
const sleep:Sleep=(ms,signal)=>new Promise<void>((resolve,reject)=>{
 if(signal?.aborted)return reject(signal.reason??new DOMException('Cancelled','AbortError'));
 const stop=()=>{clearTimeout(timer);reject(signal?.reason??new DOMException('Cancelled','AbortError'));};
 const timer=setTimeout(()=>{signal?.removeEventListener('abort',stop);resolve();},ms);
 signal?.addEventListener('abort',stop,{once:true});
});
export type CallerPacer={reserve:(caller:string,units?:number)=>number;wait:(caller:string,units?:number,signal?:AbortSignal|null)=>Promise<void>;size:()=>number};
export function createCallerPacer(pace:CallerPace,options:{state?:Map<string,number>;now?:()=>number;sleep?:Sleep;maxCallers?:number}={}):CallerPacer{
 if(!(pace.perSecond>0)||!Number.isFinite(pace.perSecond)||!(pace.burst>=1)||!Number.isFinite(pace.burst)||!(pace.maxQueueMs>=0)||!Number.isFinite(pace.maxQueueMs))throw Error('Invalid caller pacing.');
 const state=options.state??new Map<string,number>(),now=options.now??Date.now,wait=options.sleep??sleep,maxCallers=options.maxCallers??5000;
 const interval=1000/pace.perSecond,tolerance=pace.burst*interval;
 function remember(caller:string,tat:number,t:number){
  state.delete(caller);state.set(caller,tat);
  if(state.size<=maxCallers)return;
  for(const [key,value] of state){if(state.size<=maxCallers)break;if(value<=t)state.delete(key);}
  for(const key of state.keys()){if(state.size<=maxCallers)break;state.delete(key);}
 }
 // Returns the milliseconds this caller must wait before its call, after
 // booking the units; throws PaceExceeded (booking nothing) past maxQueueMs.
 function reserve(caller:string,units=1){
  if(!(units>0)||!Number.isFinite(units))throw Error('Invalid pacing units.');
  const t=now(),tat=Math.max(state.get(caller)??t,t),next=tat+units*interval,delay=Math.max(0,next-tolerance-t);
  if(delay>pace.maxQueueMs)throw new PaceExceeded(Math.max(1,Math.ceil((delay-pace.maxQueueMs)/1000)));
  remember(caller,next,t);
  return delay;
 }
 return {reserve,async wait(caller,units=1,signal){const delay=reserve(caller,units);if(delay>0)await wait(delay,signal);},size:()=>state.size};
}
