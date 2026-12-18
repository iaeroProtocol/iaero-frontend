import {describe,it,expect,vi,afterEach} from 'vitest';
import {decodeFunctionData,encodeAbiParameters,encodeEventTopics,encodeFunctionResult,isAddress,parseAbi,toHex} from 'viem';
const rpc=vi.hoisted(()=>({handler:undefined as undefined|((url:string,body:any)=>unknown)}));
vi.mock('../server/read-rpc-fetch',async importOriginal=>({...await importOriginal<typeof import('../server/read-rpc-fetch')>(),readRpcFetch:async(input:any,init?:any)=>{
 const url=String(input),body=JSON.parse(String(init?.body)),calls=Array.isArray(body)?body:[body];
 const answer=(c:any)=>{try{return {jsonrpc:'2.0',id:c.id,result:rpc.handler!(url,c)};}catch(error){return {jsonrpc:'2.0',id:c.id,error:{code:-32000,message:String((error as Error).message)}};}};
 return Response.json(Array.isArray(body)?calls.map(answer):answer(body));
}}));
vi.mock('../server/yield-prices',async importOriginal=>({...await importOriginal<typeof import('../server/yield-prices')>(),historicalClaimPrice:async()=>null}));
vi.mock('../server/yield-current-prices',async importOriginal=>({...await importOriginal<typeof import('../server/yield-current-prices')>(),createCurrentYieldPricer:()=>async()=>new Map()}));
import policy from '../config/protocol-yield.json';
import registry from '../config/base.registry.json';
import {createYieldService,scanYieldHistory,yieldReadSources,unreadAllocatedChainsReason} from '../server/yield-engine';
import {parseRpcSources} from '../worker/index';
import {priceYieldAssets} from '../server/yield-prices';
import {canonicalYieldUsdc} from '../src/protocol-data/yield-price';
import {validateYieldReport} from '../src/protocol-data/validate-report';
import {blankLedger,yieldChainTotals} from '../src/protocol-data/yield-model';

afterEach(()=>{rpc.handler=undefined;});
const ink=policy.chains.find(c=>c.key==='ink')! as (typeof policy.chains)[number]&{usdc:string},base='https://base-mainnet.g.alchemy.com/v2/test-only-sentinel';
const vault='0xC6bcDf0d212341B4d6fA6Dd94cEed6431E08985B',usdt0='0x0200C29006150606B650577BBE7B6248F58470c1';
const gauge='0x'+'a1'.repeat(20),vrm='0x'+'b2'.repeat(20),factory='0x'+'c3'.repeat(20);
const events=parseAbi(['event ClaimFees(uint256 indexed _tokenId,address indexed _recipient,address indexed _token,uint256 _amount)','event ClaimIncentives(uint256 indexed _tokenId,address indexed _recipient,uint256 indexed _programId,uint256 _amount)']);
const allocated=parseAbi(['struct GaugeAllocation {address gauge;uint128 allocated;bytes data;}','event GaugesAllocated(uint256 indexed _tokenId,GaugeAllocation[] _allocations,uint256 _emissionsPerVP)']);
const tx=(n:number)=>('0x'+n.toString(16).padStart(64,'0')) as `0x${string}`,blockHash=(chainId:number,n:bigint)=>('0x'+chainId.toString(16).padStart(8,'0')+n.toString(16).padStart(56,'0')) as `0x${string}`;
// #1584's Ink history: its first allocation, then one fee claim in canonical USDC and one incentive claim in USD₮0, both paid to the leaf vault.
function inkLogs(from:bigint){
 const at=(offset:bigint)=>toHex(from+offset);
 return [
  {address:policy.leafVoter.toLowerCase(),topics:encodeEventTopics({abi:allocated,eventName:'GaugesAllocated',args:{_tokenId:1584n}}),data:encodeAbiParameters([{type:'tuple[]',components:[{name:'gauge',type:'address'},{name:'allocated',type:'uint128'},{name:'data',type:'bytes'}]},{type:'uint256'}],[[{gauge:gauge as `0x${string}`,allocated:10n**23n,data:'0x'}],1n]),blockNumber:at(10n),blockHash:blockHash(57073,from+10n),transactionHash:tx(1),logIndex:'0x0',removed:false},
  {address:vrm,topics:encodeEventTopics({abi:events,eventName:'ClaimFees',args:{_tokenId:1584n,_recipient:vault,_token:ink.usdc as `0x${string}`}}),data:encodeAbiParameters([{type:'uint256'}],[2500000n]),blockNumber:at(20n),blockHash:blockHash(57073,from+20n),transactionHash:tx(2),logIndex:'0x3',removed:false},
  {address:vrm,topics:encodeEventTopics({abi:events,eventName:'ClaimIncentives',args:{_tokenId:1584n,_recipient:vault,_programId:7n}}),data:encodeAbiParameters([{type:'uint256'}],[4000000n]),blockNumber:at(20n),blockHash:blockHash(57073,from+20n),transactionHash:tx(2),logIndex:'0x4',removed:false},
 ];
}
const receiptFor=(log:any)=>({transactionHash:log.transactionHash,blockNumber:BigInt(log.blockNumber),blockHash:log.blockHash,status:'success',logs:[{...log,logIndex:Number(BigInt(log.logIndex))}]});

describe('Ink yield coverage',()=>{
 it('derives Ink from the approved Base Alchemy connection and keeps explicit worker settings',()=>{
  const derived=yieldReadSources([base]).find(c=>c.source.chainId===57073);
  expect(derived?.urls).toEqual(['https://ink-mainnet.g.alchemy.com/v2/test-only-sentinel']);
  expect(yieldReadSources(['https://base.example.test/v2/test-only-sentinel']).find(c=>c.source.chainId===57073)?.urls).toEqual([]);
  const existing={'8453':[base],'1':['https://eth-mainnet.g.alchemy.com/v2/other-test-sentinel']};
  const parsed=parseRpcSources(JSON.stringify(existing));expect(parsed[57073]).toEqual(derived!.urls);expect(parsed[10]).toEqual(['https://opt-mainnet.g.alchemy.com/v2/test-only-sentinel']);expect(parsed[1]).toEqual(existing[1]);
  for(const urls of [[],['https://ink-mainnet.g.alchemy.com/v2/explicit-test-sentinel']])expect(parseRpcSources(JSON.stringify({'8453':[base],'57073':urls}))[57073]).toEqual(urls);
 });
 it('configures Ink like the other leaf chains, from position creation, with canonical USDC and the leaf vault as recipient',()=>{
  expect(ink).toMatchObject({name:'Ink',chainId:57073,historyFromBlock:'59133558',logChunkBlocks:100000,explorer:'https://explorer.inkonchain.com',usdc:'0x2D270e6886d130D724215A266106e6832161EAEd'});
  expect(ink.seedGauges).toEqual(['0x32132364cf59419fb50683d58B3A0d8456A0BB58','0xB26b4c3d774294770c7A5D137bc27f72a95b5DE6']);
  expect(ink.approvedRecipients.map(a=>a.toLowerCase())).toEqual(policy.chains.find(c=>c.key==='optimism')!.approvedRecipients.map(a=>a.toLowerCase()));
  expect(ink.approvedRecipients.map(a=>a.toLowerCase())).toContain(vault.toLowerCase());
  expect([...ink.seedGauges,...ink.approvedRecipients,ink.usdc].every(a=>isAddress(a,{strict:false}))).toBe(true);
  expect(canonicalYieldUsdc({chainId:57073,token:ink.usdc,decimals:6})).toBe(true);expect(canonicalYieldUsdc({chainId:57073,token:usdt0,decimals:6})).toBe(false);
  expect(policy.economicAssetAliases['57073:0x0000000000000000000000000000000000000000']).toBe('57073:0x4200000000000000000000000000000000000006');
  expect(new Set(policy.chains.map(c=>c.chainId)).size).toBe(policy.chains.length);
 });
 it('prices Ink USD₮0 through its USDT0 feed and other Ink tokens by exact chain address',async()=>{
  const now=Math.floor(Date.now()/1000),other='0x1111111111111111111111111111111111111111',rule=policy.pricing.assets.find(a=>a.chainId===57073&&a.token===usdt0)!;
  expect(rule.symbol).toBe('USD₮0');
  const good={chainId:57073,token:usdt0,amount:'1000000',decimals:6,symbol:'USD₮0',valueUsdcWad:null as string|null},token={chainId:57073,token:other,amount:'1000000000000000000',decimals:18,symbol:'TOKEN',valueUsdcWad:null as string|null};
  const fetcher=async()=>Response.json({coins:{['ink:'+usdt0]:{symbol:'USDT0',price:1,timestamp:now,confidence:.99},['ink:'+other]:{symbol:'TOKEN',price:2,timestamp:now,confidence:.99},[policy.pricing.usdcSource.id]:{symbol:'USDC',price:1,timestamp:now,confidence:.99}}});
  await priceYieldAssets([good,token],policy.pricing as any,{time:now,fetchImpl:fetcher as typeof fetch});
  expect(good.valueUsdcWad).toBe('1000000000000000000');expect(token.valueUsdcWad).toBe('2000000000000000000');
 });
 it('reads #1584 Ink fee and incentive claims and reports them in the Ink chain total',async()=>{
  const from=BigInt(ink.historyFromBlock),logs=inkLogs(from),head=from+100n,timestamp=Math.floor(Date.now()/1000)-60,state=blankLedger('1584');
  const client={request:async({params}:any)=>logs.filter(l=>BigInt(l.blockNumber)>=BigInt(params[0].fromBlock)&&BigInt(l.blockNumber)<=BigInt(params[0].toBlock)),getTransactionReceipt:async({hash}:any)=>{const rows=logs.filter(l=>l.transactionHash===hash&&l.address===vrm);return {...receiptFor(rows[0]),logs:rows.map(l=>({...l,logIndex:Number(BigInt(l.logIndex))}))};}};
  const ctx={source:ink,clients:[client],block:head,timestamp,hash:blockHash(57073,head),factory,header:async(n:bigint)=>({hash:blockHash(57073,n),timestamp:BigInt(timestamp)-(head-n)}),
   read:async(address:string,signature:string,args:unknown[]=[])=>{const fn=signature.match(/^function (\w+)/)![1];
    if(fn==='rewardsToGauge')return address===factory&&String(args[0]).toLowerCase()===vrm?gauge:'0x'+'00'.repeat(20);if(fn==='gaugeToRewards')return vrm;
    if(fn==='incentive')return {token:usdt0};if(fn==='decimals')return 6;if(fn==='symbol')return address.toLowerCase()===usdt0.toLowerCase()?'USD₮0':'USDC';throw Error(fn);}};
  await scanYieldHistory(ctx as any,state);
  expect(state.cursors[57073]).toMatchObject({block:head.toString(),complete:true,providers:1});expect(state.cursors[57073].gauges).toContain(gauge);
  expect(state.claims.map(c=>[c.chainId,c.kind,c.token,c.amount,c.recipientRecognised,c.valueUsdcWad])).toEqual([
   [57073,'fees',ink.usdc,'2500000',true,'2500000000000000000'],[57073,'incentive',usdt0,'4000000',true,null]]);
  const totals=yieldChainTotals(state,[],[{chainId:57073,name:'Ink',providers:1,status:'single-provider',historyComplete:true,errors:[]}],timestamp);
  expect(totals).toEqual([expect.objectContaining({chainId:57073,name:'Ink',receivedValueUsdcWad:'2500000000000000000',receivedPartial:true})]);
 });
});

// A JSON-RPC stand-in for every configured chain. Base's root Voter reports the allocated chain ids.
function fakeChains(allocatedChainIds:number[]){
 const now=Math.floor(Date.now()/1000),hostChain=new Map(policy.chains.map(c=>[c.key+'.rpc.test',c])),inkFrom=BigInt(ink.historyFromBlock),logs=inkLogs(inkFrom);
 const abi=parseAbi(['function FACTORY_REGISTRY() view returns(address)','function allocationChainIds(uint256) view returns(uint256[])','function allocatedGauges(uint256) view returns(address[])','function gaugeToRewards(address) view returns(address)','function rewardsToGauge(address) view returns(address)','function token0() view returns(address)','function token1() view returns(address)','function earnedFees(uint256,uint256) view returns(uint256,uint256)','function incentiveCount() view returns(uint256)','function userRewardCheckpointIndex(uint256) view returns(uint256)','function incentive(uint256) view returns((address token,uint256 amount,uint256 rate,uint48 start,uint48 end,address creator))','function decimals() view returns(uint8)','function symbol() view returns(string)']);
 const zero='0x'+'00'.repeat(20);
 rpc.handler=(url,{method,params})=>{
  const chain=hostChain.get(new URL(url).hostname)!,head=BigInt(chain.historyFromBlock)+100n,isInk=chain.chainId===57073;
  const block=(n:bigint)=>({number:toHex(n),hash:blockHash(chain.chainId,n),parentHash:blockHash(chain.chainId,n-1n),timestamp:toHex(BigInt(now-60)-(head-n)),transactions:[]});
  if(method==='eth_chainId')return toHex(chain.chainId);
  if(method==='eth_getBlockByNumber')return block(params[0]==='finalized'||params[0]==='latest'?head:BigInt(params[0]));
  if(method==='eth_getCode')return '0x';
  if(method==='eth_getLogs')return isInk?logs.filter(l=>BigInt(l.blockNumber)>=BigInt(params[0].fromBlock)&&BigInt(l.blockNumber)<=BigInt(params[0].toBlock)):[];
  if(method==='eth_getTransactionReceipt'){const rows=logs.filter(l=>l.transactionHash===params[0]&&l.address!==policy.leafVoter.toLowerCase());return {transactionHash:params[0],transactionIndex:'0x0',blockNumber:rows[0].blockNumber,blockHash:rows[0].blockHash,status:'0x1',from:zero,to:vrm,cumulativeGasUsed:'0x1',gasUsed:'0x1',effectiveGasPrice:'0x1',logsBloom:'0x'+'00'.repeat(256),type:'0x2',contractAddress:null,logs:rows.map(l=>({...l,transactionIndex:'0x0'}))};}
  if(method!=='eth_call')throw Error('unsupported '+method);
  const {functionName,args}=decodeFunctionData({abi,data:params[0].data}),to=String(params[0].to).toLowerCase(),out=(value:unknown)=>encodeFunctionResult({abi,functionName,result:value} as any);
  if(functionName==='FACTORY_REGISTRY')return out(factory);
  if(functionName==='allocationChainIds'&&chain.key==='base'&&to===registry.aero.voter.toLowerCase())return out(allocatedChainIds.map(BigInt));
  if(functionName==='allocatedGauges')return out(isInk?[gauge]:[]);
  if(functionName==='gaugeToRewards')return out(isInk&&String(args![0]).toLowerCase()===gauge?vrm:zero);
  if(functionName==='rewardsToGauge')return out(isInk&&String(args![0]).toLowerCase()===vrm?gauge:zero);
  if(isInk&&to===vrm){if(functionName==='token0')return out(ink.usdc);if(functionName==='token1')return out(usdt0);if(functionName==='earnedFees')return out([1000000n,0n]);if(functionName==='incentiveCount')return out(0n);if(functionName==='userRewardCheckpointIndex')return out(0n);if(functionName==='incentive')return out({token:usdt0,amount:0n,rate:0n,start:0,end:0,creator:zero});}
  if(isInk&&functionName==='decimals')return out(6);if(isInk&&functionName==='symbol')return out(to===usdt0.toLowerCase()?'USD₮0':'USDC');
  throw Error('unexpected '+functionName+' on '+chain.key);
 };
 return now;
}
async function collect(allocatedChainIds:number[]){
 const now=fakeChains(allocatedChainIds);let saved=blankLedger('1584');
 const store={load:async()=>structuredClone(saved),update:async<T>(change:(state:typeof saved)=>Promise<T>)=>{const draft=structuredClone(saved),result=await change(draft);saved=draft;return result;}};
 const service=createYieldService(store,{automaticCatchup:false,sources:()=>policy.chains.map(source=>({source,urls:['https://'+source.key+'.rpc.test/']}))});
 return service.syncProtocolYield([],async()=>({snapshot:{timestamp:now-30},metrics:{backingAero:'100',market:{tvlUsdcWad:'1000'}}}));
}
describe('Ink in the published yield report',()=>{
 it('reads Ink claims into the report and chain totals',async()=>{
  const report=await collect([8453,57073]),row=report.chains.find((c:any)=>c.chainId===57073);
  expect(row).toMatchObject({key:'ink',name:'Ink',providers:1,historyComplete:true,explorer:'https://explorer.inkonchain.com'});
  expect(report.claims.filter((c:any)=>c.chainId===57073).map((c:any)=>[c.kind,c.amount])).toEqual([['incentive','4000000'],['fees','2500000']]); // newest first
  expect(report.chainTotals.find((c:any)=>c.chainId===57073)).toMatchObject({name:'Ink',receivedValueUsdcWad:'2500000000000000000'});
  expect(report.assets.filter((a:any)=>a.chainId===57073).map((a:any)=>[a.token.toLowerCase(),a.amount,a.valueUsdcWad])).toEqual([[ink.usdc.toLowerCase(),'1000000','1000000000000000000']]);
  expect(JSON.stringify(report.errors)+report.summary.apyUnavailableReason+report.summary.annualised.earnedUnavailableReason).not.toMatch(/does not read/);
  expect(()=>validateYieldReport(structuredClone(report))).not.toThrow();
 });
 it('names an allocated chain the website does not read and keeps every APY unavailable',async()=>{
  const reason='Chain 999999 is allocated but the website does not read it yet.',report=await collect([8453,57073,999999]);
  expect(unreadAllocatedChainsReason([999999])).toBe(reason);expect(unreadAllocatedChainsReason([999999,888888])).toBe('Chains 999999, 888888 are allocated but the website does not read them yet.');
  expect(report.chains.find((c:any)=>c.chainId===999999)).toMatchObject({name:'Chain 999999',status:'unavailable',providers:0});
  expect(report.chains.find((c:any)=>c.chainId===57073)).toMatchObject({name:'Ink',historyComplete:true});
  expect(report.errors).toContain(reason);
  expect(report.summary).toMatchObject({apyUnavailableReason:reason,receivedApyUnavailableReason:reason,earnedApy7d:null,receivedApy7d:null,historyComplete:false});
  expect(report.summary.annualised).toMatchObject({earnedApy:null,receivedApy:null,qualification:'unavailable',earnedUnavailableReason:reason,receivedUnavailableReason:reason});
  expect(()=>validateYieldReport(structuredClone(report))).not.toThrow();
 });
});
