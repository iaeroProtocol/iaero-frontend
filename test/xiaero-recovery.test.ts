import { afterEach, describe, expect, it, vi } from 'vitest';
import {walletSender} from '../src/protocol/streamingClient';
import {pendingTransaction,reviewPendingTransaction,trackBrowserTransaction} from '../src/protocol/pendingTransaction';
import { encodeAbiParameters, encodeEventTopics, keccak256, maxUint256, type Address, type Hash } from 'viem';
import { executeXi, parseXiDeployment, readXi, reviewXi, verifyXiDeployment, XI_ABI, type XiDeployment } from '../src/live/xiaero-client';
const a = (n: number) => ('0x' + n.toString(16).padStart(40, '0')) as Address, u = 10n ** 18n, user = a(100), code = '0x6001', hash = ('0x' + 'cc'.repeat(32)) as Hash;
function setup() {
    const names = ['core', 'vault', 'converter', 'policy', 'oracle', 'iAERO', 'USDC', 'owner'] as const;
    const d = { version: 1, enabled: true, chainId: 8453, ...Object.fromEntries(names.map((n, i) => [n, a(i + 1)])), codeHashes: Object.fromEntries(names.slice(0, 7).map(n => [n, keccak256(code)])) } as XiDeployment;
    const s = { iaero: 100n * u, xi: 20n * u, axi: 10n * u, usdc: 100000000n, cash: 5000000n, exitCash: 1000000n, topup: 2000000n, minimum: 5n * u, paused: false, rewardDown: false, usdcDown: false, bootstrap: false, code, chain: 8453, reorg: false };
    const allowances = new Map<string, bigint>(), writes: any[] = [], receipts = new Map<string, any>();
    const client: any = { getChainId: async () => s.chain, getBytecode: async () => s.code, getBlock: vi.fn(async (r: any) => ({ number: 123n, hash: r?.blockNumber && s.reorg ? '0xchanged' : hash })), getTransactionReceipt: async (r: any) => receipts.get(r.hash), readContract: vi.fn(async (r: any) => {
            const at = r.address.toLowerCase(), fn = r.functionName;
            if (fn === 'owner')
                return d.owner;
            if (fn === 'bootstrap')
                return s.bootstrap;
            if (fn === 'stakingToken')
                return d.iAERO;
            if (fn === 'rewardToken' || fn === 'USDC')
                return d.USDC;
            if (fn === 'stream' || fn === 'receipt' || fn === 'staking')
                return d.core;
            if (fn === 'swapPolicy')
                return d.policy;
            if (fn === 'underlyingOracle')
                return d.oracle;
            if (at === d.USDC && s.usdcDown)
                throw Error('USDC unavailable');
            if (fn === 'decimals')
                return at === d.USDC ? 6 : 18;
            if (fn === 'paused')
                return s.paused;
            if (fn === 'balanceOf')
                return at === d.iAERO ? s.iaero : at === d.core ? s.xi : at === d.vault ? s.axi : s.usdc;
            if (fn === 'earned') {
                if (s.rewardDown)
                    throw Error('Reward unavailable');
                return s.cash;
            }
            if (fn === 'claimableUSDC')
                return s.exitCash;
            if (fn === 'allowance')
                return allowances.get(at + ':' + r.args[1]) ?? 0n;
            if (fn === 'previewWrapUSDC')
                return s.topup;
            if (fn === 'previewWrap')
                return s.minimum;
            if (fn === 'previewRedeem')
                return [2n * r.args[0], s.topup];
            throw Error('Unexpected ' + fn);
        }) };
    const send = vi.fn(async (address: Address, _abi: any, fn: string, args: readonly any[] = []) => {
        const h = ('0x' + (writes.length + 1).toString(16).padStart(64, '0')) as Hash;
        writes.push({ address, fn, args });
        if (fn === 'approve')
            allowances.set(address + ':' + args[0], args[1]);
        if (fn === 'stake') {
            s.iaero -= args[0];
            s.xi += args[0];
            receipts.set(h, { logs: [{ address: d.core, topics: encodeEventTopics({ abi: XI_ABI, eventName: 'Staked', args: { user } }), data: encodeAbiParameters([{ type: 'uint256' }], [args[0]]) }] });
        }
        if (fn === 'wrap') {
            s.xi -= args[0];
            s.axi += s.minimum;
        }
        return h;
    });
    return { d, s, client, send, writes, allowances, review: (kind: any, amount = 10n * u, source: any = 'iaero') => reviewXi(client, d, user, kind, amount, source) };
}


import {xiWorkflowScope} from '../src/live/xiaero-workflow';
// Fixture adapted from the sealed audit reproduction; assertions below verify remediation.
afterEach(()=>vi.unstubAllGlobals());
function browserState(){
 const values=new Map<string,string>();
 vi.stubGlobal('window',{localStorage:{getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>values.set(k,v),removeItem:(k:string)=>values.delete(k)},dispatchEvent:()=>true});
 vi.stubGlobal('navigator',{locks:{request:async(_key:string,_options:unknown,fn:any)=>fn({name:'synthetic-lock'})}});
 return values;
}
function guarded(f:ReturnType<typeof setup>){
 const writes:string[]=[];
 f.client.simulateContract=async(request:any)=>({request});
 f.client.waitForTransactionReceipt=async()=>({status:'success',transactionHash:hash});
 const send=walletSender(f.client,async(request:any)=>{writes.push(request.functionName);return hash;},{chainId:8453} as any,user,async()=>user);
 return {send,writes};
}
async function interrupted(f:ReturnType<typeof setup>,known=false,replaced=false){
 await expect(trackBrowserTransaction(f.client,{chainId:8453,user,to:f.d.core,action:'stake'},async journal=>{if(known)journal.broadcast(hash);if(replaced)journal.replaced();throw Error('Interrupted wallet');})).rejects.toThrow('Interrupted');
 return pendingTransaction(8453,user)!;
}
describe('STK2-L01 recovery uses the existing conservative journal',()=>{
 it('preserves an ambiguous attempt through refresh and reviews until explicit resolution, then permits a fresh withdrawal',async()=>{
  browserState();const f=setup(),g=guarded(f),p=await interrupted(f);
  for(const kind of ['stake','withdraw'] as const){await readXi(f.client,f.d,user);await expect(executeXi(f.client,await f.review(kind),g.send,()=>true)).rejects.toThrow('previous transaction is unresolved');}
  expect(g.writes).toEqual([]);expect(pendingTransaction(8453,user)?.attempt).toBe(p.attempt);
  await reviewPendingTransaction(f.client,8453,user,true,{attempt:p.attempt,current:()=>true});
  await executeXi(f.client,await f.review('withdraw'),g.send,()=>true);expect(g.writes).toEqual(['withdraw']);
 });
 it.each(['success','reverted'])('clears only the exact known terminal %s receipt without a wallet write',async status=>{
  browserState();const f=setup(),g=guarded(f),p=await interrupted(f,true);
  f.client.getTransactionReceipt=async()=>({status,transactionHash:hash});
  await reviewPendingTransaction(f.client,8453,user,false,{attempt:p.attempt,current:()=>true});
  expect(pendingTransaction(8453,user)).toBeNull();expect(g.writes).toEqual([]);
 });
 it.each(['unknown','nonterminal','wrong hash','replaced'])('retains %s requests without explicit wallet activity confirmation',async kind=>{
  browserState();const f=setup(),g=guarded(f),p=await interrupted(f,kind!=='unknown',kind==='replaced');
  f.client.getTransactionReceipt=async()=>({status:kind==='nonterminal'?'pending':'success',transactionHash:kind==='wrong hash'?a(20):hash});
  await expect(reviewPendingTransaction(f.client,8453,user,false,{attempt:p.attempt,current:()=>true})).rejects.toThrow('No exact final receipt');
  expect(pendingTransaction(8453,user)?.attempt).toBe(p.attempt);expect(g.writes).toEqual([]);
 });
 it('does not apply a previous acknowledgement to a different saved attempt',async()=>{
  browserState();const f=setup(),old=await interrupted(f);
  await reviewPendingTransaction(f.client,8453,user,true);
  const next=await interrupted(f);
  await expect(reviewPendingTransaction(f.client,8453,user,true,{attempt:old.attempt,current:()=>true})).rejects.toThrow('pending transaction changed');
  expect(pendingTransaction(8453,user)?.attempt).toBe(next.attempt);
 });
 it('does not clear a receipt after its wallet review was invalidated during the read',async()=>{
  browserState();const f=setup(),p=await interrupted(f,true);let release!:(value:any)=>void,current=true;
  f.client.getTransactionReceipt=()=>new Promise(r=>{release=r;});
  const run=reviewPendingTransaction(f.client,8453,user,false,{attempt:p.attempt,current:()=>current});
  await Promise.resolve();await Promise.resolve();current=false;release({status:'success',transactionHash:hash});
  await expect(run).rejects.toThrow('wallet review changed');expect(pendingTransaction(8453,user)?.attempt).toBe(p.attempt);
 });
 it('clears an explicit wallet rejection instead of inventing a pending transaction',async()=>{
  browserState();const f=setup();
  await expect(trackBrowserTransaction(f.client,{chainId:8453,user,to:f.d.core,action:'stake'},async()=>{throw Object.assign(Error('User rejected'),{code:4001});})).rejects.toThrow('rejected');
  expect(pendingTransaction(8453,user)).toBeNull();
 });
 it('retains a real sender replacement callback and requires explicit resolution before a fresh action',async()=>{
  browserState();const f=setup(),g=guarded(f);
  f.client.waitForTransactionReceipt=async(request:any)=>{request.onReplaced?.({reason:'repriced'});return {status:'success',transactionHash:hash};};
  await expect(executeXi(f.client,await f.review('stake'),g.send,()=>true)).rejects.toThrow(/replaced|changed/i);
  const p=pendingTransaction(8453,user)!;expect(p).toMatchObject({hash,replaced:true});expect(g.writes).toEqual(['approve']);
  f.client.getTransactionReceipt=async()=>({status:'success',transactionHash:hash});
  await expect(reviewPendingTransaction(f.client,8453,user,false,{attempt:p.attempt,current:()=>true})).rejects.toThrow('No exact final receipt');
  await reviewPendingTransaction(f.client,8453,user,true,{attempt:p.attempt,current:()=>true});
  f.client.waitForTransactionReceipt=async()=>({status:'success',transactionHash:hash});
  await executeXi(f.client,await f.review('withdraw'),g.send,()=>true);expect(g.writes).toEqual(['approve','withdraw']);
 });
});
describe('STK2-L02 permanent workflow invalidation',()=>{
 it.each(['wallet','chain','deployment','unmount'] as const)('stops after approval across %s changes and requires a new review',async kind=>{
  const f=setup(),scope=xiWorkflowScope(),provider={};const parts=[user,8453,f.d,provider];scope.observe(parts);const lease=scope.capture(),onStep=vi.fn();
  const send=vi.fn(async(address:Address,abi:any,fn:string,args:readonly any[]=[])=>{
   const h=await f.send(address,abi,fn,args);
   if(fn==='approve'){
    if(kind==='wallet'){scope.observe([a(101),8453,f.d,provider]);scope.observe(parts);}
    if(kind==='chain'){scope.observe([user,1,f.d,provider]);scope.observe(parts);}
    if(kind==='deployment'){scope.observe([user,8453,{...f.d},provider]);scope.observe(parts);}
    if(kind==='unmount')scope.invalidate();
   }
   return h;
  });
  const old=await f.review('stake');await expect(executeXi(f.client,old,send,lease.current,onStep)).rejects.toThrow('Wallet or review changed');
  expect(f.writes.map(w=>w.fn)).toEqual(['approve']);expect(onStep).not.toHaveBeenCalled();expect(lease.current()).toBe(false);
  const fresh=scope.capture();await executeXi(f.client,await f.review('stake'),f.send,fresh.current);expect(f.writes.map(w=>w.fn)).toEqual(['approve','stake']);
 });
 it('checks the provider generation even before React renders the changed identity',async()=>{
  const f=setup(),scope=xiWorkflowScope();let generation=1;scope.observe([user,8453]);const captured=generation,lease=scope.capture(()=>generation===captured);
  const send=vi.fn(async(address:Address,abi:any,fn:string,args:readonly any[]=[])=>{const h=await f.send(address,abi,fn,args);if(fn==='approve')generation+=2;return h;});
  await expect(executeXi(f.client,await f.review('stake'),send,lease.current)).rejects.toThrow('Wallet or review changed');expect(f.writes.map(w=>w.fn)).toEqual(['approve']);
 });
 it('cancels an accepted review without invalidating a later independent review',()=>{const scope=xiWorkflowScope();scope.observe([user,8453]);const old=scope.capture();old.cancel();const fresh=scope.capture();expect(old.current()).toBe(false);expect(fresh.current()).toBe(true);});
});
