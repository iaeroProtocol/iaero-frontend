// Local fixture only: production never imports this entry. No wallet or RPC sends.
import React,{useState} from 'react';import{createRoot}from'react-dom/client';
import{Context,type Store}from'../../src/store';import LiqDialog from'../../src/live/liq-view';import{executeLiq,LIQ_STAKING_ABI}from'../../src/live/liq';
import{LiveTransactionDialog}from'../../src/live/views';import{emptyWallet}from'../../src/live/types';
import{ContractFunctionRevertedError,encodeErrorResult,getAddress}from'viem';import registry from'../../config/base.registry.json';
import '../../src/styles.css';import '../../src/readability.css';import '../../src/visual-upgrade.css';import '../../src/post-cutover.css';import '../../src/post-cutover-mobile.css';
const user=getAddress('0xbc233965708251f4ec7a48fe7062e02364133279'),anon=getAddress('0x79bbf4508b1391af3a0f4b30bb5fc4aa9ab0e07c'),hash=('0x'+'ab'.repeat(32)) as `0x${string}`,E=10n**18n;
const originalFetch=window.fetch.bind(window);
window.fetch=((url:any,init?:any)=>String(url)==='/legacy-liq-preservation.json'?Promise.resolve(Response.json({version:1,enabled:true,chainId:8453,distributor:registry.liqStaking.distributor,funded:false,snapshotBlock:'100',snapshotBlockHash:hash,cutoverTx:hash,ledgerSHA256:'cd'.repeat(32),coveredTokens:[anon],wallets:{[user.toLowerCase()]:{account:user,rewards:[{token:anon,symbol:'Anon',fairUnpaidFloorRaw:'625400146596998086',alreadyClaimedRaw:'0',currentLegacyPendingRaw:'997149167842500000'}]}}})):String(url).startsWith('/api/')?Promise.resolve(Response.json({})):originalFetch(url,init)) as typeof fetch;
function Harness(){
 const[action,setAction]=useState<any>(null),[stake,setStake]=useState(1_500_000n*E),[revision,setRevision]=useState(0);
 const[client]=useState<any>(()=>({getBlock:async()=>({number:200n,hash,timestamp:BigInt(Math.floor(Date.now()/1000))}),readContract:async()=>0n,simulateContract:async()=>({})}));
 client.readContract=async({address,functionName:fn,args=[]}:any)=>{
  if(fn==='paused'||fn==='tokenExists')return false;if(fn==='maxTotalStaked')return 1n;
  if(fn==='getPendingRewards')return [[registry.legacy.USDC],[20_000_000n]];
  if(fn==='balanceOf')return address.toLowerCase()===registry.liqStaking.distributor.toLowerCase()?stake:0n;
  if(fn==='unlockTime'||fn==='creditOf'||fn==='rewardDebt')return 0n;
  if(fn==='totalLIQStaked'||fn==='maxStakePerUser')return 17_518_308n*E;
  if(fn==='PRECISION')return E;if(fn==='accRewardPerShare')return args[0].toLowerCase()===anon.toLowerCase()?664766111895n:0n;
  if(fn==='decimals')return address.toLowerCase()===registry.legacy.USDC.toLowerCase()?6:18;if(fn==='symbol')return address.toLowerCase()===registry.legacy.USDC.toLowerCase()?'USDC':'Anon';throw Error(fn);
 };
 client.simulateContract=async({functionName:fn,args=[]}:any)=>{if(fn==='claimMany'&&args[0].some((t:string)=>t.toLowerCase()===anon.toLowerCase()))throw new ContractFunctionRevertedError({abi:LIQ_STAKING_ABI,functionName:'claimMany',data:encodeErrorResult({abi:LIQ_STAKING_ABI,errorName:'ERC20InsufficientBalance',args:[registry.liqStaking.distributor as any,88691443041685632n,997149167842500000n]})});return {};};
 const live={address:user,chainId:8453,known:{},wallets:[],readAt:revision,boot:{registry,liqStakingReady:true},confirmedHashes:revision?[hash]:[]} as any;
 const execute=async(a:any)=>{const hashes=await executeLiq({client,state:live}as any,a,async(_address,_abi,fn,args=[])=>{if(fn!=='unstake')throw Error('Fixture permits only principal withdrawal');setStake(v=>v-(args[0]as bigint));(window as any).__syntheticPrincipalSends=((window as any).__syntheticPrincipalSends??0)+1;return hash;});setRevision(v=>v+1);return{hashes};};
 const store={mode:'live',page:'liq',live,liveControls:{readClient:()=>client,walletGeneration:()=>0,refresh:async()=>{}},wallet:emptyWallet(),connected:true,activities:[],action,setAction,execute,disabledReason:()=>undefined,notify:()=>{},go:()=>{},theme:'light'}as unknown as Store;
 return <Context.Provider value={store}><div style={{background:'#fff3cf',padding:12,fontSize:12}}>LOCAL TEST FIXTURE · HISTORICAL SAMPLE · NO WALLET OR BROADCAST</div><main className="main-container"><LiqDialog embedded legacyOnly onClose={()=>{}}/></main>{action&&<LiveTransactionDialog action={action} onDone={()=>setAction(null)}/>}</Context.Provider>;
}
createRoot(document.getElementById('root')!).render(<Harness/>);
