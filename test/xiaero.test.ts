import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, keccak256, maxUint256, type Address, type Hash } from 'viem';
import {assertMigrationReady,readMigrationPositions} from '../src/live/migration-ready';
import { executeXi, parseXiDeployment, readXi, reviewXi, verifyXiDeployment, XI_ABI, type XiDeployment } from '../src/live/xiaero-client';
const a = (n: number) => ('0x' + n.toString(16).padStart(40, '0')) as Address, u = 10n ** 18n, user = a(100), code = '0x6001', hash = ('0x' + 'cc'.repeat(32)) as Hash;
function setup() {
    const names = ['core', 'vault', 'converter', 'policy', 'oracle', 'iAERO', 'USDC', 'owner'] as const;
    const d = { version: 1, enabled: true, chainId: 8453, ...Object.fromEntries(names.map((n, i) => [n, a(i + 1)])), codeHashes: Object.fromEntries(names.slice(0, 7).map(n => [n, keccak256(code)])) } as XiDeployment;
    const s = { iaero: 100n * u, xi: 20n * u, axi: 10n * u, usdc: 100000000n, cash: 5000000n, exitCash: 1000000n, topup: 2000000n, minimum: 5n * u, paused: false, rewardDown: false, usdcDown: false, bootstrap: false, code, chain: 8453, reorg: false };
    const allowances = new Map<string, bigint>(), writes: any[] = [], receipts = new Map<string, any>();
    const client: any = { getChainId: async () => s.chain, getBytecode: async () => s.code, getBlock: vi.fn(async (r: any) => ({ number: 123n, timestamp: BigInt(Date.parse('2026-11-05T00:02:00Z')/1000), hash: r?.blockNumber && s.reorg ? '0xchanged' : hash })), getTransactionReceipt: async (r: any) => receipts.get(r.hash), readContract: vi.fn(async (r: any) => {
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
afterEach(() => vi.useRealTimers());
describe('compounding economics throughout a reviewed workflow',()=>{
    for(const source of ['iaero','xi'] as const){
        it.each(['cash ceiling','share minimum','USDC balance','cash quote unavailable','share quote unavailable'])('refuses %s before moving principal from '+source,async fault=>{
            const f=setup(),r=await f.review('compoundDeposit',10n*u,source),read=f.client.readContract.getMockImplementation();
            if(fault==='cash ceiling')f.s.topup=r.cash+1n;
            if(fault==='share minimum')f.s.minimum=r.minimum-1n;
            if(fault==='USDC balance')f.s.usdc=f.s.topup-1n;
            if(fault.endsWith('unavailable'))f.client.readContract.mockImplementation((q:any)=>q.functionName===(fault.startsWith('cash')?'previewWrapUSDC':'previewWrap')?Promise.reject(Error('Quote unavailable')):read(q));
            await expect(executeXi(f.client,r,f.send,()=>true)).rejects.toThrow();
            expect(f.send).not.toHaveBeenCalled();expect(f.s.iaero).toBe(100n*u);expect(f.s.xi).toBe(20n*u);
        });
        it('accepts a wallet covering actual USDC but below the optional ceiling from '+source,async()=>{
            const f=setup(),r=await f.review('compoundDeposit',10n*u,source);f.s.usdc=(f.s.topup+r.cash)/2n;
            expect(f.s.usdc).toBeLessThan(r.cash);expect(f.s.usdc).toBeGreaterThanOrEqual(f.s.topup);
            await executeXi(f.client,r,f.send,()=>true);
            expect(f.writes.find(w=>w.fn==='wrap')!.args).toEqual([r.amount,r.cash,r.minimum,user]);
            expect(f.writes.find(w=>w.fn==='approve'&&w.address===f.d.USDC)!.args[1]).toBe(maxUint256);
        });
        it('allows zero current USDC contribution after a basket change from '+source,async()=>{
            const f=setup(),r=await f.review('compoundDeposit',10n*u,source);f.s.topup=0n;f.s.usdc=0n;
            await executeXi(f.client,r,f.send,()=>true);
            expect(f.writes.find(w=>w.fn==='wrap')!.args[1]).toBe(r.cash);
        });
    }
    it('stops before staking when the contribution exceeds its ceiling during an iAERO approval',async()=>{
        const f=setup(),r=await f.review('compoundDeposit'),send=f.send.getMockImplementation()!;
        f.send.mockImplementation(async(...args)=>{const h=await send(...args);if(args[2]==='approve')f.s.topup=r.cash+1n;return h;});
        await expect(executeXi(f.client,r,f.send,()=>true)).rejects.toThrow('contribution changed');
        expect(f.writes.map(w=>w.fn)).toEqual(['approve']);expect(f.s.iaero).toBe(100n*u);
    });
    it('preserves the confirmed stake when its share quote falls before wrap approvals',async()=>{
        const f=setup(),r=await f.review('compoundDeposit'),send=f.send.getMockImplementation()!;
        f.send.mockImplementation(async(...args)=>{const h=await send(...args);if(args[2]==='stake')f.s.minimum=r.minimum-1n;return h;});
        await expect(executeXi(f.client,r,f.send,()=>true)).rejects.toThrow('share quote changed');
        expect(f.writes.map(w=>w.fn)).toEqual(['approve','stake']);expect(f.s.xi).toBe(30n*u);
        f.send.mockImplementation(send);await executeXi(f.client,await f.review('compoundDeposit',r.amount,'xi'),f.send,()=>true);
        expect(f.writes.filter(w=>w.fn==='stake')).toHaveLength(1);expect(f.writes.filter(w=>w.fn==='wrap')).toHaveLength(1);
    });
    it('stops after a receipt approval when current USDC becomes insufficient',async()=>{
        const f=setup(),r=await f.review('compoundDeposit',10n*u,'xi'),send=f.send.getMockImplementation()!;
        f.send.mockImplementation(async(...args)=>{const h=await send(...args);if(args[0]===f.d.core&&args[2]==='approve')f.s.usdc=0n;return h;});
        await expect(executeXi(f.client,r,f.send,()=>true)).rejects.toThrow();
        expect(f.writes.map(w=>w.fn)).toEqual(['approve']);expect(f.s.xi).toBe(20n*u);
    });
    it('does not stake principal when a previously approved USDC wallet is now below the required contribution',async()=>{
        const f=setup(),r=await f.review('compoundDeposit');f.allowances.set(f.d.USDC+':'+f.d.vault,maxUint256);f.s.usdc=0n;
        await expect(executeXi(f.client,r,f.send,()=>true)).rejects.toThrow();expect(f.send).not.toHaveBeenCalled();
    });
    it('keeps accepted contract bounds when a fresh quote improves',async()=>{
        const f=setup(),r=await f.review('compoundDeposit');f.s.topup-=1n;f.s.minimum+=1n;
        await executeXi(f.client,r,f.send,()=>true);
        expect(f.writes.find(w=>w.fn==='wrap')!.args).toEqual([r.amount,r.cash,r.minimum,user]);
    });
    it('keeps direct staking independent of compounding quotes and wallet USDC reads',async()=>{
        const f=setup(),r=await f.review('stake'),read=f.client.readContract.getMockImplementation();
        f.client.readContract.mockImplementation((q:any)=>q.functionName==='previewWrap'||q.functionName==='previewWrapUSDC'||q.address===f.d.USDC&&q.functionName==='balanceOf'?Promise.reject(Error('Unavailable cash quote')):read(q));
        await executeXi(f.client,r,f.send,()=>true);expect(f.writes.map(w=>w.fn)).toEqual(['approve','stake']);
    });
    it.each(['withdraw','compoundRedeem','claim','exitCash'] as const)('keeps %s independent of compounding entry quotes',async kind=>{
        const f=setup(),r=await f.review(kind),read=f.client.readContract.getMockImplementation();
        f.client.readContract.mockImplementation((q:any)=>q.functionName==='previewWrap'||q.functionName==='previewWrapUSDC'?Promise.reject(Error('Unavailable entry quote')):read(q));
        await executeXi(f.client,r,f.send,()=>true);expect(f.send).toHaveBeenCalledTimes(1);
    });
});
describe('entry availability throughout a reviewed workflow',()=>{
    it.each(['stake','compoundDeposit'] as const)('refuses %s before any approval when the required entry paused after review',async kind=>{
        const f=setup(),r=await f.review(kind);f.s.paused=true;
        await expect(executeXi(f.client,r,f.send,()=>true)).rejects.toThrow(/is paused/);
        expect(f.send).not.toHaveBeenCalled();
    });
    it.each(['core','vault'] as const)('refuses an unavailable %s pause read before any approval',async component=>{
        const f=setup(),r=await f.review(component==='core'?'stake':'compoundDeposit'),read=f.client.readContract.getMockImplementation();
        f.client.readContract.mockImplementation((q:any)=>q.address===f.d[component]&&q.functionName==='paused'?Promise.reject(Error('Unavailable')):read(q));
        await expect(executeXi(f.client,r,f.send,()=>true)).rejects.toThrow(/is unavailable/);
        expect(f.send).not.toHaveBeenCalled();
    });
    it.each(['core','vault'] as const)('stops before staking when %s pauses during a confirmed iAERO approval',async component=>{
        const f=setup(),r=await f.review(component==='core'?'stake':'compoundDeposit'),read=f.client.readContract.getMockImplementation(),send=f.send.getMockImplementation()!;let paused=false;
        f.client.readContract.mockImplementation((q:any)=>q.address===f.d[component]&&q.functionName==='paused'?paused:read(q));
        f.send.mockImplementation(async(...args)=>{const h=await send(...args);if(args[2]==='approve')paused=true;return h;});
        await expect(executeXi(f.client,r,f.send,()=>true)).rejects.toThrow(/is paused/);
        expect(f.writes.map(w=>w.fn)).toEqual(['approve']);expect(f.s.iaero).toBe(100n*u);expect(f.s.xi).toBe(20n*u);
    });
    it('rechecks the vault after staking and preserves xiAERO without more approvals',async()=>{
        const f=setup(),r=await f.review('compoundDeposit'),read=f.client.readContract.getMockImplementation(),send=f.send.getMockImplementation()!;let paused=false;
        f.client.readContract.mockImplementation((q:any)=>q.address===f.d.vault&&q.functionName==='paused'?paused:read(q));
        f.send.mockImplementation(async(...args)=>{const h=await send(...args);if(args[2]==='stake')paused=true;return h;});
        await expect(executeXi(f.client,r,f.send,()=>true)).rejects.toThrow(/is paused/);
        expect(f.writes.map(w=>w.fn)).toEqual(['approve','stake']);expect(f.s.xi).toBe(30n*u);
        paused=false;f.send.mockImplementation(send);await executeXi(f.client,await f.review('compoundDeposit',10n*u,'xi'),f.send,()=>true);
        expect(f.writes.filter(w=>w.fn==='stake')).toHaveLength(1);expect(f.writes.filter(w=>w.fn==='wrap')).toHaveLength(1);
    });
    it('rechecks entry before raising a zero-reset allowance',async()=>{
        const f=setup(),r=await f.review('stake'),send=f.send.getMockImplementation()!;f.allowances.set(f.d.iAERO+':'+f.d.core,1n);
        f.send.mockImplementation(async(...args)=>{const h=await send(...args);if(args[2]==='approve'&&args[3]?.[1]===0n)f.s.paused=true;return h;});
        await expect(executeXi(f.client,r,f.send,()=>true)).rejects.toThrow(/is paused/);
        expect(f.writes.map(w=>[w.fn,w.args[1]])).toEqual([['approve',0n]]);
    });
    it('rechecks the vault again after the last USDC approval',async()=>{
        const f=setup(),r=await f.review('compoundDeposit',10n*u,'xi'),send=f.send.getMockImplementation()!,read=f.client.readContract.getMockImplementation();let paused=false;
        f.client.readContract.mockImplementation((q:any)=>q.address===f.d.vault&&q.functionName==='paused'?paused:read(q));
        f.send.mockImplementation(async(...args)=>{const h=await send(...args);if(args[0]===f.d.USDC&&args[2]==='approve')paused=true;return h;});
        await expect(executeXi(f.client,r,f.send,()=>true)).rejects.toThrow(/is paused/);
        expect(f.writes.map(w=>w.fn)).toEqual(['approve','approve']);expect(f.s.xi).toBe(20n*u);
    });
    it('allows wrapping existing xiAERO while only new core staking is paused',async()=>{
        const f=setup(),read=f.client.readContract.getMockImplementation();
        f.client.readContract.mockImplementation((q:any)=>q.address===f.d.core&&q.functionName==='paused'?true:read(q));
        await executeXi(f.client,await f.review('compoundDeposit',10n*u,'xi'),f.send,()=>true);
        expect(f.writes.map(w=>w.fn)).toEqual(['approve','approve','wrap']);
    });
    it('refuses an entry-availability block that reorganizes before approval',async()=>{
        const f=setup(),r=await f.review('stake');let calls=0;
        f.client.getBlock.mockImplementation(async()=>({number:123n,hash:++calls===4?'0x'+'dd'.repeat(32):hash}));
        await expect(executeXi(f.client,r,f.send,()=>true)).rejects.toThrow('availability snapshot changed');
        expect(f.send).not.toHaveBeenCalled();
    });
    it.each(['withdraw','compoundRedeem','claim','exitCash'] as const)('keeps %s independent of both entry pause flags',async kind=>{
        const f=setup(),r=await f.review(kind);f.s.paused=true;
        await executeXi(f.client,r,f.send,()=>true);expect(f.send).toHaveBeenCalledTimes(1);
    });
});
describe('confirmed progress at the review expiry boundary',()=>{
    it.each(['approve','stake'] as const)('reports a confirmed %s after expiry and refuses the next request',async action=>{
        vi.useFakeTimers();const f=setup(),send=f.send.getMockImplementation()!;
        if(action==='stake')f.allowances.set(f.d.iAERO+':'+f.d.core,maxUint256);
        const r=await f.review('compoundDeposit'),steps:unknown[]=[];
        f.send.mockImplementation(async(...args)=>{const h=await send(...args);if(args[2]===action)vi.setSystemTime(Date.now()+3600001);return h;});
        await expect(executeXi(f.client,r,f.send,()=>true,(...step)=>steps.push(step))).rejects.toThrow('review changed');
        expect(f.writes.map(w=>w.fn)).toEqual([action]);expect(steps).toHaveLength(1);
        expect(steps[0]).toEqual([expect.any(String),action==='stake'?'iAERO staked; xiAERO is in your wallet':'Approve unlimited allowance']);
    });
    it('never publishes progress into a changed wallet scope',async()=>{
        const f=setup(),send=f.send.getMockImplementation()!;let current=true;
        f.send.mockImplementation(async(...args)=>{const h=await send(...args);current=false;return h;});
        const step=vi.fn();await expect(executeXi(f.client,await f.review('compoundDeposit'),f.send,()=>current,step)).rejects.toThrow('Wallet');
        expect(step).not.toHaveBeenCalled();expect(f.send).toHaveBeenCalledTimes(1);
    });
});
describe('accepted deployment and independent principal availability', () => {
    it('leaves the deployed website flow selected by the disabled manifest', () => { expect(parseXiDeployment({ version: 1, enabled: false, chainId: 8453 })).toBeNull(); });
    it('rejects incomplete, duplicated or runtime-unproven deployment addresses', () => { const { d } = setup(); expect(() => parseXiDeployment({ ...d, vault: d.core })).toThrow('distinct'); expect(() => parseXiDeployment({ ...d, codeHashes: {} })).toThrow('proof'); expect(() => parseXiDeployment({ ...d, chainId: 1 })).toThrow('Unsupported'); });
    it.each(['chain', 'code', 'bootstrap', 'reorg'])('refuses altered %s before any approval', async (key) => { const f = setup(); (f.s as any)[key] = key === 'chain' ? 1 : key === 'code' ? '0x6002' : true; await expect(verifyXiDeployment(f.client, f.d)).rejects.toThrow(); expect(f.writes).toEqual([]); });
    it('keeps principal readable and withdrawable during a USDC outage and pause', async () => { const f = setup(); f.s.usdcDown = true; f.s.paused = true; const snap = await readXi(f.client, f.d, user); expect(snap.xi).toBe(20n * u); expect(snap.usdc).toBeUndefined(); expect(snap.cash).toBeUndefined(); await executeXi(f.client, await f.review('withdraw'), f.send, () => true); expect(f.writes.map(w => w.fn)).toEqual(['withdraw']); });
    it('marks unavailable reward reads unknown while keeping principal actions', async () => { const f = setup(); f.s.rewardDown = true; const snap = await readXi(f.client, f.d, user); expect(snap.cash).toBeUndefined(); expect(snap.xi).toBe(20n * u); await expect(f.review('claim')).rejects.toThrow('positive'); });
});
describe('reviewed wallet actions', () => {
    it('defaults to unlimited approvals and deposits only the reviewed amount', async () => { const f = setup(), r = await f.review('stake'); await executeXi(f.client, r, f.send, () => true); expect(f.writes.map(w => w.fn)).toEqual(['approve', 'stake']); expect(f.writes[0].args).toEqual([f.d.core, maxUint256]); expect(f.writes[1].args).toEqual([10n * u]); });
    it('zero-resets a nonzero insufficient allowance before unlimited approval', async () => { const f = setup(); f.allowances.set(f.d.iAERO + ':' + f.d.core, 1n); await executeXi(f.client, await f.review('stake'), f.send, () => true); expect(f.writes.map(w => w.fn)).toEqual(['approve', 'approve', 'stake']); expect(f.writes[0].args[1]).toBe(0n); });
    it('does not ask for approval when the allowance already covers the exact input', async () => { const f = setup(); f.allowances.set(f.d.iAERO + ':' + f.d.core, maxUint256); await executeXi(f.client, await f.review('stake'), f.send, () => true); expect(f.writes.map(w => w.fn)).toEqual(['stake']); });
    it('supports a custody approval taking five minutes without duplicating a request', async () => { vi.useFakeTimers(); const f = setup(), r = await f.review('stake'); f.send.mockImplementationOnce(async () => { vi.setSystemTime(Date.now() + 5 * 60 * 1000); return hash; }); await executeXi(f.client, r, f.send, () => true); expect(f.send).toHaveBeenCalledTimes(2); });
    it('stops after wallet identity changes during approval', async () => { const f = setup(); let current = true; f.send.mockImplementationOnce(async () => { current = false; return hash; }); await expect(executeXi(f.client, await f.review('stake'), f.send, () => current)).rejects.toThrow('Wallet'); expect(f.send).toHaveBeenCalledTimes(1); });
    it('requires a fresh review after any attempt, including an ambiguous failed send', async () => { const f = setup(), r = await f.review('stake'); f.send.mockRejectedValueOnce(Error('Wallet pending')); await expect(executeXi(f.client, r, f.send, () => true)).rejects.toThrow('pending'); await expect(executeXi(f.client, r, f.send, () => true)).rejects.toThrow('again'); expect(f.send).toHaveBeenCalledTimes(1); });
    it('refuses an expired review before a wallet request', async () => { const f = setup(), r = await f.review('stake'); r.createdAt -= 3600001; await expect(executeXi(f.client, r, f.send, () => true)).rejects.toThrow('review changed'); expect(f.send).not.toHaveBeenCalled(); });
    it('rejects insufficient USDC before showing a compounding review', async () => { const f = setup(); f.s.usdc = 1n; await expect(f.review('compoundDeposit')).rejects.toThrow('below'); expect(f.send).not.toHaveBeenCalled(); });
    it('reviews a bounded USDC contribution and the actual growing share ratio', async () => { const f = setup(), r = await f.review('compoundDeposit'); expect(r.cash).toBe(2010000n); expect(r.minimum).toBe(5n * u); await executeXi(f.client, r, f.send, () => true); expect(f.writes.find(w => w.fn === 'wrap')!.args).toEqual([10n * u, 2010000n, 5n * u, user]); });
    it('does not repeat a completed stake when wrapping fails and the user retries with xiAERO', async () => { const f = setup(), original = f.send.getMockImplementation()!; f.send.mockImplementation(async (...args) => { if (args[2] === 'wrap')
        throw Error('Wrap failed'); return original(...args); }); await expect(executeXi(f.client, await f.review('compoundDeposit'), f.send, () => true)).rejects.toThrow('Wrap failed'); expect(f.s.xi).toBe(30n * u); f.send.mockImplementation(original); await executeXi(f.client, await f.review('compoundDeposit', 10n * u, 'xi'), f.send, () => true); expect(f.writes.filter(w => w.fn === 'stake')).toHaveLength(1); expect(f.s.xi).toBe(20n * u); });
    it('holds a USDC top-up that changes after staking, leaving xiAERO in the wallet', async () => { const f = setup(), r = await f.review('compoundDeposit'), send=f.send.getMockImplementation()!;f.send.mockImplementation(async(...args)=>{const h=await send(...args);if(args[2]==='stake')f.s.topup=r.cash+1n;return h;});await expect(executeXi(f.client, r, f.send, () => true)).rejects.toThrow('contribution changed'); expect(f.writes.filter(w => w.fn === 'stake')).toHaveLength(1); expect(f.writes.some(w => w.fn === 'wrap')).toBe(false); });
    it('redeems aXiAERO into the reviewed xiAERO minimum and reserved USDC', async () => { const f = setup(); await executeXi(f.client, await f.review('compoundRedeem'), f.send, () => true); expect(f.writes).toEqual([{ address: f.d.vault, fn: 'redeem', args: [10n * u, 20n * u, 2000000n, user] }]); });
    it('claims cash and reserved exit cash without approving or restaking', async () => { const f = setup(); for (const kind of ['claim', 'exitCash'])
        await executeXi(f.client, await f.review(kind), f.send, () => true); expect(f.writes.map(w => w.fn)).toEqual(['getReward', 'claimUSDC']); });
});

it('refuses a header without canonical identity before approving',async()=>{const f=setup();f.client.getBlock.mockResolvedValue({number:123n,hash:null});await expect(f.review('stake')).rejects.toThrow('header is unavailable');expect(f.send).not.toHaveBeenCalled();});

describe('migration destination before leaving a legacy position', () => {
    const schedule = {phase:'migration' as const,legacyClaimUtc:'2026-11-05T00:01:00Z',nextClaimUtc:'2026-11-12T00:01:00Z'};
    it('allows migration into verified open pools after the legacy claim time', async () => {const f=setup();f.d.migration=schedule;await expect(assertMigrationReady(f.client,f.d)).resolves.toMatchObject({number:123n});expect(f.writes).toEqual([]);});
    it.each(['core','vault'] as const)('blocks migration when the new %s is paused', async key => {const f=setup();f.d.migration=schedule;const read=f.client.readContract.getMockImplementation();f.client.readContract.mockImplementation((r:any)=>r.functionName==='paused'&&r.address===f.d[key]?true:read(r));await expect(assertMigrationReady(f.client,f.d)).rejects.toThrow('not open');expect(f.writes).toEqual([]);});
    it('does not treat an unavailable pause read as an open destination', async () => {const f=setup();f.d.migration=schedule;const read=f.client.readContract.getMockImplementation();f.client.readContract.mockImplementation((r:any)=>r.functionName==='paused'?undefined:read(r));await expect(assertMigrationReady(f.client,f.d)).rejects.toThrow('not open');});
    it('blocks an early opening using the chain timestamp', async () => {const f=setup();f.d.migration=schedule;f.client.getBlock.mockResolvedValue({number:123n,hash,timestamp:BigInt(Date.parse('2026-11-04T23:59:00Z')/1000)});await expect(assertMigrationReady(f.client,f.d)).rejects.toThrow('opens after');});
    it('refuses a changed block after the pause reads', async () => {const f=setup();f.d.migration=schedule;const block={number:123n,hash,timestamp:BigInt(Date.parse('2026-11-05T00:02:00Z')/1000)};f.client.getBlock.mockResolvedValueOnce(block).mockResolvedValueOnce(block).mockResolvedValueOnce({...block,hash:'0xchanged'});await expect(assertMigrationReady(f.client,f.d)).rejects.toThrow('snapshot changed');});
});

describe('fresh migration amounts after compounding',()=>{
    const setupMigration=()=>{const f=setup();f.d.migration={phase:'migration',legacyClaimUtc:'2026-11-05T00:01:00Z',nextClaimUtc:'2026-11-12T00:01:00Z'};const legacy:any={iAERO:f.d.iAERO,epochDistributor:a(201),stiAERO:a(202),autoVault:a(203)};const read=f.client.readContract.getMockImplementation();f.client.readContract.mockImplementation((r:any)=>r.address===legacy.epochDistributor?25n*u:r.address===legacy.stiAERO?25n*u:r.address===legacy.autoVault?3n*u:read(r));return {...f,legacy};};
    it('reads current principal and receipts at the destination verification block',async()=>{const f=setupMigration();const result=await readMigrationPositions(f.client,f.d,user,f.legacy);expect(result).toEqual({principal:25n*u,receipts:25n*u,autoShares:3n*u,liquid:100n*u,block:123n,errors:[]});expect(f.client.readContract.mock.calls.filter(([r]:any[])=>[f.legacy.epochDistributor,f.legacy.stiAERO,f.legacy.autoVault].includes(r.address)).every(([r]:any[])=>r.blockNumber===123n)).toBe(true);});
    it('leaves an unavailable receipt balance unknown while retaining independent known positions',async()=>{const f=setupMigration(),read=f.client.readContract.getMockImplementation();f.client.readContract.mockImplementation((r:any)=>r.address===f.legacy.stiAERO?Promise.reject(Error('Unavailable')):read(r));const result=await readMigrationPositions(f.client,f.d,user,f.legacy);expect(result.principal).toBe(25n*u);expect(result.receipts).toBeUndefined();expect(result.autoShares).toBe(3n*u);expect(result.errors).toEqual(['Legacy staking receipts could not be read. Recheck before using that balance.']);});
    it('rejects a destination using a different principal token',async()=>{const f=setupMigration();await expect(readMigrationPositions(f.client,f.d,user,{...f.legacy,iAERO:a(204)})).rejects.toThrow('different staking token');expect(f.client.getBlock).not.toHaveBeenCalled();});
    it('rejects a reorganization after the principal reads',async()=>{const f=setupMigration(),block={number:123n,hash,timestamp:BigInt(Date.parse('2026-11-05T00:02:00Z')/1000)};f.client.getBlock.mockResolvedValueOnce(block).mockResolvedValueOnce(block).mockResolvedValueOnce(block).mockResolvedValueOnce({...block,hash:'0xchanged'});await expect(readMigrationPositions(f.client,f.d,user,f.legacy)).rejects.toThrow('balance snapshot changed');});
});


describe('website migration audit regressions',()=>{
    it.each([undefined,null,0,1,'true','false'])('rejects an ambiguous enabled flag %s',enabled=>{const f=setup();expect(()=>parseXiDeployment({...f.d,enabled})).toThrow('explicitly');});
    it('reads compounding underlying and USDC at the verified block rather than counting shares as principal',async()=>{const f=setup();const snap=await readXi(f.client,f.d,user);expect(snap).toMatchObject({xi:20n*u,axi:10n*u,axiPrincipal:20n*u,axiCash:2000000n});expect(f.client.readContract.mock.calls.find(([r]:any[])=>r.functionName==='previewRedeem')?.[0].blockNumber).toBe(123n);});
    it('keeps shares visible and underlying unknown when a basket quote fails',async()=>{const f=setup(),read=f.client.readContract.getMockImplementation();f.client.readContract.mockImplementation((r:any)=>r.functionName==='previewRedeem'?Promise.reject(Error('Quote unavailable')):read(r));const snap=await readXi(f.client,f.d,user);expect(snap.axi).toBe(10n*u);expect(snap.axiPrincipal).toBeUndefined();expect(snap.axiCash).toBeUndefined();});
    it('reports a known zero underlying balance for no shares without calling a failing quote',async()=>{const f=setup();f.s.axi=0n;const snap=await readXi(f.client,f.d,user);expect(snap).toMatchObject({axiPrincipal:0n,axiCash:0n});expect(f.client.readContract.mock.calls.some(([r]:any[])=>r.functionName==='previewRedeem')).toBe(false);});
    it('never labels basket USDC when its decimals are unavailable',async()=>{const f=setup();f.s.usdcDown=true;const snap=await readXi(f.client,f.d,user);expect(snap.axiPrincipal).toBe(20n*u);expect(snap.axiCash).toBeUndefined();});
    it('rejects reorganizations after compounding quotes',async()=>{const f=setup(),read=f.client.readContract.getMockImplementation();f.client.readContract.mockImplementation(async(r:any)=>{const v=await read(r);if(r.functionName==='previewRedeem')f.s.reorg=true;return v;});await expect(readXi(f.client,f.d,user)).rejects.toThrow('snapshot changed');});
    it('handles fractional-second opening times without an invalid BigInt conversion',async()=>{const f=setup();f.d.migration={phase:'migration',legacyClaimUtc:'2026-11-05T00:01:00.001Z',nextClaimUtc:'2026-11-12T00:01:00Z'};await expect(assertMigrationReady(f.client,f.d)).resolves.toBeDefined();});
});


describe('third-pass independent exit verification',()=>{
    it('rejects a deposit that mints zero shares before any approval and identifies the required correction',async()=>{const f=setup();f.s.minimum=0n;await expect(f.review('compoundDeposit')).rejects.toThrow('too small to receive compounding shares');expect(f.send).not.toHaveBeenCalled();});
    const breakCode=(f:ReturnType<typeof setup>,key:keyof XiDeployment,mode='missing')=>{const read=f.client.getBytecode;f.client.getBytecode=vi.fn(async(r:any)=>{if(r.address===f.d[key]){if(mode==='changed')return '0x6002';throw Error('Synthetic dependency unavailable');}return read(r);});};
    it.each(['converter','policy','oracle'] as const)('preserves all protected exits when %s verification is unavailable, while entry stays blocked',async key=>{
        const f=setup();breakCode(f,key);const snap=await readXi(f.client,f.d,user);expect(snap).toMatchObject({xi:20n*u,axi:10n*u,cashVerified:true});
        for(const kind of ['withdraw','claim','compoundRedeem','exitCash'])await executeXi(f.client,await f.review(kind),f.send,()=>true);
        expect(f.writes.map(w=>w.fn)).toEqual(['withdraw','getReward','redeem','claimUSDC']);
        expect(f.client.getBytecode.mock.calls.some(([r]:any[])=>r.address===f.d[key])).toBe(false);
        await expect(f.review('stake')).rejects.toThrow('dependency unavailable');await expect(f.review('compoundDeposit')).rejects.toThrow('dependency unavailable');
    });
    it.each(['core','iAERO'] as const)('refuses a changed %s runtime before displaying or sending a direct withdrawal',async key=>{
        const f=setup(),review=await f.review('withdraw');breakCode(f,key,'changed');await expect(readXi(f.client,f.d,user)).rejects.toThrow('runtime');await expect(executeXi(f.client,review,f.send,()=>true)).rejects.toThrow('runtime');expect(f.send).not.toHaveBeenCalled();
    });
    it('never uses an unverified vault, while direct core principal stays withdrawable',async()=>{
        const f=setup(),redeem=await f.review('compoundRedeem');breakCode(f,'vault','changed');const snap=await readXi(f.client,f.d,user);expect(snap.xi).toBe(20n*u);expect(snap.axi).toBeUndefined();expect(snap.axiPrincipal).toBeUndefined();
        await executeXi(f.client,await f.review('withdraw'),f.send,()=>true);await expect(executeXi(f.client,redeem,f.send,()=>true)).rejects.toThrow('runtime');await expect(f.review('compoundRedeem')).rejects.toThrow('position changed');await expect(f.review('stake')).rejects.toThrow('runtime');expect(f.writes.map(w=>w.fn)).toEqual(['withdraw']);
    });
    it.each(['stakingToken','rewardToken'])('refuses a changed core %s link even when the runtime matches',async fn=>{
        const f=setup(),review=await f.review('withdraw'),read=f.client.readContract.getMockImplementation();f.client.readContract.mockImplementation((r:any)=>r.address===f.d.core&&r.functionName===fn?a(900):read(r));await expect(executeXi(f.client,review,f.send,()=>true)).rejects.toThrow('links');expect(f.send).not.toHaveBeenCalled();
    });
    it.each(['stream','receipt','USDC'])('refuses redemption through a changed vault %s link',async fn=>{
        const f=setup(),review=await f.review('compoundRedeem'),read=f.client.readContract.getMockImplementation();f.client.readContract.mockImplementation((r:any)=>r.address===f.d.vault&&r.functionName===fn?a(900):read(r));await expect(executeXi(f.client,review,f.send,()=>true)).rejects.toThrow('links');expect(f.send).not.toHaveBeenCalled();
    });
    it('redeems principal without verifying the reward token code and keeps its unverified reward amount in raw units',async()=>{
        const f=setup(),claim=await f.review('claim');breakCode(f,'USDC');const snap=await readXi(f.client,f.d,user);expect(snap).toMatchObject({xi:20n*u,axiPrincipal:20n*u,cashVerified:false});expect(snap.cash).toBeUndefined();expect(snap.axiCash).toBeUndefined();expect(snap.rewardRate).toBeUndefined();
        const redeem=await f.review('compoundRedeem');expect(redeem.cashVerified).toBe(false);expect(redeem.cash).toBe(2000000n);await executeXi(f.client,redeem,f.send,()=>true);await expect(executeXi(f.client,claim,f.send,()=>true)).rejects.toThrow('dependency unavailable');expect(f.writes.map(w=>w.fn)).toEqual(['redeem']);
    });
    it('blocks entry and cash claims when USDC units differ from the configured reward units',async()=>{
        const f=setup(),claim=await f.review('claim'),read=f.client.readContract.getMockImplementation();f.client.readContract.mockImplementation((r:any)=>r.address===f.d.USDC&&r.functionName==='decimals'?18:read(r));await expect(f.review('stake')).rejects.toThrow('links');await expect(executeXi(f.client,claim,f.send,()=>true)).rejects.toThrow('links');await executeXi(f.client,await f.review('withdraw'),f.send,()=>true);expect(f.writes.map(w=>w.fn)).toEqual(['withdraw']);
    });
    it.each(['owner','bootstrap','swapPolicy','underlyingOracle'])('keeps entry configuration %s checks strict without trapping protected principal',async fn=>{
        const f=setup(),read=f.client.readContract.getMockImplementation();f.client.readContract.mockImplementation((r:any)=>r.functionName===fn?fn==='bootstrap'?true:a(900):read(r));await expect(f.review('stake')).rejects.toThrow('links');await executeXi(f.client,await f.review('compoundRedeem'),f.send,()=>true);expect(f.writes.map(w=>w.fn)).toEqual(['redeem']);
    });
    it('rejects a reorganization during the additional compounding quote before presenting the review',async()=>{
        const f=setup(),read=f.client.readContract.getMockImplementation();f.client.readContract.mockImplementation(async(r:any)=>{const result=await read(r);if(r.functionName==='previewWrap')f.s.reorg=true;return result;});await expect(f.review('compoundDeposit')).rejects.toThrow('review snapshot changed');expect(f.send).not.toHaveBeenCalled();
    });
    it('rejects unsupported verification purposes instead of falling back to a weaker proof',async()=>{const f=setup();await expect(verifyXiDeployment(f.client,f.d,'invalid' as any)).rejects.toThrow('Unsupported');expect(f.client.getBlock).not.toHaveBeenCalled();});
});
