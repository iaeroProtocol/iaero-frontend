import {decodeFunctionData,encodeAbiParameters,encodeEventTopics,encodeFunctionResult,keccak256,parseAbi} from 'viem';
import {XI_ABI,AXI_ABI} from '../src/live/xiaero-client.ts';
import {liveFixture} from './live-fixture.mjs';
export async function xiaeroFixture(url,contextOptions={}){
const f=await liveFixture(contextOptions,url),{page,state,browser,writes,unit,registry,hash,errors,external,go,connect,close}=f;
const a=n=>'0x'+n.toString(16).padStart(40,'0'),user='0x1111111111111111111111111111111111111111',blockHash='0x'+'cd'.repeat(32),code='0x6001';
const d={version:1,enabled:true,chainId:8453,core:a(9001),vault:a(9002),converter:a(9003),policy:a(9004),oracle:a(9005),owner:a(9006),iAERO:registry.legacy.iAERO,USDC:registry.legacy.USDC,codeHashes:{}};
d.migration={phase:'migration',legacyClaimUtc:'2026-11-05T00:01:00Z',nextClaimUtc:'2026-11-12T00:01:00Z'};
for(const k of ['core','vault','converter','policy','oracle','iAERO','USDC'])d.codeHashes[k]=keccak256(code);
const extra=parseAbi(['function stakingToken() view returns(address)','function rewardToken() view returns(address)','function staking() view returns(address)','function swapPolicy() view returns(address)','function underlyingOracle() view returns(address)','function bootstrap() view returns(bool)','function decimals() view returns(uint8)','function balanceOf(address) view returns(uint256)','function allowance(address,address) view returns(uint256)','function approve(address,uint256) returns(bool)','function owner() view returns(address)']);
const abi=[...XI_ABI,...AXI_ABI,...extra],s={xi:20n*unit,axi:5n*unit,cash:2000000n,exit:1000000n,paused:false,usdcDown:false,interruptNext:false},checks=[];
const record=name=>checks.push({name,pass:true});
state.extraABI=extra;state.customCode=()=>code;
state.customRead=(to,data)=>{
 const at=to.toLowerCase();if(![d.core,d.vault,d.converter,d.policy,d.oracle,d.iAERO,d.USDC].map(x=>x.toLowerCase()).includes(at))return undefined;
 let decoded;try{decoded=decodeFunctionData({abi,data});}catch{return undefined;}const {functionName:n,args=[]}=decoded;let value;
 const links={stakingToken:d.iAERO,rewardToken:d.USDC,staking:d.core,stream:d.core,receipt:d.core,USDC:d.USDC,swapPolicy:d.policy,underlyingOracle:d.oracle,owner:d.owner,bootstrap:false};
 if(n in links)value=links[n];else if(n==='decimals'){if(at===d.USDC.toLowerCase()&&s.usdcDown)throw Error('USDC unavailable');value=at===d.USDC.toLowerCase()?6:18;}
 else if(n==='balanceOf')value=at===d.core?s.xi:at===d.vault?s.axi:state.balances.get(at)??0n;
 else if(n==='paused')value=s.paused;else if(n==='earned')value=s.cash;else if(n==='claimableUSDC')value=s.exit;
 else if(n==='totalSupply')value=s.xi+s.axi*2n;else if(n==='lastNotifiedAt'||n==='periodFinish'||n==='rewardRate')value=0n;else if(n==='PRECISION')value=10n**30n;
 else if(n==='previewWrap')value=args[0]/2n;else if(n==='previewWrapUSDC')value=args[0]*200000n/unit;else if(n==='previewRedeem')value=[args[0]*2n,args[0]*200000n/unit];
 else if(n==='allowance')value=state.allowances.get(at+':'+args[1].toLowerCase())??0n;
 else if(['approve','stake','withdraw','getReward','wrap','redeem','claimUSDC'].includes(n))return n==='approve'?encodeFunctionResult({abi,functionName:n,result:true}):n==='wrap'?encodeAbiParameters([{type:'uint256'}],[args[0]/2n]):n==='redeem'?encodeAbiParameters([{type:'uint256'},{type:'uint256'}],[args[0]*2n,1000000n]):n==='claimUSDC'?encodeAbiParameters([{type:'uint256'}],[1000000n]):'0x';
 else return undefined;
 return encodeFunctionResult({abi,functionName:n,result:value});
};
state.customBroadcast=async tx=>{
 if(s.interruptNext){s.interruptNext=false;throw Error('Synthetic interrupted wallet response');}
 const at=tx.to.toLowerCase();if(![d.core,d.vault,d.iAERO,d.USDC].map(x=>x.toLowerCase()).includes(at))return undefined;
 const {functionName:name,args=[]}=decodeFunctionData({abi,data:tx.data}),h=hash(writes.length+1),logs=[];writes.push({...tx,name,args,hash:h});
 if(name==='approve')state.allowances.set(at+':'+args[0].toLowerCase(),args[1]);
 else if(name==='stake'){s.xi+=args[0];state.balances.set(d.iAERO.toLowerCase(),state.balances.get(d.iAERO.toLowerCase())-args[0]);logs.push({address:d.core,topics:encodeEventTopics({abi:XI_ABI,eventName:'Staked',args:{user}}),data:encodeAbiParameters([{type:'uint256'}],[args[0]])});}
 else if(name==='wrap'){s.xi-=args[0];s.axi+=args[0]/2n;}else if(name==='withdraw'){s.xi-=args[0];state.balances.set(d.iAERO.toLowerCase(),state.balances.get(d.iAERO.toLowerCase())+args[0]);}else if(name==='getReward')s.cash=0n;else if(name==='redeem'){s.axi-=args[0];s.xi+=args[0]*2n;}else if(name==='claimUSDC')s.exit=0n;
 state.receiptsByHash.set(h,{transactionHash:h,transactionIndex:'0x0',blockHash,blockNumber:'0x7b',from:user,to:tx.to,cumulativeGasUsed:'0x186a0',gasUsed:'0x186a0',effectiveGasPrice:'0x1',logs:logs.map((l,i)=>({...l,blockHash,blockNumber:'0x7b',transactionHash:h,transactionIndex:'0x0',logIndex:'0x'+i.toString(16),removed:false})),logsBloom:'0x'+'00'.repeat(256),status:'0x1',type:'0x2'});return h;
};
state.blockTimestamp=BigInt(Date.parse('2026-11-05T00:02:00Z')/1000);
await page.route('**/xiaero-config.json',route=>route.fulfill({json:d}));
return {...f,d,s,abi};
}
