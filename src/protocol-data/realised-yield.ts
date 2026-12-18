import config from '../../config/realised-rewards.json' with {type:'json'};
import {keccak256,stringToHex} from 'viem';
export const REALISED_CONFIGURATION_HASH=keccak256(stringToHex(JSON.stringify(config)));
export type RealisedBeneficiary='iAERO'|'LIQ';
export type RealisedReceipt={
 id:string;converter:string;beneficiary:RealisedBeneficiary;kind:'swap'|'direct-usdc';
 token:string;amount:string;usdc:string;block:string;blockHash:string;timestamp:number;transactionHash:string;logIndex:number;
};
export type UnsoldReward={converter:string;beneficiary:RealisedBeneficiary;token:string;symbol:string;decimals:number|null;amount:string;valueUsdcWad:string|null;poolPrice?:{pool:string;viaPool?:string;block:string}};
export type RealisedYield={
 version:1;scope:'staking-converters';configurationHash:string;status:'complete'|'unavailable';reason:string|null;
 windowStart:number;windowEnd:number;asOfBlock:string;blockHash:string;readAtMs:number;providers:number;
 // The complete scan boundary is retained independently of a moving seven-day cutoff.
 scannedFromBlock:string;scannedFromTimestamp:number;
 totalUsdcWad:string|null;swapUsdcWad:string|null;directUsdcWad:string|null;
 beneficiaries:{name:RealisedBeneficiary;valueUsdcWad:string|null}[];
 unsoldValueUsdcWad:string|null;unsoldPartial:boolean;inventoryComplete:boolean;unsold:UnsoldReward[];
 receipts:RealisedReceipt[];trackedTokens:string[];
};
const uint=(v:unknown)=>typeof v==='string'&&/^\d{1,78}$/.test(v)&&BigInt(v)<2n**256n;
const address=(v:unknown)=>typeof v==='string'&&/^0x[\da-f]{40}$/i.test(v);
const hash=(v:unknown)=>typeof v==='string'&&/^0x[\da-f]{64}$/i.test(v);
const integer=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>=0;
const value=(v:unknown)=>v===null||uint(v);
const name=(v:unknown)=>v==='iAERO'||v==='LIQ';
export function validateRealisedYield(data:unknown):asserts data is RealisedYield{
 const d=data as RealisedYield,fail=()=>{throw Error('yield_realised_invalid');};
 if(!d||d.version!==1||d.scope!=='staking-converters'||!hash(d.configurationHash)||!['complete','unavailable'].includes(d.status)
  ||![d.windowStart,d.windowEnd,d.readAtMs,d.scannedFromTimestamp].every(integer)||d.windowEnd<=d.windowStart||d.windowEnd-d.windowStart>604800
  ||!uint(d.asOfBlock)||!uint(d.scannedFromBlock)||BigInt(d.scannedFromBlock)>BigInt(d.asOfBlock)||!hash(d.blockHash)
  ||!Number.isInteger(d.providers)||d.providers<1||d.providers>2
  ||![d.totalUsdcWad,d.swapUsdcWad,d.directUsdcWad,d.unsoldValueUsdcWad].every(value)
  ||typeof d.unsoldPartial!=='boolean'||typeof d.inventoryComplete!=='boolean'
  ||!Array.isArray(d.receipts)||d.receipts.length>5000||!Array.isArray(d.unsold)||d.unsold.length>2000
  ||!Array.isArray(d.trackedTokens)||d.trackedTokens.length>256||d.trackedTokens.some(t=>!address(t))||new Set(d.trackedTokens.map(t=>t.toLowerCase())).size!==d.trackedTokens.length
  ||!Array.isArray(d.beneficiaries)||d.beneficiaries.length!==2||new Set(d.beneficiaries.map(b=>b.name)).size!==2
  ||d.beneficiaries.some(b=>!name(b.name)||!value(b.valueUsdcWad))
  ||d.reason!==null&&(typeof d.reason!=='string'||d.reason.length>300||/[\x00-\x1f]/.test(d.reason)))fail();
 const ids=new Set<string>();
 for(const r of d.receipts){
  const source=config.converters.find(c=>c.address.toLowerCase()===r.converter?.toLowerCase());
  if(!r||typeof r.id!=='string'||r.id!==`8453:${r.transactionHash.toLowerCase()}:${r.logIndex}`||ids.has(r.id)
   ||!address(r.converter)||!address(r.token)||!name(r.beneficiary)||!['swap','direct-usdc'].includes(r.kind)
   ||!uint(r.amount)||!uint(r.usdc)||BigInt(r.amount)<=0n||BigInt(r.usdc)<=0n||!uint(r.block)||BigInt(r.block)>BigInt(d.asOfBlock)
   ||!hash(r.blockHash)||!hash(r.transactionHash)||!integer(r.logIndex)||!integer(r.timestamp)||r.timestamp<=d.windowStart||r.timestamp>d.windowEnd
   ||!source||source.name!==r.beneficiary||r.kind==='direct-usdc'&&(r.token.toLowerCase()!==config.usdc||r.amount!==r.usdc)
   ||r.kind==='swap'&&r.token.toLowerCase()===config.usdc)fail();
  ids.add(r.id);
 }
 for(const r of d.unsold)if(!address(r.converter)||!address(r.token)||r.token.toLowerCase()===config.usdc||!name(r.beneficiary)||!config.converters.some(c=>c.address===r.converter.toLowerCase()&&c.name===r.beneficiary)||!uint(r.amount)||BigInt(r.amount)<=0n
  ||!value(r.valueUsdcWad)||r.valueUsdcWad!==null&&r.poolPrice===undefined||typeof r.symbol!=='string'||r.symbol.length>64||/[\x00-\x1f]/.test(r.symbol)
  ||r.decimals!==null&&(!Number.isInteger(r.decimals)||r.decimals<0||r.decimals>36)
  ||r.poolPrice!==undefined&&(!address(r.poolPrice.pool)||r.poolPrice.viaPool!==undefined&&!address(r.poolPrice.viaPool)||r.poolPrice.block!==d.asOfBlock||r.valueUsdcWad===null))fail();
 if(d.status==='unavailable'){
  if(d.totalUsdcWad!==null||d.swapUsdcWad!==null||d.directUsdcWad!==null||d.beneficiaries.some(b=>b.valueUsdcWad!==null)||d.reason===null)fail();
 }else{
  if(d.reason!==null||[d.totalUsdcWad,d.swapUsdcWad,d.directUsdcWad].some(v=>v===null)||d.beneficiaries.some(b=>b.valueUsdcWad===null)||d.scannedFromTimestamp>d.windowStart)fail();
  const sum=(rows:RealisedReceipt[])=>rows.reduce((n,r)=>n+BigInt(r.usdc)*10n**12n,0n);
  if(sum(d.receipts).toString()!==d.totalUsdcWad||sum(d.receipts.filter(r=>r.kind==='swap')).toString()!==d.swapUsdcWad
   ||sum(d.receipts.filter(r=>r.kind==='direct-usdc')).toString()!==d.directUsdcWad
   ||d.beneficiaries.some(b=>sum(d.receipts.filter(r=>r.beneficiary===b.name)).toString()!==b.valueUsdcWad))fail();
 }
 const priced=d.unsold.filter(r=>r.valueUsdcWad!==null),subtotal=priced.reduce((n,r)=>n+BigInt(r.valueUsdcWad!),0n);
 if(d.unsoldValueUsdcWad!==null&&subtotal.toString()!==d.unsoldValueUsdcWad
  ||!d.unsoldPartial&&(!d.inventoryComplete||priced.length!==d.unsold.length||d.unsoldValueUsdcWad===null))fail();
}

export function realisedTotals(receipts:RealisedReceipt[]){
 const sum=(rows:RealisedReceipt[])=>rows.reduce((n,r)=>n+BigInt(r.usdc)*10n**12n,0n).toString();
 return {totalUsdcWad:sum(receipts),swapUsdcWad:sum(receipts.filter(r=>r.kind==='swap')),directUsdcWad:sum(receipts.filter(r=>r.kind==='direct-usdc')),
  beneficiaries:(['iAERO','LIQ'] as const).map(name=>({name,valueUsdcWad:sum(receipts.filter(r=>r.beneficiary===name))}))};
}
