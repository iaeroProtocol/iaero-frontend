// Local browser fixture only. Production does not import this entry or its sample data.
import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
import {Context,type Store} from '../../src/store';import {LiqV3Staking} from '../../src/live/liq-v3-view';
import {LiveTransactionDialog} from '../../src/live/views';import {emptyWallet} from '../../src/live/types';
import {executeLiqV3} from '../../src/live/liq-v3';import {getAddress} from 'viem';
import runtime from '../fixtures/liq-v3-runtime.json';
import '../../src/styles.css';import '../../src/readability.css';import '../../src/visual-upgrade.css';import '../../src/post-cutover.css';import '../../src/post-cutover-mobile.css';
const originalFetch=window.fetch.bind(window);window.fetch=((url:any,init?:any)=>String(url)==='/liq-v3-config.json'?Promise.resolve(Response.json({deployment:runtime.deployment})):originalFetch(url,init)) as typeof fetch;
const d=runtime.deployment,user=getAddress('0x'+'11'.repeat(20)),E=10n**18n;
function Harness(){
 const [action,setAction]=useState<any>(null),[locked,setLocked]=useState(false),[rewardsDown,setRewardsDown]=useState(false),[stake,setStake]=useState(17518308n*E),[revision,setRevision]=useState(0),[allowance,setAllowance]=useState(0n),[earned,setEarned]=useState(1285_420000n),[theme,setTheme]=useState('light');
 const [sequence]=useState(()=>({value:0}));
 const [client]=useState<any>(()=>({getChainId:async()=>8453,getBytecode:async({address}:any)=>(runtime.codes as Record<string,string>)[address.toLowerCase()]??'0x',getBlock:async()=>({number:1n,hash:'0x'+'cc'.repeat(32),timestamp:BigInt(Math.floor(Date.now()/1000))}),readContract:async()=>0n}));
 client.readContract=async({address,functionName:fn}:any)=>{
  if(fn==='stakingToken')return d.LIQ;if(fn==='rewardToken'||fn==='USDC')return d.USDC;if(fn==='LOCK_PERIOD')return 604800n;
  if(fn==='balanceOf')return address.toLowerCase()===d.LIQ.toLowerCase()?4800n*E:stake;if(fn==='earned'){if(rewardsDown)throw Error('Fixture USDC read outage');return earned;}
  if(fn==='unlockTime')return locked?BigInt(Math.floor(Date.now()/1000)+86400):0n;if(fn==='paused')return false;if(fn==='totalStaked')return stake;if(fn==='allowance')return allowance;
  if(fn==='owner'||fn==='retiredReserve'||fn==='liqReserve'||fn==='treasury')return d.owner;if(fn==='pendingOwner')return '0x'+'00'.repeat(20);if(fn==='staking')return d.core;if(fn==='WETH')return d.WETH;if(fn==='swapPolicy')return d.policy;if(fn==='converter')return d.converter;if(fn==='harvester')return d.harvester;if(fn==='treasuryDistributor')return d.router;if(fn==='bootstrap')return false;return true;
 };
 const live={address:user,chainId:8453,known:{},wallets:[],boot:{registry:{legacy:{USDC:d.USDC,LIQ:d.LIQ},liqStaking:{distributor:d.core}},metrics:{}},confirmedHashes:revision?['0x'+String(revision).padStart(64,'0')]:[]} as any;
 const context={client,state:live,canContinue:()=>true} as any;
 const execute=async(a:any)=>{const hashes=await executeLiqV3(context,a,async(_to,_abi,fn,args=[])=>{if(fn==='approve')setAllowance(args[1] as bigint);if(fn==='stake')setStake(v=>v+(args[0] as bigint));if(fn==='withdraw')setStake(v=>v-(args[0] as bigint));if(fn==='getReward')setEarned(0n);return ('0x'+(++sequence.value).toString(16).padStart(64,'0')) as any;});setRevision(n=>n+1);return {hashes};};
 const store={mode:'live',page:'liq',live,liveControls:{readClient:()=>client,walletGeneration:()=>0,refresh:async()=>{},switchToBase:async()=>{}},wallet:emptyWallet(),connected:true,activities:[],action,setAction,execute,disabledReason:()=>undefined,notify:()=>{},go:(page:string)=>document.querySelector('#fixture-feedback')!.textContent='Navigate to '+page,theme,toggleTheme:()=>setTheme(v=>v==='light'?'dark':'light')} as unknown as Store;
 document.documentElement.dataset.theme=theme;
 return <Context.Provider value={store}><div style={{position:'relative',zIndex:200,background:'#fff3cf',color:'#3a2d00',padding:12,fontSize:12}}><strong>LOCAL TEST FIXTURE · SAMPLE BALANCES · NO WALLET TRANSACTIONS</strong><div style={{display:'flex',gap:10,flexWrap:'wrap',marginTop:8}}><button onClick={()=>{setLocked(v=>!v);setRevision(n=>n+1);}}>Toggle lock</button><button onClick={()=>{setRewardsDown(v=>!v);setRevision(n=>n+1);}}>Toggle reward outage</button><button onClick={store.toggleTheme}>Toggle theme</button></div><output id="fixture-feedback"/></div><main className="main-container"><LiqV3Staking openPanel={panel=>{document.querySelector('#fixture-feedback')!.textContent='Open '+panel;}}/></main>{action&&<LiveTransactionDialog action={action} onDone={()=>setAction(null)}/>}</Context.Provider>;
}
createRoot(document.getElementById('root')!).render(<Harness/>);
