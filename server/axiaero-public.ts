import {isAddress,keccak256,parseAbi,type Address,type Hash} from 'viem';
import xiDeploymentJson from '../public/xiaero-config.json' with {type:'json'};
import axiConfig from '../config/axiaero-display.json' with {type:'json'};

export const AXIAERO_PUBLIC_PATH='/api/axiaero/public';
const WAD=10n**18n,FIRST_COMPOUND=BigInt(axiConfig.firstCompound.block),WEEK_SECONDS=axiConfig.yieldWindowSeconds;
const VAULT_ABI=parseAbi([
 'function stream() view returns(address)',
 'function receipt() view returns(address)',
 'function USDC() view returns(address)',
 'function decimals() view returns(uint8)',
 'function previewRedeem(uint256) view returns(uint256,uint256)'
]);
const ERC20_DECIMALS=parseAbi(['function decimals() view returns(uint8)']);
const same=(a:unknown,b:string)=>typeof a==='string'&&a.toLowerCase()===b.toLowerCase();
const uint=(v:unknown):v is bigint=>typeof v==='bigint'&&v>=0n&&v<2n**256n;
const pair=(v:unknown):v is readonly [bigint,bigint]=>Array.isArray(v)&&v.length===2&&uint(v[0])&&uint(v[1]);

type PublicClient={
 getChainId:()=>Promise<number>;
 getBlock:(args?:any)=>Promise<any>;
 getCode:(args:{address:Address;blockNumber?:bigint})=>Promise<`0x${string}`|undefined>;
 readContract:(args:any)=>Promise<unknown>;
};
type Header={number:bigint;timestamp:number;hash:Hash};
type YieldPlan={kind:'none';since:number}|{kind:'growth';since:number;seconds:number}|{kind:'week';target:number};
type Point={block:bigint;timestamp:number;receipts:bigint;usdc:bigint};
export type AxiPublicReport={
 version:1;
 chainId:8453;
 vault:Address;
 core:Address;
 snapshot:{block:string;blockHash:Hash;timestamp:number;at:number;perShare:{receipts:string;usdc:string}};
 yields:{plan:YieldPlan;realized?:{point:{block:string;timestamp:number;receipts:string;usdc:string}}|{error:string}};
};
let firstCache:{key:string;point:Point}|undefined,weekCache:{key:string;point:Point}|undefined;
export function resetPublicAxiaeroCaches(){firstCache=undefined;weekCache=undefined;}
class PublicAxiaeroHistoryError extends Error{}

async function header(client:PublicClient,number:bigint):Promise<Header>{
 const block=await client.getBlock({blockNumber:number});
 const timestamp=Number(block?.timestamp);
 if(block?.number!==number||!Number.isSafeInteger(timestamp)||!/^0x[\da-f]{64}$/i.test(block?.hash??''))throw new PublicAxiaeroHistoryError('Historical Base header unavailable.');
 return {number,timestamp,hash:block.hash as Hash};
}
async function blockAtOrBefore(client:PublicClient,target:number,low:Header,high:Header,reads=24):Promise<Header>{
 let a=low,b=high,fa=a.timestamp-target,fb=b.timestamp-target,side=0;
 if(fa>0||fb<=0)throw new PublicAxiaeroHistoryError('The yield window is outside the observed history.');
 for(let i=0;i<reads&&target-a.timestamp>120&&b.number-a.number>1n;i++){
  const span=b.number-a.number;
  let guess=a.number+BigInt(Math.round(Number(span)*(-fa)/(fb-fa)));
  if(guess<=a.number)guess=a.number+1n;if(guess>=b.number)guess=b.number-1n;
  const h=await header(client,guess),fh=h.timestamp-target;
  if(fh<=0){a=h;fa=fh;if(side===-1)fb/=2;side=-1;}else{b=h;fb=fh;if(side===1)fa/=2;side=1;}
 }
 if(target-a.timestamp>900)throw new PublicAxiaeroHistoryError('The 7-day window start could not be located.');
 return a;
}
async function sharePoint(client:PublicClient,vault:Address,at:Header):Promise<Point>{
 const value=await client.readContract({address:vault,abi:VAULT_ABI,functionName:'previewRedeem',args:[WAD],blockNumber:at.number});
 if(!pair(value)||value[0]===0n)throw new PublicAxiaeroHistoryError('The historical share value is unavailable.');
 const again=await header(client,at.number);
 if(again.hash.toLowerCase()!==at.hash.toLowerCase())throw new PublicAxiaeroHistoryError('The historical header changed.');
 return {block:at.number,timestamp:at.timestamp,receipts:value[0],usdc:value[1]};
}
export async function readPublicAxiaeroReport(client:PublicClient,now=Date.now):Promise<AxiPublicReport>{
 const d=xiDeploymentJson as any;
 if(!d||d.version!==1||d.enabled!==true||d.chainId!==8453||!isAddress(d.vault)||!isAddress(d.core)||!isAddress(d.USDC)||!same(d.vault,axiConfig.vault)||!same(d.core,axiConfig.core))throw Error('aXiAERO public display is not configured.');
 if(await client.getChainId()!==8453)throw Error('The read connection is not on Base.');
 const at=now(),block=await client.getBlock();
 const timestamp=Number(block?.timestamp);
 if(typeof block?.number!=='bigint'||!Number.isSafeInteger(timestamp)||!/^0x[\da-f]{64}$/i.test(block?.hash??'')||timestamp>at/1000+60||at/1000-timestamp>120)throw Error('Current Base block is unavailable or stale.');
 const [vaultCode,usdcCode,stream,receipt,usdc,vaultDecimals,usdcDecimals,perShare]=await Promise.all([
  client.getCode({address:d.vault as Address,blockNumber:block.number}),
  client.getCode({address:d.USDC as Address,blockNumber:block.number}),
  client.readContract({address:d.vault as Address,abi:VAULT_ABI,functionName:'stream',blockNumber:block.number}),
  client.readContract({address:d.vault as Address,abi:VAULT_ABI,functionName:'receipt',blockNumber:block.number}),
  client.readContract({address:d.vault as Address,abi:VAULT_ABI,functionName:'USDC',blockNumber:block.number}),
  client.readContract({address:d.vault as Address,abi:VAULT_ABI,functionName:'decimals',blockNumber:block.number}),
  client.readContract({address:d.USDC as Address,abi:ERC20_DECIMALS,functionName:'decimals',blockNumber:block.number}),
  client.readContract({address:d.vault as Address,abi:VAULT_ABI,functionName:'previewRedeem',args:[WAD],blockNumber:block.number})
 ]);
 if(!vaultCode||vaultCode==='0x'||!same(keccak256(vaultCode),d.codeHashes?.vault)||!usdcCode||usdcCode==='0x'||!same(keccak256(usdcCode),d.codeHashes?.USDC))throw Error('Staking runtime verification failed.');
 if(!same(stream,d.core)||!same(receipt,d.core)||!same(usdc,d.USDC)||Number(vaultDecimals)!==18||Number(usdcDecimals)!==6)throw Error('Staking contract links could not be verified.');
 if(!pair(perShare)||(perShare[0]===0n&&perShare[1]===0n))throw Error('The aXiAERO conversion price is unavailable.');
 const recheck=await header(client,block.number);
 if(recheck.hash.toLowerCase()!==String(block.hash).toLowerCase())throw Error('Base block changed during read.');
 const elapsed=timestamp-axiConfig.firstCompound.timestamp;
 const plan:YieldPlan=elapsed<=0?{kind:'none',since:axiConfig.firstCompound.timestamp}:elapsed<WEEK_SECONDS?{kind:'growth',since:axiConfig.firstCompound.timestamp,seconds:elapsed}:{kind:'week',target:timestamp-WEEK_SECONDS};
 let realized:AxiPublicReport['yields']['realized'];
 if(plan.kind!=='none'){
  try{
   const key=String(d.vault).toLowerCase();
   const firstHeader=async()=>{const h=await header(client,FIRST_COMPOUND);if(!same(h.hash,axiConfig.firstCompound.blockHash)||h.timestamp!==axiConfig.firstCompound.timestamp)throw new PublicAxiaeroHistoryError('The first compound block could not be verified.');return h;};
   let point:Point;
   if(plan.kind==='growth'){
    if(firstCache?.key===key)point=firstCache.point;
    else{point=await sharePoint(client,d.vault as Address,await firstHeader());firstCache={key,point};}
   }else{
    const cached=weekCache?.key===key?weekCache.point:undefined;
    if(cached&&timestamp-cached.timestamp>=WEEK_SECONDS&&timestamp-cached.timestamp<=WEEK_SECONDS+900)point=cached;
    else{
     const targetBlock=await blockAtOrBefore(client,plan.target,await firstHeader(),{number:block.number,timestamp,hash:block.hash as Hash});
     point=await sharePoint(client,d.vault as Address,targetBlock);
     weekCache={key,point};
    }
   }
   realized={point:{block:point.block.toString(),timestamp:point.timestamp,receipts:point.receipts.toString(),usdc:point.usdc.toString()}};
  }catch(error){
   // Never surface raw provider/transport errors (which may include paid RPC URLs).
   realized={error:error instanceof PublicAxiaeroHistoryError?error.message:'The share value history is unavailable.'};
  }
 }
 return {
  version:1,
  chainId:8453,
  vault:d.vault as Address,
  core:d.core as Address,
  snapshot:{block:block.number.toString(),blockHash:block.hash as Hash,timestamp,at,perShare:{receipts:perShare[0].toString(),usdc:perShare[1].toString()}},
  yields:{plan,...(realized?{realized}:{})}
 };
}
