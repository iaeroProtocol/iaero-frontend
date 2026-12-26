import {createPublicClient,decodeEventLog,encodeEventTopics,keccak256,parseAbi,toHex,type Address} from 'viem';
import config from '../config/realised-rewards.json' with {type:'json'};
import registry from '../config/base.registry.json' with {type:'json'};
import {REALISED_CONFIGURATION_HASH,realisedTotals,validateRealisedYield,type RealisedBeneficiary,type RealisedReceipt,type RealisedYield,type UnsoldReward} from '../src/protocol-data/realised-yield.ts';
import {effectiveClaim,type YieldLedger} from '../src/protocol-data/yield-model.ts';

export type RealisationContext={
 clients:Pick<ReturnType<typeof createPublicClient>,'request'|'getBytecode'|'getTransactionReceipt'|'getBalance'>[];block:bigint;hash:string;timestamp:number;
 read:(address:string,signature:string,args?:readonly unknown[],at?:bigint)=>Promise<any>;
 header:(block:bigint)=>Promise<any>;
};
const ABI=parseAbi(['event Funded(address indexed token,uint256 indexed epoch,uint256 requested,uint256 received)',
 'event Converted(address indexed token,uint256 amount,uint256 usdc,uint256 floor)',
 'event Transfer(address indexed from,address indexed to,uint256 value)']);
const topics=ABI.filter(e=>e.type==='event'&&e.name!=='Transfer').map(e=>encodeEventTopics({abi:[e],eventName:e.name} as any)[0]);
const same=(a:unknown,b:unknown)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const canonical=(v:unknown)=>JSON.stringify(v,(_,x)=>typeof x==='bigint'?x.toString():x);
const receiptShape=(receipt:any)=>({hash:receipt.transactionHash,block:receipt.blockNumber,blockHash:receipt.blockHash,status:receipt.status,
 logs:receipt.logs.map((log:any)=>({address:log.address.toLowerCase(),data:log.data,topics:log.topics,index:log.logIndex}))});

async function verifyBindings(ctx:RealisationContext){
 const addresses=[{address:config.usdc,codeHash:config.usdcCodeHash},...config.converters];
 await Promise.all(addresses.map(async({address,codeHash})=>{
  const codes=await Promise.all(ctx.clients.map(client=>client.getBytecode({address:address as Address,blockNumber:ctx.block})));
  if(codes.some(code=>!code||keccak256(code)!==codeHash))throw Error('yield_realised_code_mismatch');
 }));
 await Promise.all(config.converters.map(async converter=>{
  const [usdc,core]=await Promise.all([ctx.read(converter.address,'function USDC() view returns(address)'),ctx.read(converter.address,'function staking() view returns(address)')]);
  if(!same(usdc,config.usdc)||!same(core,converter.core))throw Error('yield_realised_link_mismatch');
 }));
}
async function firstBlockAt(ctx:RealisationContext,timestamp:number,minBlock=0n){
 let low=minBlock<ctx.block?minBlock:ctx.block,high=ctx.block;
 if(low<high&&Number((await ctx.header(low)).timestamp)>=timestamp)return low;
 while(low<high){const middle=(low+high)/2n,header=await ctx.header(middle);if(Number(header.timestamp)<timestamp)low=middle+1n;else high=middle;}
 return low;
}
async function eventLogs(ctx:RealisationContext,from:bigint,to:bigint,budget={remaining:64}):Promise<any[]>{
 if(--budget.remaining<0)throw Error('yield_realised_logs_unavailable');
 let results:any[][];
 try{results=await Promise.all(ctx.clients.map(client=>client.request({method:'eth_getLogs',params:[{address:config.converters.map(c=>c.address),fromBlock:toHex(from),toBlock:toHex(to),topics:[topics]}]} as any))) as any[][];}
 catch(error){
  const text=String((error as any)?.shortMessage??'')+' '+String((error as any)?.details??'')+' '+String((error as any)?.message??'');
  if(to>from&&/block range|block limit|range.*(large|limit|exceed)|limited.*blocks|eth_getLogs.*limited|maximum.*range|query.*more|too many results|exceeds.*range|10,?000|ranges? over \d+ blocks/i.test(text)){
   const mid=(from+to)/2n;return [...await eventLogs(ctx,from,mid,budget),...await eventLogs(ctx,mid+1n,to,budget)];
  }
  throw Error('yield_realised_logs_unavailable');
 }
 const shape=(rows:any[])=>rows.map(log=>({address:log.address.toLowerCase(),data:log.data,topics:log.topics,block:log.blockNumber,hash:log.blockHash,tx:log.transactionHash,index:log.logIndex}))
  .sort((a,b)=>Number(BigInt(a.block)-BigInt(b.block))||Number(BigInt(a.index)-BigInt(b.index)));
 if(results.some(rows=>canonical(shape(rows))!==canonical(shape(results[0]))))throw Error('yield_realised_log_disagreement');
 if(results[0].length>=10000)throw Error('yield_realised_log_limit');
 return results[0];
}

/** Only disjoint USDC entry events count. Pushed/RewardNotified and transfers
 * between treasury contracts are later stages of the same money, not income. */
export async function collectRealisedYield(ctx:RealisationContext,state:YieldLedger,
 priceUnsold?:(assets:UnsoldReward[],ctx:RealisationContext)=>Promise<void>,now=Date.now()):Promise<RealisedYield>{
 const start=ctx.timestamp-604800;
 const empty:RealisedYield={version:1,scope:'staking-converters',configurationHash:REALISED_CONFIGURATION_HASH,status:'unavailable',
  reason:'Finalized conversion receipts are temporarily unavailable.',windowStart:start,windowEnd:ctx.timestamp,asOfBlock:ctx.block.toString(),blockHash:ctx.hash,readAtMs:now,providers:ctx.clients.length,
  scannedFromBlock:ctx.block.toString(),scannedFromTimestamp:start,totalUsdcWad:null,swapUsdcWad:null,directUsdcWad:null,
  beneficiaries:[{name:'iAERO',valueUsdcWad:null},{name:'LIQ',valueUsdcWad:null}],unsoldValueUsdcWad:null,unsoldPartial:true,inventoryComplete:false,unsold:[],receipts:[],trackedTokens:[]};
 try{
  if(start<0||ctx.clients.length<1||ctx.clients.length>2)throw Error('yield_realised_context_invalid');
  await verifyBindings(ctx);
  const cached=state.cursors['8453']?.realised;
  let previous:RealisedYield|undefined;
  if(cached?.status==='complete'&&cached.configurationHash===REALISED_CONFIGURATION_HASH&&cached.providers===ctx.clients.length
   &&cached.scannedFromTimestamp<=start&&BigInt(cached.asOfBlock)<=ctx.block){
   validateRealisedYield(cached);
   if(!same((await ctx.header(BigInt(cached.asOfBlock))).hash,cached.blockHash))throw Error('yield_realised_checkpoint_changed');
   previous=cached;
  }
  const minBlock=BigInt(config.historyFromBlock);
  const periodFirst=previous?undefined:await firstBlockAt(ctx,start,minBlock);
  const first=previous?BigInt(previous.scannedFromBlock):minBlock>periodFirst!?minBlock:periodFirst!;
  let from=previous?BigInt(previous.asOfBlock)+1n:first;
  const receipts:RealisedReceipt[]=previous?previous.receipts.filter(receipt=>receipt.timestamp>start):[];
  const ids=new Set(receipts.map(receipt=>receipt.id));
  const priorTracked=Array.isArray(cached?.trackedTokens)?cached.trackedTokens.filter((t):t is string=>typeof t==='string'&&/^0x[0-9a-f]{40}$/i.test(t)):[];
  const tracked=new Set([config.usdc,...registry.knownLegacyRewardTokens.map(token=>typeof token==='string'?token:(token as {address:string}).address),
   ...state.claims.filter(claim=>claim.chainId===8453).map(claim=>claim.token),...priorTracked].map(token=>token.toLowerCase()));
  const checkedReceipts=new Map<string,{receipt:any;timestamp:number}>();
  async function checked(hash:`0x${string}`,at:bigint){
   const known=checkedReceipts.get(hash);if(known)return known;
   const rows=await Promise.all(ctx.clients.map(client=>client.getTransactionReceipt({hash})));
   if(rows.some(row=>canonical(receiptShape(row))!==canonical(receiptShape(rows[0]))))throw Error('yield_realised_receipt_disagreement');
   const receipt=rows[0],header=await ctx.header(at);
   if(receipt.status!=='success'||receipt.blockNumber!==at||!same(receipt.transactionHash,hash)||!same(receipt.blockHash,header.hash))throw Error('yield_realised_receipt_invalid');
   const output={receipt,timestamp:Number(header.timestamp)};checkedReceipts.set(hash,output);return output;
  }
  const maxChunk=BigInt(Math.max(1,Math.min(config.maxLogBlocks,10000)));
  let iterations=0;
  while(from<=ctx.block){
   if(++iterations>400)throw Error('yield_realised_scan_budget');
   const to=from+maxChunk-1n<ctx.block?from+maxChunk-1n:ctx.block;
   const logs=await eventLogs(ctx,from,to);
   for(const log of logs){
    if(log.removed)throw Error('yield_realised_removed_log');
    const converter=config.converters.find(converter=>same(converter.address,log.address));
    if(!converter)throw Error('yield_realised_wrong_emitter');
    const at=BigInt(log.blockNumber);if(at<from||at>to)throw Error('yield_realised_log_outside_range');
    const event=decodeEventLog({abi:ABI,topics:log.topics,data:log.data,strict:true});
    if(event.eventName!=='Funded'&&event.eventName!=='Converted')throw Error('yield_realised_wrong_event');
    const {receipt,timestamp}=await checked(log.transactionHash,at),index=Number(BigInt(log.logIndex));
    const emitted=receipt.logs.find((entry:any)=>entry.logIndex===index);
    if(!emitted||!same(emitted.address,log.address)||emitted.data!==log.data||canonical(emitted.topics)!==canonical(log.topics)||!same(log.blockHash,receipt.blockHash))throw Error('yield_realised_receipt_log_mismatch');
    tracked.add(event.args.token.toLowerCase());
    if(timestamp<=start||timestamp>ctx.timestamp)continue;
    let kind:RealisedReceipt['kind'],amount:bigint,usdc:bigint;
    if(event.eventName==='Converted'){
     if(same(event.args.token,config.usdc))throw Error('yield_realised_usdc_swap');
     kind='swap';amount=event.args.amount;usdc=event.args.usdc;
     if(usdc<event.args.floor)throw Error('yield_realised_below_floor');
    }else{
     if(!same(event.args.token,config.usdc))continue;
     // A treasury recovery/refill is not new direct-USDC revenue. Require
     // the configured harvest/funding path and its actual USDC transfer.
     const transfer=receipt.logs.some((entry:any)=>{
      if(!same(entry.address,config.usdc))return false;
      try{const decoded=decodeEventLog({abi:ABI,topics:entry.topics,data:entry.data,strict:true});return decoded.eventName==='Transfer'
       &&same(decoded.args.from,converter.funder)&&same(decoded.args.to,converter.address)&&decoded.args.value===event.args.received;}catch{return false;}
     });
     if(!transfer)continue;
     kind='direct-usdc';amount=event.args.received;usdc=amount;
    }
    if(amount<=0n||usdc<=0n)throw Error('yield_realised_zero_output');
    const id=`8453:${String(log.transactionHash).toLowerCase()}:${index}`;
    if(ids.has(id))continue;
    ids.add(id);receipts.push({id,converter:converter.address,beneficiary:converter.name as RealisedBeneficiary,kind,token:event.args.token.toLowerCase(),amount:amount.toString(),usdc:usdc.toString(),
     block:at.toString(),blockHash:receipt.blockHash,timestamp,transactionHash:String(log.transactionHash).toLowerCase(),logIndex:index});
    if(receipts.length>config.maxReceiptRows)throw Error('yield_realised_receipt_limit');
   }
   from=to+1n;
  }
  if(tracked.size>256)throw Error('yield_realised_token_limit');
  const unsold:UnsoldReward[]=[];let inventoryComplete=true;
  const metadata=new Map(state.claims.filter(claim=>claim.chainId===8453).map(claim=>{const effective=effectiveClaim(state,claim);return [claim.token.toLowerCase(),{symbol:effective.symbol,decimals:effective.decimals}];}));
  await Promise.all(config.converters.flatMap(converter=>[...tracked].filter(token=>!same(token,config.usdc)).map(async token=>{
   // Converter cash is already realised, not an unsold reward. Native rewards
   // retain their zero-address identity and use native balance reads.
   let balance:bigint;
   try{
    if(BigInt(token)===0n){
     const balances=await Promise.all(ctx.clients.map(client=>client.getBalance({address:converter.address as Address,blockNumber:ctx.block})));
     if(balances.some(value=>value!==balances[0]))throw Error('yield_realised_native_disagreement');balance=balances[0];
    }else balance=BigInt(await ctx.read(token,'function balanceOf(address) view returns(uint256)',[converter.address]));
   }catch{inventoryComplete=false;return;}
   if(balance===0n)return;
   let info=metadata.get(token);
   if(BigInt(token)===0n)info={symbol:'ETH',decimals:18};
   if(!info){
    const [symRes,decRes]=await Promise.allSettled([ctx.read(token,'function symbol() view returns(string)'),ctx.read(token,'function decimals() view returns(uint8)')]);
    let symbol=token.slice(0,6)+'…'+token.slice(-4),decimals:number|null=null;
    if(symRes.status==='fulfilled'){const s=String(symRes.value);if(s.length&&s.length<=32&&!/[\x00-\x1f]/.test(s))symbol=s;}
    if(decRes.status==='fulfilled'){const d=Number(decRes.value);if(Number.isInteger(d)&&d>=0&&d<=36)decimals=d;}
    info={symbol,decimals};
   }
   unsold.push({converter:converter.address,beneficiary:converter.name as RealisedBeneficiary,token,symbol:info.symbol,decimals:info.decimals,amount:balance.toString(),
    valueUsdcWad:same(token,config.usdc)?(balance*10n**12n).toString():null});
  })));
  unsold.sort((a,b)=>(a.converter+a.token).localeCompare(b.converter+b.token));
  if(priceUnsold)try{await priceUnsold(unsold,ctx);}catch{/* Amounts and exact USDC proceeds remain usable when an estimate is unavailable. */}
  const priced=unsold.filter(row=>row.valueUsdcWad!==null);
  const output:RealisedYield={...empty,status:'complete',reason:null,...realisedTotals(receipts),scannedFromBlock:first.toString(),
   scannedFromTimestamp:previous?.scannedFromTimestamp??Math.min(start,Number((await ctx.header(first)).timestamp)),receipts:receipts.sort((a,b)=>Number(BigInt(a.block)-BigInt(b.block))||a.logIndex-b.logIndex),
   trackedTokens:[...tracked].sort(),unsold,inventoryComplete,unsoldPartial:!inventoryComplete||priced.length!==unsold.length,
   unsoldValueUsdcWad:inventoryComplete?priced.reduce((n,row)=>n+BigInt(row.valueUsdcWad!),0n).toString():null};
  if(!same((await ctx.header(ctx.block)).hash,ctx.hash))throw Error('yield_realised_anchor_changed');
  validateRealisedYield(output);
  if(state.cursors['8453'])state.cursors['8453'].realised=output;
  return output;
 }catch(error){
  const message=error instanceof Error?error.message:'';
  console.warn(JSON.stringify({event:'YIELD_REALISED_UNAVAILABLE',reason:/^yield_realised_[a-z_]+$/.test(message)?message:'yield_realised_read_failed'}));
  return empty;
 }
}
