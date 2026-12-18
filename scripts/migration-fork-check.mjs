import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createPublicClient,http,encodeFunctionData,keccak256,maxUint256,parseAbi,stringToHex,toHex} from 'viem';
import {base} from 'viem/chains';
import {createServer} from 'vite';

// Cold archive-backed native pool discovery can exceed a live-node response
// time. This local fork transport allows five minutes; production timeouts
// and transaction behavior are unchanged.
// No key is loaded. Every write is restricted to a positively identified,
// disposable loopback Anvil. Only gas ETH is assigned; token balances/code are
// taken from the real fork and moved using actual contract transactions.
const url='http://127.0.0.1:18564';
const client=createPublicClient({chain:base,transport:http(url,{retryCount:0,timeout:300000}),pollingInterval:100,ccipRead:false});
assert.match(await client.request({method:'web3_clientVersion'}),/anvil\/v1\.9/i);assert.equal(await client.getChainId(),8453);
const root=resolve('..'),out=resolve('artifacts/migration-fork');await mkdir(out,{recursive:true});
const cfg=JSON.parse(await readFile(resolve(root,'ops/activation.base.json'),'utf8'));
const packetRoot=resolve(root,'evidence/build/migration/migration_open');
const manifest=JSON.parse(await readFile(resolve(packetRoot,'manifest.json'),'utf8'));
const tx=JSON.parse(await readFile(resolve(packetRoot,'safe-transaction.json'),'utf8'));
assert.equal((await client.getBlock()).hash,manifest.block.hash,'Start with a fresh fork at the packet reference block.');
const registry=JSON.parse(await readFile('config/base.registry.json','utf8'));
const deployment=JSON.parse(await readFile('public/xiaero-config.json','utf8'));
const user='0x0682f4ee106d167ca46ed015918e83f6f4e5b571',donor='0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb';
const {iAERO,USDC,stiAERO,epochDistributor:legacy,autoVault:oldAuto}=registry.legacy;
const {core,vault,converter}=deployment,unit=10n**18n,checks=[],transactions=[],failures=[],quoteAttempts=[];
const read=(address,signature,args=[])=>client.readContract({address,abi:parseAbi([signature]),functionName:signature.match(/^function (\w+)/)[1],args});
const imp=async address=>{await client.request({method:'anvil_impersonateAccount',params:[address]});await client.request({method:'anvil_setBalance',params:[address,toHex(10n**18n)]});};
// Distinct local fees prevent Anvil from deduplicating a restored scenario's
// transaction against an identical hash from a reverted snapshot.
let feeSequence=0n;
const localFees=async()=>{const priority=1000000n+(++feeSequence);return {maxFeePerGas:toHex(2n*(await client.getBlock()).baseFeePerGas+priority),maxPriorityFeePerGas:toHex(priority)};};
const send=async(from,to,signature,args=[])=>{
  const data=encodeFunctionData({abi:parseAbi([signature]),functionName:signature.match(/^function (\w+)/)[1],args});
  const hash=await client.request({method:'eth_sendTransaction',params:[{from,to,data,gas:toHex(12000000n),...await localFees()}]});// Anvil automines this raw fixture send. Read its actual receipt directly;
  // a block watcher can miss an isolated same-height head and wait forever.
  let receipt;for(let attempt=0;attempt<200;attempt++){try{receipt=await client.getTransactionReceipt({hash});break;}catch(error){if(error.name!=='TransactionReceiptNotFoundError'||attempt===199)throw error;await new Promise(resolve=>setTimeout(resolve,100));}}assert.equal(receipt.status,'success',signature);transactions.push({hash,to,functionName:signature.match(/^function (\w+)/)[1],gasUsed:receipt.gasUsed});return receipt;
};
const record=name=>{checks.push({name,pass:true});console.log('PASS:',name);};
const advance=async utc=>{const next=Math.floor(Date.parse(utc)/1000),now=Number((await client.getBlock()).timestamp);assert(next>now);await client.request({method:'evm_increaseTime',params:[next-now]});await client.request({method:'evm_mine'});};
const originalCode=new Map(await Promise.all(Object.values(cfg.contracts).map(async c=>[c.address,await client.getCode({address:c.address})])));
const backing={shares:await read(oldAuto,'function totalShares() view returns(uint256)'),stake:await read(legacy,'function balanceOf(address) view returns(uint256)',[oldAuto]),receipts:await read(stiAERO,'function balanceOf(address) view returns(uint256)',[oldAuto])};assert.equal(backing.shares,backing.stake);assert.equal(backing.shares,backing.receipts);
assert((await read(oldAuto,'function sharesOf(address) view returns(uint256)',[user]))>unit);
const fields=['to','value','data','operation','safeTxGas','baseGas','gasPrice','gasToken','refundReceiver','nonce'];
const typedArgs=fields.map(k=>['to','data','gasToken','refundReceiver'].includes(k)?tx[k]:BigInt(tx[k]));
assert.equal(await read(cfg.safe,'function getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256) view returns(bytes32)',typedArgs),tx.safeTxHash);
for(const owner of manifest.safeOwners.slice(0,3)){await imp(owner);await send(owner,cfg.safe,'function approveHash(bytes32)',[tx.safeTxHash]);}
const signatures='0x'+manifest.safeOwners.slice(0,3).sort((a,b)=>a.toLowerCase().localeCompare(b.toLowerCase())).map(o=>'00'.repeat(12)+o.slice(2)+'00'.repeat(32)+'01').join('');
const opening=await send(manifest.safeOwners[0],cfg.safe,'function execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes) returns(bool)',[...typedArgs.slice(0,-1),signatures]);
assert.equal(await read(core,'function paused() view returns(bool)'),false);assert.equal(await read(vault,'function paused() view returns(bool)'),false);assert.equal(await read(converter,'function paused() view returns(bool)'),true);assert.equal((await read(registry.legacy.harvester,'function stakingDistributor() view returns(address)')).toLowerCase(),legacy.toLowerCase());
record('exact opening Safe bundle executes and real legacy AutoVault principal is fully backed by stake and receipts');
await imp(user);await imp(donor);await imp(cfg.keeper);await imp(cfg.safe);

const memory=new Map();globalThis.window={localStorage:{getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)},dispatchEvent:()=>true};
Object.defineProperty(globalThis,'navigator',{configurable:true,value:{locks:{request:async(_n,_o,run)=>run({name:'local-fork-only'})}}});
const realFetch=globalThis.fetch;globalThis.fetch=(input,options)=>{
  const inputUrl=typeof input==='string'?input:input?.url??String(input);
  if(inputUrl.startsWith('/api/sweep/quote'))return Promise.resolve(new Response(JSON.stringify({code:'NO_ROUTE_FOR_AMOUNT'}),{status:422,headers:{'Content-Type':'application/json'}}));
  if(new URL(inputUrl).origin!==url)throw Error('External HTTP is disabled in this fork test.');return realFetch(input,options);
};
const vite=await createServer({configFile:false,resolve:{alias:{'@':resolve('src/restored')}},optimizeDeps:{noDiscovery:true,include:[]},server:{middlewareMode:true,hmr:false},appType:'custom'});// Base keeps producing blocks while a wallet waits; do the same on Anvil.
const mining=setInterval(()=>{void client.request({method:'evm_mine'}).catch(()=>{});},1000);mining.unref();
try{
 const api=await vite.ssrLoadModule('/src/live/client.ts'),xi=await vite.ssrLoadModule('/src/live/xiaero-client.ts'),sweep=await vite.ssrLoadModule('/src/live/sweep.ts'),session=await vite.ssrLoadModule('/src/live/session.ts'),migration=await vite.ssrLoadModule('/src/live/migration-ready.ts');
 const receiptModule=await vite.ssrLoadModule('/src/live/receipt-read-client.ts'),receiptReads=receiptModule.receiptReadClient(client),uiClient=receiptReads.client;
 const contracts={};for(const [name,address] of Object.entries({multicall3:registry.sweep.multicall3,factoryRegistry:registry.sweep.factoryRegistry,metarouter:registry.sweep.metarouter,metaquoter:registry.sweep.metaquoter})){const code=await client.getCode({address});assert(code&&code!=='0x');contracts[name]={address,deployed:true,codeHash:keccak256(code)};}
 const boot={registry,tokenFilter:JSON.parse(await readFile('config/spam-tokens.base.json','utf8')),sweepReady:true,marketRouteReady:true,aeroCompoundReady:true,legacyReady:true,legacyPaused:false,oldAutoReady:true,newStackReady:false,newStackReason:'The xiAERO route uses its separately verified manifest',contracts,metrics:{},snapshot:{independentProviders:1}};
 const sent=[];const provider={request:async({method,params})=>{if(method==='eth_accounts')return[user];if(method==='eth_chainId')return'0x2105';assert.equal(method,'eth_sendTransaction');const request=params[0];assert.equal(request.from.toLowerCase(),user.toLowerCase());assert.equal(BigInt(request.value??0),0n);const hash=await client.request({method,params:[{...request,gas:request.gas??toHex(12000000n),...await localFees()}]});sent.push({hash,to:request.to,data:request.data});return hash;}};
 const state=async()=>({boot,address:user,chainId:8453,known:{iaero:true,legacyStake:true},legacyPaused:false,legacyReceipts:await read(stiAERO,'function balanceOf(address) view returns(uint256)',[user]),oldAutoEpochs:[],wallets:[],rewards:[],errors:[]});
 const context=async()=>({client:uiClient,provider,state:await state(),onBroadcast:()=>{},onConfirmed:()=>{},canContinue:()=>true});
 const action=async action=>session.walletWorkflow(user,async()=>api.executeLiveAction({...await context(),action}),client);
 const stake=async amount=>{const review=await xi.reviewXi(uiClient,deployment,user,'stake',amount);const send=await api.createGuardedSender(await context());await session.walletWorkflow(user,()=>xi.executeXi(uiClient,review,send,()=>true),client);};
 const claim=async(epoch,token,decimals)=>{const amount=await read(legacy,'function previewClaim(address,address,uint256) view returns(uint256)',[user,token,epoch]);assert(amount>0n,'A positive real claim is required');await action({kind:'legacyClaim',amount,tokenAddress:token,epoch,tokenSymbol:token===USDC?'USDC':'AERO',tokenDecimals:decimals,title:'Fork migration reward claim',description:'Claim the funded fork epoch',source:'Legacy staking',target:'Wallet',approval:false});return amount;};
 const migrate=async(kind,amount)=>{const current=await migration.readMigrationPositions(uiClient,deployment,user,registry.legacy);assert(amount<=(kind==='oldAutoWithdraw'?current.autoShares:current.principal));const before=await read(iAERO,'function balanceOf(address) view returns(uint256)',[user]);await action({kind,amount,title:'Fork migration withdrawal',description:'Reviewed migration amount',source:'Legacy',target:'Wallet',approval:false,migrationDeployment:deployment});const received=(await read(iAERO,'function balanceOf(address) view returns(uint256)',[user]))-before;assert.equal(received,amount);await stake(received);return received;};

 // Wrapping uses real current feeds, before the accounting-only clock advance.
 await action({kind:'legacyWithdraw',amount:unit,title:'Fork entry fixture',description:'Withdraw one iAERO',source:'Legacy',target:'Wallet',approval:false});
 for(const [component,kind] of [[core,'stake'],[vault,'compoundDeposit']]){
  const review=await xi.reviewXi(uiClient,deployment,user,kind,unit);
  const principal=await read(iAERO,'function balanceOf(address) view returns(uint256)',[user]);
  const receipts=await read(core,'function balanceOf(address) view returns(uint256)',[user]);
  await send(cfg.safe,component,'function pause()');const count=sent.length;
  const guardedSend=await api.createGuardedSender(await context());
  await assert.rejects(()=>xi.executeXi(uiClient,review,guardedSend,()=>true),/is paused/);
  assert.equal(sent.length,count,'A paused destination must refuse before a user approval or stake');
  assert.equal(await read(iAERO,'function balanceOf(address) view returns(uint256)',[user]),principal);
  assert.equal(await read(core,'function balanceOf(address) view returns(uint256)',[user]),receipts);
  await send(cfg.safe,component,'function unpause()');
  record((kind==='stake'?'core':'compounding vault')+' paused after an accepted frontend review refuses all user approvals and preserves liquid principal');
 }
 const wrapReview=await xi.reviewXi(uiClient,deployment,user,'compoundDeposit',unit);await xi.executeXi(uiClient,wrapReview,await api.createGuardedSender(await context()),()=>true);
 assert((await read(vault,'function balanceOf(address) view returns(uint256)',[user]))>0n);record('frontend compounding entry stakes and wraps actual legacy principal using genuine current oracle data');

 await advance('2026-11-05T00:02:00Z');
 await send(donor,USDC,'function transfer(address,uint256) returns(bool)',[registry.legacy.harvester,1000n*1000000n]);
 await send(cfg.keeper,registry.legacy.harvester,'function processAndDistribute(address[])',[[USDC]]);
 const epoch=await read(legacy,'function currentEpoch() view returns(uint256)');
 const aero=registry.aero.token;let aeroSource;
 for(const candidate of [cfg.safe,...manifest.safeOwners,user])if((await read(aero,'function balanceOf(address) view returns(uint256)',[candidate]))>=100n*unit){aeroSource=candidate;break;}
 assert(aeroSource,'A funded public AERO holder is required');await imp(aeroSource);
 await send(aeroSource,aero,'function transfer(address,uint256) returns(bool)',[registry.legacy.harvester,100n*unit]);await send(cfg.keeper,registry.legacy.harvester,'function processAndDistribute(address[])',[[aero]]);
 record('actual harvester distributes locally supplied USDC and AERO into the 5 November legacy epoch');
 const snapshot=()=>client.request({method:'evm_snapshot'}),revert=async id=>{const height=await client.getBlockNumber({cacheTime:0});assert.equal(await client.request({method:'evm_revert',params:[id]}),true);const restored=await client.getBlockNumber({cacheTime:0});if(height>=restored)await client.request({method:'anvil_mine',params:[toHex(height-restored+2n),'0x0']});memory.clear();receiptReads.reset();};
 for(const flow of ['claim','claim+sweep','claim+compound']){
  console.log('Checking actual frontend flow:',flow);
  const at=await snapshot(),beforeXi=await read(core,'function balanceOf(address) view returns(uint256)',[user]);
  try{
  const usdcClaim=await claim(epoch,USDC,6),aeroClaim=await claim(epoch,aero,18);let result;
  if(flow!=='claim'){
   const mode=flow==='claim+sweep'?'USDC':'stake';let preview;for(let attempt=1;attempt<=3;attempt++){preview=await sweep.buildSweepPreview(uiClient,boot,user,[{token:aero,symbol:'AERO',decimals:18,amount:aeroClaim}],mode,100);quoteAttempts.push({flow,attempt,skipped:preview.skipped.map(r=>r.reason)});if(!preview.skipped.length)break;console.log('Preflight unavailable, rechecking actual route:',flow,attempt);}
   assert.equal(preview.skipped.length,0,JSON.stringify(preview.skipped,(_,v)=>typeof v==='bigint'?v.toString():v));assert.equal(preview.inputs.length,1);
   result=await session.walletWorkflow(user,async()=>sweep.runSweep(await context(),preview),client);assert(result.hashes.length>0);assert.equal(result.skipped.length,0);if(flow==='claim+compound')assert(result.staked>0n,'Compound must reach actual legacy staking');else assert(result.outputAmount>0n);
  }
  const principal=await read(legacy,'function balanceOf(address) view returns(uint256)',[user]);await migrate('legacyWithdraw',principal);assert.equal(await read(legacy,'function balanceOf(address) view returns(uint256)',[user]),0n);assert.equal(await read(core,'function balanceOf(address) view returns(uint256)',[user]),beforeXi+principal);
  assert.equal(await read(legacy,'function previewClaim(address,address,uint256) view returns(uint256)',[user,USDC,epoch]),0n);
  record(flow+' → full direct unstake → reviewed xiAERO stake executes through the actual frontend transaction functions');
  }catch(error){failures.push({flow,error:error.shortMessage??error.message});console.log('FAIL:',flow,(error.shortMessage??error.message).slice(0,900));}finally{await revert(at);}
 }
 {
  console.log('Checking full AutoVault migration and delayed processing');
  const at=await snapshot(),shares=await read(oldAuto,'function sharesOf(address) view returns(uint256)',[user]);
  const legacyEntitlement=await read(legacy,'function previewClaim(address,address,uint256) view returns(uint256)',[oldAuto,USDC,epoch]);assert(legacyEntitlement>0n);
  const oldSnapshot=await read(oldAuto,'function balanceAtEpochStart(address,uint256) view returns(uint256)',[user,epoch]);assert(oldSnapshot>0n);
  await migrate('oldAutoWithdraw',shares);assert.equal(await read(oldAuto,'function sharesOf(address) view returns(uint256)',[user]),0n);
  assert.equal(await read(oldAuto,'function balanceAtEpochStart(address,uint256) view returns(uint256)',[user,epoch]),oldSnapshot);
  assert.equal(await read(legacy,'function previewClaim(address,address,uint256) view returns(uint256)',[oldAuto,USDC,epoch]),legacyEntitlement);
  await advance('2026-11-12T00:02:00Z');assert.equal(await read(oldAuto,'function hasRole(bytes32,address) view returns(bool)',[keccak256(stringToHex('KEEPER_ROLE')),cfg.keeper]),true);
  await send(cfg.keeper,oldAuto,'function harvest(uint256,address[],(uint8,address,address,bool,uint256,uint256,uint256,uint16,bytes,bool,bytes,uint256,uint256,uint256)[],uint256,bool)',[epoch,[USDC],[],0n,true]);
  const [amounts,total]=await read(oldAuto,'function previewUSDCMany(address,uint256[]) view returns(uint256[],uint256)',[user,[epoch]]);assert(total>0n);const cashBefore=await read(USDC,'function balanceOf(address) view returns(uint256)',[user]);
  await action({kind:'oldAutoClaim',amount:total,epochs:[epoch],title:'Claim delayed AutoVault USDC',description:'Old reward retained after migration',source:'Old AutoVault',target:'Wallet',approval:false,tokenSymbol:'USDC',tokenDecimals:6});
  assert.equal((await read(USDC,'function balanceOf(address) view returns(uint256)',[user]))-cashBefore,total);assert.equal((await read(oldAuto,'function previewUSDCMany(address,uint256[]) view returns(uint256[],uint256)',[user,[epoch]]))[1],0n);
  record('full real AutoVault withdrawal → xiAERO migration preserves and pays USDC processed a week after the holder exited');await revert(at);
 }
 {
  const at=await snapshot();await send(cfg.safe,core,'function pause()');const count=sent.length;
  await assert.rejects(()=>migrate('legacyWithdraw',unit),/not open/);assert.equal(sent.length,count);
  await action({kind:'legacyWithdraw',amount:unit,title:'Ordinary exit',description:'Independent legacy withdrawal',source:'Legacy',target:'Wallet',approval:false});assert.equal(sent.length,count+1);record('paused new entry blocks migration before a wallet write while ordinary legacy withdrawal remains available');await revert(at);
 }
 {
  const at=await snapshot(),cashBefore=await read(iAERO,'function balanceOf(address) view returns(uint256)',[user]);
  const isolated={...uiClient,getBytecode:async request=>{if([converter,deployment.policy,deployment.oracle].some(address=>address.toLowerCase()===request.address.toLowerCase()))throw Error('Synthetic peripheral unavailable');return uiClient.getBytecode(request);}};
  const isolatedContext=async()=>({...await context(),client:isolated});
  const shares=await read(vault,'function balanceOf(address) view returns(uint256)',[user]);assert(shares>0n);
  const receipts=(await read(vault,'function previewRedeem(uint256) view returns(uint256,uint256)',[shares]))[0];assert(receipts>0n);
  for(const [kind,amount] of [['compoundRedeem',shares],['withdraw',receipts]]){
   const review=await xi.reviewXi(isolated,deployment,user,kind,amount),send=await api.createGuardedSender(await isolatedContext());await session.walletWorkflow(user,()=>xi.executeXi(isolated,review,send,()=>true),uiClient);
  }
  assert.equal(await read(vault,'function balanceOf(address) view returns(uint256)',[user]),0n);assert.equal((await read(iAERO,'function balanceOf(address) view returns(uint256)',[user]))-cashBefore,receipts);
  const beforeEntry=sent.length;await assert.rejects(()=>xi.reviewXi(isolated,deployment,user,'stake',unit),/peripheral unavailable/);assert.equal(sent.length,beforeEntry);
  record('real aXiAERO redemption and xiAERO withdrawal survive peripheral RPC failures while new entry still requires the full proof');await revert(at);
 }
 // Real USDC transfers and permissionless surplus syncing create a funded
 // basket. No token storage or oracle data is overridden for these scenarios.
 for(const scenario of ['cash ceiling','USDC balance','cash cushion']){
  const at=await snapshot();
  try{
   const cushion=scenario==='cash cushion';
   await action({kind:'legacyWithdraw',amount:cushion?2n*unit:unit,title:'Fork contribution fixture',description:'Withdraw actual legacy principal for a local contribution test',source:'Legacy',target:'Wallet',approval:false});
   if(cushion)await stake(unit);
   await send(donor,USDC,'function transfer(address,uint256) returns(bool)',[user,10n*1000000n]);
   const reviewBeforeFunding=scenario==='cash ceiling'?await xi.reviewXi(uiClient,deployment,user,'compoundDeposit',unit):undefined;
   await send(donor,USDC,'function transfer(address,uint256) returns(bool)',[core,1000000n]);
   await send(cfg.keeper,core,'function syncSurplus() returns(uint256)');
   await client.request({method:'evm_increaseTime',params:[10]});await client.request({method:'evm_mine'});
   if(cushion){const finish=await read(core,'function periodFinish() view returns(uint256)'),now=(await client.getBlock()).timestamp;if(finish>=now){await client.request({method:'evm_increaseTime',params:[Number(finish-now+1n)]});await client.request({method:'evm_mine'});}}
   const review=reviewBeforeFunding??await xi.reviewXi(uiClient,deployment,user,'compoundDeposit',unit,cushion?'xi':'iaero');
   const required=await read(vault,'function previewWrapUSDC(uint256) view returns(uint256)',[unit]);assert(required>0n);
   const cash=await read(USDC,'function balanceOf(address) view returns(uint256)',[user]);
   if(scenario==='USDC balance')await send(user,USDC,'function transfer(address,uint256) returns(bool)',[donor,cash]);
   if(cushion){const keep=(required+review.cash)/2n;assert(keep>=required&&keep<review.cash&&cash>keep);await send(user,USDC,'function transfer(address,uint256) returns(bool)',[donor,cash-keep]);}
   const liquidBefore=await read(iAERO,'function balanceOf(address) view returns(uint256)',[user]),xiBefore=await read(core,'function balanceOf(address) view returns(uint256)',[user]),sharesBefore=await read(vault,'function balanceOf(address) view returns(uint256)',[user]),cashBefore=await read(USDC,'function balanceOf(address) view returns(uint256)',[user]),count=sent.length;
   const guardedSend=await api.createGuardedSender(await context());
   if(cushion){
    await xi.executeXi(uiClient,review,guardedSend,()=>true);
    assert.equal(await read(iAERO,'function balanceOf(address) view returns(uint256)',[user]),liquidBefore);
    assert.equal(await read(core,'function balanceOf(address) view returns(uint256)',[user]),xiBefore-unit);
    assert.equal(await read(vault,'function balanceOf(address) view returns(uint256)',[user]),sharesBefore+review.minimum);
    assert.equal(cashBefore-(await read(USDC,'function balanceOf(address) view returns(uint256)',[user])),required);
    record('actual aXiAERO wrapping succeeds with USDC below its reviewed ceiling but enough for the real contribution');
    const claim=async kind=>xi.executeXi(uiClient,await xi.reviewXi(uiClient,deployment,user,kind,0n),await api.createGuardedSender(await context()),()=>true);
    const earned=await read(core,'function earned(address) view returns(uint256)',[user]);assert(earned>0n);
    const directCashBefore=await read(USDC,'function balanceOf(address) view returns(uint256)',[user]);await claim('claim');
    assert.equal((await read(USDC,'function balanceOf(address) view returns(uint256)',[user]))-directCashBefore,earned);assert.equal(await read(core,'function earned(address) view returns(uint256)',[user]),0n);
    record('actual frontend xiAERO reward claim pays the funded positive USDC entitlement exactly once');
    const allShares=await read(vault,'function balanceOf(address) view returns(uint256)',[user]),[returned,credit]=await read(vault,'function previewRedeem(uint256) view returns(uint256,uint256)',[allShares]);assert(returned>0n&&credit>0n);
    const reserveCashBefore=await read(USDC,'function balanceOf(address) view returns(uint256)',[user]);
    await xi.executeXi(uiClient,await xi.reviewXi(uiClient,deployment,user,'compoundRedeem',allShares),await api.createGuardedSender(await context()),()=>true);
    assert.equal(await read(USDC,'function balanceOf(address) view returns(uint256)',[user]),reserveCashBefore);assert.equal(await read(vault,'function claimableUSDC(address) view returns(uint256)',[user]),credit);
    await claim('exitCash');assert.equal((await read(USDC,'function balanceOf(address) view returns(uint256)',[user]))-reserveCashBefore,credit);assert.equal(await read(vault,'function claimableUSDC(address) view returns(uint256)',[user]),0n);
    record('actual frontend redemption reserves funded basket USDC and its separate claim harvests and pays that positive credit');
    const exitPrincipalBefore=await read(iAERO,'function balanceOf(address) view returns(uint256)',[user]);
    await xi.executeXi(uiClient,await xi.reviewXi(uiClient,deployment,user,'withdraw',returned),await api.createGuardedSender(await context()),()=>true);
    assert.equal((await read(iAERO,'function balanceOf(address) view returns(uint256)',[user]))-exitPrincipalBefore,returned);assert.equal(await read(vault,'function balanceOf(address) view returns(uint256)',[user]),0n);assert.equal(await read(core,'function balanceOf(address) view returns(uint256)',[user]),0n);
    record('actual funded claim and redemption cycle returns all new-pool principal without sacrificing rewards');
   }else{
    await assert.rejects(()=>xi.executeXi(uiClient,review,guardedSend,()=>true),scenario==='cash ceiling'?/contribution changed/:/below the required contribution/);
    assert.equal(sent.length,count);assert.equal(await read(iAERO,'function balanceOf(address) view returns(uint256)',[user]),liquidBefore);assert.equal(await read(core,'function balanceOf(address) view returns(uint256)',[user]),xiBefore);
    record('actual funded compounding '+scenario+' change refuses all user writes before moving principal');
   }
  }finally{await revert(at);}
 }
 for(const [address,code] of originalCode)assert.equal(await client.getCode({address}),code);record('all six deployed contract runtimes remain unchanged');
 const result={status:failures.length?'FAIL':'PASS',failures,quoteAttempts,scope:'ACTUAL_FRONTEND_TRANSACTION_FUNCTIONS_ON_LOCAL_BASE_FORK',forkBlock:manifest.block,openingLocalTransaction:opening.transactionHash,checks,oldAutoBacking:backing,frontendWalletRequests:sent.length,transactions,productionBroadcast:false,tokenBalanceOverrides:false,contractCodeOverrides:false,limitations:['This exercises the frontend transaction functions; browser rendering and modal navigation are checked separately with mocked RPC.','USDC and AERO are funded through real local token transfers, not upstream fee/bribe claims.','Opening and compounding entry use genuine feeds at real fork time; claim/migration accounting then uses explicit future clock advances. No future feeds are fabricated.','The aggregator quote endpoint deliberately returns no route; native Aero quotes, swaps, approvals and receipts use actual deployed fork contracts.','One existing holder with both direct legacy stake and old AutoVault shares is sampled; this is not an exhaustive liability census.','Safe owners, keeper, holder and funded donors are impersonated only on local Anvil.','The independent-exit scenario injects peripheral RPC failures; its redemption and withdrawal still use actual deployed contracts and receipts.']};
 await writeFile(resolve(out,'RESULT.json'),JSON.stringify(result,(_,v)=>typeof v==='bigint'?v.toString():v,2)+'\n');console.log(JSON.stringify({status:result.status,checks:checks.length,walletRequests:sent.length,failures}));if(failures.length)process.exitCode=1;
}finally{clearInterval(mining);globalThis.fetch=realFetch;await vite.close();}
