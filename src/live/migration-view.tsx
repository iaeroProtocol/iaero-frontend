import {BaseActionButton} from './base-action-button';
import {useEffect,useRef,useState} from 'react';
import {Button,Dialog,Info} from '../components';
import {usePreview} from '../store';
import {BalanceAmount} from './exact-amount';
import {PartialAmount,chosenAmount} from './partial-amount';
import {publicBaseClient,publicError} from './client';
import {accountReadClient} from './account-read-client';
import {useReadExpiry} from './use-retained-read';
import type {XiDeployment} from './xiaero-client';
import {readMigrationPositions,type MigrationPositions} from './migration-ready';
import {useXiConfiguration} from './xiaero-config';
import {useMigrationDeadline} from './migration-notice';
import './migration.css';

export function LiveMigrationDialog({onClose,onClaim,onContinue}:{onClose:()=>void;onClaim:()=>void;onContinue:()=>void}){
  const s=usePreview(),l=s.live!,config=useXiConfiguration(),deployment=config.deployment;
  const past=useMigrationDeadline(deployment?.migration?.nextClaimUtc);
  const [client]=useState(()=>s.liveControls!.readClient?.()??publicBaseClient());
  const [revision,setRevision]=useState(0),[principalText,setPrincipalText]=useState(''),[autoText,setAutoText]=useState('');
  const legacyKey=l.boot?[l.boot.registry.legacy.iAERO,l.boot.registry.legacy.stiAERO,l.boot.registry.legacy.epochDistributor,l.boot.registry.legacy.autoVault].join(':'):'';
  const key=[l.address?.toLowerCase()??'',l.chainId,s.liveControls?.walletGeneration?.()??0,l.confirmedHashes?.at(-1)??'',legacyKey].join(':');
  useEffect(()=>{setPrincipalText('');setAutoText('');},[key]);
  const [status,setStatus]=useState<{key:string;deployment?:XiDeployment;ready:boolean;positions?:MigrationPositions;checkedAt?:number;error?:string}>({key:'',ready:false});
  const pendingRead=useRef<{key:string;deployment:XiDeployment;job:Promise<MigrationPositions>}|undefined>(undefined);
  useEffect(()=>{
    let current=true;setStatus(previous=>previous.key===key&&previous.deployment===deployment?{...previous,error:undefined}:{key,deployment,ready:false});
    if(deployment&&l.boot&&l.address&&l.chainId===8453){
      let pending=pendingRead.current;
      if(!pending||pending.key!==key||pending.deployment!==deployment){
        const displayClient={...client,readContract:accountReadClient(client,l.boot).readContract};
        pending={key,deployment,job:readMigrationPositions(displayClient,deployment,l.address,l.boot.registry.legacy)};pendingRead.current=pending;
        const owned=pending,clear=()=>{if(pendingRead.current===owned)pendingRead.current=undefined;};void pending.job.then(clear,clear);
      }
      void pending.job.then(positions=>{if(current)setStatus({key,deployment,ready:true,positions,checkedAt:Date.now()});}).catch(error=>{if(current)setStatus({key,deployment,ready:false,error:publicError(error)});});
    }
    return()=>{current=false;};
  },[client,deployment,key,revision,l.readAt,l.boot]);
  const sameScope=status.key===key&&status.deployment===deployment,expired=useReadExpiry(sameScope?status.checkedAt:undefined,120000);
  const ready=sameScope&&status.ready&&!expired;
  const position=ready?status.positions:undefined,principal=position?.principal,receipts=position?.receipts,autoShares=position?.autoShares;
  const max=principal===undefined||receipts===undefined?undefined:principal<receipts?principal:receipts;
  const withdrawal=chosenAmount(principalText,max),autoWithdrawal=chosenAmount(autoText,autoShares);
  const withdrawReason=s.disabledReason('legacyWithdraw'),autoReason=s.disabledReason('oldAutoWithdraw');
  const liquid=position?.liquid;
  return <Dialog title="Move your stake to xiAERO." subtitle="Withdraw your previous principal, then choose your new staking position. Eligible old rewards stay claimable." onClose={onClose} className="legacy-dialog migration-dialog">
    <Info tone="amber">Legacy iAERO staking stops receiving new weekly allocations at cutover. Your principal and already eligible rewards stay yours. {past?'New staking rewards begin after cutover; joining later does not recover rewards already emitted.':'New staking rewards start after the cutover; moving early does not start a new reward stream.'}</Info>
    {!s.connected?<><p>Connect the wallet that owns your legacy stake or AutoVault shares.</p><Button className="full-width" onClick={()=>s.setWalletDialog(true)}>Connect your wallet</Button></>:<>
      {l.chainId!==8453&&<BaseActionButton className="full-width" disabled={l.connecting} onClick={()=>void s.liveControls!.switchToBase()}>Switch to Base</BaseActionButton>}
      <div className="migration-readiness" role="status">{ready?'New staking and compounding are open and verified.':config.error??status.error??(expired?'The last readiness check expired. Recheck migration readiness to continue.':config.loading?'Loading the migration destination…':deployment?'Checking that new staking is open…':'Migration configuration is unavailable. Refresh the page to retry.')}</div>
      {!!position?.errors.length&&<Info tone="amber">{position.errors.join(' ')}</Info>}
      <Button variant="secondary" className="full-width" disabled={config.loading} onClick={()=>{config.refresh();setRevision(n=>n+1);void s.liveControls!.refresh();}}>Recheck migration readiness</Button>
      <ol className="migration-steps">
        <li><h3>Keep your previous rewards.</h3><p>If you have just claimed, continue below. You can also claim eligible old rewards after withdrawing.</p><Button variant="secondary" onClick={onClaim}>Manage previous rewards</Button></li>
        <li><h3>Withdraw your legacy principal.</h3><p>Return the amount you choose to your wallet, then stake it in the next step. Each withdrawal needs your confirmation.</p>
          <div className="migration-position"><strong>Direct legacy stake</strong><p>Withdrawable: <BalanceAmount value={max} symbol="iAERO"/> iAERO</p>
            <PartialAmount label="Legacy iAERO to migrate" value={principalText} onChange={setPrincipalText} maximum={max}/>
            {withdrawReason&&<p className="small muted">{withdrawReason}</p>}
            <BaseActionButton className="full-width" variant="secondary" disabled={!ready||!!withdrawReason||!!withdrawal.error} onClick={()=>{if(deployment)s.setAction({kind:'legacyWithdraw',amount:withdrawal.amount,title:'Withdraw legacy stake for migration',description:'Withdraw the reviewed amount as liquid iAERO. Eligible legacy rewards remain claimable. Stake the returned iAERO in xiAERO in a separate step.',source:'Legacy iAERO staking',target:'Your wallet',approval:false,tokenSymbol:'iAERO',migrationDeployment:deployment});}}>Review legacy withdrawal</BaseActionButton>
            {principal!==undefined&&receipts!==undefined&&receipts<principal&&<Info tone="amber">Your stiAERO receipt balance limits this withdrawal. Restore any transferred receipts to withdraw the rest.</Info>}
          </div>
          <div className="migration-position"><strong>Legacy AutoVault</strong><p>Available: <BalanceAmount value={autoShares} symbol="shares"/> shares</p>
            <PartialAmount label="Legacy AutoVault shares to migrate" value={autoText} onChange={setAutoText} maximum={autoShares}/>
            <p className="small muted">Redeem shares for the vault’s corresponding iAERO principal. USDC rewards are claimed separately.</p>{autoReason&&<p className="small muted">{autoReason}</p>}
            <BaseActionButton className="full-width" variant="secondary" disabled={!ready||!!autoReason||!!autoWithdrawal.error} onClick={()=>{if(deployment)s.setAction({kind:'oldAutoWithdraw',amount:autoWithdrawal.amount,title:'Withdraw legacy AutoVault for migration',description:'Redeem the reviewed legacy AutoVault shares for liquid iAERO. Review staking into xiAERO separately afterward. Eligible legacy rewards remain claimable.',source:'Legacy AutoVault',target:'Your wallet',approval:false,tokenSymbol:'shares',migrationDeployment:deployment});}}>Review AutoVault withdrawal</BaseActionButton>
          </div>
        </li>
        <li><h3>Stake in the new pool.</h3><p>Wallet balance: <BalanceAmount value={liquid} symbol="iAERO"/> iAERO. On Stake &amp; claim, choose USDC rewards or auto-compounding and review your amount. Auto-compounding may also require a USDC contribution.</p>
          <BaseActionButton className="full-width" icon="arrow" disabled={!ready||liquid===undefined||liquid<=0n} onClick={onContinue}>Continue to new staking</BaseActionButton>
          <p className="small muted">Withdrawing alone does not migrate your stake. {past?'Complete the new staking transaction to earn future rewards.':'Complete the new staking transaction before the deadline.'}</p>
        </li>
      </ol>
    </>}
  </Dialog>;
}
