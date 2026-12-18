import {decodeFunctionData,encodeAbiParameters,encodeEventTopics,parseAbi,toHex} from 'viem';
import config from '../config/axiaero-display.json';

// A small in-memory Base chain for the aXiAERO history reader: share mints,
// burns and transfers with the exact log order CompoundingVault emits.
export const E=10n**18n,USDC=10n**6n;
export const ACCOUNT='0x00000000000000000000000000000000000000a1',PAYER='0x00000000000000000000000000000000000000b2',POOL='0x00000000000000000000000000000000000000c3';
export const VAULT=config.vault,CORE=config.core,USDC_TOKEN='0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
export const DEPLOY=BigInt(config.deployment.block);
const ABI=parseAbi([
 'event Transfer(address indexed from,address indexed to,uint256 value)',
 'event Wrapped(address indexed sender,address indexed receiver,uint256 receipts,uint256 shares)',
 'event Redeemed(address indexed sender,address indexed receiver,uint256 shares,uint256 receipts,uint256 usdcCredit)',
 'event USDCContributed(address indexed sender,uint256 amount)',
 'function previewRedeem(uint256) view returns(uint256,uint256)'
]);
const ZERO='0x0000000000000000000000000000000000000000';
export const blockHash=(n:bigint,salt=0)=>('0x'+(n*7n+BigInt(salt)+1n).toString(16).padStart(64,'0')) as `0x${string}`;
export const txHash=(n:number)=>('0x'+'e'.repeat(56)+n.toString(16).padStart(8,'0')) as `0x${string}`;
type RawLog={address:string;topics:string[];data:string};
const log=(address:string,eventName:'Transfer'|'Wrapped'|'Redeemed'|'USDCContributed',args:Record<string,unknown>,data:readonly bigint[]):RawLog=>({address,topics:encodeEventTopics({abi:ABI,eventName,args} as any) as string[],data:encodeAbiParameters(data.map(()=>({type:'uint256'})),data as bigint[])});
export const ev={
 transfer:(address:string,from:string,to:string,value:bigint)=>log(address,'Transfer',{from,to},[value]),
 wrapped:(sender:string,receiver:string,receipts:bigint,shares:bigint)=>log(VAULT,'Wrapped',{sender,receiver},[receipts,shares]),
 redeemed:(sender:string,receiver:string,shares:bigint,receipts:bigint,usdc:bigint)=>log(VAULT,'Redeemed',{sender,receiver},[shares,receipts,usdc]),
 contributed:(sender:string,amount:bigint)=>log(VAULT,'USDCContributed',{sender},[amount])
};
export type Tx={block:bigint;logs:RawLog[];status?:string};
// Logs of a vault wrap / redeem in CompoundingVault order.
export const wrapTx=(block:bigint,sender:string,receiver:string,receipts:bigint,shares:bigint,usdc=0n):Tx=>({block,logs:[ev.transfer(CORE,sender,VAULT,receipts),...(usdc?[ev.transfer(USDC_TOKEN,sender,VAULT,usdc),ev.contributed(sender,usdc)]:[]),ev.transfer(VAULT,ZERO,receiver,shares),ev.wrapped(sender,receiver,receipts,shares)]});
export const redeemTx=(block:bigint,sender:string,receiver:string,shares:bigint,receipts:bigint,usdc:bigint):Tx=>({block,logs:[ev.transfer(VAULT,sender,ZERO,shares),ev.transfer(CORE,VAULT,receiver,receipts),ev.redeemed(sender,receiver,shares,receipts,usdc)]});
export const moveTx=(block:bigint,from:string,to:string,shares:bigint):Tx=>({block,logs:[ev.transfer(VAULT,from,to,shares)]});

export function fakeChain(txs:Tx[],options:{head?:bigint;maxRange?:bigint;preview?:(shares:bigint,block:bigint)=>readonly [bigint,bigint];hashSalt?:Map<bigint,number>;rangeMessage?:string}={}){
 const calls:{method:string;params:readonly unknown[]}[]=[];
 const head=options.head??DEPLOY+1000n,salt=(n:bigint)=>options.hashSalt?.get(n)??0;
 const indexed=txs.map((tx,i)=>({...tx,hash:txHash(i+1),logs:tx.logs.map((l,j)=>({...l,logIndex:i*10+j}))}));
 const rpcLog=(tx:typeof indexed[number],l:typeof indexed[number]['logs'][number])=>({address:l.address.toLowerCase(),topics:l.topics,data:l.data,blockNumber:toHex(tx.block),blockHash:blockHash(tx.block,salt(tx.block)),transactionHash:tx.hash,transactionIndex:'0x0',logIndex:toHex(l.logIndex),removed:false});
 const rpc=async(method:string,params:readonly any[]):Promise<any>=>{
  calls.push({method,params});
  if(method==='eth_chainId')return '0x2105';
  if(method==='eth_blockNumber')return toHex(head);
  if(method==='eth_getBlockByNumber'){const n=BigInt(params[0]);if(n>head)return null;return {number:toHex(n),hash:blockHash(n,salt(n)),timestamp:toHex(1794000000n+n-DEPLOY)};}
  if(method==='eth_getLogs'){
   const f=params[0],from=BigInt(f.fromBlock),to=BigInt(f.toBlock);
   if(options.maxRange!==undefined&&to-from+1n>options.maxRange)throw Object.assign(Error('RPC error'),{details:options.rangeMessage??'exceed maximum block range: '+options.maxRange});
   return indexed.flatMap(tx=>tx.block<from||tx.block>to?[]:tx.logs.filter(l=>l.address.toLowerCase()===f.address.toLowerCase()&&f.topics.every((t:string|null,i:number)=>t===null||l.topics[i]?.toLowerCase()===t.toLowerCase())).map(l=>rpcLog(tx,l)));
  }
  if(method==='eth_getTransactionReceipt'){const tx=indexed.find(t=>t.hash===params[0]);return tx?{transactionHash:tx.hash,blockHash:blockHash(tx.block,salt(tx.block)),blockNumber:toHex(tx.block),status:tx.status??'0x1',logs:tx.logs.map(l=>rpcLog(tx,l))}:null;}
  if(method==='eth_call'){const {args}=decodeFunctionData({abi:ABI,data:params[0].data});const shares=args![0] as bigint,value=options.preview?.(shares,BigInt(params[1]))??[shares*102n/100n,shares/(100n*E/USDC)];return encodeAbiParameters([{type:'uint256'},{type:'uint256'}],[value[0],value[1]]);}
  throw Error('unexpected '+method);
 };
 return {rpc,calls,head};
}
