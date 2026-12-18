import {hasTransactionWindow} from '../transaction-windows';
import {fetchCurrentPositionConfig} from './current-position-config';
import {readCurrentPositions} from './current-positions-read';
import {matchingCurrentPositionRead,transientCurrentReadError} from './current-position-state';
import {liqPositionAfterFailure,liqPositionDeadline,pageRefreshNeeded,recordConfirmation,startFlowConfirmations,type ReadMark} from './display-retention';
import type {CurrentPositions} from './current-positions-read';
import {mergeWalletChoice} from './wallet-discovery';
import {readWalletDisplay,walletDisplayDeadline} from './wallet-display';
import {subscribeWalletWorkflow,walletWorkflowActive} from './session';
import {useCallback,useEffect,useRef,useState,type ReactNode} from 'react';
import {getAddress,type Address,type Hash,type EIP1193Provider} from 'viem';
import {Context,initialTheme,pageFromHash,type Store} from '../store';
import type {Action,Activity,DemoWallet,Page} from '../domain';
import {executeLiveAction,fetchBootstrap,publicBaseClient,publicError,readAccount,walletIdentity,switchedWalletIdentity,type ExecutionContext} from './client';
import {emptyWallet,initialLiveState,isLiqV3Action,liveReason,type LiveState,type WalletChoice} from './types';
import {readLiq} from './liq';
import {accountReadScope} from './account-read-client';
import {readNewPosition} from './new-stack';
import {readFundedHistory} from './legacy-history';
import {walletWorkflow} from './session';
import type {SweepPreview,SweepHooks} from './sweep';
import type {TokenFilter} from './token-filter';
import {liveValueKey,priceRewards} from './reward-value';
import {mobileWalletProvider,disconnectMobileWallet} from './walletconnect';
import {receiptReadClient} from './receipt-read-client';
import {selectApprovedSessionChain} from './walletconnect-session';

type EventProvider=EIP1193Provider&{on?:(event:string,listener:(...args:any[])=>void)=>void;removeListener?:(event:string,listener:(...args:any[])=>void)=>void;providers?:EventProvider[];isMetaMask?:boolean;isRabby?:boolean};
const historyKey=(address:Address)=>'iaero.live.activity.8453.'+address.toLowerCase();
function history(address:Address):Activity[]{try{return JSON.parse(localStorage.getItem(historyKey(address))??'[]').filter((a:Activity)=>a&&/^0x[0-9a-f]{64}$/i.test(a.hash??'')&&typeof a.title==='string').slice(0,30);}catch{return [];}}

export function LiveProvider({children}:{children:ReactNode}){
  const [live,setLive]=useState<LiveState>(initialLiveState),[wallet,setWallet]=useState<DemoWallet>(emptyWallet),[activities,setActivities]=useState<Activity[]>([]);
  const [page,setPage]=useState<Page>(pageFromHash),[walletDialog,setWalletDialog]=useState(false),[action,setAction]=useState<Action|null>(null),[toast,setToast]=useState('');
  const [theme,setTheme]=useState<'light'|'dark'>(initialTheme);
  const [receiptReads]=useState(()=>receiptReadClient(publicBaseClient())),client=receiptReads.client,[provider,setProvider]=useState<EventProvider>();
  const [valueRefresh,setValueRefresh]=useState(0),valueKey=liveValueKey(live);
  const current=useRef({live,wallet,provider,page}),generation=useRef(0),readTicket=useRef(0),sending=useRef(false),connecting=useRef(false);
  const switching=useRef<{provider:EventProvider}|undefined>(undefined);
  const confirmedRevision=useRef(0);
  const activeRead=useRef<number|null>(null),requestedSelection=useRef<{date:string;customToken:string;scope:'recent'|'all'}|undefined>(undefined);
  // Item 6: the last completed and the in-flight current-frame reads, and a 30 s
  // poll skipped while a wallet workflow was running (one read follows it).
  const completedRead=useRef<ReadMark|undefined>(undefined),inflightRead=useRef<ReadMark|undefined>(undefined),deferredPoll=useRef(false);
  current.current={live,wallet,provider,page};
  useEffect(()=>()=>{generation.current++;readTicket.current++;activeRead.current=null;requestedSelection.current=undefined;},[]);
  const update=(patch:Partial<LiveState>)=>setLive(s=>({...s,...patch}));
  const clearAccount=useCallback((patch:Partial<LiveState>={})=>{
    generation.current++;readTicket.current++;activeRead.current=null;requestedSelection.current=undefined;receiptReads.reset();setWallet(emptyWallet());setActivities([]);setAction(null);
    setLive(s=>({...initialLiveState(),boot:s.boot,bootReadAt:s.bootReadAt,wallets:s.wallets,...patch}));
  },[receiptReads]);
  const refresh=useCallback(async(date?:string,customToken?:string,historyMode?:'recent'|'all',reportFailure=false)=>{
    const ticket=++readTicket.current,old=current.current.live,previous=requestedSelection.current;
    // Keep explicit discovery/filter intent even if a user requests another
    // refresh before it commits. Automatic polling never replaces an active read.
    const includeLegacyRewards=current.current.page==='legacy'||date!==undefined||customToken!==undefined||historyMode!==undefined;
    const selection={date:date??previous?.date??old.selectedDate,customToken:customToken??previous?.customToken??old.customToken,scope:includeLegacyRewards?(historyMode??previous?.scope??old.historyMode??'recent'):'recent' as const};
    requestedSelection.current=selection;activeRead.current=ticket;deferredPoll.current=false;
    const walletGeneration=generation.current,confirmation=confirmedRevision.current;
    const mark:ReadMark|undefined=old.address&&!includeLegacyRewards?{kind:'current',liq:false,address:old.address,chainId:old.chainId,generation:walletGeneration,confirmation,startedAt:Date.now()}:undefined;
    // A legacy (full-account) read clears the current frame below, so no
    // earlier current read may satisfy a later page change.
    inflightRead.current=mark;if(!mark)completedRead.current=undefined;
    const isCurrent=()=>ticket===readTicket.current&&walletGeneration===generation.current&&confirmation===confirmedRevision.current&&current.current.live.address?.toLowerCase()===old.address?.toLowerCase()&&current.current.live.chainId===old.chainId;
    const commit=(patch:Partial<LiveState>,walletPatch?:Partial<DemoWallet>)=>{
      if(!isCurrent())return;
      if(walletPatch)setWallet(previous=>isCurrent()?{...previous,...walletPatch}:previous);
      setLive(previous=>isCurrent()?{...previous,...patch}:previous);
    };
    // B5: the legacy-LIQ row is no longer blanked by every refresh; it is
    // replaced by a newer read, or cleared by its deadline, a confirmation, a
    // failed proof or an account change.
    setLive(s=>({...s,loading:true,balancesLoading:!!old.address,rewardsLoading:includeLegacyRewards&&!!old.address,...(!includeLegacyRewards?{known:{},readAt:undefined,ethBalance:undefined,newPosition:undefined,...(old.address?{currentPositionRead:{address:old.address,walletChain:old.chainId,generation:walletGeneration,confirmation:s.confirmedHashes?.at(-1),loading:true,data:matchingCurrentPositionRead(s,walletGeneration)?.data}}:{})}:{currentPositionRead:undefined})}));
    // Only the first observation in an account scope needs a separate display
    // read. Polling and all authorization continue to use the coherent full read.
    let walletDisplay:Promise<boolean>|undefined;
    if(old.address&&!includeLegacyRewards){
      const address=old.address;
      const acceptCurrent=(data:CurrentPositions,loading:boolean)=>{
        if(!isCurrent())return;
        setLive(previous=>{
          if(!isCurrent())return previous;
          const confirmation=previous.confirmedHashes?.at(-1);
          return {...previous,currentPositionRead:{address,walletChain:old.chainId,generation:walletGeneration,confirmation,loading,data},walletPreview:{...data.wallet,walletChain:old.chainId,confirmation},balancesLoading:false};
        });
      };
      walletDisplay=fetchCurrentPositionConfig().then(config=>isCurrent()?readCurrentPositions(client,config,address,data=>acceptCurrent(data,true)):undefined).then(data=>{
        if(data)acceptCurrent(data,false);
        return !!data;
      }).catch(error=>{
        if(isCurrent())setLive(previous=>{
          if(!isCurrent())return previous;
          const retained=transientCurrentReadError(error)?matchingCurrentPositionRead(previous,walletGeneration)?.data:undefined;
          return {...previous,currentPositionRead:{address,walletChain:old.chainId,generation:walletGeneration,confirmation:previous.confirmedHashes?.at(-1),loading:false,data:retained,error:publicError(error)},walletPreview:retained?previous.walletPreview:undefined,balancesLoading:false};
        });
        return false;
      });
    }else if(old.address&&old.readAt===undefined&&!old.walletPreview){
      walletDisplay=readWalletDisplay(client,old.address).then(value=>{
        setLive(s=>isCurrent()&&s.readAt===undefined?{...s,balancesLoading:false,walletPreview:{...value,walletChain:old.chainId,confirmation:old.confirmedHashes?.at(-1)}}:s);
        return true;
      }).catch(()=>false);
    }
    try{
      const boot=await fetchBootstrap();if(ticket!==readTicket.current)return;
      setLive(s=>({...s,boot,bootReadAt:Date.now(),...(!old.address||!includeLegacyRewards?{error:undefined}:{})}));
      if(!old.address)return;
      // Current pages own independently verified xiAERO/LIQ displays. Do not
      // start legacy account, reward or replacement-stack scans behind them.
      // Preview amounts retain their account/chain/confirmation and expiry;
      // they are never promoted to a full-account proof or a write authority.
      if(!includeLegacyRewards){
        const address=old.address,wantLiq=current.current.page==='portfolio';
        // Portfolio deliberately keeps one labelled legacy-LIQ principal row.
        // Read that small summary only where it is visible; never enumerate
        // rewards. B5: it starts beside the current frame, not after it.
        if(!boot.liqStakingReady)commit({liqPosition:undefined});
        const keepOrClear=(error:unknown)=>{if(isCurrent())setLive(s=>isCurrent()?{...s,liqPosition:liqPositionAfterFailure(s.liqPosition,error)}:s);};
        const liqJob=wantLiq&&boot.liqStakingReady?accountReadScope(client,boot).then(
          pinned=>readLiq(pinned,boot,address,{rewards:false,stakeSummaryOnly:true}).then(data=>{commit({liqPosition:data});return true;},error=>{keepOrClear(error);return false;}),
          // As before, a failed account scope still reaches the refresh error below.
          error=>{keepOrClear(error);throw error;}):undefined;
        void liqJob?.catch(()=>{});
        const shown=await walletDisplay;
        const liqRead=liqJob?await liqJob:!boot.liqStakingReady;
        if(shown&&mark&&isCurrent())completedRead.current={...mark,liq:wantLiq&&liqRead};
        return;
      }
      const pinned=await accountReadScope(client,boot);
      const liqRead=boot.liqStakingReady?readLiq(pinned,boot,old.address,{rewards:false,stakeSummaryOnly:true}).then(data=>{commit({liqPosition:data});return data;}).catch(()=>{commit({liqPosition:undefined});return undefined;}):Promise.resolve(undefined);
      let freshPosition:LiveState['newPosition'];
      const newRead=boot.newStackReady?readNewPosition(pinned,boot,old.address).then(data=>{
        freshPosition=data;
        // Common wallet and replacement-stack principal must share a header.
        if(isCurrent())setLive(previous=>isCurrent()&&previous.readAt===data.timestamp?{...previous,newPosition:data}:previous);
        return {data,error:false};
      }).catch(()=>{commit({newPosition:undefined});return {data:undefined,error:true};}):Promise.resolve({data:undefined,error:false});
      let historyRead:Promise<{data?:Awaited<ReturnType<typeof readFundedHistory>>;error?:unknown}>=Promise.resolve({});
      const result={...await readAccount(pinned,boot,old.address,selection.date,selection.customToken,pinned,balances=>{
        const {wallet:walletPatch,known,...patch}=balances;
        if(!isCurrent())return;
        setWallet(previous=>isCurrent()?{...previous,...walletPatch}:previous);
        setLive(previous=>{
          if(!isCurrent())return previous;
          const position=freshPosition??previous.newPosition;
          return {...previous,...patch,walletPreview:undefined,known:{...previous.known,...known},newPosition:boot.newStackReady&&position?.timestamp===balances.readAt?position:undefined,balancesLoading:false,error:undefined};
        });
        // Funding discovery is lower priority than liquid balances and principal.
        if(selection.scope==='all')historyRead=readFundedHistory(pinned,boot,old.address!).then(data=>({data})).catch(error=>({error}));
      },{legacyRewards:includeLegacyRewards}),newPosition:undefined as LiveState['newPosition'],liqPosition:undefined as LiveState['liqPosition']},scope=selection.scope;
      const currentPosition=await newRead;if(currentPosition.error)result.errors.push('New position reads unavailable; no zero balance is inferred.');if(currentPosition.data){const fresh=currentPosition.data;result.newPosition=fresh;if(fresh.stream?.balance!==undefined){result.wallet.staked=fresh.stream.balance;result.known.staked=true;if(fresh.stream.earned!==undefined){result.wallet.earned=fresh.stream.earned;result.known.earned=true;}}if(fresh.auto?.shares!==undefined){result.wallet.autoStaked=fresh.auto.shares;result.known.autoStaked=true;}if(fresh.auto?.earned!==undefined){result.wallet.autoEarned=fresh.auto.earned;result.known.autoEarned=true;}}
      if(boot.liqStakingReady){result.liqPosition=await liqRead;if(!result.liqPosition)result.errors.push('LIQ staking balance unavailable; no zero is inferred.');}
      const funded=await historyRead;if(funded.error)result.errors.push(publicError(funded.error));if(funded.data)Object.assign(result,funded.data);
      if(!isCurrent())return;
      setWallet(previous=>isCurrent()?result.wallet:previous);
      commit({...result,balancesLoading:false,rewardsLoading:false,historyMode:scope,legacyDiscovery:scope==='all'?(result as any).legacyDiscovery:undefined,selectedDate:selection.date,customToken:selection.customToken,error:undefined});
    }catch(error){if(isCurrent()){
      // Keep the same account's last observation visible through a transient
      // outage. Legacy-dependent writes remain blocked; V3 verifies its own
      // deployment independently. Account/network changes still
      // clear all observations synchronously through clearAccount.
      setLive(s=>({...s,error:publicError(error)}));
      if(reportFailure)throw Error(publicError(error));
    }}finally{if(activeRead.current===ticket)activeRead.current=null;if(inflightRead.current===mark)inflightRead.current=undefined;if(ticket===readTicket.current)setLive(s=>({...s,loading:false,...(isCurrent()?{balancesLoading:false,rewardsLoading:false}:{})}));}
  },[client]);

  useEffect(()=>{
    // B5: the retained legacy-LIQ row expires like other display data.
    const position=live.liqPosition;if(!position)return;
    const timer=setTimeout(()=>setLive(s=>s.liqPosition===position?{...s,liqPosition:undefined}:s),Math.max(1,Math.min(2147483647,liqPositionDeadline(position)-Date.now())));
    return()=>clearTimeout(timer);
  },[live.liqPosition]);

  useEffect(()=>{
    const preview=live.walletPreview;if(!preview)return;
    const timer=setTimeout(()=>setLive(s=>s.walletPreview===preview?{...s,walletPreview:undefined}:s),Math.max(1,walletDisplayDeadline(preview)-Date.now()));
    return()=>clearTimeout(timer);
  },[live.walletPreview]);

  useEffect(()=>{
    // Poll read-only displays only while visible. Sender receipt reconciliation
    // and the persistent pending journal keep their independent lifecycle.
    // Item 6: no background poll while any wallet workflow runs (provider and
    // xiAERO flows alike); one refresh follows it unless a flow already began one.
    let active=true;
    const tick=()=>{if(document.hidden)return;if(sending.current||walletWorkflowActive()){deferredPoll.current=true;return;}if(activeRead.current===null)void refresh();};
    const resume=()=>{if(walletWorkflowActive())return;setTimeout(()=>{if(!active||!deferredPoll.current||sending.current||walletWorkflowActive())return;deferredPoll.current=false;if(!document.hidden&&activeRead.current===null)void refresh();},0);};
    tick();const timer=setInterval(tick,30000),unsubscribe=subscribeWalletWorkflow(resume);document.addEventListener('visibilitychange',tick);
    return()=>{active=false;clearInterval(timer);unsubscribe();document.removeEventListener('visibilitychange',tick);};
  },[refresh]);
  useEffect(()=>{
    const snapshot=current.current.live;
    if(!snapshot.address||!snapshot.boot||!snapshot.readAt){update({rewardValuation:undefined});return;}
    if(snapshot.error||snapshot.rewardsLoading)return;
    const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined,running=false;
    const schedule=(ms:number)=>{clearTimeout(timer);if(!controller.signal.aborted)timer=setTimeout(()=>void run(),ms);};
    const run=async()=>{
      if(controller.signal.aborted||running)return;
      if(document.hidden)return;
      running=true;
      try{
        await priceRewards(valueKey,snapshot.rewards,snapshot.boot!.registry.legacy.USDC,value=>{
          if(!controller.signal.aborted&&liveValueKey(current.current.live)===valueKey)update({rewardValuation:value});
        },controller.signal,fetch,current.current.live.rewardValuation);
      }finally{running=false;}
      if(!controller.signal.aborted)schedule(60000);
    };
    const visible=()=>{if(!document.hidden)schedule(0);};
    document.addEventListener('visibilitychange',visible);
    void run();return()=>{controller.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',visible);};
  },[valueKey,valueRefresh,live.rewardsLoading]);
  useEffect(()=>{const changed=()=>setPage(prev=>pageFromHash(prev));window.addEventListener('hashchange',changed);window.addEventListener('popstate',changed);return()=>{window.removeEventListener('hashchange',changed);window.removeEventListener('popstate',changed);};},[]);
  useEffect(()=>{document.documentElement.dataset.theme=theme;try{localStorage.setItem('iaero.preview.theme',theme);}catch{}},[theme]);
  useEffect(()=>{if(!toast)return;const timer=setTimeout(()=>setToast(''),6500);return()=>clearTimeout(timer);},[toast]);

  useEffect(()=>{
    const announce=(event:Event)=>{
      const detail=(event as CustomEvent).detail;
      if(!detail?.info?.uuid||typeof detail.info.name!=='string'||typeof detail.provider?.request!=='function')return;
      const choice:WalletChoice={id:detail.info.uuid,name:detail.info.name.slice(0,60),rdns:String(detail.info.rdns??''),provider:detail.provider,source:'announced'};
      setLive(s=>{const wallets=mergeWalletChoice(s.wallets,choice);return wallets===s.wallets?s:{...s,wallets};});
    };
    window.addEventListener('eip6963:announceProvider',announce);window.dispatchEvent(new Event('eip6963:requestProvider'));
    const timer=setTimeout(()=>{
      const injected=(window as unknown as {ethereum?:EventProvider}).ethereum;
      for(const [i,p] of (injected?.providers??(injected?[injected]:[])).entries()){
        if(typeof p?.request!=='function')continue;
        setLive(s=>{const wallets=mergeWalletChoice(s.wallets,{id:'injected-'+i,name:p.isRabby?'Rabby':p.isMetaMask?'MetaMask':'Browser wallet',rdns:'',provider:p,source:'injected'});return wallets===s.wallets?s:{...s,wallets};});
      }
    },600);
    return()=>{clearTimeout(timer);window.removeEventListener('eip6963:announceProvider',announce);};
  },[]);

  useEffect(()=>{
    if(!provider)return;
    let active=true,identityChanging=false;
    const change=async(retainAddress=false,dropOnFailure=false)=>{
      if(!active)return;
      identityChanging=true;
      const walletName=current.current.live.walletName;
      // Retain the public connection through a chain transition, but clear its
      // balances and chain ID immediately. Writes require a fresh identity.
      clearAccount({address:retainAddress?current.current.live.address:undefined,loading:true,walletName,connecting:!!switching.current});
      const ticket=generation.current;
      try{const identity=retainAddress?await switchedWalletIdentity(provider,()=>active&&ticket===generation.current):await walletIdentity(provider);if(!active||ticket!==generation.current)return;
        setLive(s=>({...s,...identity,walletName:s.wallets.find(w=>w.provider===provider)?.name??walletName,loading:!!identity.address}));
        if(identity.address)setActivities(history(identity.address));
      }catch(error){if(active&&ticket===generation.current){if(dropOnFailure){switching.current=undefined;clearAccount({error:publicError(error)});setProvider(undefined);}else update({loading:false,error:publicError(error)});}}
      finally{if(ticket===generation.current)identityChanging=false;}
    };
    // [VERIFIED: EIP-1193 Connectivity/Provider Errors] 4901 describes one
    // unavailable chain. A network transition must not revoke the wallet.
    const disconnected=(error?:{code?:number;name?:string})=>{if(!active)return;if(error?.code===4901||switching.current?.provider===provider&&error?.code!==4900&&error?.code!==6000&&error?.name!=='USER_DISCONNECTED'){void change(true,true);return;}switching.current=undefined;clearAccount();setProvider(undefined);};
    // During an identity read the rendered account/network may still be the
    // previous one. A return event must invalidate that read too (A → B → A).
    const accountsChanged=(accounts:unknown)=>{if(!identityChanging&&Array.isArray(accounts)&&typeof accounts[0]==='string'&&accounts[0].toLowerCase()===current.current.live.address?.toLowerCase())return;void change();};
    const chainChanged=(chain:unknown)=>{try{if(!identityChanging&&typeof chain==='string'&&Number(BigInt(chain))===current.current.live.chainId)return;}catch{/* Unknown event payloads clear the account scope. */}void change(true);};
    provider.on?.('accountsChanged',accountsChanged);provider.on?.('chainChanged',chainChanged);provider.on?.('disconnect',disconnected);
    return()=>{active=false;provider.removeListener?.('accountsChanged',accountsChanged);provider.removeListener?.('chainChanged',chainChanged);provider.removeListener?.('disconnect',disconnected);};
  },[provider,clearAccount]);
  useEffect(()=>{
    if(!live.address)return;
    // Item 6: a page change reuses a matching current frame under 15 s old.
    const need={kind:page==='legacy'?'legacy' as const:'current' as const,liq:page==='portfolio',address:live.address,chainId:live.chainId,generation:generation.current,confirmation:confirmedRevision.current};
    if(pageRefreshNeeded(need,completedRead.current,activeRead.current===null?undefined:inflightRead.current))void refresh();
  },[live.address,live.chainId,page,refresh]);
  const connectMobile=async()=>{if(connecting.current)return;connecting.current=true;const ticket=generation.current;update({connecting:true,error:undefined});try{const p=await mobileWalletProvider(),identity=await switchedWalletIdentity(p,()=>ticket===generation.current);if(!identity.address)throw Error('The wallet session has no authorized account. Reconnect WalletConnect and approve an account on Base.');if(ticket!==generation.current)return;const address=identity.address;clearAccount({...identity,walletName:'WalletConnect',loading:true});setProvider(p);setActivities(history(address));setWalletDialog(false);try{localStorage.setItem('iaero.wallet.connector.v1','walletconnect');}catch{}}catch(error){if(ticket===generation.current)update({error:publicError(error)});}finally{connecting.current=false;update({connecting:false});}};
  useEffect(()=>{let active=true;const ticket=generation.current;try{if(localStorage.getItem('iaero.wallet.connector.v1')==='walletconnect')void mobileWalletProvider(false).then(async p=>{if(!p||!active||ticket!==generation.current||connecting.current||current.current.provider)return;const identity=await walletIdentity(p);if(!identity.address)return;if(active&&ticket===generation.current&&!connecting.current&&!current.current.provider){clearAccount({...identity,walletName:'WalletConnect',loading:true});setProvider(p);setActivities(history(identity.address));}}).catch(()=>{});}catch{}return()=>{active=false;};},[clearAccount]);
  const connectWallet=async(id:string)=>{
    if(connecting.current)return;connecting.current=true;update({connecting:true,error:undefined});
    try{
      const choice=current.current.live.wallets.find(w=>w.id===id);if(!choice)throw Error('Choose an available browser wallet.');
      const p=choice.provider as EventProvider;
      const accounts=await p.request({method:'eth_requestAccounts'});if(!accounts[0])throw Error('No wallet account was selected.');
      const address=getAddress(accounts[0]),chainId=Number(BigInt(await p.request({method:'eth_chainId'})));
      try{localStorage.setItem('iaero.wallet.connector.v1','injected');}catch{}clearAccount({address,chainId,walletName:choice.name,loading:true});setProvider(p);setActivities(history(address));setWalletDialog(false);
    }catch(error){update({error:publicError(error)});}finally{connecting.current=false;update({connecting:false});}
  };
  const switchToBase=async()=>{
    if(switching.current)return;
    const p=current.current.provider;if(!p){setToast('Connect your wallet first.');return;}if(sending.current||walletWorkflowActive()){setToast('Finish the current wallet request before switching networks.');return;}
    const attempt={provider:p},walletName=current.current.live.walletName;switching.current=attempt;update({connecting:true,error:undefined});
    try{if(!await selectApprovedSessionChain(p,8453,current.current.live.address))await p.request({method:'wallet_switchEthereumChain',params:[{chainId:'0x2105'}]});
      const identity=await switchedWalletIdentity(p,()=>switching.current===attempt,8453);
      if(switching.current!==attempt)return;
      if(!identity.address){clearAccount({walletName});setProvider(undefined);throw Error('The wallet session has no authorized account. Reconnect WalletConnect and approve an account on Base.');}
      // chainChanged may already have committed this identity and started its
      // refresh. Clearing it again cancels that read without changing the
      // effect's account/chain dependencies, leaving balances blank until poll.
      const committed=current.current.live;
      if(committed.address?.toLowerCase()!==identity.address.toLowerCase()||committed.chainId!==identity.chainId)clearAccount({...identity,walletName,loading:true,connecting:true});
      setActivities(history(identity.address));
      if(identity.chainId!==8453)throw Error('The wallet has not switched to Base yet. Choose Base in your wallet, then try again.');
    }catch(error){if(switching.current===attempt){update({error:publicError(error)});setToast(publicError(error));}}
    finally{if(switching.current===attempt){switching.current=undefined;update({connecting:false});}}
  };
  const recordConfirmed=(address:Address,activity:Activity,ticket:number)=>{
    if(!activity.hash)return;
    const records=[activity,...history(address).filter(a=>a.hash!==activity.hash)].slice(0,30);
    try{localStorage.setItem(historyKey(address),JSON.stringify(records));}catch{}
    if(ticket===generation.current&&current.current.live.address?.toLowerCase()===address.toLowerCase()){
      confirmedRevision.current++;
      setActivities(records);setLive(s=>({...s,...recordConfirmation(s,activity.hash!)}));
    }
  };
  const guarded=async<T,>(run:(context:ExecutionContext)=>Promise<T>,kind?:Action['kind'])=>{
    if(sending.current)throw Error('A wallet request is already in progress.');
    const snapshot=current.current,ticket=generation.current;
    if(!snapshot.provider||!snapshot.live.address)throw Error('Connect a wallet first.');
    if(snapshot.live.chainId!==8453)throw Error('Switch to Base before continuing.');
    if(snapshot.live.error&&!isLiqV3Action(kind))throw Error('Refresh Base contract data successfully before starting a transaction.');
    // B4: a new flow starts its own receipt list; the display epoch
    // (confirmedHashes.at(-1)) is never reset, so earlier confirmations still bind.
    sending.current=true;const confirmed:Hash[]=[];update({lastHash:undefined,progress:undefined,...startFlowConfirmations()});
    const onConfirmed=(activity:Activity)=>{
      if(activity.hash&&!confirmed.includes(activity.hash))confirmed.push(activity.hash);
      recordConfirmed(snapshot.live.address!,activity,ticket);
    };
    try{
      return await walletWorkflow(snapshot.live.address,()=>run({client,provider:snapshot.provider!,state:snapshot.live,canContinue:()=>ticket===generation.current,onConfirmed,onProgress:progress=>{if(ticket===generation.current)update({progress,lastHash:undefined});},onBroadcast:hash=>{
        if(ticket===generation.current)update({lastHash:hash,progress:'Transaction submitted. Waiting for Base confirmation…'});
      }}),client);
    }catch(error){throw Object.assign(Error(publicError(error)),{confirmedHashes:confirmed.slice()});}finally{sending.current=false;if(ticket===generation.current)void refresh();}
  };
  const execute=async(request:Action)=>{
    const reason=liveReason(request.kind,current.current.live,!!current.current.live.address);if(reason)throw Error(reason);
    return guarded(async context=>{
      const result=await executeLiveAction({...context,action:request});
      if(!('activities' in result))context.onConfirmed?.(result.activity);
      const noAction='noAction' in result?result.noAction:undefined;
      setToast(noAction??'Confirmed on Base. Refreshing your balances.');
      const hashes=result.hashes??('hash' in result&&result.hash?[result.hash]:[]);
      if(!hashes.length&&!noAction)throw Error('No transaction was confirmed. Refresh the position before trying again.');
      return {hashes,noAction};
    },request.kind);
  };
  const go=(p:Page)=>{setPage(p);if(window.location.pathname!=='/'){try{window.history.pushState(null,'','/'+window.location.search+'#'+p);}catch{window.location.hash=p;}}else window.location.hash=p;window.scrollTo({top:0,behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});};
  const value:Store={mode:'live',live,liveControls:{currentPositionsManaged:()=>current.current.page!=='legacy',walletGeneration:()=>generation.current,activeProvider:()=>current.current.provider,readClient:()=>client,recordConfirmed,connectMobile,connectWallet,switchToBase,refresh:()=>refresh(),loadAllLegacy:()=>refresh(undefined,undefined,'all'),loadLegacy:(date,custom)=>refresh(date,custom,'recent'),retryBaseReads:async()=>{await receiptReads.reconcile();await refresh(undefined,undefined,undefined,true);},refreshRewardValues:()=>setValueRefresh(n=>n+1),approveDeposit:(review,hooks)=>guarded(async context=>(await import('./deposit')).runDepositApproval(context,review,hooks)),deposit:(review,hooks)=>guarded(async context=>(await import('./deposit')).runDeposit(context,review,hooks)),sweep:(preview:SweepPreview,hooks?:SweepHooks)=>guarded(async context=>{const [{runSweep},{default:staticTokenFilter}]=await Promise.all([import('./sweep'),import('../../config/spam-tokens.base.json')]);const boot=context.state.boot;return runSweep(boot&&!boot.tokenFilter?{...context,state:{...context.state,boot:{...boot,tokenFilter:staticTokenFilter as TokenFilter}}}:context,preview,hooks);}),approve:async()=>{throw Error('This route has no accepted deployed approval target.');}},
    disabledReason:kind=>liveReason(kind,live,!!live.address),page,go,connected:!!live.address,connect:()=>setWalletDialog(true),
    disconnect:()=>{if(sending.current||walletWorkflowActive()){setToast('Finish the wallet request before disconnecting.');return;}switching.current=undefined;try{localStorage.removeItem('iaero.wallet.connector.v1');}catch{}if(current.current.live.walletName==='WalletConnect')void disconnectMobileWallet().catch(()=>{});clearAccount();setProvider(undefined);setWalletDialog(false);},
    wallet,activities,flags:{paused:!live.boot?.newStackReady,rewardsUnavailable:true,nftEnabled:false},setFlags:()=>{},
    walletDialog,setWalletDialog,action,setAction:next=>{if(next&&(walletWorkflowActive()||hasTransactionWindow())){setToast('Reopen or close your transaction status card before starting another flow.');return;}setAction(next);},execute,notify:setToast,toast,dismissToast:()=>setToast(''),reset:()=>void refresh(),theme,toggleTheme:()=>setTheme(t=>t==='light'?'dark':'light')};
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
