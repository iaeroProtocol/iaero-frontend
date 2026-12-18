import {isAddress,keccak256,multicall3Abi,parseAbi,type Address,type Hash} from 'viem';
import registry from '../../config/base.registry.json';
import policy from '../../config/protocol-yield.json';
import {LIQ_CORE_ABI,type LiqDeployment} from '../protocol/liq-v3-deployment';
import type {BaseClient} from './client';
import {displayReadScope,DisplaySnapshotChanged} from './display-read-scope';
import {LIQ_STREAM_ABI,LIQ_STREAM_GETTERS,readLiqV3Principal,type LiqV3Position} from './liq-v3';
import {MULTICALL_BATCH_BYTES} from './read-concurrency';
import {readWalletDisplay,type WalletDisplaySnapshot} from './wallet-display';
import {AXI_ABI,XI_ABI,type XiDeployment,type XiSnapshot} from './xiaero-client';
import {readXiDisplay} from './xiaero-display';

export type CurrentPositionConfig={xi?:XiDeployment;liq?:LiqDeployment;xiError?:string;liqError?:string};
// Raw aXiAERO observation for the aXiAERO card, from this same pinned and
// header-checked frame. Present only on the final result, and only when the
// vault and USDC proofs hold (the facts of verifyXiDeployment 'vaultCash').
// perShare is previewRedeem(1e18) as returned; the card applies its own checks.
export type SharedAxiObservation={perShare?:unknown;shares?:bigint;receipts?:bigint;usdc?:bigint};
export type CurrentPositions={
 address:Address;block:bigint;blockHash:Hash;timestamp:number;at:number;wallet:WalletDisplaySnapshot;
 xiDeployment?:XiDeployment;liqDeployment?:LiqDeployment;xi?:XiSnapshot;liq?:LiqV3Position;
 axiaero?:SharedAxiObservation;
 xiError?:string;liqError?:string;errors:string[];
};
const WAD=10n**18n;

const ERC20=parseAbi(['function balanceOf(address) view returns(uint256)','function decimals() view returns(uint8)']);
const same=(a:unknown,b:unknown)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const uint=(v:unknown):v is bigint=>typeof v==='bigint'&&v>=0n&&v<2n**256n;
const validHash=(v:unknown):v is Hash=>typeof v==='string'&&/^0x[\da-f]{64}$/i.test(v);
function transportError(error:unknown){
 for(let e:any=error,n=0;e&&n<12;e=e.cause,n++)if(['HttpRequestError','TimeoutError'].includes(e.name))return true;
 return false;
}
const walletTokens=[['aero',registry.aero.token],['iaero',registry.legacy.iAERO],['usdc',registry.legacy.USDC],['liq',registry.legacy.LIQ]] as const;
const XI_ERROR='Current iAERO staking principal could not be verified.';
const LIQ_ERROR='Current LIQ staking principal could not be verified.';
const CASH_ERROR='USDC verification is unavailable. Principal remains separate.';
type Frame=Awaited<ReturnType<typeof displayReadScope>>;
type Getter={key:string;address:Address;abi:readonly unknown[];functionName:string;args:readonly unknown[]};
type AggregateResult={status:'success';result:unknown}|{status:'failure'};

function clone(data:CurrentPositions):CurrentPositions{
 return {...data,errors:[...data.errors],wallet:{...data.wallet,amounts:{...data.wallet.amounts}},axiaero:data.axiaero?{...data.axiaero}:undefined,
  xi:data.xi?{...data.xi,verificationErrors:data.xi.verificationErrors?[...data.xi.verificationErrors]:undefined}:undefined,
  liq:data.liq?{...data.liq,errors:[...data.liq.errors]}:undefined};
}
function xiConfig(d:XiDeployment|undefined){
 return !!d&&d.enabled===true&&d.version===1&&d.chainId===8453&&isAddress(d.core)&&isAddress(d.vault)
  &&same(d.iAERO,registry.legacy.iAERO)&&same(d.USDC,registry.legacy.USDC)
  &&new Set([d.core,d.vault,d.iAERO,d.USDC].map(a=>a.toLowerCase())).size===4;
}
function liqConfig(d:LiqDeployment|undefined){
 return !!d&&d.enabled===true&&(d.version===3||d.version===4)&&d.chainId===8453&&isAddress(d.core)
  &&same(d.LIQ,registry.legacy.LIQ)&&same(d.USDC,registry.legacy.USDC)
  &&new Set([d.core,d.LIQ,d.USDC].map(a=>a.toLowerCase())).size===3;
}
function frameData(frame:Frame,config:CurrentPositionConfig,user:Address):CurrentPositions{
 const {block:b,at}=frame,timestamp=Number(b.timestamp);
 return {address:user,block:b.number,blockHash:b.hash!,timestamp,at,
  wallet:{address:user,block:b.number,blockHash:b.hash!,timestamp,at,amounts:{}},
  xiDeployment:config.xi,liqDeployment:config.liq,xiError:config.xiError,liqError:config.liqError,
  errors:[config.xiError,config.liqError].filter((e):e is string=>!!e)};
}

// Only current display observations use this frame. Nothing here creates an
// execution context or reuses a proof across a refresh, approval or transaction.
export async function readCurrentPositions(client:BaseClient,config:CurrentPositionConfig,user:Address,onProgress?:(data:CurrentPositions)=>void):Promise<CurrentPositions>{
 const frame=await displayReadScope(client),c=frame.client,b=frame.block;
 const xi=xiConfig(config.xi)?config.xi:undefined,liq=liqConfig(config.liq)?config.liq:undefined;
 const batchPolicy=policy.readBatch as typeof policy.readBatch&{enabled?:boolean};
 const mc=isAddress(batchPolicy.address)?batchPolicy.address as Address:undefined;
 const addresses=new Map<string,Address>();
 const addCode=(address:Address)=>addresses.set(address.toLowerCase(),address);
 if(xi)for(const address of [xi.iAERO,xi.core,xi.vault,xi.USDC])addCode(address);
 if(liq)for(const address of [liq.LIQ,liq.core,liq.USDC])addCode(address);
 if(mc)addCode(mc);
 const hashes=new Map<string,Hash|undefined>();
 // All frame runtimes in one round (the transport still splits JSON-RPC
 // batches); each is hashed and compared with its accepted value below.
 await Promise.all([...addresses.values()].map(async address=>{
  try{const code=await c.getBytecode({address,blockNumber:b.number});hashes.set(address.toLowerCase(),code&&code!=='0x'?keccak256(code):undefined);}
  catch(error){if(error instanceof DisplaySnapshotChanged)throw error;hashes.set(address.toLowerCase(),undefined);}
 }));
 const proved=(address:Address,expected:unknown)=>validHash(expected)&&same(hashes.get(address.toLowerCase()),expected);
 const multicallReady=batchPolicy.enabled!==false&&!!mc&&proved(mc,batchPolicy.runtimeHash)&&typeof client.multicall==='function';
 if(!multicallReady)return fallback(frame,config,user,proved,onProgress);

 const jobs:Getter[]=[];
 const add=(key:string,address:Address,abi:readonly unknown[],functionName:string,args:readonly unknown[]=[])=>jobs.push({key,address,abi,functionName,args});
 for(const [field,address] of walletTokens)add('wallet.'+field,address as Address,ERC20,'balanceOf',[user]);
 add('wallet.eth',mc,multicall3Abi,'getEthBalance',[user]);
 add('usdc.decimals',registry.legacy.USDC as Address,ERC20,'decimals');
 const xiCoreCode=!!xi&&proved(xi.iAERO,xi.codeHashes.iAERO)&&proved(xi.core,xi.codeHashes.core);
 const xiVaultCode=xiCoreCode&&!!xi&&proved(xi.vault,xi.codeHashes.vault);
 const liqCoreCode=!!liq&&proved(liq.LIQ,liq.codeHashes.LIQ)&&proved(liq.core,liq.codeHashes.core);
 if(xi&&xiCoreCode){
  add('xi.tokenDecimals',xi.iAERO,ERC20,'decimals');
  for(const fn of ['stakingToken','rewardToken'] as const)add('xi.'+fn,xi.core,XI_ABI,fn);
  add('xi.decimals',xi.core,ERC20,'decimals');
  add('xi.balance',xi.core,XI_ABI,'balanceOf',[user]);
  add('xi.earned',xi.core,XI_ABI,'earned',[user]);
  for(const fn of ['paused','totalSupply','lastNotifiedAt','periodFinish','rewardRate','PRECISION'] as const)add('xi.'+fn,xi.core,XI_ABI,fn);
 }
 if(xi&&xiVaultCode){
  for(const fn of ['stream','receipt','USDC'] as const)add('vault.'+fn,xi.vault,AXI_ABI,fn);
  add('vault.decimals',xi.vault,ERC20,'decimals');
  add('vault.balance',xi.vault,AXI_ABI,'balanceOf',[user]);
  add('vault.cash',xi.vault,AXI_ABI,'claimableUSDC',[user]);
  add('vault.paused',xi.vault,AXI_ABI,'paused');
  // The aXiAERO conversion price, so the card reuses this frame's proofs.
  add('vault.perShare',xi.vault,AXI_ABI,'previewRedeem',[WAD]);
 }
 if(liq&&liqCoreCode){
  for(const fn of ['stakingToken','rewardToken','LOCK_PERIOD','paused','totalStaked'] as const)add('liq.'+fn,liq.core,LIQ_CORE_ABI,fn);
  for(const fn of ['balanceOf','unlockTime','earned'] as const)add('liq.'+fn,liq.core,LIQ_CORE_ABI,fn,[user]);
  // USDC stream facts for the 72-hour display only, from the same proven frame.
  for(const [field,fn] of LIQ_STREAM_GETTERS)add('liq.stream.'+field,liq.core,LIQ_STREAM_ABI,fn);
 }
 let aggregate:AggregateResult[];
 try{
  const result:unknown=await client.multicall({
   contracts:jobs.map(({address,abi,functionName,args})=>({address,abi,functionName,args})),
   blockNumber:b.number,multicallAddress:mc,allowFailure:true,batchSize:MULTICALL_BATCH_BYTES,
  } as any);
  if(!Array.isArray(result)||result.length!==jobs.length||!result.every(r=>r&&typeof r==='object'&&(r.status==='failure'||r.status==='success'&&'result' in r)))throw Error('Incomplete current position aggregate');
  aggregate=result;
 }catch(error){
  if(error instanceof DisplaySnapshotChanged)throw error;
  return fallback(frame,config,user,proved,onProgress);
 }
 const values=new Map(jobs.map((job,i)=>[job.key,aggregate[i].status==='success'?(aggregate[i] as {result:unknown}).result:undefined]));
 const get=(key:string)=>values.get(key),u=(key:string)=>uint(get(key))?get(key) as bigint:undefined;
 const bool=(key:string)=>typeof get(key)==='boolean'?get(key) as boolean:undefined;
 const units=get('usdc.decimals')===6;
 let data=frameData(frame,config,user),axiReady=false;
 for(const [field] of walletTokens){const amount=u('wallet.'+field);if(amount!==undefined&&(field!=='usdc'||units))data.wallet.amounts[field]=amount;}
 const eth=u('wallet.eth');if(eth!==undefined)data.wallet.amounts.eth=eth;
 if(Object.keys(data.wallet.amounts).length<5)data.errors.push('Some wallet balances are unavailable.');

 const xiCore=xi&&xiCoreCode&&same(get('xi.stakingToken'),xi.iAERO)&&same(get('xi.rewardToken'),xi.USDC)&&get('xi.tokenDecimals')===18&&get('xi.decimals')===18;
 if(xi&&xiCore){
  const vault=xiVaultCode&&same(get('vault.stream'),xi.core)&&same(get('vault.receipt'),xi.core)&&same(get('vault.USDC'),xi.USDC)&&get('vault.decimals')===18;
  const cash=units&&proved(xi.USDC,xi.codeHashes.USDC),shares=vault?u('vault.balance'):undefined;
  axiReady=vault&&cash;
  const errors:string[]=[];
  if(!vault)errors.push('Compounding principal verification is unavailable.');
  if(!cash)errors.push(CASH_ERROR);
  if(u('wallet.iaero')===undefined||u('xi.balance')===undefined||vault&&shares===undefined)errors.push('Some current staking balances are unavailable.');
  if(cash&&(u('xi.earned')===undefined||vault&&u('vault.cash')===undefined))errors.push('Some USDC rewards are unavailable.');
  data.xi={iaero:u('wallet.iaero'),xi:u('xi.balance'),axi:shares,axiPrincipal:shares===0n?0n:undefined,axiCash:shares===0n&&cash?0n:undefined,
   usdc:cash?data.wallet.amounts.usdc:undefined,cash:cash?u('xi.earned'):undefined,exitCash:cash&&vault?u('vault.cash'):undefined,
   cashVerified:cash,corePaused:bool('xi.paused'),vaultPaused:vault?bool('vault.paused'):undefined,totalStaked:u('xi.totalSupply'),
   lastNotifiedAt:cash?u('xi.lastNotifiedAt'):undefined,periodFinish:cash?u('xi.periodFinish'):undefined,rewardRate:cash?u('xi.rewardRate'):undefined,precision:cash?u('xi.PRECISION'):undefined,
   legacyObserved:false,verificationErrors:errors,block:b.number,blockHash:b.hash!,timestamp:Number(b.timestamp),at:frame.at};
  data.errors.push(...errors);
 }else if(config.xi){data.xiError=XI_ERROR;data.errors.push(XI_ERROR);}
 const liqCore=liq&&liqCoreCode&&same(get('liq.stakingToken'),liq.LIQ)&&same(get('liq.rewardToken'),liq.USDC)&&get('liq.LOCK_PERIOD')===604800n;
 if(liq&&liqCore){
  const cash=units&&proved(liq.USDC,liq.codeHashes.USDC),errors:string[]=[];
  const fields={balance:u('liq.balanceOf'),wallet:data.wallet.amounts.liq,unlockTime:u('liq.unlockTime'),paused:bool('liq.paused'),total:u('liq.totalStaked'),earned:cash?u('liq.earned'):undefined};
  for(const [field,value] of Object.entries(fields))if(value===undefined)errors.push(field==='earned'?'USDC rewards could not be read. Your LIQ withdrawal remains separate.':'LIQ '+field+' could not be read.');
  if(!cash)errors.push(CASH_ERROR);
  // Like xiAERO's stream facts, these count only with verified 6-decimal USDC.
  // They stay outside `fields`: a missing one makes only the 72-hour figure unavailable.
  const stream=Object.fromEntries(LIQ_STREAM_GETTERS.map(([field])=>[field,cash?u('liq.stream.'+field):undefined]));
  data.liq={...fields,...stream,timestamp:b.timestamp,at:frame.at,block:b.number,blockHash:b.hash!,stakeReady:fields.paused===false,errors};
  data.errors.push(...errors);
 }else if(config.liq){data.liqError=LIQ_ERROR;data.errors.push(LIQ_ERROR);}
 await c.getBlock({blockNumber:b.number});
 onProgress?.(clone(data));
 if(data.xi?.axi!==undefined&&data.xi.axi>0n&&xi){
  let principal:bigint|undefined,cash:bigint|undefined;
  try{
   const quote=await client.readContract({address:xi.vault,abi:AXI_ABI,functionName:'previewRedeem',args:[data.xi.axi],blockNumber:b.number});
   if(!Array.isArray(quote)||quote.length!==2||!quote.every(uint))throw Error('Compounding preview is unavailable');
   principal=quote[0];if(data.xi.cashVerified)cash=quote[1];
  }catch(error){
   if(error instanceof DisplaySnapshotChanged)throw error;
   const message='Compounding underlying principal is unavailable.';
   data={...data,errors:[...data.errors,message],xi:{...data.xi,verificationErrors:[...(data.xi.verificationErrors??[]),message]}};
  }
  data={...data,xi:{...data.xi!,axiPrincipal:principal,axiCash:cash}};
 }
 if(axiReady&&data.xi)data={...data,axiaero:{perShare:get('vault.perShare'),shares:data.xi.axi,receipts:data.xi.axiPrincipal,usdc:data.xi.axiCash}};
 await c.getBlock({blockNumber:b.number});
 return clone(data);
}

// An unavailable aggregator cannot become a new prerequisite for seeing a
// healthy independent pool. These existing readers still use this frame and
// retain their own proofs; errors never become inferred zero balances.
async function fallback(frame:Frame,config:CurrentPositionConfig,user:Address,proved:(address:Address,expected:unknown)=>boolean,onProgress?:((data:CurrentPositions)=>void)){
 const {client:c,block:b,at}=frame;
 let data=frameData(frame,config,user),active=true,units:boolean|undefined,wallet:WalletDisplaySnapshot|undefined,walletFailed=false;
 const xi=xiConfig(config.xi)?config.xi:undefined,liq=liqConfig(config.liq)?config.liq:undefined;
 const refreshErrors=()=>{
  data={...data,errors:[...new Set([config.xiError,config.liqError,data.xiError,data.liqError,
   ...(walletFailed?['Wallet balances are unavailable.']:[]),...(data.xi?.verificationErrors??[]),...(data.liq?.errors??[])].filter((e):e is string=>!!e))]};
 };
 const setWallet=()=>{
  if(!wallet)return;
  const amounts={...wallet.amounts};if(units!==true)delete amounts.usdc;
  data={...data,wallet:{...wallet,amounts,at}};
 };
 // Serialize publications so a rejected canonical check invalidates the frame
 // before any later sibling can publish. These jobs never wait on Xi previews.
 let publications=Promise.resolve();
 const publish=()=>{
  const next=publications.then(async()=>{
   if(!active||!onProgress)return;
   try{await c.getBlock({blockNumber:b.number});if(active){refreshErrors();onProgress(clone(data));}}
   catch(error){active=false;throw error;}
  });
  publications=next;return next;
 };
 const settle=async<T,>(read:()=>Promise<T>):Promise<PromiseSettledResult<T>>=>{
  try{return {status:'fulfilled',value:await read()};}
  catch(reason){if(reason instanceof DisplaySnapshotChanged){active=false;throw reason;}return {status:'rejected',reason};}
 };
 const unitRead=settle(()=>c.readContract({address:registry.legacy.USDC as Address,abi:ERC20,functionName:'decimals',blockNumber:b.number})).then(async result=>{
  if(active){units=result.status==='fulfilled'&&result.value===6;if(wallet){setWallet();await publish();}}
  return result;
 });
 const walletRead=settle(()=>readWalletDisplay(c,user)).then(async result=>{
  if(active){
   if(result.status==='fulfilled'){wallet=result.value;setWallet();await publish();}
   else walletFailed=true;
  }
  return result;
 });
 const xiRead=settle(()=>xi?readXiDisplay(c,xi,user,registry.legacy as any,principal=>{
  if(active)data={...data,xi:{...principal,at,verificationErrors:[...(principal.verificationErrors??[])]}};
 },{includeLegacy:false}):Promise.resolve(undefined)).then(async result=>{
  if(active){
   if(result.status==='fulfilled'&&result.value){data={...data,xi:{...result.value,at,verificationErrors:[...(result.value.verificationErrors??[])]}};await publish();}
   else if(config.xi)data={...data,xi:undefined,xiError:XI_ERROR};
  }
  return result;
 });
 const liqRead=settle(()=>liq?readLiqV3Principal(c,liq,user,false):Promise.resolve(undefined)).then(async result=>{
  if(active){
   if(result.status==='fulfilled'&&result.value){
    data={...data,liq:{...result.value,at,errors:[...result.value.errors]}};
    // Publish verified LIQ principal before optional USDC reads complete.
    await publish();await unitRead;
    if(active&&data.liq){
     let earned:bigint|undefined;const errors=[...data.liq.errors];
     const stream:Partial<Record<typeof LIQ_STREAM_GETTERS[number][0],bigint>>={};
     if(liq&&units&&proved(liq.USDC,liq.codeHashes.USDC)){
      const [reward,...facts]=await Promise.all([
       settle(()=>c.readContract({address:liq.core,abi:LIQ_CORE_ABI,functionName:'earned',args:[user],blockNumber:b.number})),
       ...LIQ_STREAM_GETTERS.map(([,fn])=>settle(()=>c.readContract({address:liq.core,abi:LIQ_STREAM_ABI,functionName:fn,blockNumber:b.number})))]);
      if(reward.status==='fulfilled'&&uint(reward.value))earned=reward.value;
      else errors.push('USDC rewards could not be read. Your LIQ withdrawal remains separate.');
      // Display-only stream facts: a failure leaves the 72-hour figure unavailable.
      facts.forEach((fact,i)=>{if(fact.status==='fulfilled'&&uint(fact.value))stream[LIQ_STREAM_GETTERS[i][0]]=fact.value;});
     }else errors.push(CASH_ERROR);
     if(active){data={...data,liq:{...data.liq,earned,...stream,errors}};await publish();}
    }
   }else if(config.liq)data={...data,liq:undefined,liqError:LIQ_ERROR};
  }
  return result;
 });
 try{
  // Nonfatal pool errors are settled independently; a reorg rejects promptly
  // and active=false prevents a held sibling from reviving the rejected frame.
  const results=await Promise.all([walletRead,xiRead,liqRead,unitRead]);
  const attempted=[results[3],...(config.xi?[results[1]]:[]),...(config.liq?[results[2]]:[])];
  if(results[0].status==='rejected'&&attempted.every(r=>r.status==='rejected'&&transportError(r.reason))){
   const failed=attempted[0] as PromiseRejectedResult;
   throw Error('Current position reads are temporarily unavailable.',{cause:failed.reason});
  }
  await publications;await c.getBlock({blockNumber:b.number});refreshErrors();return clone(data);
 }finally{active=false;}
}
