import {readRpcFetch} from './read-rpc-fetch.ts';
import {createPublicClient,decodeEventLog,encodeEventTopics,http,isAddress,parseAbi,toHex,type Address} from 'viem';
import policy from '../config/protocol-yield.json' with {type:'json'};
import registry from '../config/base.registry.json' with {type:'json'};
import {addClaim,addSnapshot,claimValue,effectiveClaim,yieldChainTotals,receivedYieldDays,summariseYield,invalidateAnnualised,WEEK,type YieldAsset,type YieldClaim,type YieldIaeroMarket,type YieldLedger} from '../src/protocol-data/yield-model.ts';
import {reservePrice} from './protocol-metrics.ts';
import {createCurrentYieldPricer,finalizePendingPrices,type CurrentPriceFailure} from './yield-current-prices.ts';
import {createOnchainAeroPricer} from './yield-onchain-prices.ts';
import {canonicalYieldUsdc,freshYieldPrice,validYieldPrice} from '../src/protocol-data/yield-price.ts';
import {EARNED_YIELD_PRICE_MAX_AGE_SECONDS} from '../src/protocol-data/yield-freshness.ts';
import {yieldContractReader} from './yield-read-client.ts';
import {readIaeroMarketAt} from './yield-capital.ts';
import {backfillHistoricalPrices} from './yield-price-backfill.ts';
import {collectRealisedYield} from './yield-realised.ts';
import {createUnsoldAeroPricer} from './yield-aero-pool-prices.ts';
const zero='0x0000000000000000000000000000000000000000';
const canonical=(v:unknown)=>JSON.stringify(v,(_,x)=>typeof x==='bigint'?x.toString():x);
const same=(a:unknown,b:unknown)=>String(a).toLowerCase()===String(b).toLowerCase();
const POSITION=registry.chainId+':'+registry.aero.votingEscrow.toLowerCase()+':'+policy.positionId;
export const yieldPosition=POSITION;
const pricerConfig={usdc:registry.legacy.USDC,weth:registry.legacy.WETH,swapper:registry.sweep.swapper,quoteEndpoint:registry.sweep.quoteEndpoint,valueEndpoint:'https://iaero-frontend.pages.dev/api/rewards/value',aliases:policy.displayPriceAliases,pricing:policy.pricing,market:policy.currentMarketReference,markets:policy.currentChainMarketReferences};
const logCurrentPriceFailure=({source,reason,token,symbol,status}:CurrentPriceFailure)=>console.warn(JSON.stringify({event:'YIELD_CURRENT_PRICE_FAILURE',source,reason,token,symbol,...(status===undefined?{}:{status})}));
export type YieldStore={prepare?:(boundary:number,chainIds?:number[],alignedEnd?:number)=>void;load:()=>Promise<YieldLedger>;update:<T>(change:(state:YieldLedger)=>Promise<T>)=>Promise<T>};
export function sharedYieldWindowStart(createdAt:number,end:number,historyStarts:number[]){
 if(![createdAt,end,...historyStarts].every(n=>Number.isSafeInteger(n)&&n>=0))throw Error('yield_window_time_invalid');
 const origin=Math.max(createdAt,...historyStarts);return {origin,start:Math.max(end-WEEK,origin)};
}
export const YIELD_BOUNDARY_GRID_SECONDS=900;
export function alignYieldWindowEnd(rawWindowEnd:number,windowOrigin:number,gridSeconds=YIELD_BOUNDARY_GRID_SECONDS,nowSec=Math.floor(Date.now()/1000)){
 if(!Number.isSafeInteger(rawWindowEnd)||!Number.isSafeInteger(windowOrigin)||gridSeconds<=0)return rawWindowEnd;
 if(rawWindowEnd-windowOrigin<gridSeconds)return rawWindowEnd;
 const snapped=Math.floor(rawWindowEnd/gridSeconds)*gridSeconds;
 if(snapped<windowOrigin)return rawWindowEnd;
 // Freshness fail-safe: never snap if doing so would push the window end within
 // 30 minutes of the 2-hour earned-yield price/market expiry.
 if(nowSec-snapped>EARNED_YIELD_PRICE_MAX_AGE_SECONDS-1800)return rawWindowEnd;
 return snapped;
}
const claimEvents=parseAbi([
 'event ClaimFees(uint256 indexed _tokenId,address indexed _recipient,address indexed _token,uint256 _amount)',
 'event ClaimIncentives(uint256 indexed _tokenId,address indexed _recipient,uint256 indexed _programId,uint256 _amount)',
 'struct GaugeAllocation {address gauge;uint128 allocated;bytes data;}',
 'event GaugesAllocated(uint256 indexed _tokenId,GaugeAllocation[] _allocations,uint256 _emissionsPerVP)'
]);
type Source={key:string;name:string;chainId:number;nativeSymbol?:string;historyFromBlock:string;seedGauges:string[];logChunkBlocks:number;usdc:string|null;explorer:string;approvedRecipients:string[]};
type Rpc=ReturnType<typeof createPublicClient>;
type Context={source:Source;clients:Rpc[];block:bigint;timestamp:number;hash:string;factory:string;read:(a:string,s:string,args?:readonly unknown[],at?:bigint)=>Promise<any>;header:(at:bigint)=>Promise<any>};
export const IDLE_LEAF_LATEST_MAX_AGE_SECONDS=300;
type StaleFinalizedState={clients:Rpc[];block:bigint;timestamp:number;hash:string;header:(at:bigint)=>Promise<any>};
class StaleFinalizedHeadError extends Error{
  readonly stale:StaleFinalizedState;
  constructor(stale:StaleFinalizedState){super('yield_finalized_head_stale');this.stale=stale;}
}
type DeferredIdleLeaf={source:Source;finalizedBlock:bigint;finalizedTimestamp:number;finalizedHash:string;latestBlock:bigint;latestTimestamp:number;header:(at:bigint)=>Promise<any>};
async function verifyUnallocatedStaleFinalizedLeaf(source:Source,stale:StaleFinalizedState,minLatestTimestamp:number):Promise<DeferredIdleLeaf|null>{
  if(source.key==='base'||source.seedGauges.length>0||!stale.clients.length)return null;
  try{
    const latestHeads=await Promise.all(stale.clients.map(c=>c.getBlock({blockTag:'latest'})));
    if(latestHeads.some(h=>h.number===null))return null;
    const latestBlock=latestHeads.reduce((n,h)=>h.number!<n?h.number!:n,latestHeads[0].number!);
    if(latestBlock<stale.block)return null;
    const unanimousLatest=latestHeads.every(h=>h.number===latestBlock&&!!h.hash&&h.hash===latestHeads[0].hash&&h.timestamp===latestHeads[0].timestamp);
    const latestHead=unanimousLatest?latestHeads[0]:await stale.header(latestBlock);
    if(!latestHead?.hash)return null;
    const latestTs=Number(latestHead.timestamp),nowSec=Date.now()/1000;
    if(!Number.isSafeInteger(latestTs)||latestTs<stale.timestamp||latestTs>nowSec+policy.pricing.maxFutureSeconds||nowSec-latestTs>IDLE_LEAF_LATEST_MAX_AGE_SECONDS||latestTs<minLatestTimestamp)return null;
    const readContract=yieldContractReader(stale.clients,source.chainId,policy.readBatch);
    const read=(a:string,s:string,args:readonly unknown[]=[])=>readContract({address:a as Address,abi:parseAbi([s]),functionName:s.match(/^function (\w+)/)![1],args,blockNumber:latestBlock});
    const [factory,gauges,tokenState]=await Promise.all([
      read(policy.leafVoter,'function FACTORY_REGISTRY() view returns(address)'),
      read(policy.leafVoter,'function allocatedGauges(uint256) view returns(address[])',[BigInt(policy.positionId)]),
      read(policy.leafVoter,'function tokenStates(uint256) view returns(address operator,uint48 lastAllocated,bool canVoteForZeroCapGauges,uint128 chainAllocation)',[BigInt(policy.positionId)]),
    ]);
    if(typeof factory!=='string'||!isAddress(factory)||same(factory,zero))return null;
    if(!Array.isArray(gauges)||gauges.length!==0)return null;
    if(!Array.isArray(tokenState)||tokenState.length<4||typeof tokenState[0]!=='string'||!isAddress(tokenState[0]))return null;
    if((typeof tokenState[1]!=='number'&&typeof tokenState[1]!=='bigint')||(typeof tokenState[3]!=='number'&&typeof tokenState[3]!=='bigint'))return null;
    // LeafVoter sets lastAllocated > 0 permanently on the first allocation ever made for a
    // tokenId on that leaf chain; lastAllocated === 0 && chainAllocation === 0 at a live latest
    // block proves #1584 has never allocated or accrued rewards on this chain through windowEnd.
    if(BigInt(tokenState[1])!==0n||BigInt(tokenState[3])!==0n)return null;
    return {source,finalizedBlock:stale.block,finalizedTimestamp:stale.timestamp,finalizedHash:stale.hash,latestBlock,latestTimestamp:latestTs,header:stale.header};
  }catch{return null;}
}
export function yieldReadSources(baseUrls:string[]){
  return policy.chains.map(source=>{
    if(source.key==='base')return {source,urls:baseUrls};
    const url=new URL(baseUrls[0]);if(url.hostname!=='base-mainnet.g.alchemy.com')return {source,urls:[]};
    const hosts:Record<string,string>={ethereum:'eth-mainnet.g.alchemy.com',robinhood:'robinhood-mainnet.g.alchemy.com',arbitrum:'arb-mainnet.g.alchemy.com',optimism:'opt-mainnet.g.alchemy.com',ink:'ink-mainnet.g.alchemy.com',elysium:'elysium-mainnet.g.alchemy.com'};
    if(!hosts[source.key])return {source,urls:[]};
    url.hostname=hosts[source.key];
    if(source.key==='ethereum'&&baseUrls[1]){
      const independent=new URL(baseUrls[1]);if(independent.hostname!=='base-mainnet.infura.io')return {source,urls:[url.href]};
      independent.hostname='mainnet.infura.io';return {source,urls:[url.href,independent.href]};
    }
    return {source,urls:[url.href]}; // Remote chains remain explicitly single-provider.

  });
}
export async function context(source:Source,urls:string[]):Promise<Context>{
  if(!urls.length)throw Error('yield_chain_connection_unavailable');
  const clients=urls.map(url=>createPublicClient({transport:http(url,{retryCount:0,timeout:20000,fetchFn:readRpcFetch}),ccipRead:false}));
  const ids=await Promise.all(clients.map(c=>c.getChainId()));if(ids.some(id=>id!==source.chainId))throw Error('yield_wrong_chain');
  const heads=await Promise.all(clients.map(c=>c.getBlock({blockTag:'finalized'}))),block=heads.reduce((n,h)=>h.number<n?h.number:n,heads[0].number);
  const header=async(at:bigint)=>{const rows=await Promise.all(clients.map(c=>c.getBlock({blockNumber:at})));if(rows.some(h=>h.hash!==rows[0].hash||h.timestamp!==rows[0].timestamp))throw Error('yield_header_disagreement');return rows[0];};
  const unanimousHead=heads.every(h=>h.number===block&&!!h.hash&&h.hash===heads[0].hash&&h.timestamp===heads[0].timestamp);
  const head=unanimousHead?heads[0]:await header(block);if(!head.hash)throw Error('yield_header_disagreement');if(Date.now()/1000-Number(head.timestamp)>3600)throw new StaleFinalizedHeadError({clients,block,timestamp:Number(head.timestamp),hash:head.hash,header});
  const readContract=yieldContractReader(clients,source.chainId,policy.readBatch);
  const read=async(a:string,s:string,args:readonly unknown[]=[],at=block)=>readContract({address:a as Address,abi:parseAbi([s]),functionName:s.match(/^function (\w+)/)![1],args,blockNumber:at});
  const factory=await read(policy.leafVoter,'function FACTORY_REGISTRY() view returns(address)');if(typeof factory!=='string'||!isAddress(factory)||same(factory,zero))throw Error('yield_factory_invalid');
  return {source,clients,block,timestamp:Number(head.timestamp),hash:head.hash!,factory,read,header};
}
const receiptShape=(r:any)=>({hash:r.transactionHash,block:r.blockNumber,blockHash:r.blockHash,status:r.status,logs:r.logs.map((l:any)=>({address:l.address.toLowerCase(),data:l.data,topics:l.topics,index:l.logIndex}))});
export async function verifyYieldReceipt(ctx:Pick<Context,'clients'|'header'>,hash:`0x${string}`,at:bigint){
  const rows=await Promise.all(ctx.clients.map(c=>c.getTransactionReceipt({hash})));if(rows.some(r=>canonical(receiptShape(r))!==canonical(receiptShape(rows[0]))))throw Error('yield_receipt_disagreement');
  const receipt=rows[0],header=await ctx.header(at);if(!same(receipt.transactionHash,hash)||receipt.status!=='success'||receipt.blockNumber!==at||receipt.blockHash!==header.hash)throw Error('yield_receipt_not_canonical');return {receipt,timestamp:Number(header.timestamp)};
}
async function tokenInfo(ctx:Context,token:string,at=ctx.block){
  if(same(token,zero))return {decimals:18,symbol:ctx.source.nativeSymbol??'ETH'};
  let decimals:number|null=null,symbol=token.slice(0,6)+'…'+token.slice(-4);
  const [decRes,symRes]=await Promise.allSettled([
    ctx.read(token,'function decimals() view returns(uint8)',[],at),
    ctx.read(token,'function symbol() view returns(string)',[],at),
  ]);
  if(decRes.status==='fulfilled'){const d=Number(decRes.value);if(Number.isInteger(d)&&d>=0&&d<=36)decimals=d;}
  if(symRes.status==='fulfilled'){const s=String(symRes.value);if(s.length&&s.length<=32&&!/[\x00-\x1f]/.test(s))symbol=s;}
  return {decimals,symbol};
}
async function verifiedManager(ctx:Context,vrm:string,at=ctx.block){
  const gauge=await ctx.read(ctx.factory,'function rewardsToGauge(address) view returns(address)',[vrm],at);
  if(same(gauge,zero)||!same(await ctx.read(ctx.factory,'function gaugeToRewards(address) view returns(address)',[gauge],at),vrm))throw Error('yield_unregistered_manager');return gauge as string;
}
const topics=claimEvents.filter(e=>e.type==='event').map(event=>encodeEventTopics({abi:[event],eventName:event.name} as any)[0]);
async function logs(ctx:Context,from:bigint,to:bigint,budget={remaining:64}):Promise<any[]>{
  if(--budget.remaining<0)throw Error('yield_log_read_failed');
  const filter={fromBlock:toHex(from),toBlock:toHex(to),topics:[topics,toHex(BigInt(policy.positionId),{size:32})]};
  let results:any[];
  try{results=await Promise.all(ctx.clients.map(c=>c.request({method:'eth_getLogs',params:[filter]} as any)));}
  catch(error){const text=String((error as any)?.shortMessage??'')+' '+String((error as any)?.details??'')+' '+String((error as any)?.message??'');if(to>from&&/block range|block limit|range.*(large|limit|exceed)|limited.*blocks|eth_getLogs.*limited|maximum.*range|query.*more|too many results|exceeds.*range|10,?000|ranges? over \d+ blocks/i.test(text)){const mid=(from+to)/2n;return [...await logs(ctx,from,mid,budget),...await logs(ctx,mid+1n,to,budget)];}throw Error('yield_log_read_failed');}
  const shape=(rows:any[])=>rows.map(l=>({address:l.address.toLowerCase(),data:l.data,topics:l.topics,blockNumber:l.blockNumber,blockHash:l.blockHash,transactionHash:l.transactionHash,logIndex:l.logIndex})).sort((a,b)=>Number(BigInt(a.blockNumber)-BigInt(b.blockNumber))||Number(BigInt(a.logIndex)-BigInt(b.logIndex)));
  if(results.some(r=>canonical(shape(r))!==canonical(shape(results[0]))))throw Error('yield_log_disagreement');return results[0];
}
export async function scanYieldHistory(ctx:Context,state:YieldLedger){
  const id=String(ctx.source.chainId),previous=state.cursors[id];
  if(previous){if(BigInt(previous.block)>ctx.block||(await ctx.header(BigInt(previous.block))).hash!==previous.hash)throw Error('yield_history_checkpoint_changed');}
  if(previous&&BigInt(previous.block)<ctx.block)previous.complete=false;
  const upgrading=!!previous&&ctx.clients.length>previous.providers;
  let from=upgrading?previous.auditBlock?BigInt(previous.auditBlock)+1n:BigInt(ctx.source.historyFromBlock):previous?BigInt(previous.block)+1n:BigInt(ctx.source.historyFromBlock),last=previous,iterations=0;
  const gauges=new Set([...(previous?.gauges??[]),...ctx.source.seedGauges].map(s=>s.toLowerCase()));
  while(from<=ctx.block&&iterations++<policy.maxLogChunksPerRun){
    const to=from+BigInt(ctx.source.logChunkBlocks)-1n<ctx.block?from+BigInt(ctx.source.logChunkBlocks)-1n:ctx.block,events=await logs(ctx,from,to);
    const receipts=new Map<string,Awaited<ReturnType<typeof verifyYieldReceipt>>>();
    for(const log of events){if(log.removed)throw Error('yield_removed_log');const event=decodeEventLog({abi:claimEvents,data:log.data,topics:log.topics}) as any;
      if(event.args._tokenId!==BigInt(policy.positionId))throw Error('yield_wrong_position');
      if(event.eventName==='GaugesAllocated'){if(same(log.address,policy.leafVoter))for(const a of event.args._allocations)gauges.add(a.gauge.toLowerCase());continue;}
      // An arbitrary contract can emit these topics. Registration at the claim block is mandatory.
      const at=BigInt(log.blockNumber);if(at<from||at>to||at>ctx.block)throw Error('yield_log_outside_finalized_range');let gauge:string;try{gauge=await verifiedManager(ctx,log.address,at);}catch(e){if((e as Error).message==='yield_unregistered_manager')continue;throw e;}gauges.add(gauge.toLowerCase());
      let checked=receipts.get(log.transactionHash);if(!checked){checked=await verifyYieldReceipt(ctx,log.transactionHash,at);receipts.set(log.transactionHash,checked);}
      const receiptLog=checked.receipt.logs.find(l=>l.logIndex===Number(BigInt(log.logIndex)));if(!receiptLog||!same(receiptLog.address,log.address)||receiptLog.data!==log.data||canonical(receiptLog.topics)!==canonical(log.topics))throw Error('yield_log_receipt_mismatch');
      let token:string,programId:string|null=null;
      if(event.eventName==='ClaimFees')token=event.args._token;
      else {programId=String(event.args._programId);const program=await ctx.read(log.address,'function incentive(uint256) view returns((address token,uint256 amount,uint256 rate,uint48 start,uint48 end,address creator))',[BigInt(programId)],at);token=program.token;}
      if(!isAddress(token))throw Error('yield_reward_token_invalid');
      const amount=BigInt(event.args._amount);if(amount===0n)continue;
      const recipientRecognised=ctx.source.approvedRecipients.some(address=>same(address,event.args._recipient));
      const info=await tokenInfo(ctx,token,at),usdc=ctx.source.usdc&&same(token,ctx.source.usdc);
      const claim:YieldClaim={id:id+':'+log.transactionHash.toLowerCase()+':'+Number(BigInt(log.logIndex)),chainId:ctx.source.chainId,block:at.toString(),blockHash:checked.receipt.blockHash,timestamp:checked.timestamp,transactionHash:log.transactionHash,logIndex:Number(BigInt(log.logIndex)),manager:log.address,recipient:event.args._recipient,token,amount:amount.toString(),...info,kind:event.eventName==='ClaimFees'?'fees':'incentive',programId,recipientRecognised,valueUsdcWad:recipientRecognised&&usdc&&info.decimals===6?(amount*10n**12n).toString():null,valuation:recipientRecognised&&usdc&&info.decimals===6?'exact-usdc':'unpriced',providers:ctx.clients.length};
      addClaim(state,claim);
    }
    const header=to===ctx.block?{hash:ctx.hash,timestamp:ctx.timestamp}:await ctx.header(to);last={block:to.toString(),hash:header.hash!,timestamp:Number(header.timestamp),fromBlock:ctx.source.historyFromBlock,providers:ctx.clients.length,complete:to===ctx.block,gauges:[...gauges].sort(),
      ...(previous?.historicalPriceCursor?{historicalPriceCursor:previous.historicalPriceCursor}:{}),...(previous?.realised?{realised:previous.realised}:{})};if(upgrading&&previous&&to<BigInt(previous.block)){last={...previous,complete:false,auditBlock:to.toString(),gauges:[...gauges].sort()};}state.cursors[id]=last;from=to+1n;
  }
  if(last&&!last.auditBlock&&BigInt(last.block)===ctx.block)last.complete=true;
}
export async function refreshClaimMetadata(ctx:Context,state:YieldLedger){
 const candidates=state.claims.map(c=>effectiveClaim(state,c)).filter(c=>c.chainId===ctx.source.chainId&&(c.decimals===null||c.symbol.startsWith('0x')||c.recipientRecognised===false&&ctx.source.approvedRecipients.some(a=>same(a,c.recipient)))).slice(0,100);
 for(const c of candidates){if((await ctx.header(BigInt(c.block))).hash!==c.blockHash)throw Error('yield_claim_header_changed');const info=await tokenInfo(ctx,c.token,BigInt(c.block)),recognised=c.recipientRecognised!==false||ctx.source.approvedRecipients.some(a=>same(a,c.recipient)),exact=recognised&&ctx.source.usdc&&same(c.token,ctx.source.usdc)&&(info.decimals??c.decimals)===6;
  addClaim(state,{...c,decimals:info.decimals??c.decimals,symbol:info.decimals!==null?info.symbol:c.symbol,recipientRecognised:recognised,providers:Math.min(c.providers,ctx.clients.length),valueUsdcWad:exact?(BigInt(c.amount)*10n**12n).toString():c.valueUsdcWad,valuation:exact?'exact-usdc':c.valuation});
 }
}
const PENDING_MANAGER_CHUNK=24;
const PENDING_PROGRAM_CHUNK=24;
export async function pending(ctx:Context,state:YieldLedger,at=ctx.block){
  const current=await ctx.read(policy.leafVoter,'function allocatedGauges(uint256) view returns(address[])',[BigInt(policy.positionId)],at);
  const gauges=[...new Set([...current,...(state.cursors[ctx.source.chainId]?.gauges??[]),...ctx.source.seedGauges].map((s:string)=>s.toLowerCase()))],amounts=new Map<string,bigint>(),errors:string[]=[];
  const add=(token:string,amount:bigint)=>{if(amount>0n)amounts.set(token.toLowerCase(),(amounts.get(token.toLowerCase())??0n)+amount);};
  // Wave 1: resolve gauge -> VRM in parallel (batched via Multicall3).
  const vrmRows=await Promise.all(gauges.map(async gauge=>{
    try{
      const vrm=await ctx.read(ctx.factory,'function gaugeToRewards(address) view returns(address)',[gauge],at);
      return {gauge,vrm:typeof vrm==='string'?vrm:'',failed:false};
    }catch{return {gauge,vrm:'',failed:true};}
  }));
  const mapped:{gauge:string;vrm:string}[]=[];
  for(const row of vrmRows){
    if(row.failed){errors.push('A gauge reward read could not be verified.');continue;}
    if(!same(row.vrm,zero))mapped.push({gauge:row.gauge,vrm:row.vrm});
  }
  // Wave 2: bidirectional factory registration proof (rewardsToGauge(vrm) === gauge)
  // in parallel without duplicating the gaugeToRewards(gauge) read.
  const verifiedRows=await Promise.all(mapped.map(async({gauge,vrm})=>{
    try{
      const backGauge=await ctx.read(ctx.factory,'function rewardsToGauge(address) view returns(address)',[vrm],at);
      if(same(backGauge,zero)||!same(backGauge,gauge))return {gauge,vrm,ok:false};
      return {gauge,vrm,ok:true};
    }catch{return {gauge,vrm,ok:false};}
  }));
  const verified:{gauge:string;vrm:string}[]=[];
  for(const row of verifiedRows){
    if(!row.ok){errors.push('A gauge reward read could not be verified.');continue;}
    verified.push({gauge:row.gauge,vrm:row.vrm});
  }
  // Wave 3: read manager tokens, fees, incentive counts and checkpoints in bounded parallel chunks.
  const programs:{vrm:string;id:number}[]=[];
  for(let start=0;start<verified.length;start+=PENDING_MANAGER_CHUNK){
    const slice=verified.slice(start,start+PENDING_MANAGER_CHUNK);
    const results=await Promise.all(slice.map(async({vrm})=>{
      try{
        const [t0,t1,fees,count,checkpoints]=await Promise.all([
          ctx.read(vrm,'function token0() view returns(address)',[],at),
          ctx.read(vrm,'function token1() view returns(address)',[],at),
          ctx.read(vrm,'function earnedFees(uint256,uint256) view returns(uint256,uint256)',[BigInt(policy.positionId),BigInt(policy.maxCheckpoints)],at),
          ctx.read(vrm,'function incentiveCount() view returns(uint256)',[],at),
          ctx.read(vrm,'function userRewardCheckpointIndex(uint256) view returns(uint256)',[BigInt(policy.positionId)],at),
        ]);
        return {vrm,t0,t1,fees,count:BigInt(count),checkpoints:BigInt(checkpoints),failed:false as const};
      }catch{return {vrm,failed:true as const};}
    }));
    for(const r of results){
      if(r.failed){errors.push('A gauge reward read could not be verified.');continue;}
      if(r.checkpoints>=BigInt(policy.maxCheckpoints))errors.push('Some checkpoint history exceeds the pending-read bound.');
      add(r.t0,BigInt(r.fees[0]));add(r.t1,BigInt(r.fees[1]));
      const limit=Number(r.count>BigInt(policy.maxProgramsPerManager)?BigInt(policy.maxProgramsPerManager):r.count);
      if(r.count>BigInt(limit))errors.push('Some incentive programs remain unread.');
      for(let i=1;i<=limit;i++)programs.push({vrm:r.vrm,id:i});
    }
  }
  // Wave 4: read all incentive programs across managers in bounded parallel chunks
  // while preserving ascending program-id order per manager and per-read error isolation.
  let programFailed=false;
  for(let start=0;start<programs.length;start+=PENDING_PROGRAM_CHUNK){
    const slice=programs.slice(start,start+PENDING_PROGRAM_CHUNK);
    const results=await Promise.all(slice.map(async({vrm,id})=>{
      try{
        const [program,earned]=await Promise.all([
          ctx.read(vrm,'function incentive(uint256) view returns((address token,uint256 amount,uint256 rate,uint48 start,uint48 end,address creator))',[BigInt(id)],at),
          ctx.read(vrm,'function earnedIncentives(uint256,uint256,uint256) view returns(uint256)',[BigInt(policy.positionId),BigInt(id),BigInt(policy.maxCheckpoints)],at),
        ]);
        return {token:program.token as string,earned:BigInt(earned),failed:false as const};
      }catch{return {failed:true as const};}
    }));
    for(const r of results){
      if(r.failed)programFailed=true;
      else add(r.token,r.earned);
    }
  }
  if(programFailed)errors.push('A gauge reward read could not be verified.');
  // Wave 5: read unique token decimals + symbol in parallel (1 Multicall3 batch).
  const entries=[...amounts.entries()];
  const infos=await Promise.all(entries.map(([token])=>tokenInfo(ctx,token,at)));
  const assets:YieldAsset[]=entries.map(([token,amount],i)=>{
    const info=infos[i];
    return {chainId:ctx.source.chainId,token,amount:amount.toString(),...info,valueUsdcWad:ctx.source.usdc&&same(token,ctx.source.usdc)&&info.decimals===6?(amount*10n**12n).toString():null};
  });
  return {assets,errors:[...new Set(errors)]};
}
export function approvedIncomeRecipients(source:Source,boot:any){
 // Only reviewed income routes are eligible; a token, wrapper or router address is not an income policy.
 const routeKeys=['svault','revenueConverter','rewardForwarder'];
 const verified=source.key==='base'&&boot.newStack?.ready?routeKeys.map(k=>boot.newStack.addresses?.[k]).filter((a):a is string=>typeof a==='string'&&isAddress(a)&&!same(a,zero)):[];
 return [...new Set([...source.approvedRecipients,...verified].map(a=>a.toLowerCase()))];
}
export function yieldPriceUniverse(state:YieldLedger,assets:YieldAsset[],timestamp:number){
 const history=state.snapshots.filter(s=>s.timestamp>=timestamp-WEEK&&s.timestamp<=timestamp).sort((a,b)=>b.timestamp-a.timestamp||b.recordedAt-a.recordedAt);
 const claims=state.claims.filter(c=>c.timestamp>timestamp-WEEK&&c.timestamp<=timestamp).sort((a,b)=>b.timestamp-a.timestamp||b.logIndex-a.logIndex);
 const all=[...assets,...history.flatMap(s=>s.assets),...claims.map(c=>effectiveClaim(state,c))],tokens=new Map<string,YieldAsset>();
 // D1 insertion order can include late historical observations. Current token
 // metadata wins, followed by newest history; no archived identity is rewritten.
 for(const a of all)if(a.decimals!==null&&a.decimals>=0&&a.decimals<=36&&!tokens.has(a.chainId+':'+a.token.toLowerCase())){const canonical=policy.chains.find(c=>c.chainId===a.chainId)?.usdc;tokens.set(a.chainId+':'+a.token.toLowerCase(),{chainId:a.chainId,token:a.token,decimals:a.decimals,symbol:a.symbol,amount:(10n**BigInt(a.decimals)).toString(),valueUsdcWad:canonical&&same(canonical,a.token)&&a.decimals===6?(10n**18n).toString():null});}
 return [...tokens.values()];
}
// The capital basis of the window that ends at this Base block (yield-capital.ts).
async function iaeroMarketAt(ctx:Context,at:bigint){
  const header=at===ctx.block?{timestamp:ctx.timestamp}:await ctx.header(at);
  const code=async(address:`0x${string}`)=>{const codes=await Promise.all(ctx.clients.map(c=>c.getCode({address,blockNumber:at})));if(codes.some(v=>v!==codes[0]))throw Error('yield_runtime_disagreement');return codes[0];};
  return readIaeroMarketAt((a,s,args=[])=>ctx.read(a,s,args,at),code,{block:at.toString(),timestamp:Number(header.timestamp),independentProviders:ctx.clients.length});
}
export async function historicalBoundary(ctx:Pick<Context,'source'|'block'|'timestamp'|'header'>,timestamp:number,originTs?:number){
  const lo0=BigInt(ctx.source.historyFromBlock),hi0=ctx.block;
  if(hi0<lo0)throw Error('yield_boundary_precedes_chain_history');
  if(originTs!==undefined&&originTs>timestamp)throw Error('yield_boundary_precedes_chain_history');
  if(ctx.timestamp<=timestamp){
    if(originTs===undefined&&Number((await ctx.header(lo0)).timestamp)>timestamp)throw Error('yield_boundary_precedes_chain_history');
    return hi0;
  }
  const tsCache=new Map<bigint,number>([[hi0,ctx.timestamp]]);
  const tsAt=async(b:bigint)=>{
    const hit=tsCache.get(b);
    if(hit!==undefined)return hit;
    const t=Number((await ctx.header(b)).timestamp);
    tsCache.set(b,t);
    return t;
  };
  let lo=lo0,loTs=originTs!==undefined?(tsCache.set(lo0,originTs),originTs):await tsAt(lo0);
  if(loTs>timestamp)throw Error('yield_boundary_precedes_chain_history');
  let hi=hi0-1n,hiBound=hi0,hiBoundTs=ctx.timestamp;
  let prevB=lo,prevT=loTs,currB=hiBound,currT=hiBoundTs;
  let steps=0,lastCheckSpan=hi-lo;
  const target=Math.floor(timestamp);
  const interpolate=()=>{
    let est:bigint|undefined;
    if(currT!==prevT&&currB!==prevB){
      est=currB+(BigInt(target-currT)*(currB-prevB))/BigInt(currT-prevT);
    }
    if(est===undefined||est<lo||est>hiBound){
      const spanSec=hiBoundTs-loTs;
      est=spanSec>0?lo+(BigInt(target-loTs)*(hiBound-lo))/BigInt(spanSec):(lo+hi+1n)/2n;
    }
    if(est<=lo)return lo+1n;
    if(est>hi)return hi;
    return est;
  };
  while(lo<hi){
    let probe:bigint;
    if(hi-lo<=8n){
      probe=(lo+hi+1n)/2n;
    }else if(steps>0&&steps%3===0){
      const span=hi-lo;
      probe=span>lastCheckSpan/4n?(lo+hi+1n)/2n:interpolate();
      lastCheckSpan=span;
    }else{
      probe=interpolate();
    }
    const probeTs=await tsAt(probe);
    if(probe!==currB){prevB=currB;prevT=currT;currB=probe;currT=probeTs;}
    if(probeTs<=timestamp){lo=probe;loTs=probeTs;}
    else{hi=probe-1n;hiBound=probe;hiBoundTs=probeTs;}
    steps++;
  }
  return lo;
}
const priceIdentity=(a:YieldAsset)=>[a.chainId,a.token.toLowerCase(),a.decimals,a.symbol.toUpperCase()].join(':');
// Keep aligned assets and unit-price rows consistent when one pass observes a
// fresher valid ratio than the other (e.g. across a feed refresh boundary).
export function reconcileAlignedPrices(assets:YieldAsset[],prices:YieldAsset[],maxAgeSeconds:number,nowSec=Date.now()/1000){
 const fresh=(a:YieldAsset)=>!canonicalYieldUsdc(a)&&a.valueUsdcWad!==null&&BigInt(a.amount)>0n&&BigInt(a.valueUsdcWad)>0n&&!!a.price&&validYieldPrice(a.price)&&freshYieldPrice(a.price.observedAt,maxAgeSeconds,policy.pricing.maxFutureSeconds,nowSec);
 const lowPrecision=(a:YieldAsset)=>a.decimals!==null&&BigInt(a.amount)<10n**BigInt(a.decimals)&&BigInt(a.valueUsdcWad!)<10n**6n;
 const best=new Map<string,YieldAsset>();
 for(const a of [...assets,...prices])if(fresh(a)&&!lowPrecision(a)){const id=priceIdentity(a),old=best.get(id);if(!old||a.price!.observedAt>old.price!.observedAt||a.price!.observedAt===old.price!.observedAt&&BigInt(a.amount)>BigInt(old.amount))best.set(id,a);}
 for(const a of [...assets,...prices]){
  if(canonicalYieldUsdc(a)||BigInt(a.amount)===0n)continue;
  const match=best.get(priceIdentity(a));if(!match)continue;
  if(!fresh(a)||lowPrecision(a)||match.price!.observedAt>a.price!.observedAt){
   a.valueUsdcWad=(BigInt(a.amount)*BigInt(match.valueUsdcWad!)/BigInt(match.amount)).toString();
   a.price={...match.price!};
  }
 }
}
export async function recordBoundary(state:YieldLedger,contexts:Context[],timestamp:number,options:{id?:string;priceAssets?:boolean;allowSingleProvider?:boolean;pricer?:(assets:YieldAsset[])=>Promise<unknown>;priceMaxAgeSeconds?:number;originTsByChain?:Map<number,number>;pendingCache?:Map<string,{assets:YieldAsset[];errors:string[]}>;expectedChainCount?:number}={}){
  const expectedChainCount=options.expectedChainCount??policy.chains.length;
  if(timestamp<Date.parse(policy.positionCreatedAt)/1000||!Number.isSafeInteger(expectedChainCount)||expectedChainCount<1||contexts.length!==expectedChainCount||contexts.some(c=>c.clients.length<(options.allowSingleProvider?1:2)||timestamp>c.timestamp))return;
  const baseId=options.id??'boundary:'+timestamp,priceMaxAgeSeconds=options.priceMaxAgeSeconds??EARNED_YIELD_PRICE_MAX_AGE_SECONDS;
  const family=state.snapshots.filter(s=>s.id===baseId||s.id.startsWith(baseId+':retry:'));
  if(family.some(s=>s.timestamp!==timestamp))throw Error('yield_boundary_identity_changed');
  const completeMatch=(s:YieldLedger['snapshots'][number])=>(s.observedComplete??s.pendingComplete)&&contexts.every(c=>s.chains.includes(c.source.chainId)&&(s.observationProviders?.[c.source.chainId]??(s.pendingComplete?2:0))>=c.clients.length);
  // For unpriced START boundaries, any verified complete snapshot at the exact
  // same timestamp (including a 7-day-old quantized END observation) has the
  // exact finalized token quantities and provider provenance.
  const candidates=options.priceAssets?family:state.snapshots.filter(s=>s.timestamp===timestamp);
  const existing=candidates.filter(s=>completeMatch(s)&&(!options.priceAssets||s.prices!==undefined&&(!!options.pricer||![...s.assets,...s.prices].some(a=>BigInt(a.amount)>0n&&(a.valueUsdcWad===null||!freshYieldPrice(a.price?.observedAt??Math.floor(s.recordedAt/1000),priceMaxAgeSeconds,policy.pricing.maxFutureSeconds)))))).at(-1);
  if(existing){
    if(!options.priceAssets||!options.pricer)return existing;
    // Quantities and chain headers at this cutoff are already verified. Refresh
    // current-price estimates on copies, then append an immutable observation.
    const unpriced=(rows:YieldAsset[])=>rows.map(a=>canonicalYieldUsdc(a)||BigInt(a.amount)===0n?structuredClone(a):{...a,valueUsdcWad:null,price:undefined});
    const assets=unpriced(existing.assets),prices=unpriced(existing.prices!);
    // An observation saved before the iAERO price was stored gains it once, read
    // at the same Base boundary block, on the appended copy. A failed read keeps
    // the observation as it was (its window then shows no APY).
    let iaeroMarket=existing.iaeroMarket;
    if(!iaeroMarket){const base=contexts.find(c=>c.source.key==='base');if(base)try{iaeroMarket=await iaeroMarketAt(base,await historicalBoundary(base,timestamp,options.originTsByChain?.get(base.source.chainId)));}catch{iaeroMarket=undefined;}}
    await options.pricer(assets);await options.pricer(prices);reconcileAlignedPrices(assets,prices,priceMaxAgeSeconds);
    const fresh=(a:YieldAsset)=>a.valueUsdcWad!==null&&!!a.price&&validYieldPrice(a.price)&&freshYieldPrice(a.price.observedAt,priceMaxAgeSeconds,policy.pricing.maxFutureSeconds);
    const best=(rows:YieldAsset[],old:YieldAsset[])=>rows.map((a,i)=>canonicalYieldUsdc(a)||BigInt(a.amount)===0n?a:fresh(a)&&(!fresh(old[i])||a.price!.observedAt>=old[i].price!.observedAt)?a:fresh(old[i])?old[i]:{...a,valueUsdcWad:null,price:undefined});
    const refreshed={assets:best(assets,existing.assets),prices:best(prices,existing.prices!)};
    if(canonical(refreshed)===canonical({assets:existing.assets,prices:existing.prices})&&iaeroMarket===existing.iaeroMarket)return existing;
    const point={...existing,...refreshed,...(iaeroMarket?{iaeroMarket}:{}),id:baseId+':retry:'+crypto.randomUUID(),recordedAt:Date.now()};addSnapshot(state,point);return point;
  }
  // An incomplete attempt is retained; recovery appends a new observation.
  const id=family.length?baseId+':retry:'+crypto.randomUUID():baseId;
  // Baselines are read at historical block state. A nearby stored sample is not
  // silently substituted for the requested seven-day boundary.
  const assets:YieldAsset[]=[],errors:string[]=[];let backing:bigint|undefined,tvl:bigint|null=null,iaeroMarket:YieldIaeroMarket|undefined;
  const perChain=await Promise.all(contexts.map(async ctx=>{
    const at=await historicalBoundary(ctx,timestamp,options.originTsByChain?.get(ctx.source.chainId));
    const cacheKey=ctx.source.chainId+':'+at.toString();
    const cachedPending=options.pendingCache?.get(cacheKey);
    const p=cachedPending?{assets:structuredClone(cachedPending.assets),errors:[...cachedPending.errors]}:await pending(ctx,state,at);
    let chainBacking:bigint|undefined,chainTvl:bigint|null=null,chainIaeroMarket:YieldIaeroMarket|undefined;
    if(ctx.source.key==='base'){
      const [[stake,t0,t1,reserves,ad,ud],market]=await Promise.all([
        Promise.all([
          ctx.read(registry.aero.votingEscrow,'function staked(uint256) view returns((uint128 amount,uint48 end,bool isPermanent))',[BigInt(policy.positionId)],at),
          ctx.read(registry.sweep.aeroUsdcPool,'function token0() view returns(address)',[],at),ctx.read(registry.sweep.aeroUsdcPool,'function token1() view returns(address)',[],at),
          ctx.read(registry.sweep.aeroUsdcPool,'function getReserves() view returns(uint256,uint256,uint256)',[],at),ctx.read(registry.aero.token,'function decimals() view returns(uint8)',[],at),ctx.read(registry.legacy.USDC,'function decimals() view returns(uint8)',[],at),
        ]),
        // Only a window END values capital; a START boundary does not need it.
        options.priceAssets?iaeroMarketAt(ctx,at):Promise.resolve(undefined),
      ]);
      chainBacking=BigInt(stake.amount);let price:bigint|null=null;
      if(same(t0,registry.aero.token)&&same(t1,registry.legacy.USDC))price=reservePrice(BigInt(reserves[0]),BigInt(reserves[1]),Number(ad),Number(ud));
      else if(same(t1,registry.aero.token)&&same(t0,registry.legacy.USDC))price=reservePrice(BigInt(reserves[1]),BigInt(reserves[0]),Number(ad),Number(ud));
      if(price!==null)chainTvl=chainBacking*price/10n**BigInt(ad);
      chainIaeroMarket=market;
    }
    return {p,chainBacking,chainTvl,chainIaeroMarket};
  }));
  for(const row of perChain){
    assets.push(...row.p.assets);errors.push(...row.p.errors);
    if(row.chainBacking!==undefined){backing=row.chainBacking;tvl=row.chainTvl;iaeroMarket=row.chainIaeroMarket;}
  }
  if(backing===undefined)return;
  const prices=options.priceAssets?yieldPriceUniverse(state,assets,timestamp):undefined;
  if(options.priceAssets){const defaultPricer=options.pricer?undefined:createCurrentYieldPricer(state,pricerConfig,{onFailure:logCurrentPriceFailure,onchainPricer:createOnchainAeroPricer(contexts,policy.onchainPricing,{maxAgeSeconds:priceMaxAgeSeconds,maxFutureSeconds:policy.pricing.maxFutureSeconds})});const price=options.pricer??((rows:YieldAsset[])=>defaultPricer!(rows,{maxAgeSeconds:priceMaxAgeSeconds}));await price(assets);await price(prices!);reconcileAlignedPrices(assets,prices!,priceMaxAgeSeconds);}
  const point={id,timestamp,recordedAt:Date.now(),backingAero:backing.toString(),tvlUsdcWad:tvl?.toString()??null,assets,...(prices?{prices}:{}),...(iaeroMarket?{iaeroMarket}:{}),pendingComplete:errors.length===0&&contexts.every(c=>c.clients.length>=2),observedComplete:errors.length===0,observationProviders:Object.fromEntries(contexts.map(c=>[c.source.chainId,c.clients.length])),chains:contexts.map(c=>c.source.chainId),errors};addSnapshot(state,point);return point;
}
export function unreadAllocatedChainsReason(ids:number[]){return ids.length===1?'Chain '+ids[0]+' is allocated but the website does not read it yet.':'Chains '+ids.join(', ')+' are allocated but the website does not read them yet.';}
export function createYieldService(store:YieldStore,options:{automaticCatchup?:boolean;saveReport?:(value:any)=>Promise<void>;sources?:typeof yieldReadSources}={}){
let output:any,active:Promise<any>|undefined,lastRun=0;
async function collect(baseUrls:string[],boot:any){
  const errors:string[]=[],chains:any[]=[],contexts:Context[]=[],assets:YieldAsset[]=[];let scopeChains=policy.chains.map(c=>c.chainId),coverageVerified=false;const unread:number[]=[];
  const staleLeafCandidates:{source:Source;stale:StaleFinalizedState}[]=[];
  for(const {source,urls} of (options.sources??yieldReadSources)(baseUrls)){const observed={...source,approvedRecipients:approvedIncomeRecipients(source,boot)};try{contexts.push(await context(observed,urls));}catch(error){if(error instanceof StaleFinalizedHeadError&&observed.key!=='base'&&observed.seedGauges.length===0){staleLeafCandidates.push({source:observed,stale:error.stale});}else{errors.push(source.name+': finalized read connection unavailable.');chains.push({...source,status:'unavailable',providers:0});}}}
  const root=contexts.find(c=>c.source.key==='base');
  const allocatedChainIds=new Set<number>();
  if(root){try{const ids=await root.read(registry.aero.voter,'function allocationChainIds(uint256) view returns(uint256[])',[BigInt(policy.positionId)]);coverageVerified=true;for(const id of ids.map((id:bigint)=>Number(id)).filter((id:number)=>id>0))allocatedChainIds.add(id);scopeChains=[...new Set([...scopeChains,...allocatedChainIds])];for(const id of scopeChains.filter(id=>!policy.chains.some(c=>c.chainId===id))){unread.push(id);errors.push(unreadAllocatedChainsReason([id]));chains.push({name:'Chain '+id,chainId:id,status:'unavailable',providers:0});}}catch{errors.push('Root allocation coverage could not be verified.');}}
  const rawWindowEnd=Math.min(boot.snapshot.timestamp,...contexts.map(c=>c.timestamp));
  const deferredIdleLeaves:DeferredIdleLeaf[]=[];
  for(const candidate of staleLeafCandidates){
    const verified=coverageVerified&&!allocatedChainIds.has(candidate.source.chainId)?await verifyUnallocatedStaleFinalizedLeaf(candidate.source,candidate.stale,rawWindowEnd):null;
    if(verified){deferredIdleLeaves.push(verified);scopeChains=scopeChains.filter(id=>id!==verified.source.chainId);}
    else{errors.push(candidate.source.name+': finalized read connection unavailable.');chains.push({...candidate.source,status:'unavailable',providers:0});}
  }
  let expectedChainCount=policy.chains.length-deferredIdleLeaves.length;
  let windowOrigin=Date.parse(policy.positionCreatedAt)/1000,historyStartKnown=true;
  const originTsByChain=new Map<number,number>();
  try{
    const starts=await Promise.all(contexts.map(async ctx=>{
      const ts=Number((await ctx.header(BigInt(ctx.source.historyFromBlock))).timestamp);
      originTsByChain.set(ctx.source.chainId,ts);
      return ts;
    }));
    windowOrigin=sharedYieldWindowStart(windowOrigin,rawWindowEnd,starts).origin;
  }catch{historyStartKnown=false;errors.push('The common chain-history starting time is unavailable.');}
  const windowEnd=historyStartKnown&&contexts.length===expectedChainCount?alignYieldWindowEnd(rawWindowEnd,windowOrigin):rawWindowEnd;
  const windowStart=Math.max(windowEnd-WEEK,windowOrigin);
  store.prepare?.(windowStart,scopeChains,windowEnd);
  let candidate:any;
  await store.update(async state=>{
    const onchainPricer=createOnchainAeroPricer(contexts,policy.onchainPricing,{maxAgeSeconds:policy.pricing.maxAgeSeconds,maxFutureSeconds:policy.pricing.maxFutureSeconds});
    const price=createCurrentYieldPricer(state,pricerConfig,{onFailure:logCurrentPriceFailure,onchainPricer});
    const pendingCache=new Map<string,{assets:YieldAsset[];errors:string[]}>();
    for(const leaf of deferredIdleLeaves){
      const prev=state.cursors[leaf.source.chainId];
      const hasDurableHistory=(prev?.gauges?.length??0)>0||state.claims.some(c=>c.chainId===leaf.source.chainId)||state.snapshots.some(s=>s.assets.some(a=>a.chainId===leaf.source.chainId&&BigInt(a.amount)>0n));
      let checkpointOk=true;
      if(prev){try{checkpointOk=BigInt(prev.block)<=leaf.finalizedBlock&&(BigInt(prev.block)===leaf.finalizedBlock?leaf.finalizedHash===prev.hash:(await leaf.header(BigInt(prev.block))).hash===prev.hash);}catch{checkpointOk=false;}}
      if(hasDurableHistory||!checkpointOk){
        scopeChains.push(leaf.source.chainId);expectedChainCount++;
        errors.push(leaf.source.name+': finalized read connection unavailable.');
        chains.push({...leaf.source,status:'unavailable',providers:0});
      }else{
        console.warn(JSON.stringify({event:'YIELD_DEFERRED_IDLE_STALE_FINALIZED_LEAF',chainId:leaf.source.chainId,chain:leaf.source.name,finalizedBlock:leaf.finalizedBlock.toString(),finalizedTimestamp:leaf.finalizedTimestamp,latestBlock:leaf.latestBlock.toString(),latestTimestamp:leaf.latestTimestamp}));
      }
    }
    for(const source of policy.chains)if(!contexts.some(c=>c.source.chainId===source.chainId)&&state.cursors[source.chainId])state.cursors[source.chainId].complete=false;
    for(const ctx of contexts){let chainErrors:string[]=[];try{await scanYieldHistory(ctx,state);}catch{if(state.cursors[ctx.source.chainId])state.cursors[ctx.source.chainId].complete=false;chainErrors.push('Claim-history synchronization failed; previous receipts are preserved.');}
      try{await refreshClaimMetadata(ctx,state);}catch{chainErrors.push('Some saved reward metadata could not be refreshed.');}
      try{const p=await pending(ctx,state);if(!p.errors.length)pendingCache.set(ctx.source.chainId+':'+ctx.block.toString(),{assets:structuredClone(p.assets),errors:[]});assets.push(...p.assets);chainErrors.push(...p.errors);}catch{chainErrors.push('Pending rewards unavailable.');}
      const cursor=state.cursors[ctx.source.chainId];chains.push({key:ctx.source.key,name:ctx.source.name,chainId:ctx.source.chainId,explorer:ctx.source.explorer,providers:ctx.clients.length,block:ctx.block.toString(),timestamp:ctx.timestamp,indexedThrough:cursor?.block??null,historyComplete:!!cursor?.complete,status:chainErrors.length?'partial':!cursor?.complete?'indexing':ctx.clients.length>1?'verified':'single-provider',errors:chainErrors});errors.push(...chainErrors.map(s=>ctx.source.name+': '+s));
    }
    // Historical receipt lookups can take several minutes. Finish them before
    // sampling current ratios so they cannot consume a new forecast's price TTL.
    const realised=root?await collectRealisedYield(root,state,createUnsoldAeroPricer()):undefined;
    await backfillHistoricalPrices(state,policy.pricing);
    const priceProofs=await price(assets);
    let aligned=false;
    if(historyStartKnown&&coverageVerified&&contexts.length===expectedChainCount&&contexts.every(c=>c.clients.length>=1)&&chains.every(c=>c.historyComplete)){
      // A provisional estimate may use one provider, but it never overwrites an
      // independently verified boundary or fills the strict weekly APY fields.
      const observed=contexts.some(c=>c.clients.length<2),prefix=observed?'observed-':'';
      try{await recordBoundary(state,contexts,windowStart,{id:prefix+'boundary:'+windowStart,allowSingleProvider:observed,originTsByChain,pendingCache,expectedChainCount});aligned=!!await recordBoundary(state,contexts,windowEnd,{id:prefix+'aligned:'+windowEnd,priceAssets:true,allowSingleProvider:observed,pricer:rows=>price(rows,{maxAgeSeconds:EARNED_YIELD_PRICE_MAX_AGE_SECONDS}),priceMaxAgeSeconds:EARNED_YIELD_PRICE_MAX_AGE_SECONDS,originTsByChain,pendingCache,expectedChainCount});}catch{errors.push('The aligned finalized observation window is unavailable.');}
    }
    const finalPrices=finalizePendingPrices(assets,state.snapshots,policy.pricing);assets.splice(0,assets.length,...finalPrices.assets);for(const key of finalPrices.changedKeys)priceProofs.delete(key);
    const capitalKnown=typeof boot.metrics.backingAero==='string'&&/^\d+$/.test(boot.metrics.backingAero);if(!capitalKnown)errors.push('The current capital basis could not be verified.');
    if(!aligned&&capitalKnown)addSnapshot(state,{id:'observation:'+contexts.map(c=>c.source.chainId+':'+c.block+':'+c.clients.length).join(':'),timestamp:windowEnd,recordedAt:Date.now(),backingAero:boot.metrics.backingAero,tvlUsdcWad:boot.metrics.market?.tvlUsdcWad??null,assets,pendingComplete:false,chains:contexts.map(c=>c.source.chainId),errors:[...new Set(errors)]});
    const summary=summariseYield(state,windowEnd,scopeChains,policy.economicAssetAliases,{startedAt:windowOrigin});
    if(!historyStartKnown)invalidateAnnualised(summary.annualised,'The common chain-history starting time is unavailable.');
    if(!capitalKnown){summary.receivedApy7d=null;summary.earnedApy7d=null;summary.apyUnavailableReason='The current capital basis is unavailable.';summary.receivedApyUnavailableReason=summary.apyUnavailableReason;invalidateAnnualised(summary.annualised,summary.apyUnavailableReason);}
    // A chain with votes that this website has no source for keeps the APY unavailable and is named.
    if(unread.length){summary.receivedApy7d=null;summary.earnedApy7d=null;summary.apyUnavailableReason=unreadAllocatedChainsReason(unread);summary.receivedApyUnavailableReason=summary.apyUnavailableReason;invalidateAnnualised(summary.annualised,summary.apyUnavailableReason);}
    if(!coverageVerified){summary.historyComplete=false;summary.receivedValueUsdcWad=null;summary.receivedApy7d=null;summary.earnedApy7d=null;summary.apyUnavailableReason='Root allocation coverage is unavailable.';summary.receivedApyUnavailableReason=summary.apyUnavailableReason;invalidateAnnualised(summary.annualised,summary.apyUnavailableReason);}
    summary.pendingValueUsdcWad=assets.reduce((n,a)=>n+BigInt(a.valueUsdcWad??'0'),0n).toString();summary.pendingPartial=errors.length>0||chains.some(c=>!c.historyComplete)||assets.some(a=>a.valueUsdcWad===null);if(!assets.length&&errors.length)summary.pendingValueUsdcWad=null;
    const chainTotals=yieldChainTotals(state,assets,chains,windowEnd);
    candidate={status:'OBSERVED; LOCAL_AUTHOR_VERIFICATION',asOfTimestamp:windowEnd,positionId:policy.positionId,createdAt:policy.positionCreatedAt,readAtMs:Date.now(),summary,...(realised?{realised}:{}),chains,chainTotals,priceProofs:Object.fromEntries(priceProofs),receivedHistory:receivedYieldDays(coverageVerified?state:{...state,cursors:{}},windowEnd,Date.parse(policy.positionCreatedAt)/1000,scopeChains),assets,errors:[...new Set(errors)],claims:state.claims.slice().sort((a,b)=>b.timestamp-a.timestamp||b.logIndex-a.logIndex).slice(0,200).map(c=>({...effectiveClaim(state,c),historicalValueUsdcWad:claimValue(state,c)})),storedClaims:state.claims.length,storedObservations:state.snapshots.length,storage:'Shared-store-compatible immutable protocol history; local SQLite is the development adapter.',method:'Pending prices are estimates. Realised staking income counts successful converter swap outputs and direct harvest USDC once, at their actual conversion/funding times; subsequent pushes and stream notifications are excluded. Unsold converter assets use finalized Aero pool estimates. Original received values retain exact canonical USDC or frozen historical valuations. Short or single-provider returns remain provisional.',productionAcceptance:false};
  });output=candidate;lastRun=Date.now();await options.saveReport?.(output);return output;
}
let lastError=false;
async function syncProtocolYield(baseUrls:string[],bootstrap:()=>Promise<any>){
  active??=bootstrap().then(boot=>collect(baseUrls,boot)).then(data=>{
    lastError=false;
    if(options.automaticCatchup!==false&&data.chains.some((c:any)=>c.indexedThrough&&!c.historyComplete&&!c.errors?.some((s:string)=>s.includes('history synchronization failed')))){
      const catchup=setTimeout(()=>{void syncProtocolYield(baseUrls,bootstrap).catch(()=>{});},15000);(catchup as any).unref?.();
    }
    return data;
  }).catch(()=>{lastError=true;lastRun=Date.now();throw Error('yield_sync_unavailable');}).finally(()=>{active=undefined;});return active;
}
async function protocolYield(baseUrls:string[],bootstrap:()=>Promise<any>){
  if(!active&&Date.now()-lastRun>=300000)void syncProtocolYield(baseUrls,bootstrap).catch(()=>{});
  if(output)return {...output,syncing:!!active,syncUnavailable:lastError};
  const state=await yieldHistory();const archived=summariseYield(state,Math.floor(Date.now()/1000),policy.chains.map(c=>c.chainId));archived.receivedValueUsdcWad=null;archived.pendingValueUsdcWad=null;archived.historyComplete=false;return {status:lastError?'UNAVAILABLE':'SYNCING',positionId:policy.positionId,createdAt:policy.positionCreatedAt,syncing:!!active,readAtMs:null,summary:archived,chains:policy.chains.map(c=>({name:c.name,chainId:c.chainId,status:'pending',providers:0,explorer:c.explorer})),assets:[],claims:state.claims.slice(-200).reverse(),storedClaims:state.claims.length,storedObservations:state.snapshots.length,errors:lastError?['Yield synchronization is temporarily unavailable. Saved receipts are preserved.']:[],storage:'Persistent local SQLite',productionAcceptance:false};
}
async function yieldHistory(){return store.load();}

return {syncProtocolYield,protocolYield,yieldHistory};
}
