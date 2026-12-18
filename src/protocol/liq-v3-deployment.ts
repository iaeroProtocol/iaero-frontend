import {isAddress,keccak256,parseAbi,type Address,type Hash} from 'viem';

export const REVIEWED_LIQ_BINDING={"version":3,"enabled":false,"chainId":8453,"sourceSHA256":"049b58dad44911a7d3d7b976b05a8f8f0fba7bebf26bfa4f89af9869c2cf3c3e","owner":"0x1039cb48254a3150fc604d4b9ea08f66f4739d37","core":"0xb72e2d351ad60b97542227ccf58cf9846d1866d1","converter":"0x0ae00b90d82e235834e687b8e1b25ced9c963414","router":"0x3276f8f45369a5f61d3b962e1caad2afe069f2ab","policy":"0xa25f83b92b85aa3b27e126db4ef3ae12b5814a5c","LIQ":"0x7ee8964160126081cebc443a42482e95e393e6a8","USDC":"0x833589fcd6edb6e08f4c7c32d4f71b54bda02913","WETH":"0x4200000000000000000000000000000000000006","harvester":"0x77f90d2ddb15ffe28fa322ada351d11da3b8bfe5","codeHashes":{"core":"0x08654a4c9e14aed6ab3c6ac69869251f378584cca4fdf6e0e66dfdd43a5c12eb","converter":"0xfb84e1c5d4bb5086355e6404b6d85f01fcc51b84697d1dca1a2200cb17335de6","router":"0x239650ad26a64d9297677828277ff3443d4f3dd2013bae1d8534d07a08aec367","policy":"0x99bf6791f2687daa8c1a828889ae6bac0f84521636b4d0c4e9be18fd1b8be64a","LIQ":"0x9b19c0cef8b1e7180ecec6871610f3bfb910f13197ba9a5851f2ff9987a8d0ca","USDC":"0xa6705a10bb756b5dea144591118be77d7af0c3eee3bf2dfe2583dcb0364fefab","WETH":"0x8a3a1f6a9f9dce633117adee5b458245835a8645a8c8726a26382a4622508b1c","harvester":"0x10f1d6de845ffb5cef839a44b440daf6f805189d05321bb7e2ea239c60263035"},"route":{"target":"0x0fef9e88a7b76bcdbf451780c6774fe32965ee98","selector":"0x3593564c","codeHash":"0x73b6a400a151c2609fdfdb73dc282e8273c84943feb37662176e2b7ade2a70d9"}} as const;
export const LIQ_SOURCE='049b58dad44911a7d3d7b976b05a8f8f0fba7bebf26bfa4f89af9869c2cf3c3e';
type LiqDeploymentFields={enabled:boolean;chainId:8453;sourceSHA256:string;owner:Address;core:Address;converter:Address;router:Address;policy:Address;LIQ:Address;USDC:Address;WETH:Address;harvester:Address;codeHashes:Record<string,Hash>;route:{target:Address;selector:`0x${string}`;codeHash:Hash}};
export type LiqV3Deployment=LiqDeploymentFields&{version:3};
export type LiqV4Deployment=LiqDeploymentFields&{version:4};
export type LiqDeployment=LiqV3Deployment|LiqV4Deployment;
// Only a reviewed literal may enable V4. The active public metadata stays V3
// until the owner cutover receipt is verified and its prepared artifact ships.
export const REVIEWED_LIQ_V4_BINDING:Readonly<LiqV4Deployment>={"version":4,"enabled":true,"chainId":8453,"sourceSHA256":"2ee78ce27d8cf6cd43b67d04cf8aa4e3b2885fea094a02a8ae21cbf04bee4087","owner":"0x1039cb48254a3150fc604d4b9ea08f66f4739d37","core":"0xb72e2d351ad60b97542227ccf58cf9846d1866d1","converter":"0xa3181187893a54966e0d14ffbae63d7a16edd88a","router":"0x172e7bf5e0890427bb3bde203f2c6ce143564a4f","policy":"0xa25f83b92b85aa3b27e126db4ef3ae12b5814a5c","LIQ":"0x7ee8964160126081cebc443a42482e95e393e6a8","USDC":"0x833589fcd6edb6e08f4c7c32d4f71b54bda02913","WETH":"0x4200000000000000000000000000000000000006","harvester":"0x77f90d2ddb15ffe28fa322ada351d11da3b8bfe5","codeHashes":{"core":"0x08654a4c9e14aed6ab3c6ac69869251f378584cca4fdf6e0e66dfdd43a5c12eb","converter":"0x6488f49c5395c0b7d95b91f456bce6ef6147eb225efd031d2d93c74da68eec3a","router":"0xd0a06bc17da7b80d565623708f243d0e0c3dad20a9ff4f57305f4e6742753197","policy":"0x99bf6791f2687daa8c1a828889ae6bac0f84521636b4d0c4e9be18fd1b8be64a","LIQ":"0x9b19c0cef8b1e7180ecec6871610f3bfb910f13197ba9a5851f2ff9987a8d0ca","USDC":"0xa6705a10bb756b5dea144591118be77d7af0c3eee3bf2dfe2583dcb0364fefab","WETH":"0x8a3a1f6a9f9dce633117adee5b458245835a8645a8c8726a26382a4622508b1c","harvester":"0x10f1d6de845ffb5cef839a44b440daf6f805189d05321bb7e2ea239c60263035"},"route":{"target":"0x0fef9e88a7b76bcdbf451780c6774fe32965ee98","selector":"0x3593564c","codeHash":"0x73b6a400a151c2609fdfdb73dc282e8273c84943feb37662176e2b7ade2a70d9"}};
export const LIQ_CORE_ABI=parseAbi(['function stakingToken() view returns(address)','function rewardToken() view returns(address)','function owner() view returns(address)','function pendingOwner() view returns(address)','function paused() view returns(bool)','function LOCK_PERIOD() view returns(uint256)','function totalStaked() view returns(uint256)','function balanceOf(address) view returns(uint256)','function unlockTime(address) view returns(uint256)','function earned(address) view returns(uint256)','function rewardNotifiers(address) view returns(bool)','function stake(uint256)','function withdraw(uint256)','function withdrawTo(uint256,address)','function getReward()','function claim(address)']);
const LINKS=parseAbi(['function owner() view returns(address)','function pendingOwner() view returns(address)','function paused() view returns(bool)','function staking() view returns(address)','function USDC() view returns(address)','function WETH() view returns(address)','function swapPolicy() view returns(address)','function bootstrap() view returns(bool)','function requireOracle() view returns(bool)','function retiredReserve() view returns(address)','function converter() view returns(address)','function harvester() view returns(address)','function treasury() view returns(address)','function liqReserve() view returns(address)','function treasuryDistributor() view returns(address)','function allowedFunders(address) view returns(bool)','function keepers(address) view returns(bool)','function allowed(address,bytes4) view returns(bool)']);
const same=(a:unknown,b:unknown)=>typeof a==='string'&&typeof b==='string'?a.toLowerCase()===b.toLowerCase():a===b;
export function parseLiqDeployment(value:unknown):LiqDeployment|null {
 const d=value as LiqDeployment|undefined;
 if(!d||d.enabled!==true)return null;
 const binding=d.version===3?REVIEWED_LIQ_BINDING:d.version===4?REVIEWED_LIQ_V4_BINDING:null;
 if(!binding||d.chainId!==8453||!/^[0-9a-f]{64}$/i.test(d.sourceSHA256)||d.sourceSHA256!==binding.sourceSHA256)throw Error('Unrecognised or unreviewed LIQ deployment');
 const keys=['owner','core','converter','router','policy','LIQ','USDC','WETH','harvester'] as const;
 for(const k of keys)if(!isAddress(d[k])||BigInt(d[k])===0n||!same(d[k],binding[k]))throw Error('Incomplete LIQ deployment');
 if(new Set(keys.map(k=>d[k].toLowerCase())).size!==keys.length)throw Error('LIQ addresses must be distinct');
 for(const k of keys.filter(k=>k!=='owner'))if(!/^0x[0-9a-f]{64}$/i.test(d.codeHashes?.[k]??'')||!same(d.codeHashes[k],binding.codeHashes[k]))throw Error('LIQ runtime proof missing');
 if(!isAddress(d.route?.target)||!same(d.route.target,binding.route.target)||d.route.selector!=='0x3593564c'||!same(d.route.codeHash,binding.route.codeHash))throw Error('LIQ native route proof missing');
 return d;
}
export type LiqSnapshot={number:bigint;hash:Hash;timestamp:bigint};
async function snapshot(client:any):Promise<LiqSnapshot>{
 // Chain ID and head block in one round trip; the chain is still judged
 // first, with the same error, and a wrong chain's block is never used.
 const [chain,head]=await Promise.allSettled([client.getChainId(),client.getBlock()]);
 if(chain.status==='rejected')throw chain.reason;
 if(chain.value!==8453)throw Error('LIQ reads require Base');
 if(head.status==='rejected')throw head.reason;
 const b=head.value;if(typeof b.number!=='bigint'||typeof b.timestamp!=='bigint'||b.timestamp<=0n||b.timestamp>BigInt(Math.floor(Date.now()/1000)+60)||BigInt(Math.floor(Date.now()/1000))-b.timestamp>180n||!/^0x[0-9a-f]{64}$/i.test(b.hash??''))throw Error('LIQ snapshot unavailable');return b;
}
async function assertCode(client:any,address:Address,expected:Hash,block:bigint){const code=await client.getBytecode({address,blockNumber:block});if(!code||code==='0x'||!same(keccak256(code),expected))throw Error('LIQ runtime does not match the reviewed deployment');}
async function stable(client:any,b:LiqSnapshot){const end=await client.getBlock({blockNumber:b.number});if(end.number!==b.number||end.hash!==b.hash)throw Error('LIQ snapshot changed');}
// Existing Base Multicall3, exact Sourcify creation/runtime match. Only the
// explicit sender-independent view getters below use it; simulations and wallet
// transactions always retain their original target and direct execution path.
const MULTICALL='0xcA11bde05977b3631167028862bE2a173976CA11' as Address;
const MULTICALL_CODE='0xd5c15df687b16f2ff992fc8d767b4216323184a2bbc6ee2f9c398c318e770891' as Hash;
type Check={address:Address;abi:readonly unknown[];functionName:string;args?:unknown[];expected:unknown;error:string};
// Independent checks share a pinned block. Four in-flight reads let the getter
// transport batch them without flooding the proxy or caching an earlier proof.
async function verifyReads(jobs:readonly (()=>Promise<void>)[]){
 let next=0;
 await Promise.all(Array.from({length:Math.min(4,jobs.length)},async()=>{
  while(next<jobs.length)await jobs[next++]();
 }));
}
async function verifyChecks(client:any,block:bigint,checks:readonly Check[]){
 let values:unknown[]|undefined;
 if(typeof client.multicall==='function'){
  try{
   await assertCode(client,MULTICALL,MULTICALL_CODE,block);
   const result=await client.multicall({contracts:checks.map(({address,abi,functionName,args=[]})=>({address,abi,functionName,args})),blockNumber:block,multicallAddress:MULTICALL,allowFailure:false,batchSize:2048});
   if(Array.isArray(result)&&result.length===checks.length)values=result;
  }catch{/* An unavailable aggregator cannot become a new prerequisite for exits. */}
 }
 if(values){
  checks.forEach((check,i)=>{if(!same(values[i],check.expected))throw Error(check.error);});
 }else{
  await verifyReads(checks.map(check=>async()=>{const actual=await client.readContract({address:check.address,abi:check.abi,functionName:check.functionName,args:check.args??[],blockNumber:block});if(!same(actual,check.expected))throw Error(check.error);}));
 }
}
/// Principal exits use only this boundary: converter, reward-token availability and
/// routing administration cannot become new prerequisites for withdrawing LIQ.
export async function verifyLiqCore(client:any,d:LiqDeployment):Promise<LiqSnapshot>{
 const b=await snapshot(client);
 await verifyReads([
  ()=>assertCode(client,d.core,d.codeHashes.core,b.number),
  ()=>assertCode(client,d.LIQ,d.codeHashes.LIQ,b.number),
  ()=>verifyChecks(client,b.number,([['stakingToken',d.LIQ],['rewardToken',d.USDC],['LOCK_PERIOD',604800n]] as const).map(([functionName,expected])=>({address:d.core,abi:LIQ_CORE_ABI,functionName,expected,error:'LIQ core links could not be verified'})))
 ]);
 await stable(client,b);return b;
}
export async function verifyLiqDeployment(client:any,d:LiqDeployment,keeper?:Address){
 const b=await verifyLiqCore(client,d),read=(address:Address,fn:string,args:unknown[]=[])=>client.readContract({address,abi:LINKS,functionName:fn,args,blockNumber:b.number});
 const checks:[Address,string,unknown,unknown[]?][]=[
 [d.converter,'staking',d.core],[d.converter,'USDC',d.USDC],[d.converter,'WETH',d.WETH],[d.converter,'swapPolicy',d.policy],[d.converter,'retiredReserve',d.owner],[d.converter,'bootstrap',false],[d.converter,'requireOracle',d.version===3],
 [d.router,'converter',d.converter],[d.router,'harvester',d.harvester],[d.router,'treasury',d.owner],[d.router,'liqReserve',d.owner],[d.policy,'bootstrap',false],[d.policy,'allowed',true,[d.route.target,d.route.selector]],
 [d.converter,'allowedFunders',true,[d.router]],[d.harvester,'treasuryDistributor',d.router]];
 for(const target of [d.core,d.converter,d.router,d.policy])checks.push([target,'owner',d.owner],[target,'pendingOwner','0x0000000000000000000000000000000000000000']);
 if(keeper)checks.push([d.converter,'keepers',true,[keeper]]);
 await verifyReads([
  ...(['converter','router','policy','USDC','WETH','harvester'] as const).map(k=>()=>assertCode(client,d[k],d.codeHashes[k],b.number)),
  ()=>assertCode(client,d.route.target,d.route.codeHash,b.number),
  ()=>verifyChecks(client,b.number,[
   ...checks.map(([address,functionName,expected,args=[]])=>({address,abi:LINKS,functionName,args,expected,error:'LIQ funding path, roles or policy do not match'})),
   {address:d.core,abi:LIQ_CORE_ABI,functionName:'rewardNotifiers',args:[d.converter],expected:true,error:'LIQ converter is not a reward notifier'}
  ])
 ]);
 const [stakingPaused,converterPaused]=await Promise.all([read(d.core,'paused'),read(d.converter,'paused')]);
 if(typeof stakingPaused!=='boolean'||typeof converterPaused!=='boolean')throw Error('LIQ pause state unavailable');
 await stable(client,b);return {block:b,stakingPaused,converterPaused};
}
