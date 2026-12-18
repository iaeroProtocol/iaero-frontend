import {it,expect} from 'vitest';
import type {Address} from 'viem';
import registry from '../config/base.registry.json';
import {readAccount,type AccountBalanceSnapshot,type BaseClient} from '../src/live/client';
import {initialLiveState,emptyWallet,type Bootstrap} from '../src/live/types';
import {observedPrincipal,positionSummary} from '../src/live/position-model';
import {liveValueKey,portfolioRewardValue,valuationSnapshot} from '../src/live/reward-value';
import type {XiSnapshot} from '../src/live/xiaero-client';
const user='0x1111111111111111111111111111111111111111' as Address,epoch=1792627200n;
const deferred=<T,>()=>{let resolve!:(value:T)=>void;return {promise:new Promise<T>(r=>resolve=r),resolve};};
function fixture({hold=false,badBalance=false,badRewards=false,wrongChain=false}={}){
 const gate=deferred<void>(),published=deferred<AccountBalanceSnapshot>(),snapshots:AccountBalanceSnapshot[]=[],calls:any[]=[];
 const balances=new Map([[registry.aero.token.toLowerCase(),11n],[registry.legacy.iAERO.toLowerCase(),12n],[registry.legacy.USDC.toLowerCase(),13000000n],[registry.legacy.LIQ.toLowerCase(),14n],[registry.legacy.epochDistributor.toLowerCase(),15n],[registry.legacy.stiAERO.toLowerCase(),15n]]);
 const client={getChainId:async()=>wrongChain?1:8453,getBlock:async()=>({number:123n,timestamp:epoch+100n}),getBalance:async()=>9n,readContract:async(r:any)=>{
  calls.push(r);const at=r.address.toLowerCase();if(r.functionName==='balanceOf'){if(badBalance&&at===registry.legacy.iAERO.toLowerCase())throw Error('Balance unavailable');return balances.get(at)??0n;}
  if(r.functionName==='sharesOf')return 16n;if(r.functionName==='paused')return false;if(r.functionName==='currentEpoch')return epoch;
  if(r.functionName==='previewUSDCMany')return [[],2000000n];
  if(r.functionName==='previewClaimsForEpoch'){if(hold)await gate.promise;if(badRewards)throw Error('Reward preview unavailable');return r.args[1].map(()=>1n);}
  if(r.functionName==='symbol')return 'USDC';if(r.functionName==='decimals')return 6;throw Error('Unexpected '+r.functionName);
 }} as unknown as BaseClient;
 const boot={registry,rewardTokenAddresses:[registry.legacy.USDC],contracts:{}} as unknown as Bootstrap;
 const onBalances=(snapshot:AccountBalanceSnapshot)=>{snapshots.push(snapshot);published.resolve(snapshot);};
 return {client,boot,gate,published,snapshots,calls,onBalances};
}
it('publishes known balances and principal before held reward history completes',async()=>{
 const f=fixture({hold:true});let finished=false;
 const pending=readAccount(f.client,f.boot,user,'','',f.client,f.onBalances).finally(()=>{finished=true;});
 const snapshot=await f.published.promise;expect(finished).toBe(false);expect(snapshot.wallet).toMatchObject({aero:11n,iaero:12n,usdc:13000000n,liq:14n,legacyStake:15n});expect(snapshot.oldAutoShares).toBe(16n);expect(snapshot.legacyReceipts).toBe(15n);expect(snapshot.legacyPaused).toBe(false);expect(snapshot.known).toEqual({aero:true,iaero:true,usdc:true,liq:true,legacyStake:true});expect(snapshot.readAt).toBe(Number(epoch+100n));
 f.gate.resolve();const full=await pending;expect(full.rewards.length).toBeGreaterThan(0);expect(full.known.legacyRewards).toBe(true);expect(f.snapshots).toHaveLength(1);expect('legacyRewards' in snapshot.wallet).toBe(false);expect('legacyRewards' in snapshot.known).toBe(false);expect(f.calls.every(r=>r.blockNumber===123n||['symbol','decimals'].includes(r.functionName))).toBe(true);
});
it('does not mark a failed liquid balance known while publishing successful fields',async()=>{
 const f=fixture({badBalance:true});await readAccount(f.client,f.boot,user,'','',f.client,f.onBalances);const snapshot=f.snapshots[0];expect(snapshot.known.iaero).toBe(false);expect(snapshot.known.usdc).toBe(true);expect(snapshot.known.legacyStake).toBe(true);expect(snapshot.errors).toContain('iaero wallet balance could not be read.');
});
it('keeps published balances intact when reward previews fail',async()=>{
 const f=fixture({badRewards:true});const full=await readAccount(f.client,f.boot,user,'','',f.client,f.onBalances);expect(full.rewardReadErrors).toBeGreaterThan(0);expect(full.known.legacyRewards).toBeUndefined();expect(f.snapshots[0].wallet.iaero).toBe(12n);expect(full.wallet.iaero).toBe(12n);expect(f.snapshots[0].known.iaero).toBe(true);
});
it('does not publish balances from a read connection on the wrong chain',async()=>{
 const f=fixture({wrongChain:true});await expect(readAccount(f.client,f.boot,user,'','',f.client,f.onBalances)).rejects.toThrow('not on Base');expect(f.snapshots).toEqual([]);expect(f.calls).toEqual([]);
});
it('uses completed common balances while the full staking read is still pending',()=>{
 const live={...initialLiveState(),known:{iaero:true,legacyStake:true},oldAutoShares:3n,readAt:100};const wallet={...emptyWallet(),iaero:100n,legacyStake:20n};expect(observedPrincipal(live,wallet)).toEqual({liquid:100n,legacy:20n,auto:3n});expect(positionSummary(live,wallet,{enabled:true})).toMatchObject({total:123n,complete:false});
});
it('chooses the later available observation without double-counting shared assets',()=>{
 const live={...initialLiveState(),known:{iaero:true,legacyStake:true},oldAutoShares:3n,readAt:100},wallet={...emptyWallet(),iaero:100n,legacyStake:20n};const snapshot={iaero:200n,legacyPrincipal:30n,legacyAutoShares:4n,xi:1n,axiPrincipal:2n,timestamp:90} as XiSnapshot;
 expect(observedPrincipal(live,wallet,snapshot)).toEqual({liquid:100n,legacy:20n,auto:3n});expect(positionSummary(live,wallet,{enabled:true,snapshot})).toMatchObject({total:237n,complete:true});expect(positionSummary(live,wallet,{enabled:true,snapshot:{...snapshot,timestamp:110}})).toMatchObject({total:237n,complete:true});
 expect(observedPrincipal({...live,known:{},oldAutoShares:undefined},wallet,{...snapshot,timestamp:110})).toEqual({liquid:200n,legacy:30n,auto:4n});expect(observedPrincipal({...live,known:{},oldAutoShares:undefined},wallet,snapshot)).toEqual({liquid:undefined,legacy:undefined,auto:undefined});expect(observedPrincipal({...live,known:{},oldAutoShares:undefined},wallet)).toEqual({liquid:undefined,legacy:undefined,auto:undefined});
});
it('does not turn an unfinished empty reward read into a known zero estimate',()=>{
 const live={...initialLiveState(),address:user,chainId:8453,readAt:100,rewardsLoading:true,oldAutoEarned:0n};const data=valuationSnapshot(liveValueKey(live),[],{},false);expect(portfolioRewardValue({...live,rewardValuation:data})).toMatchObject({valueWad:null,partial:true});expect(portfolioRewardValue({...live,rewardsLoading:false,rewardValuation:data})).toMatchObject({valueWad:0n,partial:false});
});
