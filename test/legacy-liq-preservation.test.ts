import {afterEach,describe,expect,it,vi} from 'vitest';
import {getAddress,type Address} from 'viem';
import raw from '../config/base.registry.json';
import {executeLiq} from '../src/live/liq';
import {fetchLegacyRewardRecord,verifyLegacyRewardRecord,LEGACY_LIQ} from '../src/live/legacy-liq-preservation';
const user=getAddress('0xbc233965708251f4ec7a48fe7062e02364133279'),anon=getAddress('0x79bbf4508b1391af3a0f4b30bb5fc4aa9ab0e07c'),dgld=getAddress('0xd02f50e1017f493ffffa70c8fcf09e349e11d6c9');
const hash=('0x'+'ab'.repeat(32)) as `0x${string}`,ledger='cd'.repeat(32),stake=1_500_000n*10n**18n;
const body=()=>({version:1,enabled:true,chainId:8453,distributor:LEGACY_LIQ,funded:false,snapshotBlock:'100',snapshotBlockHash:hash,cutoverTx:hash,ledgerSHA256:ledger,coveredTokens:[anon],wallets:{[user.toLowerCase()]:{account:user,rewards:[{token:anon,symbol:'Anon',fairUnpaidFloorRaw:'625400146596998086',alreadyClaimedRaw:'0',currentLegacyPendingRaw:'997149167842500000'}]}}});
const ack=()=>({account:user,ledgerSHA256:ledger,snapshotBlock:'100',snapshotBlockHash:hash});
function fixture(){
 const value:any=body();const fetcher=vi.fn(async()=>({ok:true,json:async()=>value}));vi.stubGlobal('fetch',fetcher);
 const client={getBlock:vi.fn(async()=>({number:200n,timestamp:1000n,hash})),readContract:vi.fn(async({functionName:fn}:any)=>{
  if(fn==='maxTotalStaked')return 1n;if(fn==='tokenExists'||fn==='paused')return false;
  if(fn==='getPendingRewards')return [[],[]];if(fn==='balanceOf')return stake;if(fn==='unlockTime')return 0n;
  if(fn==='totalLIQStaked'||fn==='maxStakePerUser')return stake*2n;if(fn==='PRECISION')return 10n**18n;
  if(fn==='accRewardPerShare')return 664766111895n;if(fn==='rewardDebt'||fn==='creditOf')return 0n;
  throw Error(fn);
 })} as any;
 const send=vi.fn(async()=>hash),boot={registry:raw,liqStakingReady:true};
 const action={kind:'liqWithdraw',amount:stake,rewardLegs:[{token:anon}],legacyRewardRecord:ack()} as any;
 return {value,fetcher,client,send,action,context:{client,state:{boot,address:user}} as any};
}
afterEach(()=>vi.unstubAllGlobals());
describe('legacy principal withdrawal with separately preserved rewards',()=>{
 it('retains the fair 0.6254 ANON record separately from the 0.9971 phantom pending amount',async()=>{const f=fixture(),r=await fetchLegacyRewardRecord(f.client,user);expect(r?.funded).toBe(false);expect(r?.rewards[0].fairUnpaidFloorRaw).toBe('625400146596998086');expect(r?.rewards[0].currentLegacyPendingRaw).toBe('997149167842500000');});
 it('sends only the principal withdrawal after account, record, freeze and retirement checks',async()=>{const f=fixture();await executeLiq(f.context,f.action,f.send);expect(f.send).toHaveBeenCalledExactlyOnceWith(raw.liqStaking.distributor,expect.anything(),'unstake',[stake]);expect(f.client.readContract.mock.calls.some(([r]:any)=>r.functionName==='tokenExists')).toBe(true);});
 it('keeps the prior retired-reward protection without acknowledgement',async()=>{const f=fixture();delete f.action.legacyRewardRecord;await expect(executeLiq(f.context,f.action,f.send)).rejects.toThrow('retired-token');expect(f.send).not.toHaveBeenCalled();});
 it('never waives the retired-reward guard for a new stake',async()=>{const f=fixture();f.action.kind='liqStake';await expect(executeLiq(f.context,f.action,f.send)).rejects.toThrow('retired-token');expect(f.send).not.toHaveBeenCalled();});
 it('does not use a disabled record',async()=>{const f=fixture();f.value.enabled=false;expect(await fetchLegacyRewardRecord(f.client,user)).toBeUndefined();await expect(executeLiq(f.context,f.action,f.send)).rejects.toThrow('record changed');expect(f.send).not.toHaveBeenCalled();});
 it('rejects a record whose canonical snapshot changed',async()=>{const f=fixture();f.client.getBlock.mockResolvedValue({number:100n,timestamp:1000n,hash:'0x'+'11'.repeat(32)});await expect(executeLiq(f.context,f.action,f.send)).rejects.toThrow('canonical');expect(f.send).not.toHaveBeenCalled();});
 it('requires reviewing a changed ledger again',async()=>{const f=fixture();f.value.ledgerSHA256='11'.repeat(32);await expect(executeLiq(f.context,f.action,f.send)).rejects.toThrow('record changed');expect(f.send).not.toHaveBeenCalled();});
 it('rejects another wallet or pool',async()=>{const f=fixture();await expect(verifyLegacyRewardRecord(f.client,user,LEGACY_LIQ,{...ack(),account:getAddress('0x'+'11'.repeat(20))},[anon])).rejects.toThrow('another wallet');await expect(verifyLegacyRewardRecord(f.client,user,anon,ack(),[anon])).rejects.toThrow('another wallet');});
 it('does not waive an uncovered retired token',async()=>{const f=fixture();await expect(verifyLegacyRewardRecord(f.client,user,LEGACY_LIQ,ack(),[dgld])).rejects.toThrow('not covered');});
 it('rejects an unexecuted freeze',async()=>{const f=fixture(),read=f.client.readContract.getMockImplementation();f.client.readContract.mockImplementation((r:any)=>r.functionName==='maxTotalStaked'?100n:read(r));await expect(executeLiq(f.context,f.action,f.send)).rejects.toThrow('cutover');expect(f.send).not.toHaveBeenCalled();});
 it('rejects a token that is active or has been re-added',async()=>{const f=fixture(),read=f.client.readContract.getMockImplementation();f.client.readContract.mockImplementation((r:any)=>r.functionName==='tokenExists'?true:read(r));await expect(executeLiq(f.context,f.action,f.send)).rejects.toThrow('still active');expect(f.send).not.toHaveBeenCalled();});
 it('fails closed on an unavailable record',async()=>{const f=fixture();f.fetcher.mockResolvedValue({ok:false} as any);await expect(executeLiq(f.context,f.action,f.send)).rejects.toThrow('unavailable');expect(f.send).not.toHaveBeenCalled();});
 it('rejects unknown coverage and invalid amounts',async()=>{const f=fixture();f.value.coveredTokens=[getAddress('0x'+'12'.repeat(20))];await expect(fetchLegacyRewardRecord(f.client,user)).rejects.toThrow('invalid');f.value.coveredTokens=[anon];f.value.wallets[user.toLowerCase()].rewards[0].fairUnpaidFloorRaw='-1';await expect(fetchLegacyRewardRecord(f.client,user)).rejects.toThrow('invalid');});
});
