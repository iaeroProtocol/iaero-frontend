import {expect,it,vi} from 'vitest';
import {readWalletDisplay,walletDisplayValue,walletDisplayDeadline,type WalletDisplaySnapshot} from '../src/live/wallet-display';
import type {BaseClient} from '../src/live/client';
import {initialLiveState,emptyWallet,liveReason} from '../src/live/types';
import {observedPrincipal,positionSummary} from '../src/live/position-model';
import type {Address} from 'viem';
import registry from '../config/base.registry.json';
const user='0x1111111111111111111111111111111111111111' as Address,other='0x2222222222222222222222222222222222222222' as Address;
const hash='0x'+'ab'.repeat(32),block=()=>({number:123n,hash,timestamp:BigInt(Math.floor(Date.now()/1000))});
function fixture({chain=8453,fail='',bad='',reorg=false}={}){
 const header=block(),readContract=vi.fn(async({address}:any)=>{const field=Object.entries({aero:registry.aero.token,iaero:registry.legacy.iAERO,usdc:registry.legacy.USDC,liq:registry.legacy.LIQ}).find(([,a])=>a===address)?.[0];if(fail==='all'||fail===field)throw Error('read unavailable');return bad===field?-1n:12n;});
 const client={getChainId:vi.fn(async()=>chain),getBlock:vi.fn(async(request?:any)=>request&&reorg?{...header,hash:'0x'+'cd'.repeat(32)}:header),getBalance:vi.fn(async()=>{if(fail==='all')throw Error('read unavailable');return 3n;}),readContract} as unknown as BaseClient;
 return {client,header,readContract};
}
const preview=():WalletDisplaySnapshot=>({address:user,walletChain:8453,block:123n,blockHash:hash as any,timestamp:Math.floor(Date.now()/1000),at:Date.now(),amounts:{aero:11n,iaero:12n,usdc:13n,liq:14n,eth:3n}});
it('reads liquid balances without a Bootstrap and pins all getters to one verified Base header',async()=>{
 const f=fixture(),p=await readWalletDisplay(f.client,user);expect(p.amounts).toEqual({aero:12n,iaero:12n,usdc:12n,liq:12n,eth:3n});expect(p.block).toBe(123n);
 expect(f.readContract).toHaveBeenCalledTimes(4);for(const [call] of f.readContract.mock.calls){expect(call.args).toEqual([user]);expect(call.blockNumber).toBe(123n);expect(call.functionName).toBe('balanceOf');}
 expect(f.client.getBalance).toHaveBeenCalledWith({address:user,blockNumber:123n});expect(f.client.getBlock).toHaveBeenLastCalledWith({blockNumber:123n});
});
it('keeps failed or invalid token balances unknown while preserving successful fields',async()=>{
 const p=await readWalletDisplay(fixture({fail:'iaero',bad:'liq'}).client,user);expect(p.amounts.iaero).toBeUndefined();expect(p.amounts.liq).toBeUndefined();expect(p.amounts.usdc).toBe(12n);
});
it('does not cache an all-failed display observation',async()=>{await expect(readWalletDisplay(fixture({fail:'all'}).client,user)).rejects.toThrow('unavailable');});
it('rejects a wrong-chain read before any balance getter',async()=>{const f=fixture({chain:1});await expect(readWalletDisplay(f.client,user)).rejects.toThrow('not on Base');expect(f.readContract).not.toHaveBeenCalled();});
it('rejects changed block identity after the read',async()=>{await expect(readWalletDisplay(fixture({reorg:true}).client,user)).rejects.toThrow('snapshot changed');});
it.each(['old','future','no-hash','zero-hash'])('rejects an unavailable or stale display header (%s)',async kind=>{
 const f=fixture(),header={...f.header,...(kind==='old'?{timestamp:f.header.timestamp-121n}:kind==='future'?{timestamp:f.header.timestamp+61n}:kind==='no-hash'?{hash:null}:{hash:'0x'+'00'.repeat(32)})};
 (f.client.getBlock as any).mockResolvedValue(header);await expect(readWalletDisplay(f.client,user)).rejects.toThrow('header');expect(f.readContract).not.toHaveBeenCalled();
});
it('shows preview balances without setting any authorization flag, full timestamp, rewards or staking state',()=>{
 const p=preview(),live={...initialLiveState(),address:user,chainId:8453,walletPreview:p},wallet=emptyWallet();
 expect(walletDisplayValue(live,wallet,'iaero')).toBe(12n);expect(walletDisplayValue(live,wallet,'eth')).toBe(3n);expect(walletDisplayValue(live,wallet,'legacyStake')).toBeUndefined();
 expect(observedPrincipal(live,wallet)).toEqual({liquid:12n,legacy:undefined,auto:undefined});expect(positionSummary(live,wallet,{enabled:true})).toMatchObject({total:12n,complete:false});
 expect(live.boot).toBeUndefined();expect(live.readAt).toBeUndefined();expect(live.known).toEqual({});expect(wallet.iaero).toBe(0n);expect(live.rewards).toEqual([]);
 expect(liveReason('legacyStake',live,true)).toBe('Legacy staking is retired for new deposits. Use xiAERO or aXiAERO in new staking.');
});
it('prefers the full coherent balance after it becomes available, including a known zero',()=>{
 const live={...initialLiveState(),address:user,chainId:8453,walletPreview:preview(),known:{iaero:true},ethBalance:0n};
 expect(walletDisplayValue(live,emptyWallet(),'iaero')).toBe(0n);expect(walletDisplayValue(live,emptyWallet(),'eth')).toBe(0n);
});
it('refuses preview balances after account, network or confirmation scope changes',()=>{
 const live={...initialLiveState(),address:user,chainId:8453,walletPreview:preview()},wallet=emptyWallet();
 for(const changed of [{...live,address:other},{...live,address:undefined},{...live,chainId:42161},{...live,confirmedHashes:['0x'+'12'.repeat(32)] as any}])expect(walletDisplayValue(changed,wallet,'usdc')).toBeUndefined();
});
it('expires a preview without extending its timestamp on access',()=>{
 const p=preview(),live={...initialLiveState(),address:user,chainId:8453,walletPreview:p},wallet=emptyWallet();
 expect(walletDisplayValue(live,wallet,'usdc',walletDisplayDeadline(p)-1)).toBe(13n);expect(walletDisplayValue(live,wallet,'usdc',walletDisplayDeadline(p))).toBeUndefined();expect(walletDisplayValue(live,wallet,'usdc',p.at-5001)).toBeUndefined();expect(p.at).toBe(live.walletPreview.at);
});
it('does not invent zero for an unread preview field',()=>{
 const p={...preview(),amounts:{usdc:0n}},live={...initialLiveState(),address:user,chainId:8453,walletPreview:p};
 expect(walletDisplayValue(live,emptyWallet(),'usdc')).toBe(0n);expect(walletDisplayValue(live,emptyWallet(),'iaero')).toBeUndefined();
});

it('never adds an older liquid preview to principal from a later common observation',()=>{
 const p={...preview(),amounts:{iaero:100n}},live={...initialLiveState(),address:user,chainId:8453,walletPreview:p,readAt:p.timestamp+1,known:{iaero:false,legacyStake:true},oldAutoShares:0n},wallet={...emptyWallet(),legacyStake:100n};
 expect(positionSummary(live,wallet,{enabled:true})).toMatchObject({total:100n,complete:false});
 const failed={...live,known:{},oldAutoShares:undefined};
 expect(positionSummary(failed,wallet,{enabled:true})).toMatchObject({total:undefined,complete:false});
});

it('caps preview lifetime by both chain observation time and local read time',()=>{
 const p={...preview(),timestamp:Math.floor(Date.now()/1000)-119},live={...initialLiveState(),address:user,chainId:8453,walletPreview:p};
 expect(walletDisplayValue(live,emptyWallet(),'usdc',walletDisplayDeadline(p)-1)).toBe(13n);
 expect(walletDisplayValue(live,emptyWallet(),'usdc',walletDisplayDeadline(p))).toBeUndefined();
 expect(walletDisplayDeadline(p)-p.at).toBeLessThanOrEqual(1000);
});
it('stops using a cold preview once the common balance cohort has arrived, even if a field failed',()=>{
 const live={...initialLiveState(),address:user,chainId:8453,walletPreview:preview(),readAt:Math.floor(Date.now()/1000),known:{iaero:false}};
 expect(walletDisplayValue(live,emptyWallet(),'iaero')).toBeUndefined();
});
