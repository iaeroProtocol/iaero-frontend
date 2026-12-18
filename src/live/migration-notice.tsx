import {Button} from '../components';
import {useEffect,useState} from 'react';
import {Icon} from '../icons';
import campaign from '../../public/xiaero-config.json';
import './migration.css';

export const migrationCampaign=campaign.enabled===true&&campaign.migration?.phase==='migration';
export function useMigrationDeadline(nextClaimUtc=campaign.migration.nextClaimUtc){
  const [now,setNow]=useState(()=>Date.now()),deadline=Date.parse(nextClaimUtc),past=now>=deadline;
  useEffect(()=>{
    if(past||!Number.isFinite(deadline))return;
    const timer=setTimeout(()=>setNow(Date.now()),Math.min(Math.max(1,deadline-Date.now()),2147483647));
    return()=>clearTimeout(timer);
  },[deadline,past,now]);
  return past;
}
export function MigrationDeadlineBanner({onMigrate}:{onMigrate:()=>void}){
  const past=useMigrationDeadline();
  if(!migrationCampaign)return null;
  return <section className="migration-deadline" aria-label="Staking migration deadline">
    <span className="migration-deadline-icon"><Icon name="layers" size={26}/></span>
    <div><p className="eyebrow">ACTION REQUIRED · iAERO STAKING</p><h2>{past?'Migrate to earn future staking rewards.':'Migrate before 12 November · 00:01 UTC.'}</h2>
      <p>{past?'The migration deadline was 12 November 2026 at 00:01 UTC. Legacy stakes stop receiving new weekly allocations at cutover. Migrate now to earn future xiAERO rewards.':'Legacy iAERO stakes will stop receiving new weekly rewards at the 12 November 2026 claim. Move your stake to xiAERO before that claim to keep earning.'}</p>
      <small>Your principal and eligible legacy rewards remain yours. Late migration misses rewards emitted before you join.</small></div>
    <Button icon="arrow" onClick={onMigrate}>Migrate your stake</Button>
  </section>;
}
export function MigrationNextStep({onMigrate}:{onMigrate:()=>void}){
  const past=useMigrationDeadline();
  if(!migrationCampaign)return null;
  return <section className="migration-next-step" aria-label="Migrate after claiming">
    <span className="eyebrow">YOUR NEXT STEP</span><h3>Keep earning after 12 November.</h3>
    <p>{past?'Migrate your iAERO now to earn future xiAERO rewards.':'Migrate your iAERO before the next weekly claim on 12 November at 00:01 UTC.'} This includes iAERO just compounded into legacy staking. Eligible old rewards remain claimable after you move.</p>
    <Button className="full-width" icon="arrow" onClick={onMigrate}>Migrate your stake</Button>
  </section>;
}
