import type {Address,Hash} from 'viem';
import registry from '../../config/base.registry.json';
import {STAKING_ERC20_ABI} from '../protocol/streamingClient';
import type {BaseClient} from './client';
import type {DemoWallet} from '../domain';
import type {LiveState,WalletField} from './types';

export type LiquidWalletField='aero'|'iaero'|'usdc'|'liq';
export type WalletDisplaySnapshot={
 address:Address;walletChain?:number;confirmation?:Hash;at:number;
 block:bigint;blockHash:Hash;timestamp:number;
 amounts:Partial<Record<LiquidWalletField|'eth',bigint>>;
};
const fields:[LiquidWalletField,Address][]=[['aero',registry.aero.token as Address],['iaero',registry.legacy.iAERO as Address],['usdc',registry.legacy.USDC as Address],['liq',registry.legacy.LIQ as Address]];
const uint=(value:unknown):value is bigint=>typeof value==='bigint'&&value>=0n&&value<2n**256n;

// A display observation only: never create a Bootstrap or authorize an action.
export async function readWalletDisplay(client:BaseClient,address:Address):Promise<WalletDisplaySnapshot>{
 const [chainId,block]=await Promise.all([client.getChainId(),client.getBlock()]);
 if(chainId!==8453)throw Error('The read connection is not on Base.');
 const timestamp=Number(block.timestamp),now=Date.now();
 if(typeof block.number!=='bigint'||block.number<0n||!/^0x[\da-f]{64}$/i.test(block.hash??'')||/^0x0{64}$/i.test(block.hash??'')||!Number.isSafeInteger(timestamp)||timestamp>now/1000+60||now/1000-timestamp>120)throw Error('The wallet display header is unavailable.');
 const values=await Promise.allSettled([
  ...fields.map(([,token])=>client.readContract({address:token,abi:STAKING_ERC20_ABI,functionName:'balanceOf',args:[address],blockNumber:block.number})),
  client.getBalance({address,blockNumber:block.number})
 ]);
 const after=await client.getBlock({blockNumber:block.number});
 if(after.number!==block.number||after.hash?.toLowerCase()!==block.hash?.toLowerCase())throw Error('The wallet display snapshot changed.');
 const amounts:WalletDisplaySnapshot['amounts']={};
 values.forEach((value,i)=>{if(value.status==='fulfilled'&&uint(value.value))amounts[i<fields.length?fields[i][0]:'eth']=value.value;});
 if(!Object.keys(amounts).length||Date.now()/1000-timestamp>120)throw Error('Wallet display balances are unavailable.');
 return {address,block:block.number,blockHash:block.hash!,timestamp,amounts,at:now};
}
export function walletDisplayDeadline(p:WalletDisplaySnapshot){
 return Math.min(p.at+120000,p.timestamp*1000+120000);
}
export function walletDisplayValue(live:LiveState,wallet:DemoWallet,field:WalletField|'eth',now=Date.now()):bigint|undefined{
 if(field==='eth'&&live.ethBalance!==undefined)return live.ethBalance;
 if(field!=='eth'&&live.known[field])return wallet[field];
 if(!live.address||live.readAt!==undefined)return undefined;
 const p=live.walletPreview;
 if(!p||p.address.toLowerCase()!==live.address.toLowerCase()||p.walletChain!==live.chainId||p.confirmation!==live.confirmedHashes?.at(-1)||!Number.isSafeInteger(p.at)||p.at>now+5000||!Number.isSafeInteger(p.timestamp)||now>=walletDisplayDeadline(p))return undefined;
 return field==='eth'||field==='aero'||field==='iaero'||field==='usdc'||field==='liq'?p.amounts[field]:undefined;
}
