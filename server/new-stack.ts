import {isAddress,keccak256,type Address} from 'viem';
import type {SaeroAddresses} from '../src/protocol/saeroAddresses.ts';
import type {BaseRegistry} from '../src/live/types.ts';
class ConnectionCheckError extends Error{}
export type NewStackConnection={ready:boolean;configured?:boolean;reason:string;addresses?:SaeroAddresses;emissionsModule?:Address;optionalErrors:string[];review?:string};
type Manifest={version:number;chainId:number;enabled:boolean;acceptedReview:string|null;addresses:Record<string,string>;runtimeHashes:Record<string,string>};
export async function verifyNewStack(manifest:Manifest,registry:BaseRegistry,read:(address:string,signature:string,args?:readonly unknown[])=>Promise<any>,code:(address:string)=>Promise<`0x${string}`|undefined>):Promise<NewStackConnection>{
 const unavailable=(reason:string):NewStackConnection=>({ready:false,configured:manifest.enabled,reason,optionalErrors:[]});if(!manifest.enabled)return unavailable('The new vault, USDC staking stream and replacement AutoVault have not been deployed.');
 try{
  if(manifest.version!==1||manifest.chainId!==8453||!manifest.acceptedReview||!/^sha256:[a-f0-9]{64}$/.test(manifest.acceptedReview))throw new ConnectionCheckError('The deployment review binding is missing.');
  const addresses:Record<string,Address>={},required=['svault','streamingDistributor','rewardForwarder','revenueConverter','emissionsModule'],optionalErrors:string[]=[];
  const verify=async(key:string)=>{const a=manifest.addresses[key],hash=manifest.runtimeHashes[key];if(!isAddress(a??'',{strict:false})||BigInt(a)===0n||!/^0x[a-f0-9]{64}$/i.test(hash??''))throw new ConnectionCheckError('Missing accepted runtime identity for '+key+'.');const runtime=await code(a);if(!runtime||runtime==='0x'||keccak256(runtime).toLowerCase()!==hash.toLowerCase())throw new ConnectionCheckError('The '+key+' runtime differs from the accepted deployment.');addresses[key]=a as Address;};
  await Promise.all(required.map(verify));
  const same=(a:unknown,b:string)=>typeof a==='string'&&a.toLowerCase()===b.toLowerCase(),link=async(key:string,getter:string,to:string)=>{if(!same(await read(addresses[key],`function ${getter}() view returns(address)`),to))throw new ConnectionCheckError('The '+key+' '+getter+' link does not match.');};
  await Promise.all([
   ...Object.entries({AERO:registry.aero.token,iAERO:registry.legacy.iAERO,escrow:registry.aero.votingEscrow,voter:registry.aero.voter,emissionsModule:addresses.emissionsModule}).map(([getter,to])=>link('svault',getter,to)),
   link('streamingDistributor','stakingToken',registry.legacy.iAERO),
   link('streamingDistributor','rewardToken',registry.legacy.USDC),
   link('emissionsModule','LIQ',registry.legacy.LIQ),
   link('emissionsModule','vault',addresses.svault),
   link('revenueConverter','distributor',addresses.streamingDistributor),
   link('revenueConverter','USDC',registry.legacy.USDC),
  ]);
  const optionalResults=await Promise.all(['streamAutoVault','stakedCollateral'].map(async key=>{
   if(!manifest.addresses[key])return null;
   try{
    await verify(key);
    if(key==='streamAutoVault')await Promise.all([link(key,'iAERO',registry.legacy.iAERO),link(key,'USDC',registry.legacy.USDC),link(key,'distributor',addresses.streamingDistributor)]);
    else await Promise.all([link(key,'stream',addresses.streamingDistributor),link(key,'receipt',addresses.streamingDistributor),link(key,'USDC',registry.legacy.USDC)]);
    return null;
   }catch{delete addresses[key];return key+' awaits a verified deployment and token links.';}
  }));
  for(const err of optionalResults)if(err)optionalErrors.push(err);
  const c:SaeroAddresses={chainId:8453,svault:addresses.svault,streamingDistributor:addresses.streamingDistributor,rewardForwarder:addresses.rewardForwarder,revenueConverter:addresses.revenueConverter,iAERO:registry.legacy.iAERO,USDC:registry.legacy.USDC,epochDistributor:registry.legacy.epochDistributor,stiAERO:registry.legacy.stiAERO,autoVault:registry.legacy.autoVault,...(addresses.streamAutoVault?{streamAutoVault:addresses.streamAutoVault}:{}),...(addresses.stakedCollateral?{stakedCollateral:addresses.stakedCollateral}:{})};
  return {ready:true,configured:true,reason:'Accepted runtimes and token links verified at the common finalized block.',addresses:c,emissionsModule:addresses.emissionsModule,optionalErrors,review:manifest.acceptedReview};
 }catch(e){return unavailable(e instanceof ConnectionCheckError?e.message:'The deployment could not be verified; retry the readback.');}
}
