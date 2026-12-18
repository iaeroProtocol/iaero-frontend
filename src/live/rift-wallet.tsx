import {useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {createConfig,createConnector,WagmiProvider,useConfig,useConnect,useAccount,http,fallback} from 'wagmi';
import {disconnect as disconnectWagmi} from 'wagmi/actions';
import {base,mainnet,arbitrum} from 'wagmi/chains';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {getAddress,isAddress,type Address,type EIP1193Provider} from 'viem';
import {usePreview} from '../store';
import {rpcUrls} from '../restored/lib/public-rpcs';
import {selectApprovedSessionChain} from './walletconnect-session';
import {baseWorkflowActive} from './session';
type Events=EIP1193Provider;
const providerIds=new WeakMap<Events,number>();
let nextProviderId=1;
const providerKey=(p:Events|undefined)=>{if(!p)return 0;let id=providerIds.get(p);if(!id){id=nextProviderId++;providerIds.set(p,id);}return id;};
export function existingWalletConnector(provider:Events,getExpected?:()=>Address|undefined){return createConnector(config=>{
 let attached=false;
 const parseAccounts=(raw:unknown)=>Array.isArray(raw)?raw.filter((a):a is string=>typeof a==='string'&&isAddress(a,{strict:false})).map(a=>getAddress(a)):[];
 const parseChain=(raw:unknown)=>{if(typeof raw==='number'&&Number.isSafeInteger(raw)&&raw>0)return raw;if(typeof raw==='string'&&/^(?:0x[\da-f]+|\d+)$/i.test(raw)){const n=Number(BigInt(raw));if(Number.isSafeInteger(n)&&n>0)return n;}throw Error('Invalid chain ID');};
 const changed=(raw:string[])=>{try{const list=parseAccounts(raw);if(list.length)config.emitter.emit('change',{accounts:list});else{detach();config.emitter.emit('disconnect');}}catch{detach();config.emitter.emit('disconnect');}};
 const chain=(id:string)=>{try{config.emitter.emit('change',{chainId:parseChain(id)});}catch{}};
 const disconnected=(error?:{code?:number})=>{try{if(error&&typeof error==='object'&&error.code===4901)return;detach();config.emitter.emit('disconnect');}catch{}};
 const detach=()=>{if(!attached)return;attached=false;provider.removeListener?.('accountsChanged',changed);provider.removeListener?.('chainChanged',chain);provider.removeListener?.('disconnect',disconnected);};
 const accounts=async()=>parseAccounts(await provider.request({method:'eth_accounts'}));
 const chainId=async()=>parseChain(await provider.request({method:'eth_chainId'}));
 return {id:'iaero-current-wallet',name:'Current iAERO wallet',type:'injected',async connect(){const selected=await accounts();if(!selected.length)throw Error('The selected wallet is disconnected.');const expected=getExpected?.();if(expected&&selected[0].toLowerCase()!==expected.toLowerCase())throw Error('The selected wallet account differs from the connected iAERO account.');const currentChain=await chainId();if(!attached){attached=true;provider.on?.('accountsChanged',changed);provider.on?.('chainChanged',chain);provider.on?.('disconnect',disconnected);}return {accounts:selected,chainId:currentChain};},async disconnect(){detach();},getAccounts:accounts,getChainId:chainId,async getProvider(){return provider;},async isAuthorized(){try{return (await accounts()).length>0;}catch{return false;}},onAccountsChanged:changed,onChainChanged:chain,onDisconnect:disconnected,async switchChain({chainId:id}:{chainId:number}){if(baseWorkflowActive())throw Error('Finish the active Base wallet request before switching chains.');const selected=config.chains.find(c=>c.id===id);if(!selected)throw Error('Unsupported purchase chain.');const wcSwitched=await selectApprovedSessionChain(provider,id,getExpected?.());if(!wcSwitched)await provider.request({method:'wallet_switchEthereumChain',params:[{chainId:'0x'+id.toString(16)}]});let actual:number|undefined;for(let i=0;i<4;i++){try{actual=await chainId();if(actual===id)break;}catch{}if(i<3)await new Promise(r=>setTimeout(r,150*(i+1)));}if(actual!==id)throw Error('Wallet did not switch to the selected purchase chain.');config.emitter.emit('change',{chainId:id});return selected;}} as any;
 });}
async function disconnectAll(config:ReturnType<typeof createConfig>){
 const connections=[...config.state.connections.values()];
 for(const conn of connections){try{await disconnectWagmi(config,{connector:conn.connector});}catch{}}
 for(const connector of config.connectors){try{await connector.disconnect();}catch{}}
}
function Sync({children}:{children:ReactNode}){
 const s=usePreview(),config=useConfig(),{connectAsync}=useConnect(),account=useAccount(),[error,setError]=useState(false),[retry,setRetry]=useState(0);
 const p=s.liveControls?.activeProvider(),expected=s.live?.address,liveChain=s.live?.chainId;
 useEffect(()=>{
  let active=true;setError(false);
  const connector=config.connectors[0];
  if(!p||!expected||!connector){void disconnectAll(config);return()=>{active=false;};}
  if(account.isConnected&&account.address?.toLowerCase()===expected.toLowerCase())return()=>{active=false;};
  void (async()=>{
   if(config.state.connections.size>0)await disconnectAll(config);
   if(!active)return;
   const connected=await connectAsync({connector});
   if(active&&connected.accounts[0]?.toLowerCase()!==expected.toLowerCase()){
    await disconnectAll(config);
    if(active)setError(true);
   }
  })().catch(()=>{if(active)setError(true);});
  return()=>{active=false;};
 },[config,p,expected,account.isConnected,account.address,connectAsync,retry]);
 useEffect(()=>{
  let active=true;
  const connector=config.connectors[0];
  if(!connector||!expected||!account.isConnected||account.address?.toLowerCase()!==expected.toLowerCase()||liveChain===undefined||account.chainId===liveChain)return;
  void connector.getChainId().then(id=>{if(active&&id!==account.chainId)connector.onChainChanged?.('0x'+id.toString(16));}).catch(()=>{});
  return()=>{active=false;};
 },[config,expected,liveChain,account.isConnected,account.address,account.chainId]);
 if(expected&&account.address?.toLowerCase()!==expected.toLowerCase())return error?<div role="alert"><p>The selected wallet could not connect to Rift. Your saved orders are retained.</p><button className="button button-secondary" onClick={()=>setRetry(n=>n+1)}>Reconnect selected wallet</button></div>:<p role="status">Connecting your selected wallet to Rift…</p>;
 return children;
}
export function RiftWalletProvider({children}:{children:ReactNode}){
 const s=usePreview(),p=s.liveControls?.activeProvider(),expectedRef=useRef<Address|undefined>(s.live?.address);
 expectedRef.current=s.live?.address;
 const key=providerKey(p);
 const bundle=useMemo(()=>({key,query:new QueryClient({defaultOptions:{queries:{refetchOnWindowFocus:false,retry:1}}}),config:createConfig({chains:[base,mainnet,arbitrum],connectors:p?[existingWalletConnector(p,()=>expectedRef.current)]:[],multiInjectedProviderDiscovery:false,storage:null,transports:{8453:http(new URL('/api/base',window.location.origin).href),1:fallback(rpcUrls(1).map(u=>http(u,{retryCount:0}))),42161:fallback(rpcUrls(42161).map(u=>http(u,{retryCount:0})))}})}),[p,key]);
 useEffect(()=>()=>{void disconnectAll(bundle.config);},[bundle]);
 return <WagmiProvider key={bundle.key} config={bundle.config} reconnectOnMount={false}><QueryClientProvider client={bundle.query}><Sync>{children}</Sync></QueryClientProvider></WagmiProvider>;
}
