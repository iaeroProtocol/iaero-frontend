import {mapReadBatches} from './read-concurrency.ts';
import {pinnedGetters,proveMulticall,provenMulticall,settledGetters,type PinnedGetter} from './proven-multicall.ts';
import { decodeEventLog, isAddress, keccak256, maxUint256, parseAbi, type Address, type Hash } from 'viem';
import type { BaseClient } from './client';
import type {BaseRegistry} from './types';
import reviewedXiConfig from '../../public/xiaero-config.json' with {type:'json'};
export const XI_ABI = parseAbi(['function stakingToken() view returns(address)', 'function rewardToken() view returns(address)', 'function owner() view returns(address)', 'function paused() view returns(bool)', 'function balanceOf(address) view returns(uint256)', 'function earned(address) view returns(uint256)', 'function totalSupply() view returns(uint256)', 'function lastNotifiedAt() view returns(uint256)', 'function periodFinish() view returns(uint256)', 'function rewardRate() view returns(uint256)', 'function PRECISION() view returns(uint256)', 'function stake(uint256)', 'function withdraw(uint256)', 'function getReward()', 'event Staked(address indexed user,uint256 amount)']);
export const AXI_ABI = parseAbi(['function stream() view returns(address)', 'function receipt() view returns(address)', 'function USDC() view returns(address)', 'function swapPolicy() view returns(address)', 'function underlyingOracle() view returns(address)', 'function owner() view returns(address)', 'function paused() view returns(bool)', 'function balanceOf(address) view returns(uint256)', 'function claimableUSDC(address) view returns(uint256)', 'function previewWrap(uint256) view returns(uint256)', 'function previewWrapUSDC(uint256) view returns(uint256)', 'function previewRedeem(uint256) view returns(uint256,uint256)', 'function wrap(uint256,uint256,uint256,address) returns(uint256)', 'function redeem(uint256,uint256,uint256,address) returns(uint256,uint256)', 'function claimUSDC(address) returns(uint256)', 'event Redeemed(address indexed sender,address indexed receiver,uint256 shares,uint256 receipts,uint256 usdcCredit)']);
const ERC20 = parseAbi(['function decimals() view returns(uint8)', 'function balanceOf(address) view returns(uint256)', 'function allowance(address,address) view returns(uint256)', 'function approve(address,uint256) returns(bool)']);
const LINKS = parseAbi(['function staking() view returns(address)', 'function USDC() view returns(address)', 'function swapPolicy() view returns(address)', 'function owner() view returns(address)', 'function bootstrap() view returns(bool)']);
const LEGACY_SHARES=parseAbi(['function sharesOf(address) view returns(uint256)']);
export type XiDeployment = {
    version: 1;
    enabled: true;
    chainId: 8453;
    core: Address;
    vault: Address;
    converter: Address;
    policy: Address;
    oracle: Address;
    iAERO: Address;
    USDC: Address;
    owner: Address;
    codeHashes: Record<string, Hash>;
    migration?: {phase: 'migration'; legacyClaimUtc: string; nextClaimUtc: string};
};
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
export function parseXiDeployment(value: unknown): XiDeployment | null {
    const d = value as XiDeployment | undefined;
    if (!d || typeof d !== 'object' || d.version !== 1 || d.chainId !== 8453)
        throw Error('Unsupported staking deployment');
    const enabled=(d as {enabled?:unknown}).enabled;
    if(enabled===false)return null;
    if(enabled!==true)throw Error('Staking deployment must explicitly enable or disable the route');
    for (const k of ['core', 'vault', 'converter', 'policy', 'oracle', 'iAERO', 'USDC', 'owner'] as const)
        if (!isAddress(d[k]) || BigInt(d[k]) === 0n)
            throw Error('Incomplete staking deployment');
    const names = ['core', 'vault', 'converter', 'policy', 'oracle', 'iAERO', 'USDC'] as const;
    if (new Set(names.map(k => d[k].toLowerCase())).size !== names.length)
        throw Error('Staking addresses must be distinct');
    for (const k of names)
        if (!/^0x[0-9a-f]{64}$/i.test(d.codeHashes?.[k] ?? ''))
            throw Error('Staking runtime proof missing');
    if (d.migration) {
        const m = d.migration, start = Date.parse(m.legacyClaimUtc), end = Date.parse(m.nextClaimUtc);
        if (m.phase !== 'migration' || typeof m.legacyClaimUtc!=='string' || typeof m.nextClaimUtc!=='string' || !m.legacyClaimUtc.endsWith('Z') || !m.nextClaimUtc.endsWith('Z')
            || !Number.isFinite(start) || !Number.isFinite(end) || end <= start)
            throw Error('Invalid staking migration schedule');
    }
    return d;
}
export const REVIEWED_XI_BINDING = reviewedXiConfig as unknown as Readonly<XiDeployment>;
export function parseReviewedXiDeployment(value: unknown): XiDeployment | null {
    const d = parseXiDeployment(value);
    if (!d) return null;
    for (const k of ['core', 'vault', 'converter', 'policy', 'oracle', 'iAERO', 'USDC', 'owner'] as const)
        if (!same(d[k], REVIEWED_XI_BINDING[k]))
            throw Error('Unrecognised or unreviewed staking deployment');
    for (const k of ['core', 'vault', 'converter', 'policy', 'oracle', 'iAERO', 'USDC'] as const)
        if (!same(d.codeHashes[k], REVIEWED_XI_BINDING.codeHashes[k]))
            throw Error('Staking runtime proof does not match the reviewed deployment');
    return d;
}
type XiBlock={number:bigint;hash:Hash;timestamp?:bigint};
type XiPart='principal'|'core'|'vault'|'cash'|'cashUnits'|'entry';
export type XiVerificationPurpose='entry'|'core'|'vault'|'coreCash'|'vaultCash';
async function verifyXiParts(client:BaseClient,d:XiDeployment,b:XiBlock,parts:readonly XiPart[]){
    const has=(part:XiPart)=>parts.includes(part);
    const names:('core'|'vault'|'converter'|'policy'|'oracle'|'iAERO'|'USDC')[]=[];
    if(has('principal'))names.push('iAERO');
    if(has('core'))names.push('core');
    if(has('vault'))names.push('vault');
    if(has('cash'))names.push('USDC');
    if(has('entry'))names.push('converter','policy','oracle');
    const checks:[Address,readonly unknown[],string,unknown][]=[];
    if(has('principal'))checks.push([d.iAERO,ERC20,'decimals',18]);
    if(has('core'))checks.push([d.core,XI_ABI,'stakingToken',d.iAERO],[d.core,XI_ABI,'rewardToken',d.USDC],[d.core,ERC20,'decimals',18]);
    if(has('vault'))checks.push([d.vault,AXI_ABI,'stream',d.core],[d.vault,AXI_ABI,'receipt',d.core],[d.vault,AXI_ABI,'USDC',d.USDC],[d.vault,ERC20,'decimals',18]);
    if(has('cashUnits'))checks.push([d.USDC,ERC20,'decimals',6]);
    if(has('entry'))checks.push(
        [d.core,XI_ABI,'owner',d.owner],[d.vault,AXI_ABI,'owner',d.owner],
        [d.vault,AXI_ABI,'swapPolicy',d.policy],[d.vault,AXI_ABI,'underlyingOracle',d.oracle],[d.vault,LINKS,'bootstrap',false],
        [d.converter,LINKS,'staking',d.core],[d.converter,LINKS,'USDC',d.USDC],[d.converter,LINKS,'swapPolicy',d.policy],[d.converter,LINKS,'owner',d.owner],[d.converter,LINKS,'bootstrap',false],
        [d.policy,LINKS,'owner',d.owner],[d.policy,LINKS,'bootstrap',false]);
    // Every runtime proof at once (with the Multicall3 proof beside them), not
    // in groups of four. Each still compares keccak256(code) with its accepted
    // hash; the session code cache only avoids downloading unchanged code again.
    const proof=checks.length>1?proveMulticall(client,b.number):undefined;
    await Promise.all(names.map(async name=>{const code=await client.getBytecode({address:d[name],blockNumber:b.number});if(!code||code==='0x'||!same(keccak256(code),d.codeHashes[name]))throw Error('Staking runtime does not match the accepted deployment');}));
    const matches=(actual:unknown,expected:unknown)=>typeof expected==='string'?typeof actual==='string'&&same(actual,expected):actual===expected;
    // Equivalent check, one round trip: the same getters with the same expected
    // values, at the same pinned block, as one aggregate3 through the proven
    // Multicall3. A failed member (success false) or a mismatch throws the same
    // error. An unavailable aggregator falls back to the original direct reads.
    const aggregate=proof?await provenMulticall(client,b.number,checks.map(([address,abi,functionName])=>({address,abi,functionName})),proof):undefined;
    if(aggregate)aggregate.forEach((outcome,i)=>{if(!outcome.ok||!matches(outcome.value,checks[i][3]))throw Error('Staking contract links could not be verified');});
    else await mapReadBatches(checks,async([address,abi,functionName,expected])=>{const actual=await client.readContract({address,abi,functionName,blockNumber:b.number} as any);if(!matches(actual,expected))throw Error('Staking contract links could not be verified');});
    const after=await client.getBlock({blockNumber:b.number});if(after.number!==b.number||!same(after.hash??'',b.hash))throw Error('Staking snapshot changed');
}
export async function verifyXiDeployment(client:BaseClient,d:XiDeployment,purpose:XiVerificationPurpose='entry'){
    if(!['entry','core','vault','coreCash','vaultCash'].includes(purpose))throw Error('Unsupported staking verification purpose');
    // Chain ID and head block in one round trip. The chain is still judged
    // first, with the same errors; a wrong chain's block is never used.
    const [chain,head]=await Promise.allSettled([client.getChainId(),client.getBlock()]);
    if(chain.status==='rejected')throw chain.reason;
    if(chain.value!==d.chainId)throw Error('Read connection must be on Base');
    if(head.status==='rejected')throw head.reason;
    const block=head.value;
    if(typeof block.number!=='bigint'||block.number<0n||!/^0x[0-9a-f]{64}$/i.test(block.hash??'')||/^0x0{64}$/i.test(block.hash??''))throw Error('Staking header is unavailable');
    const b:XiBlock={number:block.number,hash:block.hash!,timestamp:block.timestamp};
    const parts:XiPart[]=['principal','core'];
    if(['entry','vault','vaultCash'].includes(purpose))parts.push('vault');
    if(['entry','coreCash','vaultCash'].includes(purpose))parts.push('cash');
    if(['entry','coreCash','vaultCash'].includes(purpose))parts.push('cashUnits');
    if(purpose==='entry')parts.push('entry');
    await verifyXiParts(client,d,b,parts);return b;
}
export type XiSnapshot = {
    iaero?: bigint;
    xi?: bigint;
    axi?: bigint;
    axiPrincipal?:bigint;
    axiCash?:bigint;
    legacyPrincipal?:bigint;
    legacyAutoShares?:bigint;
    legacyObserved?:boolean;
    usdc?: bigint;
    cash?: bigint;
    exitCash?: bigint;
    cashVerified?:boolean;
    verificationErrors?:string[];
    corePaused?: boolean;
    vaultPaused?: boolean;
    totalStaked?:bigint;
    lastNotifiedAt?:bigint;
    periodFinish?:bigint;
    rewardRate?:bigint;
    precision?:bigint;
    timestamp?:number;
    block: bigint;
    blockHash?:Hash;
    at: number;
};
export async function readXi(client:BaseClient,d:XiDeployment,user:Address,legacy?:BaseRegistry['legacy']):Promise<XiSnapshot>{
    if(legacy&&legacy.iAERO.toLowerCase()!==d.iAERO.toLowerCase())throw Error('The position configuration uses a different iAERO token');
    // Receipt ownership and protected principal do not depend on a converter,
    // swap policy or price oracle. Verify each additional dependency separately.
    const b=await verifyXiDeployment(client,d,'core');
    const proofs=await Promise.allSettled([verifyXiParts(client,d,b,['vault']),verifyXiParts(client,d,b,['cash','cashUnits'])]);
    return readXiSnapshot(client,d,user,b,proofs[0].status==='fulfilled',proofs[1].status==='fulfilled',legacy);
}
async function readXiSnapshot(client:BaseClient,d:XiDeployment,user:Address,b:XiBlock,vaultVerified:boolean,cashCodeVerified:boolean,legacy?:BaseRegistry['legacy']):Promise<XiSnapshot>{
    const read=(address:Address,abi:readonly unknown[],functionName:string,args:readonly unknown[]=[])=>client.readContract({address,abi,functionName,args,blockNumber:b.number} as any) as Promise<any>;
    const getter=(address:Address,abi:readonly unknown[],functionName:string,args:readonly unknown[]=[]):PinnedGetter=>({address,abi,functionName,args});
    const optional=(available:boolean,make:()=>PinnedGetter)=>available?make():undefined;
    // The same independent pinned getters (and the legacy pair, which never
    // depended on them) as one aggregate. A failed getter stays undefined.
    const values=await settledGetters(client,b.number,[
        getter(d.iAERO,ERC20,'balanceOf',[user]),getter(d.core,XI_ABI,'balanceOf',[user]),optional(vaultVerified,()=>getter(d.vault,AXI_ABI,'balanceOf',[user])),optional(cashCodeVerified,()=>getter(d.USDC,ERC20,'balanceOf',[user])),
        getter(d.core,XI_ABI,'paused'),optional(vaultVerified,()=>getter(d.vault,AXI_ABI,'paused')),getter(d.core,XI_ABI,'earned',[user]),optional(vaultVerified,()=>getter(d.vault,AXI_ABI,'claimableUSDC',[user])),optional(cashCodeVerified,()=>getter(d.USDC,ERC20,'decimals')),
        getter(d.core,XI_ABI,'totalSupply'),getter(d.core,XI_ABI,'lastNotifiedAt'),getter(d.core,XI_ABI,'periodFinish'),getter(d.core,XI_ABI,'rewardRate'),getter(d.core,XI_ABI,'PRECISION'),
        ...(legacy?[getter(legacy.epochDistributor,ERC20,'balanceOf',[user]),getter(legacy.autoVault,LEGACY_SHARES,'sharesOf',[user])]:[])]);
    const value=(i:number)=>values[i] as any;
    const old=(i:number)=>legacy?values[14+i] as bigint|undefined:undefined;
    let axiPrincipal:bigint|undefined,axiCash:bigint|undefined;
    if(value(2)===0n){axiPrincipal=0n;axiCash=0n;}
    else if(typeof value(2)==='bigint')try{const quote=await read(d.vault,AXI_ABI,'previewRedeem',[value(2)]);if(Array.isArray(quote)&&quote.length===2&&quote.every(n=>typeof n==='bigint'&&n>=0n))[axiPrincipal,axiCash]=quote;}catch{/* Shares remain visible; missing underlying is not zero. */}
    const after=await client.getBlock({blockNumber:b.number});if(after.number!==b.number||!same(after.hash??'',b.hash))throw Error('Staking snapshot changed');
    const cashUnits=cashCodeVerified&&value(8)===6,verificationErrors:string[]=[];
    if(!vaultVerified)verificationErrors.push('Compounding contract verification is unavailable. Verified xiAERO withdrawal remains available.');
    if(!cashUnits)verificationErrors.push('USDC verification is unavailable. Verified principal withdrawals remain available.');
    return {iaero:value(0),xi:value(1),axi:value(2),axiPrincipal,axiCash:cashUnits?axiCash:undefined,legacyPrincipal:old(0),legacyAutoShares:old(1),legacyObserved:!!legacy,usdc:cashUnits?value(3):undefined,corePaused:value(4),vaultPaused:value(5),cash:cashUnits?value(6):undefined,exitCash:cashUnits?value(7):undefined,cashVerified:cashUnits,verificationErrors,totalStaked:value(9),lastNotifiedAt:cashUnits?value(10):undefined,periodFinish:cashUnits?value(11):undefined,rewardRate:cashUnits?value(12):undefined,precision:cashUnits?value(13):undefined,timestamp:typeof b.timestamp==='bigint'?Number(b.timestamp):undefined,block:b.number,blockHash:b.hash,at:Date.now()};
}
export type XiKind = 'stake' | 'withdraw' | 'claim' | 'compoundDeposit' | 'compoundRedeem' | 'exitCash';
function proofForAction(kind:XiKind):XiVerificationPurpose{
    const purposes:Record<XiKind,XiVerificationPurpose>={stake:'entry',compoundDeposit:'entry',withdraw:'core',claim:'coreCash',compoundRedeem:'vault',exitCash:'vaultCash'};
    const purpose=purposes[kind];if(!purpose)throw Error('Unsupported staking action');return purpose;
}
export type XiReview = {
    kind: XiKind;
    user: Address;
    deployment: XiDeployment;
    amount: bigint;
    source: 'iaero' | 'xi';
    cash: bigint;
    cashVerified?:boolean;
    minimum: bigint;
    createdAt: number;
};
export async function reviewXi(client: BaseClient, d: XiDeployment, user: Address, kind: XiKind, amount: bigint, source: 'iaero' | 'xi' = 'iaero'): Promise<XiReview> {
    const entry=proofForAction(kind)==='entry';
    const snap=entry?await readXiSnapshot(client,d,user,await verifyXiDeployment(client,d),true,true):await readXi(client,d,user);
    let cash = 0n, minimum = amount;
    if (kind === 'claim')
        amount = snap.cash ?? 0n;
    else if (kind === 'exitCash')
        amount = snap.exitCash ?? 0n;
    if (amount <= 0n)
        throw Error('Choose a positive amount');
    if ((kind === 'stake' || kind === 'compoundDeposit' && source === 'iaero') && (snap.corePaused !== false || snap.iaero === undefined || amount > snap.iaero))
        throw Error('Staking is paused or the available iAERO changed');
    if (kind === 'compoundDeposit') {
        if (snap.vaultPaused !== false || snap.usdc === undefined || source === 'xi' && (snap.xi === undefined || amount > snap.xi))
            throw Error('Compounding entry is unavailable');
        // Both previews at the snapshot block, as one proven aggregate.
        const quote = await pinnedGetters(client, snap.block, [{ address: d.vault, abi: AXI_ABI, functionName: 'previewWrapUSDC', args: [amount] }, { address: d.vault, abi: AXI_ABI, functionName: 'previewWrap', args: [amount] }]);
        const failed = quote.find(o => !o.ok);
        if (failed) throw (failed as {error?: unknown}).error ?? Error('The compounding quote is unavailable. Review the deposit again.');
        const [quotedCash, quotedShares] = quote.map(o => (o as {value: unknown}).value);
        if (typeof quotedCash !== 'bigint' || typeof quotedShares !== 'bigint')
            throw Error('The compounding quote is unavailable. Review the deposit again.');
        [cash, minimum] = [quotedCash, quotedShares];
        if (snap.usdc === undefined || cash > snap.usdc)
            throw Error('USDC balance is unavailable or below the required contribution');
        if (cash > 0n) {
            const cushion = cash * 50n / 10000n > 10000n ? cash * 50n / 10000n : 10000n;
            cash = cash + cushion > snap.usdc ? snap.usdc : cash + cushion;
        }
        if (cash > snap.usdc)
            throw Error('USDC balance is unavailable or below the required contribution');
        if (minimum <= 0n)
            throw Error('This amount is too small to receive compounding shares. Increase the deposit amount.');
    }
    if (kind === 'withdraw' && (snap.xi === undefined || amount > snap.xi) || kind === 'compoundRedeem' && (snap.axi === undefined || amount > snap.axi))
        throw Error('The available position changed');
    if (kind === 'compoundRedeem')
        [minimum, cash] = await client.readContract({ address: d.vault, abi: AXI_ABI, functionName: 'previewRedeem', args: [amount], blockNumber: snap.block });
    const after=await client.getBlock({blockNumber:snap.block});if(after.number!==snap.block||!same(after.hash??'',snap.blockHash??''))throw Error('Staking review snapshot changed');
    return { kind, user, deployment: d, amount, source, cash,cashVerified:snap.cashVerified, minimum, createdAt: Date.now() };
}
export type XiSender = (address: Address, abi: readonly unknown[], functionName: string, args?: readonly unknown[]) => Promise<Hash>;
const consumed = new WeakSet<XiReview>();
export async function executeXi(client: BaseClient, r: XiReview, send: XiSender, current: () => boolean, onStep: (hash: Hash, label: string) => void = () => { }) {
    if (consumed.has(r))
        throw Error('Review this action again before retrying. Confirmed steps stay complete.');
    consumed.add(r);
    const d = r.deployment, hashes: Hash[] = [];
    const guard = () => { if (!current() || Date.now() - r.createdAt > 3600000)
        throw Error('Wallet or review changed. Refresh and review the remaining action.'); };
    // [Release B, B2] One proven head per step. `approve` takes the head once
    // (through the receipt client, so after a confirmed step it runs the same
    // receipt-anchor check), reads the allowance at that block and hands the
    // header to the next readiness check, which runs before any write. It is
    // cleared before every wallet request, so it never outlives a write.
    let stepHead: XiBlock | undefined;
    const usableHead = (b: {number?: unknown; hash?: unknown}): XiBlock => {
        if (typeof b.number !== 'bigint' || b.number < 0n || !/^0x[0-9a-f]{64}$/i.test(String(b.hash ?? '')) || /^0x0{64}$/i.test(String(b.hash ?? '')))
            throw Error('Staking entry is unavailable. Refresh before continuing.');
        return b as XiBlock;
    };
    // Entry or its quote can change while a custody approval is outstanding.
    // Check the remaining deposit before each approval and principal movement.
    // A paused core does not prevent wrapping already-held xiAERO or exiting.
    const entryReady = async (needsStake: boolean) => {
        guard();
        const b = usableHead(stepHead ?? await client.getBlock());
        stepHead = undefined;
        const targets: [Address, readonly unknown[], string][] = [];
        if (needsStake) targets.push([d.core, XI_ABI, 'Staking']);
        if (r.kind === 'compoundDeposit') targets.push([d.vault, AXI_ABI, 'Compounding entry']);
        // The same facts at the same block, read together as one proven
        // aggregate (or the original direct reads), then judged in the original
        // order: pause flags, principal, then the compounding quote.
        const getters: PinnedGetter[] = [...targets.map(([address, abi]) => ({ address, abi, functionName: 'paused' })),
            { address: needsStake ? d.iAERO : d.core, abi: ERC20, functionName: 'balanceOf', args: [r.user] },
            ...(r.kind === 'compoundDeposit' ? [
                { address: d.vault, abi: AXI_ABI, functionName: 'previewWrapUSDC', args: [r.amount] },
                { address: d.vault, abi: AXI_ABI, functionName: 'previewWrap', args: [r.amount] },
                { address: d.USDC, abi: ERC20, functionName: 'balanceOf', args: [r.user] }] : [])];
        const outcomes = await pinnedGetters(client, b.number, getters);
        targets.forEach(([, , label], i) => {
            const outcome = outcomes[i];
            if (!outcome.ok) throw Error(label + ' is unavailable. Confirmed steps remain complete; refresh and review the remaining action.');
            if (outcome.value !== false)
                throw Error(label + (outcome.value === true ? ' is paused.' : ' is unavailable.') + ' Confirmed steps remain complete; refresh and review the remaining action.');
        });
        const held = outcomes[targets.length];
        if (!held.ok) throw held.error ?? Error('The available balance could not be read. Review the remaining deposit.');
        const principal = held.value;
        if (typeof principal !== 'bigint' || principal < r.amount)
            throw Error('The available balance changed. Review the remaining deposit.');
        if (r.kind === 'compoundDeposit') {
            const quote = outcomes.slice(targets.length + 1);
            if (quote.some(o => !o.ok)) throw Error('The compounding quote or USDC balance is unavailable. Refresh and review the remaining deposit.');
            const [cash, shares, available] = quote.map(o => (o as {value: unknown}).value) as [bigint, bigint, bigint];
            if (![cash, shares, available].every(n => typeof n === 'bigint' && n >= 0n))
                throw Error('The compounding quote is unavailable. Refresh and review the remaining deposit.');
            if (cash > r.cash)
                throw Error('The USDC contribution changed; review the remaining deposit. Confirmed steps remain complete.');
            if (shares <= 0n || shares < r.minimum)
                throw Error('The compounding share quote changed; review the remaining deposit. Confirmed steps remain complete.');
            if (cash > available)
                throw Error('USDC balance is unavailable or below the required contribution. Review the remaining deposit.');
        }
        const after = await client.getBlock({ blockNumber: b.number });
        if (after.number !== b.number || !same(after.hash ?? '', b.hash!))
            throw Error('Staking availability snapshot changed. Refresh and review the remaining action.');
        guard();
    };
    const submit = async (address: Address, abi: readonly unknown[], fn: string, args: readonly unknown[], label: string, beforeWrite?: () => Promise<void>) => {
        guard();
        await beforeWrite?.();
        guard();
        stepHead = undefined;
        const h = await send(address, abi, fn, args);
        hashes.push(h);
        // Confirmation is completed work even if the review expired while the
        // wallet was signing. Report it before refusing the remaining requests.
        if (current()) onStep(h, label);
        guard();
        return h;
    };
    const approve = async (token: Address, spender: Address, amount: bigint, beforeWrite: () => Promise<void>) => {
        guard();
        // The preflight checks actual token requirements at one block. The
        // approval amount may be a higher, accepted USDC spending ceiling.
        const b = usableHead(await client.getBlock());
        const allowance = await client.readContract({ address: token, abi: ERC20, functionName: 'allowance', args: [r.user, spender], blockNumber: b.number });
        stepHead = b;
        if (allowance < amount) {
            if (allowance > 0n)
                await submit(token, ERC20, 'approve', [spender, 0n], 'Reset allowance', beforeWrite);
            await submit(token, ERC20, 'approve', [spender, maxUint256], 'Approve unlimited allowance', beforeWrite);
        }
    };
    guard();
    await verifyXiDeployment(client, d,proofForAction(r.kind));
    guard();
    if (r.kind === 'stake' || r.kind === 'compoundDeposit' && r.source === 'iaero') {
        const ready = () => entryReady(true);
        await approve(d.iAERO, d.core, r.amount, ready);
        const h = await submit(d.core, XI_ABI, 'stake', [r.amount], 'iAERO staked; xiAERO is in your wallet', ready);
        if (r.kind === 'compoundDeposit') {
            const receipt = await client.getTransactionReceipt({ hash: h });
            const event = receipt.logs.filter(l => same(l.address, d.core)).flatMap(l => { try {
                const e = decodeEventLog({ abi: XI_ABI, data: l.data, topics: l.topics });
                return e.eventName === 'Staked' ? [e] : [];
            }
            catch {
                return [];
            } }).find(e => same(e.args.user, r.user) && e.args.amount === r.amount);
            if (!event)
                throw Error('Stake confirmed. Verify your xiAERO balance and review wrapping it; the stake will not be repeated automatically.');
        }
    }
    if (r.kind === 'compoundDeposit') {
        const ready = () => entryReady(false);
        await approve(d.core, d.vault, r.amount, ready);
        if (r.cash > 0n)
            await approve(d.USDC, d.vault, r.cash, ready);
        await submit(d.vault, AXI_ABI, 'wrap', [r.amount, r.cash, r.minimum, r.user], 'Compounding shares received', ready);
    }
    else if (r.kind === 'withdraw')
        await submit(d.core, XI_ABI, 'withdraw', [r.amount], 'iAERO withdrawn');
    else if (r.kind === 'claim')
        await submit(d.core, XI_ABI, 'getReward', [], 'USDC claimed');
    else if (r.kind === 'compoundRedeem')
        await submit(d.vault, AXI_ABI, 'redeem', [r.amount, r.minimum, r.cash, r.user], 'xiAERO returned; any USDC is reserved for you');
    else if (r.kind === 'exitCash')
        await submit(d.vault, AXI_ABI, 'claimUSDC', [r.user], 'Reserved exit USDC claimed');
    return hashes;
}
