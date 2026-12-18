import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {readFileSync} from 'node:fs';

// A minimal hooks runtime (no DOM library is installed): useState, useRef and
// useEffect with dependency comparison, effects run in order after a render.
const h=vi.hoisted(()=>({cells:[] as any[],effects:[] as ({deps?:unknown[];cleanup?:()=>void}|undefined)[],queue:[] as (()=>void)[],i:0}));
vi.mock('react',()=>({
 useState:(init:unknown)=>{const i=h.i++;if(!(i in h.cells))h.cells[i]={value:typeof init==='function'?(init as ()=>unknown)():init};const cell=h.cells[i];return [cell.value,(next:unknown)=>{cell.value=typeof next==='function'?(next as (v:unknown)=>unknown)(cell.value):next;}];},
 useRef:(init:unknown)=>{const i=h.i++;if(!(i in h.cells))h.cells[i]={current:init};return h.cells[i];},
 useEffect:(run:()=>void|(()=>void),deps?:unknown[])=>{const i=h.i++,prev=h.effects[i];if(!prev||!deps||!prev.deps||deps.length!==prev.deps.length||deps.some((d,k)=>!Object.is(d,prev.deps![k])))h.queue.push(()=>{prev?.cleanup?.();const cleanup=run();h.effects[i]={deps,cleanup:typeof cleanup==='function'?cleanup:undefined};});},
}));
import {useRetainedRead} from '../src/live/use-retained-read';

function render(revision:unknown,hold:boolean,load:()=>Promise<number>,pollMs=30000){
 h.i=0;const out=useRetainedRead('key',revision,load,{pollMs,hold});
 const effects=h.queue.splice(0);for(const run of effects)run();return out;
}
const settle=async()=>{for(let i=0;i<5;i++)await Promise.resolve();};
beforeEach(()=>{
 h.cells=[];h.effects=[];h.queue=[];vi.useFakeTimers();
 vi.stubGlobal('document',{hidden:false,addEventListener(){},removeEventListener(){}});
 vi.stubGlobal('window',{addEventListener(){},removeEventListener(){}});
});
afterEach(()=>{for(const e of h.effects)e?.cleanup?.();vi.useRealTimers();vi.unstubAllGlobals();});

describe('retained reads skip while busy',()=>{
 it('polls every 30 s when not held (baseline)',async()=>{
  const load=vi.fn(async()=>1);render(0,false,load);await settle();expect(load).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(30000);expect(load).toHaveBeenCalledTimes(2);
 });
 it('starts nothing while held, then runs exactly one deferred read when released',async()=>{
  const load=vi.fn(async()=>1);
  render('c1',true,load);await settle();expect(load).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(90000);expect(load).not.toHaveBeenCalled();
  // A confirmation during the workflow changes the revision: still deferred.
  render('c2',true,load);await settle();expect(load).not.toHaveBeenCalled();
  render('c2',false,load);await settle();expect(load).toHaveBeenCalledTimes(1);
  render('c2',false,load);await settle();expect(load).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(30000);expect(load).toHaveBeenCalledTimes(2);
 });
 it('does not run twice when the hold clears together with a new revision',async()=>{
  const load=vi.fn(async()=>1);render('a',true,load);await settle();
  render('b',false,load);await settle();expect(load).toHaveBeenCalledTimes(1);
 });
 it('runs nothing on release if nothing was deferred',async()=>{
  const load=vi.fn(async()=>1);render('a',false,load,0);await settle();expect(load).toHaveBeenCalledTimes(1);
  render('a',true,load,0);await settle();render('a',false,load,0);await settle();expect(load).toHaveBeenCalledTimes(1);
 });
});

it('holds the aXiAERO card while a wallet workflow runs or the shared frame is pending',()=>{
 const view=readFileSync(new URL('../src/live/axiaero-view.tsx',import.meta.url),'utf8');
 expect(view).toContain('useSyncExternalStore(subscribeWalletWorkflow,walletWorkflowActive,walletWorkflowActive)');
 expect(view).toContain("hold:busy||source.mode==='pending'");expect(view).toContain("pollMs:source.mode==='own'?30000:0");
});
