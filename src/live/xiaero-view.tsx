import {compoundIntentMatches,compoundIntentSnapshot,consumeCompoundIntent,subscribeCompoundIntent} from './compound-intent';
import {BaseActionButton} from './base-action-button';
import {useReadExpiry} from './use-retained-read';
import {displayReadScope} from './display-read-scope';
import type {BaseClient} from './client';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { formatUnits, type Address, type Hash } from 'viem';
import { Button, Dialog, Info, SegmentedTabs } from '../components';
import { usePreview } from '../store';
import {parseAmount} from '../domain';
import type { OpenPanel } from '../screens';
import { createGuardedSender, publicBaseClient, publicError } from './client';
import { readXi, reviewXi, executeXi, type XiDeployment, type XiSnapshot, type XiReview, type XiKind } from './xiaero-client';
import {pendingTransaction,reviewPendingTransaction,type PendingTransaction} from '../protocol/pendingTransaction';
import {clearCorruptPendingTransaction,walletWorkflow} from './session';
import {xiWorkflowScope} from './xiaero-workflow';
import {useMigrationDeadline} from './migration-notice';
import {receiptReadClient} from './receipt-read-client';
import {xiConfirmedActivity} from './xiaero-activity';
import './xiaero.css';
import {Icon,TokenIcon} from '../icons';
import {BalanceAmount} from './exact-amount';
import {PartialAmount,chosenAmount} from './partial-amount';
import {AxiaeroInsight,AxiaeroRateNote} from './axiaero-view';
import {matchingCurrentPositionRead,sameDisplayDeployment} from './current-position-state';
import type {CurrentPositionRead} from './current-position-state';
import {xiNext72h} from './usdc-next-72h';
import {Next72hLine} from './usdc-next-72h-view';
export {useXiConfiguration} from './xiaero-config';
const actionLabel: Record<XiKind, string> = { stake: 'Stake iAERO', withdraw: 'Withdraw iAERO', claim: 'Claim USDC', compoundDeposit: 'Join auto-compounding', compoundRedeem: 'Redeem compounding shares', exitCash: 'Claim reserved USDC' };
const reviewToken=(r:XiReview)=>r.kind==='claim'||r.kind==='exitCash'?'USDC':r.kind==='compoundRedeem'?'aXiAERO':r.kind==='withdraw'||r.kind==='compoundDeposit'&&r.source==='xi'?'xiAERO':'iAERO';
const amount = (n: bigint | undefined, decimals = 18) => n === undefined ? '—' : formatUnits(n, decimals);
const migrationDate = (value: string) => new Date(value).toLocaleDateString('en-GB', {day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'});
type ReviewLease = ReturnType<ReturnType<typeof xiWorkflowScope>['capture']>;
type AcceptedReview = {value: XiReview; lease: ReviewLease};

function useXiPending(user:Address|undefined,client:BaseClient,epoch:number,onSettled:()=>void) {
    const account = user?.toLowerCase() ?? '';
    const settled=useRef(onSettled);settled.current=onSettled;
    const identity=useRef({account,client,epoch});
    if(identity.current.account!==account||identity.current.client!==client||identity.current.epoch!==epoch)identity.current={account,client,epoch};
    const [state, setState] = useState<{account: string; record?: PendingTransaction; error?: string}>({account: ''});
    useEffect(() => {
        const owned=identity.current;let active=true,running=false;
        const current=()=>active&&identity.current===owned;
        const read = () => {
            if(!current())return;
            try { setState({account, record: user ? pendingTransaction(8453, user) ?? undefined : undefined}); }
            catch (e) { setState({account, error: publicError(e)}); }
        };
        const reconcile=async()=>{
            if(!current()||running||!user||document.hidden)return;
            let record:PendingTransaction|null;try{record=pendingTransaction(8453,user);}catch{return;}
            if(!record?.hash||record.replaced)return;
            running=true;
            try{
                await reviewPendingTransaction(client,8453,user,false,{attempt:record.attempt,current});
                if(current()){read();settled.current();}
            }catch{/* Unmined, unavailable and actively owned requests stay unresolved. */}
            finally{running=false;}
        };
        const changed=()=>{read();void reconcile();},visible=()=>{if(!document.hidden)void reconcile();};
        changed();const timer=setInterval(()=>void reconcile(),5000);
        window.addEventListener('saero:pending-changed',changed);window.addEventListener('storage',changed);document.addEventListener('visibilitychange',visible);
        return()=>{active=false;clearInterval(timer);window.removeEventListener('saero:pending-changed',changed);window.removeEventListener('storage',changed);document.removeEventListener('visibilitychange',visible);};
    }, [account,client,epoch]);
    return state.account === account ? {...state, loading: false} : {account, loading: true, record: undefined, error: undefined};
}
const pendingAction: Record<string, string> = {approve: 'Approval', stake: 'Stake', withdraw: 'Withdrawal', getReward: 'USDC claim', wrap: 'Compounding deposit', redeem: 'Compounding redemption', claimUSDC: 'Exit USDC claim'};

// The provider's shared read for this account, network, wallet generation,
// last confirmation and deployment (the same match useXiPosition uses).
export function sharedXiRead(live:Parameters<typeof matchingCurrentPositionRead>[0],generation:number,deployment:XiDeployment):{read?:CurrentPositionRead;xi?:XiSnapshot}{
    const read=matchingCurrentPositionRead(live,generation);
    return {read,xi:live.chainId===8453&&sameDisplayDeployment(read?.data?.xiDeployment,deployment)?read?.data?.xi:undefined};
}
// A frame recorded as superseded (after a resolved earlier request) stays
// hidden until the provider commits a newer one for this view's epoch.
export function visibleSharedXi(shared:{read?:CurrentPositionRead;xi?:XiSnapshot}|undefined,floor:{epoch:number;data:unknown}|undefined,epoch:number){
    return shared?.xi&&!(floor?.epoch===epoch&&floor.data===shared.read?.data)?shared.xi:undefined;
}
// [Release B, L1] The frame to hide is the one on screen when the invalidation
// runs (read through `latest`, a ref the component updates on every render),
// not the one from the render that created the callback. Manual recovery
// invalidates after awaiting the pending-transaction review, during which the
// provider can commit a newer frame read before the recovered transaction.
export function supersededSharedFrame(epoch:number,latest:{current:{read?:CurrentPositionRead}|undefined}){
    return {epoch,data:latest.current?.read?.data};
}

export function XiaeroEarn({deployment, openPanel, streamlined=false}: {deployment: XiDeployment; openPanel: OpenPanel; streamlined?:boolean}) {
    const migrationPast=useMigrationDeadline(deployment.migration?.nextClaimUtc);
    const app = usePreview(), live = app.live!, controls = app.liveControls!;
    const compoundIntent=useSyncExternalStore(subscribeCompoundIntent,compoundIntentSnapshot,compoundIntentSnapshot),[compoundNote,setCompoundNote]=useState('');
    const [client]=useState(()=>controls.readClient?.()??receiptReadClient(publicBaseClient()).client);
    const provider = controls.activeProvider(), walletGeneration = controls.walletGeneration?.() ?? 0;
    const key = (live.address?.toLowerCase() ?? '') + ':' + live.chainId;
    const [scope] = useState(xiWorkflowScope);
    const epoch = scope.observe([key, walletGeneration, provider, deployment]);
    const alive = useRef(true), operation = useRef<symbol | undefined>(undefined), preparation = useRef<symbol | undefined>(undefined);
    const observedEpoch = useRef(epoch);
    if (observedEpoch.current !== epoch) {
        // Detach the old UI operation synchronously; its lease can never revive.
        operation.current = undefined;
        preparation.current = undefined;
        observedEpoch.current = epoch;
    }
    const capture = () => scope.capture(() => alive.current &&
        (controls.walletGeneration?.() ?? 0) === walletGeneration && controls.activeProvider() === provider);
    const [mode, setMode] = useState<'cash' | 'compound'>('cash');
    const [source, setSource] = useState<'iaero' | 'xi'>('iaero');
    const [text, setText] = useState('');
    const [exitText,setExitText]=useState(''),[exitToken,setExitToken]=useState<'xi'|'axi'>('xi');
    const confirmation=live.confirmedHashes?.at(-1);
    // Where positions are provider-managed, the balances shown here come from
    // the provider's shared, pinned and header-checked read (as useXiPosition
    // does), not from a separate readXi per refresh. reviewXi, executeXi and
    // every pre-transaction check below are unchanged and read for themselves.
    const managed=controls.currentPositionsManaged?.()===true;
    const shared=managed?sharedXiRead(live,walletGeneration,deployment):undefined;
    const sharedNow=useRef(shared);sharedNow.current=shared;
    const [sharedFloor,setSharedFloor]=useState<{epoch:number;data:unknown}>();
    const [snapshotState,setSnapshotState]=useState<{epoch:number;confirmation?:Hash;value:XiSnapshot}>();
    const sameSnapshot=snapshotState?.epoch===epoch&&snapshotState.confirmation===confirmation;
    const candidate=managed?visibleSharedXi(shared,sharedFloor,epoch):sameSnapshot?snapshotState?.value:undefined;
    const snapshotExpired=useReadExpiry(candidate?.at,120000);
    const snapshot=candidate&&!snapshotExpired?candidate:undefined;
    const setSnapshot=(value:XiSnapshot|undefined)=>setSnapshotState(value?{epoch,confirmation,value}:undefined);
    const [refreshing,setRefreshing]=useState(false),[refreshError,setRefreshError]=useState('');
    const pendingDisplay=useRef<{epoch:number;confirmation?:Hash;job:Promise<XiSnapshot>}|undefined>(undefined);
    const displayGeneration=useRef(0);
    // A resolved earlier request can move the receipt floor past the frame on
    // screen: hide that frame until a newer shared read replaces it.
    const invalidateDisplay=()=>{displayGeneration.current++;pendingDisplay.current=undefined;setSnapshot(undefined);if(managed)setSharedFloor(supersededSharedFrame(epoch,sharedNow));};
    const refreshDisplay=()=>{if(managed)void controls.refresh();else setRevision(n=>n+1);};
    const displayRefreshing=managed?!!shared?.read?.loading:refreshing;
    const displayError=managed?shared?.read?.error??(!shared?.read?.loading&&!shared?.xi?shared?.read?.data?.xiError:undefined)??'':refreshError;
    const [error, setError] = useState(''), [loading, setLoading] = useState(false), [revision, setRevision] = useState(0);
    const [review, setReview] = useState<AcceptedReview>(),[failedAction,setFailedAction]=useState<{value:XiReview;error:string}>();
    const [busy, setBusy] = useState(false), [done, setDone] = useState(false);
    const [steps, setSteps] = useState<{hash: Hash; label: string}[]>([]);
    const [pendingHash, setPendingHash] = useState<Hash>(), [phase, setPhase] = useState('Checking your wallet…');
    const recoveryPanel=useRef<HTMLElement>(null);
    const pending=useXiPending(live.address,client,epoch,()=>{invalidateDisplay();setRevision(n=>n+1);void controls.refresh();});
    const [recovering, setRecovering] = useState(false), [recoveryMessage, setRecoveryMessage] = useState('');

    useLayoutEffect(() => {
        alive.current = true;
        return () => { alive.current = false; scope.invalidate(); };
    }, [scope]);
    useEffect(() => {
        setSnapshot(undefined); setReview(undefined);setFailedAction(undefined); setSteps([]); setDone(false);
        setPendingHash(undefined); setBusy(false); setLoading(false); setRefreshing(false); setRefreshError(''); setRecovering(false); setError(''); setRecoveryMessage(''); setText('');setExitText('');setExitToken('xi'); setSource('iaero');setCompoundNote('');
    }, [epoch]);
    useEffect(() => {
        if (managed||!live.address||operation.current) return;
        const lease = capture(),displayEpoch=displayGeneration.current;
        const current=()=>lease.current()&&displayGeneration.current===displayEpoch;
        setRefreshing(true);
        let pending=pendingDisplay.current;
        if(!pending||pending.epoch!==epoch||pending.confirmation!==confirmation){
            const user=live.address;
            const job=displayReadScope(client).then(async scoped=>({...await readXi(scoped.client,deployment,user),at:scoped.at}));
            pending={epoch,confirmation,job};pendingDisplay.current=pending;
            const owned=pending,clear=()=>{if(pendingDisplay.current===owned)pendingDisplay.current=undefined;};void pending.job.then(clear,clear);
        }
        void pending.job.then(value => {
            if (current()) {setSnapshot(value);setRefreshError('');}
        }).catch(e => { if (current()) {setSnapshot(undefined);setRefreshError(publicError(e));} })
          .finally(() => { if (current()) setRefreshing(false); });
        return lease.cancel;
    }, [client, epoch, revision, live.confirmedHashes?.at(-1), managed]);
    // The provider polls the shared read; only an unmanaged view polls itself.
    useEffect(()=>{if(managed)return;const tick=()=>{if(!document.hidden&&!operation.current&&!preparation.current)setRevision(n=>n+1);},timer=setInterval(tick,30000);document.addEventListener('visibilitychange',tick);return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',tick);};},[epoch,managed]);

    const noPending = (user: Address) => {
        if (pendingTransaction(8453, user)) throw Error('Resolve your previous wallet request below before reviewing another action.');
    };
    const changeForm=(change:()=>void)=>{
        if(operation.current||recovering)return;
        // Manual edits invalidate only an unsubmitted review. A confirmed stake
        // may still switch the source to xiAERO during its active wrap workflow.
        if(preparation.current){preparation.current=undefined;setLoading(false);}
        review?.lease.cancel();setReview(undefined);change();
    };
    const prepare = async (kind: XiKind, value?: bigint) => {
        if (!live.address) return app.setWalletDialog(true);
        if (live.chainId !== 8453) return void controls.switchToBase();
        if (operation.current || recovering) return;
        const lease = capture(), id = Symbol('staking review');
        preparation.current = id;
        review?.lease.cancel(); setReview(undefined);setFailedAction(undefined);
        setLoading(true); setError(''); setRecoveryMessage(''); setSteps([]); setDone(false);
        try {
            const n = value ?? (kind === 'stake' || kind === 'compoundDeposit' ? parseAmount(text, 18) : 0n);
            const valueReview = await reviewXi(client, deployment, live.address, kind, n, source);
            if (lease.current() && preparation.current === id) setReview({value: valueReview, lease});
        } catch (e) { if (lease.current() && preparation.current === id) setError(publicError(e)); }
        finally { if (lease.current() && preparation.current === id) { preparation.current = undefined; setLoading(false); } }
    };
    const confirm = async () => {
        if (operation.current || !review || done || !review.lease.current() || !live.address || !provider) return;
        const accepted = review, lease = capture(), id = Symbol('staking workflow');
        const current = () => lease.current() && accepted.lease.current();
        operation.current = id;
        setBusy(true); setError(''); setRecoveryMessage('');
        try {
            noPending(live.address);
            // Reuse the cross-tab workflow lock, without automatic journal
            // clearance. Interrupted requests use the explicit recovery below.
            await walletWorkflow(accepted.value.user, async () => {
                if (!current()) throw Error('Wallet or review changed. Review the remaining action.');
                const send = await createGuardedSender({client, provider, state: live, canContinue: current,
                    onBroadcast: hash => { if (current()) { setPendingHash(hash); setPhase('Waiting for confirmation on Base…'); } }
                }, current, () => 8000000n, stage => {
                    if (current()) setPhase(stage === 'checking-wallet' ? 'Checking your wallet…' : stage === 'simulating' ? 'Checking the transaction on Base…' : 'Confirm the request in your wallet');
                });
                if (!current()) throw Error('Wallet or review changed. Review the remaining action.');
                const observedSend:typeof send=async(address,abi,fn,args=[])=>{
                    const hash=await send(address,abi,fn,args);
                    controls.recordConfirmed?.(accepted.value.user,xiConfirmedActivity(deployment,address,fn,args,hash),walletGeneration);
                    return hash;
                };
                await executeXi(client, accepted.value, observedSend, current, (hash, label) => {
                    if (!current()) return;
                    setPendingHash(undefined); setSteps(previous => [...previous, {hash, label}]);
                    if (accepted.value.kind === 'compoundDeposit' && label.startsWith('iAERO staked')) setSource('xi');
                });
            });
            if (current()) setDone(true);
        } catch (e) {
            if (current()) { const message=publicError(e);setError(message);setFailedAction({value:accepted.value,error:message});accepted.lease.cancel(); setReview(undefined); }
        } finally {
            if (operation.current === id) {
                operation.current = undefined;
                if (lease.current()) { setBusy(false); setRevision(n => n + 1); void controls.refresh(); }
            }
        }
    };
    const recover = async (walletStopped: boolean) => {
        const record = pending.record;
        if (!live.address || live.chainId !== 8453 || !record || busy || recovering) return;
        const lease = capture();
        setRecovering(true); setRecoveryMessage('');
        try {
            await reviewPendingTransaction(client, 8453, live.address, walletStopped, {attempt: record.attempt, current: lease.current});
            if (!lease.current()) return;
            review?.lease.cancel(); setReview(undefined); setDone(false); setPendingHash(undefined); setError('');
            // Recovery can advance the receipt floor beyond an in-flight display read.
            invalidateDisplay();
            setRecoveryMessage('Previous request resolved. Review the remaining action with fresh balances.');
            refreshDisplay();
        } catch (e) { if (lease.current()) setRecoveryMessage(publicError(e)); }
        finally { if (lease.current()) setRecovering(false); }
    };
    const dismissCorruptPending = async () => {
        if (!live.address || !pending.error || pending.record || busy || recovering) return;
        const lease = capture();
        setRecovering(true); setRecoveryMessage('');
        try {
            await clearCorruptPendingTransaction(8453, live.address);
            if (!lease.current()) return;
            review?.lease.cancel(); setReview(undefined); setDone(false); setPendingHash(undefined); setError('');
            invalidateDisplay();
            setRecoveryMessage('Unreadable saved notice dismissed. Refresh balances and review your wallet activity before sending another request.');
            refreshDisplay();
        } catch (e) { if (lease.current()) setRecoveryMessage(publicError(e)); }
        finally { if (lease.current()) setRecovering(false); }
    };
    useEffect(()=>{
        if(!compoundIntent)return;
        if(!compoundIntentMatches(compoundIntent,{user:live.address,chainId:live.chainId,generation:walletGeneration,core:deployment.core,vault:deployment.vault})){consumeCompoundIntent(compoundIntent.id);app.notify('Your wallet or staking configuration changed. Review the received iAERO again before compounding.');return;}
        if(review||failedAction||busy||loading||recovering||operation.current)return;
        setMode('compound');setSource('iaero');setText(formatUnits(compoundIntent.amount,18));setCompoundNote('Your received LIQ rewards are ready as iAERO. Review the aXiAERO deposit below, including any matching USDC contribution.');consumeCompoundIntent(compoundIntent.id);
    },[compoundIntent,epoch,review,failedAction,busy,loading,recovering]);
    const blocked = loading || busy || recovering || !!live.address && !snapshot || live.chainId !== 8453;
    const needsBase=app.connected&&live.chainId!==8453;
    const r = review?.value??failedAction?.value;
    const exitAmount=chosenAmount(exitText,exitToken==='xi'?snapshot?.xi:snapshot?.axi);
    // The Portfolio card's xiAERO-direct row, from this same snapshot. aXiAERO
    // is not part of this card's claimable USDC, so it is not added here.
    const next72Reading=!!live.address&&live.chainId===8453&&(managed?!shared?.read||!!shared.read.loading:refreshing||!candidate&&!refreshError&&!snapshotExpired);
    const streamActive=snapshot?.rewardRate!==undefined&&snapshot.periodFinish!==undefined&&snapshot.timestamp!==undefined?snapshot.rewardRate>0n&&snapshot.periodFinish>BigInt(snapshot.timestamp):undefined;
    const closeReview=()=>{if(!busy){review?.lease.cancel();setReview(undefined);setFailedAction(undefined);}};
    return <div className={"page-enter"+(streamlined?" post-staking":"")}>
        {streamlined?<><div className="post-hero-layout"><div className="post-heading"><p className="eyebrow">YOUR iAERO, WORKING FOR YOU</p><h1>Your stake. <br/><span>Made simple.</span></h1><p>Earn USDC or let your iAERO compound. One place to manage both.</p></div><div className="post-hero-mark" aria-hidden="true"><TokenIcon token="iAERO" size={88}/></div></div><div className="post-strategy-heading"><h2>Choose how you earn.</h2><span>One staking pool. Two ways to hold it.</span></div></>:<div className="page-title"><div><p className="eyebrow">ONE STAKE. YOUR CHOICE.</p><h1>Earn your way.</h1><p>{deployment.migration ? migrationPast?'Migrate to earn future xiAERO rewards.':'Move your position before the new reward stream starts.' : 'Receive USDC or grow your staked iAERO automatically.'}</p></div></div>}
        {!streamlined && deployment.migration && <Info tone="amber"><strong>Staking migration: {migrationDate(deployment.migration.legacyClaimUtc)} to {migrationDate(deployment.migration.nextClaimUtc)} (UTC).</strong><p>{migrationPast?<>The migration deadline has passed. New weekly allocations move to xiAERO at cutover. Stake now to earn future rewards; rewards already emitted before you join are not backdated.</>:<>The {migrationDate(deployment.migration.legacyClaimUtc)} reward claim goes to legacy staking. New-pool protocol rewards are planned to begin with the {migrationDate(deployment.migration.nextClaimUtc)} claim at {deployment.migration.nextClaimUtc.slice(11, 16)} UTC, after the cutover. Migrate before that claim to be staked when the new stream begins. Future harvests then fund the new pool.</>} Existing eligible legacy rewards remain claimable after migration; use “Previous stakes and rewards” below.</p></Info>}
        {(pending.record || pending.error) && !busy && <section ref={recoveryPanel} tabIndex={-1} className="card xi-recovery" aria-label="Previous wallet request">
            <h2>Previous wallet request</h2>
            {pending.record ? <>
                <p>{pendingAction[pending.record.action] ?? 'Wallet transaction'} · Base</p>
                <p>{pending.record.hash ? 'Confirmed requests are checked and cleared automatically.' : 'No transaction hash was returned. Finish or cancel the request in your wallet before resolving it here.'}</p>
                {pending.record.hash && <p><a href={'https://basescan.org/tx/' + pending.record.hash} target="_blank" rel="noreferrer">Track previous transaction ↗</a></p>}
                {pending.record.hash && !pending.record.replaced && <BaseActionButton switchDisabled={busy || loading || recovering} disabled={recovering || live.chainId !== 8453} onClick={() => void recover(false)}>Check confirmation</BaseActionButton>}
                <details open={!pending.record.hash || pending.record.replaced}>
                    <summary>Resolve a finished, cancelled or replaced request</summary>
                    <p>If you finished or cancelled this request in your wallet, dismiss its saved notice.</p>
                    <BaseActionButton switchDisabled={busy || loading || recovering} disabled={recovering || live.chainId !== 8453} onClick={() => void recover(true)}>Request finished or cancelled</BaseActionButton>
                </details>
            </> : <>
                <p>{pending.error}</p>
                <p>Check your wallet activity to confirm no transaction is still pending, then dismiss this unreadable saved notice.</p>
                <Button variant="secondary" disabled={recovering} onClick={() => void dismissCorruptPending()}>Dismiss unreadable saved notice</Button>
            </>}
        </section>}
        <SegmentedTabs className="route-tabs" label="How to receive rewards" id="xi-strategy" value={mode} options={[{value: 'cash', label: 'Earn USDC'}, {value: 'compound', label: 'Auto-compound'}]} onChange={value=>{if(value!==mode)changeForm(()=>setMode(value));}}/>
        <div className="earn-grid"><article className="card staking-card">
            <h2>{mode === 'cash' ? 'Earn USDC with xiAERO' : 'Auto-compound with aXiAERO'}</h2>
            <p>{mode === 'cash' ? 'xiAERO represents your staked iAERO. Claim USDC separately.' : 'aXiAERO shares hold xiAERO and its rewards. Compounding increases the xiAERO backing per share.'}</p>
            <p>iAERO in your wallet: <strong><BalanceAmount value={snapshot?.iaero} symbol="iAERO"/></strong></p>
            {(pending.record||pending.error)&&!busy&&<Info tone="amber">{pending.error??'An earlier wallet request is unresolved. You can select an amount and review it.'} <button className="text-link" type="button" onClick={()=>{recoveryPanel.current?.scrollIntoView({block:'center',behavior:'smooth'});recoveryPanel.current?.focus({preventScroll:true});}}>Review previous request</button></Info>}
            {mode === 'compound' && <label className="xi-input">Deposit from <select aria-label="Compounding deposit token" value={source} disabled={busy||recovering} onChange={e => {const value=e.target.value as 'iaero'|'xi';if(value!==source)changeForm(()=>setSource(value));}}><option value="iaero">iAERO</option><option value="xi">Existing xiAERO</option></select></label>}
            {compoundNote&&<Info tone="blue">{compoundNote}</Info>}<label className="xi-input">{mode === 'compound' && source === 'xi' ? 'xiAERO' : 'iAERO'} to stake<input aria-label="Staking amount" value={text} placeholder={streamlined?"0.00":undefined} disabled={busy||recovering} onChange={e => {const value=e.target.value;changeForm(()=>setText(value));}} inputMode="decimal" autoComplete="off"/></label>
            {mode === 'compound' && <Info>Joining an existing compounding pool can require a proportional USDC contribution. Your review shows the exact maximum before you approve.</Info>}
            {needsBase&&<Info tone="amber">Staking and compounding run on Base. Switch to Base to continue.</Info>}
            <BaseActionButton switchOnlyWhenDisabled switchDisabled={busy || loading || recovering} variant="secondary" disabled={blocked || (mode === 'compound' && source === 'xi' ? snapshot?.xi : snapshot?.iaero) === undefined} onClick={() => changeForm(()=>setText(amount(mode === 'compound' && source === 'xi' ? snapshot?.xi : snapshot?.iaero)))}>Use available balance</BaseActionButton>
            <BaseActionButton switchDisabled={busy || loading || recovering} className="full-width" disabled={app.connected && blocked} onClick={() => void prepare(mode === 'cash' ? 'stake' : 'compoundDeposit')}>{!app.connected ? 'Connect your wallet' : 'Review stake'}</BaseActionButton>
            {streamlined&&<p className="post-stake-footnote"><Icon name="shield" size={13}/>Always reviewed by you. Always in your wallet’s control.</p>}
        </article><aside className="earn-aside">{streamlined?<><article className="post-reward-card" aria-label="USDC rewards"><div className="post-reward-label"><TokenIcon token="USDC" size={28}/>YOUR USDC REWARDS</div><div className="post-reward-amount"><strong><BalanceAmount value={snapshot?.cash} decimals={6} symbol="USDC"/></strong><span>USDC</span></div>{app.connected&&<Next72hLine row={xiNext72h(snapshot)} reading={next72Reading} onBase={live.chainId===8453} onDetails={()=>app.go('portfolio')}/>}<p>Ready when you are. Claiming leaves your staked iAERO in place.</p><BaseActionButton switchDisabled={busy||loading||recovering} disabled={blocked||!snapshot?.cash} onClick={()=>void prepare('claim')} icon="arrow">Claim USDC</BaseActionButton><small><Icon name="shield" size={12}/>Your principal stays staked.</small><div className="post-stream-status"><span className={streamActive?'active':''}><i/>{!app.connected?'Connect for your stream':streamActive===undefined?'Checking stream status':streamActive?'USDC stream active':'No active USDC stream'}</span><button type="button" disabled={busy||loading||displayRefreshing||recovering} onClick={()=>{setError('');refreshDisplay();}} aria-label="Refresh staking"><Icon name="refresh" size={12}/>Refresh</button></div></article><article className="card post-positions"><div className="post-section-heading"><h2>Your positions</h2><span>Always yours to manage</span></div><div className="post-owned-position"><TokenIcon token="xiAERO" size={24}/><span>xiAERO</span><strong><BalanceAmount value={snapshot?.xi} symbol="xiAERO"/></strong></div><div className="post-owned-position"><TokenIcon token="aXiAERO" size={24}/><span>aXiAERO</span><strong><BalanceAmount value={snapshot?.axi} symbol="aXiAERO"/></strong></div><AxiaeroRateNote deployment={deployment}/><details className="post-withdraw"><summary>Withdraw & manage <Icon name="chevron" size={15}/></summary><label className="xi-input">Position<select aria-label="Position to withdraw" value={exitToken} disabled={busy||recovering} onChange={e=>{const token=e.target.value as 'xi'|'axi';changeForm(()=>{setExitToken(token);setExitText('');});}}><option value="xi">xiAERO → liquid iAERO</option><option value="axi">aXiAERO → xiAERO</option></select></label><PartialAmount label={exitToken==='xi'?'xiAERO to withdraw':'aXiAERO shares to redeem'} value={exitText} onChange={value=>changeForm(()=>setExitText(value))} maximum={exitToken==='xi'?snapshot?.xi:snapshot?.axi}/>{exitText&&exitAmount.error&&<p className="form-error" role="alert">{exitAmount.error}</p>}<BaseActionButton variant="secondary" switchDisabled={busy||loading||recovering} disabled={blocked||!!exitAmount.error} onClick={()=>void prepare(exitToken==='xi'?'withdraw':'compoundRedeem',exitAmount.amount)}>{exitToken==='xi'?'Review withdrawal':'Review share redemption'}</BaseActionButton><p>{exitToken==='xi'?'Receive the same amount of liquid iAERO. Your earned USDC stays claimable separately.':'Redeeming returns xiAERO and reserves any unconverted USDC. Withdraw the returned xiAERO for liquid iAERO.'}</p></details>{snapshot?.exitCash!==undefined&&snapshot.exitCash>0n&&<div className="post-exit-credit"><p>Reserved exit USDC · <BalanceAmount value={snapshot.exitCash} decimals={6} symbol="USDC"/></p><BaseActionButton variant="secondary" disabled={blocked} switchDisabled={busy||loading||recovering} onClick={()=>void prepare('exitCash')}>Claim exit USDC</BaseActionButton></div>}</article></>:<><article className="card stream-funding xi-position">
            <h2>Your positions</h2><p>xiAERO: <strong>{amount(snapshot?.xi)}</strong></p><p>aXiAERO: <strong>{amount(snapshot?.axi)}</strong><AxiaeroRateNote deployment={deployment}/></p><p>Claimable USDC: <strong>{amount(snapshot?.cash, 6)}</strong></p><p>Exit USDC credit: <strong>{amount(snapshot?.exitCash, 6)}</strong></p>
            <BaseActionButton switchDisabled={busy || loading || recovering} disabled={blocked || !snapshot?.cash} onClick={() => void prepare('claim')}>Claim USDC</BaseActionButton>
            <BaseActionButton switchDisabled={busy || loading || recovering} disabled={blocked || !snapshot?.xi} onClick={() => void prepare('withdraw', snapshot?.xi)}>Withdraw xiAERO as iAERO</BaseActionButton>
            <BaseActionButton switchDisabled={busy || loading || recovering} disabled={blocked || !snapshot?.axi} onClick={() => void prepare('compoundRedeem', snapshot?.axi)}>Redeem aXiAERO</BaseActionButton>
            <BaseActionButton switchDisabled={busy || loading || recovering} disabled={blocked || !snapshot?.exitCash} onClick={() => void prepare('exitCash')}>Claim exit USDC</BaseActionButton>
            <p>Redeeming aXiAERO returns xiAERO and reserves any unconverted USDC for you. You can then withdraw xiAERO as iAERO.</p>
        </article><Button variant="secondary" onClick={() => openPanel('legacy')}>Previous stakes and rewards</Button><Button variant="ghost" disabled={busy || loading || displayRefreshing || recovering} onClick={() => { setError(''); refreshDisplay(); }}>Refresh staking</Button></>}</aside></div>
        <AxiaeroInsight deployment={deployment}/>
        {streamlined&&<section className="post-staking-notes" aria-label="How staking works"><div><Icon name="layers" size={19}/><strong>One simple stake</strong><p>Stake iAERO for xiAERO. Your principal remains withdrawable, independently of reward claims.</p></div><div><Icon name="gift" size={19}/><strong>Rewards on your terms</strong><p>Claim funded USDC when you choose, or hold aXiAERO to compound through the same pool.</p></div><div><Icon name="wallet" size={19}/><strong>You stay in control</strong><p>Review amounts, approvals and network before every wallet confirmation.</p></div></section>}
        {!!snapshot?.verificationErrors?.length&&<Info tone="amber">{snapshot.verificationErrors.join(' ')}</Info>}
        {pending.error && <Info tone="amber">{pending.error}</Info>}
        {recoveryMessage && <Info>{recoveryMessage}</Info>}
        {pendingHash && !r && !pending.record?.hash && <p><a href={'https://basescan.org/tx/' + pendingHash} target="_blank" rel="noreferrer">Track transaction ↗</a></p>}
        {displayError&&<Info tone="amber">{displayError}</Info>}
        {snapshotExpired&&<Info tone="amber">The last staking observation expired. Refresh staking to read current balances.</Info>}
        {error && <Info tone="amber">{error} Confirmed steps remain complete.</Info>}
        {steps.map(step => <p key={step.hash}><a href={'https://basescan.org/tx/' + step.hash} target="_blank" rel="noreferrer">{step.label} ↗</a></p>)}
        {r && <Dialog transaction title={failedAction?'Staking request stopped':done ? 'Action confirmed' : 'Review your staking action'} onClose={closeReview} busy={busy}>
            <p>{actionLabel[r.kind]} · {formatUnits(r.amount, r.kind === 'claim' || r.kind === 'exitCash' ? 6 : 18)} {reviewToken(r)}</p>
            {r.kind === 'compoundDeposit' && <><p>Maximum USDC contribution: <strong>{formatUnits(r.cash, 6)} USDC</strong></p><p>Minimum compounding shares: {formatUnits(r.minimum, 18)} aXiAERO</p></>}
            {r.kind === 'compoundRedeem' && <><p>Minimum returned xiAERO: {formatUnits(r.minimum, 18)}</p><p>Minimum reserved USDC: {r.cashVerified?formatUnits(r.cash,6):r.cash.toString()+' token units (USDC units unavailable)'}</p></>}
            {(r.kind === 'stake' || r.kind === 'compoundDeposit') && <p>Approval: unlimited allowance if needed. Only the reviewed amount is deposited.</p>}
            <p>Network: Base · Wallet: {r.user.slice(0, 6)}…{r.user.slice(-4)}</p>
            {steps.map(step => <p key={step.hash}>{step.label}</p>)}
            {pendingHash && <p><a href={'https://basescan.org/tx/' + pendingHash} target="_blank" rel="noreferrer">Track transaction ↗</a></p>}
            {failedAction&&<><Info tone="amber">{failedAction.error} Confirmed steps remain complete. Return to staking to review any remaining action again.</Info><Button className="full-width" onClick={closeReview}>Return to staking</Button></>}
            {!done&&!failedAction&&(pending.record||pending.error)&&<Info tone="amber">The earlier request must finish or be dismissed before you confirm this transaction.</Info>}
            {done&&<Button className="full-width" onClick={closeReview}>Back to staking</Button>}
            {!done && !failedAction && <BaseActionButton switchDisabled={busy || loading || recovering} className="full-width" disabled={busy||!!pending.record||!!pending.error} onClick={() => void confirm()}>{busy ? phase : 'Confirm in wallet'}</BaseActionButton>}
        </Dialog>}
    </div>;
}
