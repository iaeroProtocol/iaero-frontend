import {isAddress,keccak256,type Address,type Hash} from 'viem';
import policy from '../config/iaero-yield.json' with {type:'json'};
export type XiYieldMetrics={pool:'xiAERO';configured:boolean;verified:boolean;address?:Address;codeHash?:Hash;totalStaked?:string;stakersBps:number;rewardRate?:string;periodFinish?:number;asOfBlock:string;blockTimestamp:number;readProviders:number;reason?:string};
type Reader=(address:string,signature:string,args?:readonly unknown[])=>Promise<any>;
type Snapshot={block:string;timestamp:number;independentProviders:number};
const uint=(n:unknown):n is bigint=>typeof n==='bigint'&&n>=0n&&n<2n**256n;
const same=(a:unknown,b:string)=>typeof a==='string'&&a.toLowerCase()===b.toLowerCase();
// Read only the current core's global receipt supply. It already includes the
// xiAERO held by aXiAERO; adding vault shares or legacy stake would count twice.
export async function readXiYieldMetrics(read:Reader,code:(address:Address)=>Promise<`0x${string}`|undefined>,config:unknown,registry:{legacy:{iAERO:string;USDC:string}},snapshot:Snapshot):Promise<XiYieldMetrics>{
 const c=config as any,base:XiYieldMetrics={pool:'xiAERO',configured:c?.enabled===true,verified:false,stakersBps:policy.stakersBps,asOfBlock:snapshot.block,blockTimestamp:snapshot.timestamp,readProviders:snapshot.independentProviders};
 try{
  if(c?.enabled!==true||c.version!==1||c.chainId!==8453||!isAddress(c.core)||BigInt(c.core)===0n||!same(c.iAERO,registry.legacy.iAERO)||!same(c.USDC,registry.legacy.USDC)||typeof c.codeHashes?.core!=='string'||!/^0x[\da-fA-F]{64}$/.test(c.codeHashes.core))throw Error();
  base.address=c.core;
  const runtime=await code(c.core);if(!runtime||runtime==='0x'||keccak256(runtime).toLowerCase()!==c.codeHashes.core.toLowerCase())throw Error();
  const [token,reward,decimals,total,rate,finish]=await Promise.all([
   read(c.core,'function stakingToken() view returns(address)'),read(c.core,'function rewardToken() view returns(address)'),read(c.core,'function decimals() view returns(uint8)'),read(c.core,'function totalSupply() view returns(uint256)'),read(c.core,'function rewardRate() view returns(uint256)'),read(c.core,'function periodFinish() view returns(uint256)')
  ]);
  if(!same(token,registry.legacy.iAERO)||!same(reward,registry.legacy.USDC)||Number(decimals)!==policy.stakingDecimals||!uint(total)||!uint(rate)||!uint(finish)||finish>BigInt(Number.MAX_SAFE_INTEGER)||!Number.isInteger(policy.stakersBps)||policy.stakersBps<0||policy.stakersBps>10000)throw Error();
  return {...base,verified:true,codeHash:keccak256(runtime),totalStaked:total.toString(),rewardRate:rate.toString(),periodFinish:Number(finish)};
 }catch{return {...base,reason:'The current xiAERO staking proof is unavailable. No legacy staking total is used.'};}
}
