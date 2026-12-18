import {Button} from './components';
import {Icon,TokenIcon} from './icons';
import {usePreview} from './store';
import type {OpenPanel} from './screens';
import {useXiConfiguration} from './live/xiaero-config';
import {XiaeroEarn} from './live/xiaero-view';

export function LegacyHelpBanner(){
 const s=usePreview();
 if(s.page==='legacy')return null;
 return <aside className="legacy-help-banner" aria-label="Legacy staking and rewards">
  <span className="legacy-help-icon"><Icon name="gift" size={19}/></span>
  <div><strong>Looking for your old staking rewards?</strong><span>Your legacy rewards and withdrawals have their own home.</span></div>
  <a href="#legacy" onClick={e=>{e.preventDefault();s.go('legacy');}}>Visit Legacy <Icon name="arrow" size={16}/></a>
 </aside>;
}

export function PostCutoverStaking({openPanel}:{openPanel:OpenPanel}){
 const config=useXiConfiguration();
 if(config.deployment)return <XiaeroEarn deployment={config.deployment} openPanel={openPanel} streamlined/>;
 return <section className="post-staking page-enter"><div className="post-hero-layout"><div className="post-heading"><p className="eyebrow">YOUR iAERO, WORKING FOR YOU</p><h1>Your stake. <br/><span>Made simple.</span></h1><p>Earn USDC or let your iAERO compound. One place to manage both.</p></div><div className="post-hero-mark" aria-hidden="true"><TokenIcon token="iAERO" size={88}/></div></div>
  <div className="card post-connection" role="status"><span className={config.loading?'spinner':'post-connection-icon'}>{!config.loading&&<Icon name="info" size={24}/>}</span><h2>{config.loading?'Connecting to staking…':'Staking connection unavailable'}</h2><p>{config.loading?'Reading the current staking contracts. Your wallet stays in your control.':config.error??'The new staking deployment could not be verified.'}</p>{!config.loading&&<Button onClick={config.refresh} iconLeft="refresh">Try again</Button>}<button className="text-link" onClick={()=>openPanel('legacy')}>Looking for legacy rewards? <Icon name="arrow" size={15}/></button></div>
 </section>;
}
