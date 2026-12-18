import {parseAbi,type Address} from 'viem';
import {displayReadScope,DisplaySnapshotChanged} from './display-read-scope';
import {readXi,verifyXiDeployment,XI_ABI,AXI_ABI,type XiDeployment,type XiSnapshot} from './xiaero-client';
import type {BaseClient} from './client';
import type {BaseRegistry} from './types';
const ERC20=parseAbi(['function balanceOf(address) view returns(uint256)','function iAERO() view returns(address)','function USDC() view returns(address)','function receiptToken() view returns(address)','function epochDist() view returns(address)','function sharesOf(address) view returns(uint256)']);
const same=(a:unknown,b:string)=>typeof a==='string'&&a.toLowerCase()===b.toLowerCase();
const uint=(v:unknown):v is bigint=>typeof v==='bigint'&&v>=0n&&v<2n**256n;
export async function readXiDisplay(client:BaseClient,d:XiDeployment,user:Address,legacy:BaseRegistry['legacy'],onPrincipal:(value:XiSnapshot)=>void,options:{includeLegacy?:boolean}={}){
 if(!same(legacy.iAERO,d.iAERO)||!same(legacy.USDC,d.USDC))throw Error('The principal token configuration changed.');
 const scope=await displayReadScope(client),c=scope.client,b=scope.block;
 const get=(address:Address,abi:readonly unknown[],functionName:string,args:readonly unknown[]=[])=>c.readContract({address,abi,functionName,args,blockNumber:b.number} as any) as Promise<any>;
 const legacyProof=async()=>{
  const addresses=[...new Set([legacy.epochDistributor,legacy.stiAERO,legacy.autoVault,legacy.iAERO,legacy.USDC])];
  const codes=await Promise.all(addresses.map(address=>c.getBytecode({address,blockNumber:b.number})));
  if(codes.some(code=>!code||code==='0x'))throw Error('Previous principal contracts are unavailable.');
  const values=await Promise.all([
   get(legacy.epochDistributor,ERC20,'iAERO'),get(legacy.epochDistributor,ERC20,'receiptToken'),
   get(legacy.autoVault,ERC20,'iAERO'),get(legacy.autoVault,ERC20,'USDC'),get(legacy.autoVault,ERC20,'epochDist')
  ]);
  if(![legacy.iAERO,legacy.stiAERO,legacy.iAERO,legacy.USDC,legacy.epochDistributor].every((v,i)=>same(values[i],v)))throw Error('Previous principal token links are unavailable.');
  return true;
 };
 await verifyXiDeployment(c,d,'core');
 const vaultProof=verifyXiDeployment(c,d,'vault').then(()=>true,error=>{if(error instanceof DisplaySnapshotChanged)throw error;return false;});
 const vaultReady=await vaultProof;
 const requests=[
  get(d.iAERO,ERC20,'balanceOf',[user]),get(d.core,XI_ABI,'balanceOf',[user]),
  vaultReady?get(d.vault,AXI_ABI,'balanceOf',[user]):Promise.resolve(undefined)
 ];
 const results=await Promise.allSettled(requests),value=(i:number)=>results[i].status==='fulfilled'&&uint((results[i] as PromiseFulfilledResult<any>).value)?(results[i] as PromiseFulfilledResult<bigint>).value:undefined;
 const shares=value(2);let axiPrincipal:bigint|undefined;
 if(shares===0n)axiPrincipal=0n;
 else if(shares!==undefined){try{const preview=await get(d.vault,AXI_ABI,'previewRedeem',[shares]);if(Array.isArray(preview)&&preview.length===2&&uint(preview[0]))axiPrincipal=preview[0];}catch(error){if(error instanceof DisplaySnapshotChanged)throw error;}}
 await c.getBlock({blockNumber:b.number});
 const problems:string[]=[];
 if(!vaultReady)problems.push('Compounding principal verification is unavailable.');
 if(value(0)===undefined||value(1)===undefined||vaultReady&&(shares===undefined||axiPrincipal===undefined))problems.push('Some principal balances are unavailable.');
 let principal:XiSnapshot={verificationErrors:problems,iaero:value(0),xi:value(1),axi:shares,axiPrincipal,legacyObserved:false,block:b.number,blockHash:b.hash!,timestamp:Number(b.timestamp),at:scope.at};
 onPrincipal(principal);
 const legacyReady=options.includeLegacy!==false&&await legacyProof().catch(()=>false);
 if(legacyReady){
  const previous=await Promise.allSettled([get(legacy.epochDistributor,ERC20,'balanceOf',[user]),get(legacy.autoVault,ERC20,'sharesOf',[user])]);
  const known=(i:number)=>previous[i].status==='fulfilled'&&uint((previous[i] as PromiseFulfilledResult<any>).value)?(previous[i] as PromiseFulfilledResult<bigint>).value:undefined;
  await c.getBlock({blockNumber:b.number});
  principal={...principal,legacyPrincipal:known(0),legacyAutoShares:known(1),legacyObserved:true,verificationErrors:[...problems,...(known(0)===undefined||known(1)===undefined?['Previous principal balances are unavailable.']:[])]};onPrincipal(principal);
 }else if(options.includeLegacy!==false){
  await c.getBlock({blockNumber:b.number});
  principal={...principal,verificationErrors:[...problems,'Previous principal verification is unavailable.']};onPrincipal(principal);
 }
 try{return {...await readXi(c,d,user,legacyReady?legacy:undefined),at:scope.at};}
 catch(error){if(error instanceof DisplaySnapshotChanged)throw error;return {...principal,verificationErrors:[...(principal.verificationErrors??[]),'Additional reward reads are unavailable.']};}
}
