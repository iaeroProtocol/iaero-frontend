import {decodeAbiParameters,decodeEventLog,encodeFunctionData,isAddress,parseAbi,toEventSelector,toHex} from 'viem';
import config from '../config/axiaero-display.json' with {type:'json'};

// Read-only aXiAERO share history for one account: every share mint, burn and
// transfer since the vault's deployment, with the amounts needed for an
// average-cost basis. Fixed vault address and event topics; no sends, no keys.
export const AXIAERO_HISTORY_PATH='/api/axiaero/history';
type Hex=`0x${string}`;
const EVENTS=parseAbi([
 'event Transfer(address indexed from,address indexed to,uint256 value)',
 'event Wrapped(address indexed sender,address indexed receiver,uint256 receipts,uint256 shares)',
 'event Redeemed(address indexed sender,address indexed receiver,uint256 shares,uint256 receipts,uint256 usdcCredit)',
 'event USDCContributed(address indexed sender,uint256 amount)'
]);
const PREVIEW=parseAbi(['function previewRedeem(uint256) view returns(uint256,uint256)']);
const TOPIC={transfer:toEventSelector('Transfer(address,address,uint256)'),wrapped:toEventSelector('Wrapped(address,address,uint256,uint256)'),redeemed:toEventSelector('Redeemed(address,address,uint256,uint256,uint256)'),contributed:toEventSelector('USDCContributed(address,uint256)')};
const vault=config.vault.toLowerCase(),deployBlock=BigInt(config.deployment.block),ZERO='0x0000000000000000000000000000000000000000';
const hash=(v:unknown):v is Hex=>typeof v==='string'&&/^0x[\da-f]{64}$/i.test(v)&&!/^0x0{64}$/i.test(v);
const same=(a:unknown,b:string)=>typeof a==='string'&&a.toLowerCase()===b.toLowerCase();

export type HistoryQuery={account:Hex;from:bigint;to:bigint;after?:Hex};
// [AUDIT 2026-11-17 B-M1] The range is bounded on both sides: it starts at or
// after the vault's deployment (parseHistoryQuery) and ends at a recent block:
// at most the head (else 425) and no more than this many blocks behind it. The
// site always asks up to its current position frame's block, seconds to
// minutes old; 43,200 blocks is 2.4 h at Base's 200 ms blocks (24 h at 2 s).
export const MAX_HISTORY_LAG_BLOCKS=43200n;
// Alchemy PAYG caps eth_getLogs at 10,000 inclusive blocks (Feb 1, 2027).
// Ranges within this bound use eth_getLogs directly; wider ranges discover
// candidate transactions via alchemy_getAssetTransfers and extract canonical
// Transfer logs from eth_getTransactionReceipt, falling back to eth_getLogs
// only when the provider does not implement alchemy_getAssetTransfers.
export const MAX_LOG_BLOCK_RANGE=10000n;
// Canonical eth_getLogs tail merged on top of alchemy_getAssetTransfers so a
// brand-new wrap/redeem at the tip is never missed if Alchemy's transfer index
// lags eth_blockNumber by a few blocks (~3.3 min of Base 200 ms blocks).
export const RECENT_TAIL_BLOCKS=1000n;
export type HistoryEventJson={kind:'wrap'|'redeem'|'transferIn'|'transferOut';block:string;logIndex:number;transaction:Hex;shares:string;receipts:string;usdc:string;counterparty:Hex};
export type HistoryReport={version:1;chainId:8453;vault:Hex;account:Hex;fromBlock:string;toBlock:string;toBlockHash:Hex;toTimestamp:number;events:HistoryEventJson[]};
export type HistoryRpc=(method:string,params:readonly unknown[])=>Promise<any>;
// Public messages only: never provider text, endpoints or credentials.
// 409 = the continuation anchor changed (re-read in full); 425 = block not served yet.
export class HistoryRequestError extends Error{readonly status:number;readonly capExceeded:boolean;constructor(status:number,message:string,capExceeded=false){super(message);this.status=status;this.capExceeded=capExceeded;}}

export function parseHistoryQuery(params:URLSearchParams):HistoryQuery{
 const keys=[...params.keys()];
 if(keys.some(k=>!['account','from','to','after'].includes(k))||new Set(keys).size!==keys.length)throw Error('Unsupported history parameter.');
 const account=params.get('account')??'',from=params.get('from')??'',to=params.get('to')??'',after=params.get('after');
 if(!isAddress(account,{strict:false})||BigInt(account)===0n)throw Error('Invalid account.');
 if(!/^\d{1,15}$/.test(from)||!/^\d{1,15}$/.test(to))throw Error('Invalid block range.');
 const start=BigInt(from),end=BigInt(to);
 if(start<deployBlock||end<start)throw Error('Invalid block range.');
 // Incremental reads continue an earlier, still-canonical history.
 if(start>deployBlock?!hash(after):after!==null)throw Error('Invalid history anchor.');
 return {account:account.toLowerCase() as Hex,from:start,to:end,...(after?{after:after.toLowerCase() as Hex}:{})};
}

const rangeError=(error:unknown)=>{
 const e=error as any,text=[e?.shortMessage,e?.details,e?.message,e?.cause?.message].filter(v=>typeof v==='string').join(' ');
 return /block range|block limit|range.*(large|limit|exceed)|limited.*blocks|eth_getLogs.*limited|maximum.*(range|block)|query.*(more|returned)|too many (results|logs)|exceed.*range|response size|10,?000|limit.*exceeded|ranges? over \d+ blocks/i.test(text);
};
const unsupportedTransferMethodError=(error:unknown)=>{
 const e=error as any,codes=[e?.code,e?.cause?.code].filter(v=>typeof v==='number');
 if(codes.some(c=>c===-32601||c===-32600||c===-32004))return true;
 const text=[e?.shortMessage,e?.details,e?.message,e?.cause?.message].filter(v=>typeof v==='string').join(' ');
 return /method.*not (found|supported|available|exist)|unsupported.*method|unexpected alchemy_getAssetTransfers|unknown method|invalid method/i.test(text);
};
const topicAddress=(topic:unknown)=>{if(typeof topic!=='string'||!/^0x0{24}[\da-f]{40}$/i.test(topic))throw new HistoryRequestError(502,'The aXiAERO history could not be verified.');return ('0x'+topic.slice(26)).toLowerCase() as Hex;};
const padded=(address:string)=>'0x'+'0'.repeat(24)+address.slice(2).toLowerCase();

export async function readAxiaeroHistory(rpc:HistoryRpc,query:HistoryQuery,limits=config.history):Promise<HistoryReport>{
 const invalid=()=>new HistoryRequestError(502,'The aXiAERO history could not be verified.');
 if(BigInt(await rpc('eth_chainId',[]))!==8453n)throw new HistoryRequestError(503,'The history read is not on Base.');
 const head=BigInt(await rpc('eth_blockNumber',[]));
 if(query.to>head)throw new HistoryRequestError(425,'The requested block is not available yet. Retry shortly.');
 if(head-query.to>MAX_HISTORY_LAG_BLOCKS)throw new HistoryRequestError(400,'The requested block is too old. Refresh and retry.');
 const header=async(at:bigint)=>{
  const block=await rpc('eth_getBlockByNumber',[toHex(at),false]);
  if(!block)throw new HistoryRequestError(425,'The requested block is not available yet. Retry shortly.');
  if(BigInt(block.number)!==at||!hash(block.hash)||!Number.isSafeInteger(Number(block.timestamp)))throw invalid();
  return {hash:(block.hash as string).toLowerCase() as Hex,timestamp:Number(block.timestamp)};
 };
 const end=await header(query.to);
 if(query.after&&(await header(query.from-1n)).hash!==query.after)throw new HistoryRequestError(409,'The aXiAERO history changed. Read it again.');
 const receipts=new Map<string,Promise<any>>();
 const receiptFor=(tx:string)=>{let value=receipts.get(tx);if(!value){value=rpc('eth_getTransactionReceipt',[tx]);receipts.set(tx,value);}return value;};
 let requests=0;
 const scan=async(topics:(string|null)[],from:bigint,to:bigint):Promise<any[]>=>{
  if(++requests>limits.maxLogRequests)throw new HistoryRequestError(503,'The aXiAERO history is too large to read now.',true);
  let rows:unknown;
  try{rows=await rpc('eth_getLogs',[{address:config.vault,fromBlock:toHex(from),toBlock:toHex(to),topics}]);}
  catch(error){
   if(to>from&&rangeError(error)){const mid=(from+to)/2n;return [...await scan(topics,from,mid),...await scan(topics,mid+1n,to)];}
   throw error;
  }
  if(!Array.isArray(rows))throw invalid();
  return rows;
 };
 const account=query.account,paddedAccount=padded(account);
 const scanViaAssetTransfers=async():Promise<any[]>=>{
  const txBlocks=new Map<string,bigint>();
  for(const direction of [{fromAddress:account},{toAddress:account}]){
   let pageKey:string|undefined;
   const seenPages=new Set<string>();
   for(;;){
    if(++requests>limits.maxLogRequests)throw new HistoryRequestError(503,'The aXiAERO history is too large to read now.',true);
    const reply=await rpc('alchemy_getAssetTransfers',[{fromBlock:toHex(query.from),toBlock:toHex(query.to),contractAddresses:[config.vault],category:['erc20'],excludeZeroValue:false,order:'asc',maxCount:'0x3e8',...direction,...(pageKey?{pageKey}:{})}]);
    if(!reply||typeof reply!=='object'||!Array.isArray((reply as any).transfers))throw invalid();
    for(const item of (reply as any).transfers){
     if(!item||!hash(item.hash)||typeof item.blockNum!=='string'||!/^0x[\da-f]+$/i.test(item.blockNum))throw invalid();
     const block=BigInt(item.blockNum);
     if(block<query.from||block>query.to)throw invalid();
     const txHash=item.hash.toLowerCase();
     const prior=txBlocks.get(txHash);
     if(prior!==undefined&&prior!==block)throw invalid();
     txBlocks.set(txHash,block);
     if(txBlocks.size>limits.maxEvents)throw new HistoryRequestError(503,'The aXiAERO history is too large to read now.',true);
    }
    const next=(reply as any).pageKey;
    if(next===undefined||next===null||next==='')break;
    if(typeof next!=='string'||seenPages.has(next))throw invalid();
    seenPages.add(next);
    pageKey=next;
   }
  }
  const entries=[...txBlocks.entries()],found:any[]=[];
  for(let i=0;i<entries.length;i+=8){
   const batch=await Promise.all(entries.slice(i,i+8).map(async([txHash,expectedBlock])=>{
    const receipt=await receiptFor(txHash);
    if(!receipt||BigInt(receipt.status)!==1n||!same(receipt.transactionHash,txHash)||!hash(receipt.blockHash)||BigInt(receipt.blockNumber)!==expectedBlock||!Array.isArray(receipt.logs))throw invalid();
    const matched=receipt.logs.filter((l:any)=>l&&l.removed!==true&&same(l.address,vault)&&Array.isArray(l.topics)&&l.topics.length===3&&same(l.topics[0],TOPIC.transfer)&&(same(l.topics[1],paddedAccount)||same(l.topics[2],paddedAccount)))
     .map((l:any)=>({...l,blockNumber:l.blockNumber??receipt.blockNumber,blockHash:l.blockHash??receipt.blockHash,transactionHash:l.transactionHash??receipt.transactionHash}));
    if(!matched.length)throw invalid();
    return matched;
   }));
   for(const rows of batch)found.push(...rows);
  }
  return found;
 };
 let logs:any[];
 if(query.to-query.from+1n>MAX_LOG_BLOCK_RANGE){
  let transferLogs:any[]|undefined;
  try{transferLogs=await scanViaAssetTransfers();}
  catch(error){
   if(error instanceof HistoryRequestError||!unsupportedTransferMethodError(error))throw error;
  }
  if(transferLogs!==undefined){
   const tailFrom=query.to-RECENT_TAIL_BLOCKS+1n>query.from?query.to-RECENT_TAIL_BLOCKS+1n:query.from;
   logs=[...transferLogs,...await scan([TOPIC.transfer,paddedAccount],tailFrom,query.to),...await scan([TOPIC.transfer,null,paddedAccount],tailFrom,query.to)];
  }else{
   requests=0;
   logs=[...await scan([TOPIC.transfer,paddedAccount],query.from,query.to),...await scan([TOPIC.transfer,null,paddedAccount],query.from,query.to)];
  }
 }else{
  logs=[...await scan([TOPIC.transfer,paddedAccount],query.from,query.to),...await scan([TOPIC.transfer,null,paddedAccount],query.from,query.to)];
 }
 // The requested tip changed during the read: retry the same range, no full re-read.
 if((await header(query.to)).hash!==end.hash)throw new HistoryRequestError(425,'The requested block changed during the read. Retry shortly.');
 const unique=new Map<string,any>();
 for(const log of logs){
  if(!log||log.removed===true||!same(log.address,vault)||!hash(log.transactionHash)||!hash(log.blockHash)||!Array.isArray(log.topics)||log.topics.length!==3||!same(log.topics[0],TOPIC.transfer)||typeof log.data!=='string'||!/^0x[\da-f]{64}$/i.test(log.data))throw invalid();
  const block=BigInt(log.blockNumber),index=Number(BigInt(log.logIndex));
  if(block<query.from||block>query.to||!Number.isSafeInteger(index))throw invalid();
  const key=log.transactionHash.toLowerCase()+':'+index,previous=unique.get(key);
  if(previous&&(previous.data.toLowerCase()!==log.data.toLowerCase()||previous.topics.join().toLowerCase()!==log.topics.join().toLowerCase()))throw invalid();
  unique.set(key,{...log,block,index});
 }
 const ordered=[...unique.values()].sort((a,b)=>a.block===b.block?a.index-b.index:a.block<b.block?-1:1);
 if(ordered.length>limits.maxEvents)throw new HistoryRequestError(503,'The aXiAERO history is too large to read now.',true);
 const moves=ordered.flatMap(log=>{
  const from=topicAddress(log.topics[1]),to=topicAddress(log.topics[2]),shares=BigInt(log.data);
  // Zero-value and self transfers do not change the holding.
  if(shares===0n||from===account&&to===account)return [];
  const kind=from===ZERO?'wrap':to===ZERO?'redeem':from===account?'transferOut':'transferIn';
  if(kind==='wrap'&&to!==account||kind==='redeem'&&from!==account)throw invalid();
  return [{log,kind,from,to,shares}] as const;
 });
 const events:HistoryEventJson[]=[];
 const resolveMove=async({log,kind,from,to,shares}:(typeof moves)[number]):Promise<HistoryEventJson>=>{
  const base={block:log.block.toString(),logIndex:log.index,transaction:log.transactionHash.toLowerCase() as Hex,shares:shares.toString()};
  if(kind==='transferOut')return {...base,kind,receipts:'0',usdc:'0',counterparty:to};
  if(kind==='transferIn'){
   // Valued at the end of the receiving block (an archive read of the same call).
   const raw=await rpc('eth_call',[{to:config.vault,data:encodeFunctionData({abi:PREVIEW,functionName:'previewRedeem',args:[shares]})},toHex(log.block)]);
   let value:readonly [bigint,bigint];try{value=decodeAbiParameters([{type:'uint256'},{type:'uint256'}],raw);}catch{throw invalid();}
   return {...base,kind,receipts:value[0].toString(),usdc:value[1].toString(),counterparty:from};
  }
  const receipt=await receiptFor(log.transactionHash.toLowerCase());
  if(!receipt||BigInt(receipt.status)!==1n||!same(receipt.transactionHash,log.transactionHash)||!same(receipt.blockHash,log.blockHash)||BigInt(receipt.blockNumber)!==log.block||!Array.isArray(receipt.logs))throw invalid();
  const position=receipt.logs.findIndex((l:any)=>Number(BigInt(l.logIndex))===log.index);
  const own=receipt.logs[position];
  if(position<0||!same(own.address,vault)||own.data!==log.data||own.topics.join().toLowerCase()!==log.topics.join().toLowerCase())throw invalid();
  const decode=(entry:any)=>{try{return decodeEventLog({abi:EVENTS,data:entry.data,topics:entry.topics}) as {eventName:string;args:any};}catch{throw invalid();}};
  if(kind==='wrap'){
   // CompoundingVault.wrap: [USDCContributed], Transfer(0, receiver), Wrapped.
   const next=receipt.logs[position+1],before=receipt.logs[position-1];
   if(!next||!same(next.address,vault)||!same(next.topics?.[0],TOPIC.wrapped))throw invalid();
   const wrapped=decode(next);
   if(!same(wrapped.args.receiver,account)||wrapped.args.shares!==shares)throw invalid();
   let usdc=0n;
   if(before&&same(before.address,vault)&&same(before.topics?.[0],TOPIC.contributed)){
    const contributed=decode(before);if(!same(contributed.args.sender,wrapped.args.sender))throw invalid();usdc=contributed.args.amount;
   }
   return {...base,kind,receipts:wrapped.args.receipts.toString(),usdc:usdc.toString(),counterparty:(wrapped.args.sender as string).toLowerCase() as Hex};
  }
  // CompoundingVault.redeem: Transfer(sender, 0), the xiAERO transfer, Redeemed.
  const next=receipt.logs.slice(position+1).find((l:any)=>same(l.address,vault));
  if(!next||!same(next.topics?.[0],TOPIC.redeemed))throw invalid();
  const redeemed=decode(next);
  if(!same(redeemed.args.sender,account)||redeemed.args.shares!==shares)throw invalid();
  return {...base,kind,receipts:redeemed.args.receipts.toString(),usdc:redeemed.args.usdcCredit.toString(),counterparty:(redeemed.args.receiver as string).toLowerCase() as Hex};
 };
 for(let i=0;i<moves.length;i+=8)events.push(...await Promise.all(moves.slice(i,i+8).map(resolveMove)));
 return {version:1,chainId:8453,vault:vault as Hex,account,fromBlock:query.from.toString(),toBlock:query.to.toString(),toBlockHash:end.hash,toTimestamp:end.timestamp,events};
}
