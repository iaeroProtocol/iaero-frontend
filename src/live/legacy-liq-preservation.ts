import {getAddress,isAddress,parseAbi,type Address,type Hex} from 'viem';
import registry from '../../config/legacy-liq-retired-tokens.json';
import type {BaseClient} from './client';

export const LEGACY_LIQ='0xb81efc6be6622bf4086566210a6ad134cd0cdda4' as Address;
const known=new Set(registry.tokens.map(t=>t.toLowerCase()));
const abi=parseAbi(['function maxTotalStaked() view returns(uint256)','function tokenExists(address) view returns(bool)']);
export type LegacyRewardRecordAck={account:Address;ledgerSHA256:string;snapshotBlock:string;snapshotBlockHash:Hex};
export type LegacyRewardRecord=LegacyRewardRecordAck&{coveredTokens:Address[];rewards:{token:Address;symbol:string;fairUnpaidFloorRaw:string;alreadyClaimedRaw:string;currentLegacyPendingRaw:string}[];cutoverTx:Hex;funded:false};

export async function fetchLegacyRewardRecord(client:BaseClient,user:Address,fetcher:typeof fetch=fetch,signal?:AbortSignal):Promise<LegacyRewardRecord|undefined>{
 const response=await fetcher('/legacy-liq-preservation.json',{cache:'no-store',signal:signal??AbortSignal.timeout(15000)});
 if(!response.ok)throw Error('Historical LIQ record is unavailable.');
 const value=await response.json();if(value.enabled===false)return;
 const hex=(s:unknown):s is Hex=>typeof s==='string'&&/^0x[0-9a-fA-F]{64}$/.test(s);
 if(value.version!==1||value.enabled!==true||value.chainId!==8453||value.distributor?.toLowerCase()!==LEGACY_LIQ||value.funded!==false||!/^\d{1,16}$/.test(value.snapshotBlock)||BigInt(value.snapshotBlock)<=0n||!hex(value.snapshotBlockHash)||!hex(value.cutoverTx)||!/^([0-9a-f]{64})$/.test(value.ledgerSHA256)||!Array.isArray(value.coveredTokens)||!value.coveredTokens.length||value.coveredTokens.length>21||value.coveredTokens.some((t:unknown)=>typeof t!=='string'||!isAddress(t)||!known.has(t.toLowerCase()))||new Set(value.coveredTokens.map((t:string)=>t.toLowerCase())).size!==value.coveredTokens.length)throw Error('Historical LIQ record is invalid.');
 const account=user.toLowerCase(),wallet=value.wallets&&Object.hasOwn(value.wallets,account)?value.wallets[account]:undefined;
 if(!wallet)return;
 if(wallet.account?.toLowerCase()!==account||!Array.isArray(wallet.rewards)||wallet.rewards.length!==value.coveredTokens.length)throw Error('Historical LIQ account record is invalid.');
 const tokens=new Set(value.coveredTokens.map((t:string)=>t.toLowerCase())),seen=new Set<string>();
 const rewards=wallet.rewards.map((r:any)=>{
  if(typeof r.token!=='string'||!isAddress(r.token)||!tokens.has(r.token.toLowerCase())||seen.has(r.token.toLowerCase())||typeof r.symbol!=='string'||r.symbol.length>80||['fairUnpaidFloorRaw','alreadyClaimedRaw','currentLegacyPendingRaw'].some(k=>typeof r[k]!=='string'||!/^\d{1,78}$/.test(r[k])||BigInt(r[k])>=2n**256n))throw Error('Historical LIQ reward record is invalid.');
  seen.add(r.token.toLowerCase());return {token:getAddress(r.token),symbol:r.symbol,fairUnpaidFloorRaw:r.fairUnpaidFloorRaw,alreadyClaimedRaw:r.alreadyClaimedRaw,currentLegacyPendingRaw:r.currentLegacyPendingRaw};
 });
 const block=await client.getBlock({blockNumber:BigInt(value.snapshotBlock)});
 if(!block.hash||block.hash.toLowerCase()!==value.snapshotBlockHash.toLowerCase())throw Error('Historical LIQ record block is no longer canonical.');
 return {account:getAddress(user),ledgerSHA256:value.ledgerSHA256,snapshotBlock:value.snapshotBlock,snapshotBlockHash:value.snapshotBlockHash,coveredTokens:[...tokens].map(t=>getAddress(t as string)),rewards,cutoverTx:value.cutoverTx,funded:false};
}

export async function verifyLegacyRewardRecord(client:BaseClient,user:Address,distributor:Address,ack:LegacyRewardRecordAck,tokens:Address[],fetcher:typeof fetch=fetch){
 if(distributor.toLowerCase()!==LEGACY_LIQ||ack.account.toLowerCase()!==user.toLowerCase())throw Error('Historical LIQ record belongs to another wallet or pool.');
 const record=await fetchLegacyRewardRecord(client,user,fetcher);
 if(!record||record.ledgerSHA256!==ack.ledgerSHA256||record.snapshotBlock!==ack.snapshotBlock||record.snapshotBlockHash.toLowerCase()!==ack.snapshotBlockHash.toLowerCase())throw Error('Historical LIQ record changed. Save and review the current record before withdrawing.');
 if(tokens.some(t=>!record.coveredTokens.some(c=>c.toLowerCase()===t.toLowerCase())))throw Error('An unlisted reward is not covered by the historical record.');
 const block=await client.getBlock();
 const cap=await client.readContract({address:LEGACY_LIQ,abi,functionName:'maxTotalStaked',blockNumber:block.number});
 if(cap!==1n)throw Error('Legacy LIQ cutover has not been verified.');
 for(const token of tokens)if(await client.readContract({address:LEGACY_LIQ,abi,functionName:'tokenExists',args:[token],blockNumber:block.number})!==false)throw Error('The reward token is still active. Refresh before withdrawing.');
 return record;
}
