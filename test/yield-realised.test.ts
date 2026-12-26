import {beforeEach,describe,expect,it,vi} from 'vitest';
import {encodeAbiParameters,encodeEventTopics,keccak256,parseAbi,toHex} from 'viem';
vi.mock('../config/realised-rewards.json',async importOriginal=>{
 const original=await importOriginal<{default:any}>();const {keccak256}=await import('viem');
 return {default:{...original.default,historyFromBlock:'0',usdcCodeHash:keccak256('0x6001'),converters:original.default.converters.map((row:any)=>({...row,codeHash:keccak256('0x6000')}))}};
});
import config from '../config/realised-rewards.json';
import {collectRealisedYield,type RealisationContext} from '../server/yield-realised';
import {blankLedger,validateLedger} from '../src/protocol-data/yield-model';
import {realisedTotals,validateRealisedYield} from '../src/protocol-data/realised-yield';

const now=1800000000,token='0x'+'22'.repeat(20),safe='0x'+'33'.repeat(20),hash=(number:bigint|number)=>'0x'+BigInt(number).toString(16).padStart(64,'0');
const abi=parseAbi(['event Funded(address indexed token,uint256 indexed epoch,uint256 requested,uint256 received)',
 'event Converted(address indexed token,uint256 amount,uint256 usdc,uint256 floor)',
 'event Transfer(address indexed from,address indexed to,uint256 value)']);
function funded(block:number,index:number,asset:string,amount:bigint,source=config.converters[0].funder){
 const address=config.converters[0].address,tx=hash(100000+block),blockHash=hash(block);
 const event={address,topics:encodeEventTopics({abi,eventName:'Funded',args:{token:asset as any,epoch:0n}}),
  data:encodeAbiParameters([{type:'uint256'},{type:'uint256'}],[amount,amount]),blockNumber:toHex(block),blockHash,transactionHash:tx,logIndex:toHex(index),removed:false};
 const transfer={address:config.usdc,topics:encodeEventTopics({abi,eventName:'Transfer',args:{from:source as any,to:address as any}}),
  data:encodeAbiParameters([{type:'uint256'}],[amount]),logIndex:index+100};
 return {event,receipt:{transactionHash:tx,blockNumber:BigInt(block),blockHash,status:'success',logs:[{...event,logIndex:index},transfer]}};
}
function converted(block:number,index:number){
 const address=config.converters[0].address,tx=hash(100000+block),blockHash=hash(block);
 const event={address,topics:encodeEventTopics({abi,eventName:'Converted',args:{token:token as any}}),
  data:encodeAbiParameters([{type:'uint256'},{type:'uint256'},{type:'uint256'}],[2n*10n**18n,7000000n,6900000n]),blockNumber:toHex(block),blockHash,transactionHash:tx,logIndex:toHex(index),removed:false};
 return {event,receipt:{transactionHash:tx,blockNumber:BigInt(block),blockHash,status:'success',logs:[{...event,logIndex:index}]}};
}
function fixture(){
 const records=[funded(500,1,token,2n*10n**18n),converted(600,2),funded(700,3,config.usdc,5000000n),funded(800,4,config.usdc,9000000n,safe)];
 let block=1000n,broken=false,invalidCode=false,failInventory=false;
 const ranges:{from:bigint;to:bigint}[]=[],warnings:string[]=[];
 vi.spyOn(console,'warn').mockImplementation(value=>{warnings.push(String(value));});
 const header=async(at:bigint)=>({number:at,hash:hash(at),timestamp:BigInt(now-1000000)+at*1000n});
 const request=vi.fn(async({params}:any)=>{
  if(broken)throw Error('https://private.invalid/v2/fake-secret');
  const filter=params[0],from=BigInt(filter.fromBlock),to=BigInt(filter.toBlock);ranges.push({from,to});
  const selected=records.filter(row=>BigInt(row.event.blockNumber)>=from&&BigInt(row.event.blockNumber)<=to).map(row=>row.event);
  return selected.length?[...selected,selected[0]]:selected; // Provider duplicate must not duplicate income.
 });
 const client={request,getBalance:vi.fn(async()=>0n),getBytecode:vi.fn(async({address}:any)=>invalidCode?'0x6002':address.toLowerCase()===config.usdc?'0x6001':'0x6000'),
  getTransactionReceipt:vi.fn(async({hash:tx}:any)=>records.find(row=>row.receipt.transactionHash===tx)!.receipt)};
 const ctx:RealisationContext={clients:[client as any],block,hash:hash(block),timestamp:now,header,read:async(address,signature,args=[])=>{
  if(signature.includes('USDC()'))return config.usdc;
  if(signature.includes('staking()'))return config.converters.find(row=>row.address===address)!.core;
  if(signature.includes('balanceOf')){if(failInventory)throw Error('read outage');if(address===config.usdc)return 42000000n;return address===token&&args[0]===config.converters[0].address?3n*10n**18n:0n;}
  if(signature.includes('decimals'))return 18;
  if(signature.includes('symbol'))return 'TOKEN';
  throw Error('unexpected view');
 }};
 const state=blankLedger('position');state.cursors['8453']={block:block.toString(),hash:hash(block),timestamp:now,fromBlock:'1',providers:1,complete:true,gauges:[]};
 return {records,ctx,state,ranges,warnings,client,setBroken:(value=true)=>{broken=value;},setInvalidCode:()=>{invalidCode=true;},setFailInventory:()=>{failInventory=true;},
  advance:()=>{block+=10n;ctx.block=block;ctx.hash=hash(block);ctx.timestamp=Number(BigInt(now-1000000)+block*1000n);}};
}
beforeEach(()=>{vi.restoreAllMocks();});
describe('actual USDC realisations',()=>{
 it('counts executed output and direct harvest USDC once, excluding non-USDC funding and treasury recovery refills',async()=>{
  const f=fixture(),result=await collectRealisedYield(f.ctx,f.state,undefined,now*1000);
  expect(result.status).toBe('complete');expect(result.totalUsdcWad).toBe((12n*10n**18n).toString());
  expect(result.swapUsdcWad).toBe((7n*10n**18n).toString());expect(result.directUsdcWad).toBe((5n*10n**18n).toString());
  expect(result.receipts.map(row=>row.kind)).toEqual(['swap','direct-usdc']);
  expect(result.unsold).toMatchObject([{token,amount:(3n*10n**18n).toString(),valueUsdcWad:null}]);
  expect(result.unsold.every(row=>row.token!==config.usdc)).toBe(true); // Already realised cash awaiting a push is not counted again as unsold.
  expect(()=>validateRealisedYield(result)).not.toThrow();expect(()=>validateLedger(f.state,'position')).not.toThrow();
 });
 it('resumes from a checked finalized checkpoint without recounting old receipts or changing claim records',async()=>{
  const f=fixture(),original=JSON.stringify(f.state.claims);await collectRealisedYield(f.ctx,f.state,undefined,now*1000);
  f.advance();f.ranges.length=0;const result=await collectRealisedYield(f.ctx,f.state,undefined,(now+10000)*1000);
  expect(result.receipts).toHaveLength(2);expect(result.totalUsdcWad).toBe((12n*10n**18n).toString());
  expect(f.ranges.every(range=>range.from===1001n)).toBe(true);expect(JSON.stringify(f.state.claims)).toBe(original);
 });
 it('keeps a read outage unavailable instead of inventing a zero and does not replace the prior complete cache',async()=>{
  const f=fixture(),saved=await collectRealisedYield(f.ctx,f.state,undefined,now*1000);f.advance();f.setBroken();
  const failed=await collectRealisedYield(f.ctx,f.state,undefined,(now+10000)*1000);
  expect(failed.status).toBe('unavailable');expect(failed.totalUsdcWad).toBeNull();expect(f.state.cursors['8453'].realised).toEqual(saved);
  expect(f.warnings.join()).not.toContain('fake-secret');expect(f.warnings.join()).not.toContain('https://');
 });
 it('refuses substituted contract runtime, incorrect receipts and changed finalized anchors',async()=>{
  const code=fixture();code.setInvalidCode();expect((await collectRealisedYield(code.ctx,code.state)).totalUsdcWad).toBeNull();
  const receipt=fixture();receipt.records[1].receipt.status='reverted';expect((await collectRealisedYield(receipt.ctx,receipt.state)).status).toBe('unavailable');
  const checkpoint=fixture();await collectRealisedYield(checkpoint.ctx,checkpoint.state);checkpoint.advance();checkpoint.ctx.header=async(at)=>({hash:hash(at+1n),timestamp:BigInt(now)});
  expect((await collectRealisedYield(checkpoint.ctx,checkpoint.state)).status).toBe('unavailable');
 });
 it('requires independent providers to agree before upgrading single-provider evidence',async()=>{
  const f=fixture();await collectRealisedYield(f.ctx,f.state);f.ctx.clients.push({...f.client,request:async()=>[]} as any);
  expect((await collectRealisedYield(f.ctx,f.state)).status).toBe('unavailable');
 });
 it('keeps actual USDC usable when converter inventory cannot be read or priced',async()=>{
  const f=fixture();f.setFailInventory();const result=await collectRealisedYield(f.ctx,f.state);
  expect(result.status).toBe('complete');expect(result.totalUsdcWad).toBe((12n*10n**18n).toString());
  expect(result.inventoryComplete).toBe(false);expect(result.unsoldValueUsdcWad).toBeNull();expect(result.unsoldPartial).toBe(true);
 });
 it('rejects altered report totals and direct-USDC evidence relabelled as a swap',async()=>{
  const f=fixture(),result=await collectRealisedYield(f.ctx,f.state);
  expect(()=>validateRealisedYield({...result,totalUsdcWad:'0'})).toThrow();
  const changed=structuredClone(result);changed.receipts[1].kind='swap';Object.assign(changed,realisedTotals(changed.receipts));
  expect(()=>validateRealisedYield(changed)).toThrow();
 });
 it('caps eth_getLogs chunk size at 10,000 inclusive blocks on cold 7-day scans',async()=>{
  const f=fixture();
  const baseBlock=500_000n,headBlock=baseBlock+25_000n;
  f.ctx.block=headBlock;f.ctx.hash=hash(headBlock);f.ctx.timestamp=now;
  f.ctx.header=async(at:bigint)=>({number:at,hash:hash(at),timestamp:BigInt(now)-(headBlock-at)*24n});
  f.state.cursors['8453']={block:headBlock.toString(),hash:hash(headBlock),timestamp:now,fromBlock:'1',providers:1,complete:true,gauges:[]};
  const result=await collectRealisedYield(f.ctx,f.state,undefined,now*1000);
  expect(result.status).toBe('complete');
  expect(f.ranges.length).toBeGreaterThanOrEqual(3);
  expect(f.ranges.every(r=>r.to-r.from+1n<=10000n)).toBe(true);
 });
});
