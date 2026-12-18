import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createServer} from 'vite';
import {createPublicClient,http,parseAbi,encodeFunctionData,decodeEventLog,keccak256,toHex,maxUint256} from 'viem';
import {base} from 'viem/chains';

const root=resolve('..'),packet=resolve(root,'evidence/build/oracle-freshness');
const cfg=JSON.parse(await readFile(resolve(root,'ops/oracle-freshness.base.json'),'utf8'));
const manifest=JSON.parse(await readFile(resolve(packet,'manifest.json'),'utf8'));
const safeTx=JSON.parse(await readFile(resolve(packet,'safe-transaction.json'),'utf8'));
for(const [name,expected] of Object.entries(manifest.artifacts)){
  const artifact=JSON.parse(await readFile(resolve(root,`contracts/out/${name}.sol/${name}.json`),'utf8'));
  assert.equal(keccak256(artifact.bytecode.object),expected.creationCodeHash,`${name} compiled creation code changed`);
}
const registry=JSON.parse(await readFile('config/base.registry.json','utf8'));
const originalDeployment=JSON.parse(await readFile('public/xiaero-config.json','utf8'));
const url='http://127.0.0.1:18570';assert.equal(new URL(url).hostname,'127.0.0.1');
const client=createPublicClient({chain:base,transport:http(url,{retryCount:0,timeout:300000}),cacheTime:0,pollingInterval:100,ccipRead:false});
assert.match(await client.request({method:'web3_clientVersion'}),/anvil\/v1\.9/i);
assert.equal(await client.getChainId(),8453);
assert.equal((await client.getBlock()).hash,manifest.block.hash,'Use a fresh fork at the packet reference block');
const out=resolve('artifacts/oracle-replacement-fork');await mkdir(out,{recursive:true});
const core=cfg.previousContracts.StakedIAERO.address,oldVault=cfg.previousContracts.CompoundingVault.address;
const converter=cfg.previousContracts.RewardConverter.address,oldFeed=cfg.previousContracts.AeroIAEROTwapFeed.address;
const feed=manifest.contracts.AeroIAEROChainlinkFreshTwapFeed.address;
const pair=manifest.contracts.PairPriceOracle.address,vault=manifest.contracts.CompoundingVault.address;
const user='0x0682f4ee106d167ca46ed015918e83f6f4e5b571',donor='0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb';
const iaero=cfg.addresses.iAERO,usdc=cfg.addresses.USDC,unit=10n**18n;
const checks=[],transactions=[],walletRequests=[],observations={};
const serialize=value=>JSON.stringify(value,(_,v)=>typeof v==='bigint'?v.toString():v,2)+'\n';
const read=(address,s,args=[])=>client.readContract({address,abi:parseAbi([s]),functionName:s.match(/^function (\w+)/)[1],args});
const balance=(address,account)=>read(address,'function balanceOf(address) view returns(uint256)',[account]);
const record=name=>{checks.push({name,status:'PASS'});console.log('PASS:',name);};
let feeSequence=0n;
const fees=async()=>{const block=await client.getBlock(),priority=1000000n+(++feeSequence);return {maxPriorityFeePerGas:toHex(priority),maxFeePerGas:toHex(2n*block.baseFeePerGas+priority)};};
const receipt=async hash=>{
  for(let attempt=0;attempt<600;attempt++){
    try{const r=await client.getTransactionReceipt({hash});assert.equal((await client.getBlock({blockNumber:r.blockNumber})).hash,r.blockHash);return r;}
    catch(e){if(e.name!=='TransactionReceiptNotFoundError'||attempt===599)throw e;await new Promise(resolve=>setTimeout(resolve,100));}
  }
};
const send=async(from,to,s,args=[],success=true)=>{
  const hash=await client.request({method:'eth_sendTransaction',params:[{from,to,data:encodeFunctionData({abi:parseAbi([s]),functionName:s.match(/^function (\w+)/)[1],args}),gas:toHex(16000000n),...await fees()}]});
  const r=await receipt(hash);assert.equal(r.status,success?'success':'reverted',s);
  transactions.push({hash,to,functionName:s.match(/^function (\w+)/)[1],status:r.status,blockNumber:r.blockNumber});return r;
};
const impersonate=async account=>{await client.request({method:'anvil_impersonateAccount',params:[account]});await client.request({method:'anvil_setBalance',params:[account,toHex(10n**18n)]});};
const snapshot=()=>client.request({method:'evm_snapshot'});
const restore=async id=>assert.equal(await client.request({method:'evm_revert',params:[id]}),true);
const mineAt=async timestamp=>{await client.request({method:'evm_setNextBlockTimestamp',params:[Number(timestamp)]});await client.request({method:'evm_mine'});};
const fields=['to','value','data','operation','safeTxGas','baseGas','gasPrice','gasToken','refundReceiver','nonce'];
const typedArgs=fields.map(k=>['to','data','gasToken','refundReceiver'].includes(k)?safeTx[k]:BigInt(safeTx[k]));
const signatureOwners=manifest.owners.slice(0,3).sort((a,b)=>a.toLowerCase().localeCompare(b.toLowerCase()));
const signatures='0x'+signatureOwners.map(a=>'00'.repeat(12)+a.slice(2)+'00'.repeat(32)+'01').join('');
const execute=success=>send(signatureOwners[0],cfg.owner,'function execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes) returns(bool)',[...typedArgs.slice(0,-1),signatures],success);
const assertRefused=async()=>{
  await execute(false);
  assert.equal(await read(cfg.owner,'function nonce() view returns(uint256)'),BigInt(manifest.safeNonce));
  assert.equal(await read(oldVault,'function paused() view returns(bool)'),false);
  for(const c of Object.values(manifest.contracts))assert.equal((await client.getCode({address:c.address}))??'0x','0x');
};
let vite,mining;
try{
  for(const previous of Object.values(cfg.previousContracts))assert.equal(keccak256(await client.getCode({address:previous.address})),previous.runtimeCodeHash);
  await assert.rejects(()=>read(oldFeed,'function latestRoundData() view returns(uint80,int256,uint256,uint256,uint80)'));
  const poolState=await read(cfg.addresses.pool,'function slot0() view returns(uint160,int24,uint16,uint16,uint16,bool)');
  const observation=await read(cfg.addresses.pool,'function observations(uint256) view returns(uint32,int56,uint160,bool)',[BigInt(poolState[2])]);
  const aeroRound=await read(cfg.addresses.aeroFeed,'function latestRoundData() view returns(uint80,int256,uint256,uint256,uint80)');
  const start=await client.getBlock();assert(start.timestamp-aeroRound[3]<86400n);assert(start.timestamp-BigInt(observation[0])>86400n);
  const nativeObservation=await read(cfg.addresses.pool,'function observe(uint32[]) view returns(int56[],uint160[])',[[1800,0]]);assert.equal(nativeObservation[0].length,2);
  observations.before={poolObservation:observation,aeroRound,poolAgeSeconds:start.timestamp-BigInt(observation[0]),aeroRoundAgeSeconds:start.timestamp-aeroRound[3]};
  record('Live failure reproduced: old adapter rejects a 24h-old pool despite a fresh Chainlink round and valid native TWAP');
  assert.equal(await read(cfg.owner,'function getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256) view returns(bytes32)',typedArgs),safeTx.safeTxHash);
  for(const owner of signatureOwners){await impersonate(owner);await send(owner,cfg.owner,'function approveHash(bytes32)',[safeTx.safeTxHash]);}
  for(const account of [cfg.owner,cfg.keeper,user,donor])await impersonate(account);
  const approved=snapshot();const approvedId=await approved;

  await send(user,registry.legacy.epochDistributor,'function unstake(uint256)',[unit]);
  await send(user,iaero,'function approve(address,uint256) returns(bool)',[core,unit]);
  await send(user,core,'function stake(uint256)',[unit]);
  await send(user,core,'function approve(address,uint256) returns(bool)',[oldVault,unit]);
  await send(user,oldVault,'function wrap(uint256,uint256,uint256,address) returns(uint256)',[unit,0n,0n,user]);
  await assertRefused();assert((await balance(oldVault,user))>0n);
  record('Exact Safe batch atomically refuses an old-vault deposit and rolls back its pause, deployments and nonce');
  await send(donor,usdc,'function transfer(address,uint256) returns(bool)',[core,1000000n]);
  await send(user,core,'function syncSurplus() returns(uint256)');
  await mineAt((await client.getBlock()).timestamp+3600n);
  await send(user,oldVault,'function redeem(uint256,uint256,uint256,address) returns(uint256,uint256)',[await balance(oldVault,user),0n,0n,user]);
  assert.equal(await read(oldVault,'function totalSupply() view returns(uint256)'),0n);assert((await read(oldVault,'function reservedUSDC() view returns(uint256)'))>0n);
  await assertRefused();
  record('Exact Safe batch also refuses unpaid USDC credits after all old shares are redeemed');
  await restore(approvedId);
  const execution=await execute(true);
  const events=execution.logs.filter(l=>l.address.toLowerCase()===cfg.owner.toLowerCase()).flatMap(l=>{try{return[decodeEventLog({abi:parseAbi(['event ExecutionSuccess(bytes32 indexed txHash,uint256 payment)','event ExecutionFailure(bytes32 indexed txHash,uint256 payment)']),data:l.data,topics:l.topics})];}catch{return[];}});
  assert(events.some(e=>e.eventName==='ExecutionSuccess'&&e.args.txHash===safeTx.safeTxHash));assert(!events.some(e=>e.eventName==='ExecutionFailure'));
  observations.executionGasUsed=execution.gasUsed;
  assert.equal(await read(cfg.owner,'function nonce() view returns(uint256)'),BigInt(manifest.safeNonce)+1n);
  record('Exact seven-call replacement Safe envelope executes successfully with three local owner approvals');
  const runtime={};for(const [name,c] of Object.entries(manifest.contracts)){const code=await client.getCode({address:c.address});assert(code);runtime[name]={address:c.address,runtimeCodeHash:keccak256(code)};}
  const deployment={...originalDeployment,vault,oracle:pair,codeHashes:{...originalDeployment.codeHashes,vault:runtime.CompoundingVault.runtimeCodeHash,oracle:runtime.PairPriceOracle.runtimeCodeHash}};
  await writeFile(resolve(out,'candidate-deployment.json'),serialize(deployment));await writeFile(resolve(out,'runtime-code-hashes.json'),serialize(runtime));
  assert.equal(await read(oldVault,'function paused() view returns(bool)'),true);
  assert.equal(await read(vault,'function paused() view returns(bool)'),false);
  assert.equal(await read(vault,'function bootstrap() view returns(bool)'),false);
  assert.equal(await read(vault,'function keepers(address) view returns(bool)',[cfg.keeper]),true);
  assert.equal((await read(vault,'function stream() view returns(address)')).toLowerCase(),core.toLowerCase());
  assert.equal((await read(vault,'function underlyingOracle() view returns(address)')).toLowerCase(),pair.toLowerCase());
  assert.equal((await read(pair,'function iaeroUSD() view returns(address)')).toLowerCase(),feed.toLowerCase());
  record('New vault uses the existing xiAERO core/policy, the replacement oracle, the existing keeper and a sealed bootstrap');
  const round=await read(feed,'function latestRoundData() view returns(uint80,int256,uint256,uint256,uint80)');assert.equal(round[3],aeroRound[3]);assert(round[1]>0n);
  const poolStill=await read(cfg.addresses.pool,'function observations(uint256) view returns(uint32,int56,uint160,bool)',[BigInt(poolState[2])]);assert.deepEqual(poolStill,observation);
  const isToken0=await read(feed,'function iaeroIsToken0() view returns(bool)');
  const delta=nativeObservation[0][1]-nativeObservation[0][0],window=1800n;
  let tick=delta/window;const rem=delta%window;
  if(isToken0){if(rem<0n)tick--;}else{if(rem>0n)tick++;tick=-tick;}
  const magnitude=tick<0n?-tick:tick;
  const ratio=tick>=0n?10001n**magnitude*unit/(10000n**magnitude):10000n**magnitude*unit/(10001n**magnitude);
  const expected=ratio*aeroRound[1]/unit;assert(round[1]<=expected&&expected-round[1]<=1n);
  const usdcRound=await read(cfg.addresses.usdcFeed,'function latestRoundData() view returns(uint80,int256,uint256,uint256,uint80)');
  assert.equal(await read(pair,'function updatedAt() view returns(uint256)'),aeroRound[3]<usdcRound[3]?aeroRound[3]:usdcRound[3]);
  observations.after={round,expectedPrice8:expected,pairPrice24:await read(pair,'function price() view returns(uint256)'),runtime};
  record('Replacement prices the unchanged quiet pool from its genuine TWAP and uses actual Chainlink round freshness without a trade');
  assert.equal(await read(converter,'function paused() view returns(bool)'),true);
  assert.equal((await read(cfg.addresses.harvester,'function stakingDistributor() view returns(address)')).toLowerCase(),registry.legacy.epochDistributor.toLowerCase());
  assert.equal(await read(core,'function paused() view returns(bool)'),false);
  assert.equal(await read(cfg.owner,'function getThreshold() view returns(uint256)'),3n);
  assert.deepEqual(await read(cfg.owner,'function getOwners() view returns(address[])'),manifest.owners);
  record('Converter pause, legacy harvest destination and existing xiAERO runtime remain unchanged');
  const freshPostExecution=await snapshot();

  const memory=new Map();globalThis.window={localStorage:{getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)},dispatchEvent:()=>true};
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{locks:{request:async(_n,_o,run)=>run({name:'local-fork-only'})}}});
  const realFetch=globalThis.fetch;globalThis.fetch=(input,options)=>{const target=typeof input==='string'?input:input?.url??String(input);assert.equal(new URL(target).origin,url,'Only loopback Anvil HTTP is allowed');return realFetch(input,options);};
  vite=await createServer({configFile:false,resolve:{alias:{'@':resolve('src/restored')}},optimizeDeps:{noDiscovery:true,include:[]},server:{middlewareMode:true,hmr:false},appType:'custom'});
  mining=setInterval(()=>{void client.request({method:'evm_mine'}).catch(()=>{});},1000);mining.unref();
  const api=await vite.ssrLoadModule('/src/live/client.ts'),xi=await vite.ssrLoadModule('/src/live/xiaero-client.ts'),session=await vite.ssrLoadModule('/src/live/session.ts');
  const reads=(await vite.ssrLoadModule('/src/live/receipt-read-client.ts')).receiptReadClient(client),uiClient=reads.client;
  const contracts={};for(const [name,address] of Object.entries({multicall3:registry.sweep.multicall3,factoryRegistry:registry.sweep.factoryRegistry,metarouter:registry.sweep.metarouter,metaquoter:registry.sweep.metaquoter})){const code=await client.getCode({address});assert(code);contracts[name]={address,deployed:true,codeHash:keccak256(code)};}
  const boot={registry,tokenFilter:JSON.parse(await readFile('config/spam-tokens.base.json','utf8')),sweepReady:true,marketRouteReady:true,aeroCompoundReady:true,legacyReady:true,legacyPaused:false,oldAutoReady:true,newStackReady:false,newStackReason:'Separate xiAERO manifest',contracts,metrics:{},snapshot:{independentProviders:1}};
  const provider={request:async({method,params})=>{if(method==='eth_accounts')return[user];if(method==='eth_chainId')return'0x2105';assert.equal(method,'eth_sendTransaction');const r=params[0];assert.equal(r.from.toLowerCase(),user.toLowerCase());const hash=await client.request({method,params:[{...r,gas:r.gas??toHex(12000000n),...await fees()}]});walletRequests.push({hash,to:r.to,data:r.data});return hash;}};
  const context=async()=>({client:uiClient,provider,state:{boot,address:user,chainId:8453,known:{iaero:true,legacyStake:true},legacyPaused:false,legacyReceipts:await balance(registry.legacy.stiAERO,user),oldAutoEpochs:[],wallets:[],rewards:[],errors:[]},onBroadcast:()=>{},onConfirmed:()=>{},canContinue:()=>true});
  const executeXi=async(kind,amount=0n)=>{const review=await xi.reviewXi(uiClient,deployment,user,kind,amount);return session.walletWorkflow(user,async()=>xi.executeXi(uiClient,review,await api.createGuardedSender(await context()),()=>true),client);};
  const initialPrincipal=await balance(iaero,user);
  await session.walletWorkflow(user,async()=>api.executeLiveAction({...await context(),action:{kind:'legacyWithdraw',amount:10n*unit,title:'Oracle replacement fork principal',description:'Withdraw real legacy principal',source:'Legacy',target:'Wallet',approval:false,migrationDeployment:deployment}}),client);
  await executeXi('compoundDeposit',10n*unit);
  assert.equal(await balance(vault,user),10n*unit);assert.equal(await balance(core,vault),10n*unit);assert.equal(await balance(iaero,user),initialPrincipal);
  record('Actual frontend migrates real legacy iAERO into the replacement aXiAERO vault while the pool observation remains over 24 hours old');

  await send(donor,usdc,'function transfer(address,uint256) returns(bool)',[core,300000000n]);
  await send(user,core,'function syncSurplus() returns(uint256)');
  await mineAt((await client.getBlock()).timestamp+3600n);
  const earned=await read(core,'function earned(address) view returns(uint256)',[vault]);assert(earned>1000000n);
  await send(cfg.keeper,vault,'function harvestUSDC() returns(uint256)');
  assert((await balance(usdc,vault))>=earned);
  record('Replacement vault harvests positive streamed USDC from the unchanged deployed xiAERO core');
  const quotes=await vite.ssrLoadModule(resolve(root,'keeper/src/quotes.ts'));
  const candidates=await quotes.quoteCandidates({client,boot,input:usdc,output:iaero,amount:1000000n,holder:vault,keeper:cfg.keeper,slippageBps:100,quoteUrl:'http://127.0.0.1:1/unavailable',fetcher:async()=>new Response('{}',{status:422})});
  const quote=candidates.candidates.find(q=>q.venue==='Aero');assert(quote,JSON.stringify(candidates.errors));
  const before=await read(vault,'function accountedReceipts() view returns(uint256)');
  await send(cfg.keeper,vault,'function compound(uint256,uint256,uint256,(address target,bytes data,uint256 deadline)) returns(uint256)',[1000000n,0n,200n,quote.route]);
  const receipts=await read(vault,'function accountedReceipts() view returns(uint256)');assert(receipts>before);assert.equal(await balance(core,vault),receipts);
  assert.equal(await read(vault,'function totalCompoundedUSDC() view returns(uint256)'),1000000n);assert.equal(await balance(vault,user),10n*unit);
  observations.compound={spentUSDC:'1000000',addedReceipts:receipts-before,route:quote.route.target,quote:quote.quoted};
  record('Existing keeper and real native Aero route compound USDC into additional iAERO/xiAERO backing with oracle and slippage checks enabled');

  await mineAt((await client.getBlock()).timestamp+2n*86400n);
  await assert.rejects(()=>read(feed,'function latestRoundData() view returns(uint80,int256,uint256,uint256,uint80)'));
  await assert.rejects(()=>read(vault,'function price() view returns(uint256)'));
  record('A genuinely stale Chainlink round still refuses pricing after time advances');
  const shares=await balance(vault,user),expectedExit=await read(vault,'function previewRedeem(uint256) view returns(uint256,uint256)',[shares]);
  await executeXi('compoundRedeem',shares);assert.equal(await balance(vault,user),0n);assert.equal(await balance(core,user),expectedExit[0]);
  const credit=await read(vault,'function claimableUSDC(address) view returns(uint256)',[user]);assert(credit>0n);
  const cashBefore=await balance(usdc,user);await executeXi('exitCash');assert.equal((await balance(usdc,user))-cashBefore,credit);assert.equal(await read(vault,'function claimableUSDC(address) view returns(uint256)',[user]),0n);
  await executeXi('withdraw',await balance(core,user));assert.equal(await balance(core,user),0n);assert.equal(await balance(iaero,user),initialPrincipal+expectedExit[0]);
  record('Actual frontend independently redeems all shares, claims reserved USDC and recovers principal plus compounded yield even after the oracle becomes stale');
  for(const c of Object.values(cfg.previousContracts))assert.equal(keccak256(await client.getCode({address:c.address})),c.runtimeCodeHash);
  record('All six existing deployed contract runtimes remain unchanged throughout replacement and recovery');
  clearInterval(mining);mining=undefined;
  await restore(freshPostExecution);
  const result={status:'PASS',checkedAtUTC:new Date().toISOString(),packetSourceCommit:manifest.sourceCommit,safeTxHash:safeTx.safeTxHash,domainHash:safeTx.domainHash,messageHash:safeTx.messageHash,forkBlock:manifest.block,checks,observations,runtime,deployment,walletRequests,transactions,productionBroadcast:false,tokenStorageOverrides:false,contractCodeOverrides:false,limits:['Only disposable loopback Anvil receives transactions; Safe owners, keeper, holder and donor are impersonated locally.','Positive freshness and entry use actual Chainlink rounds and real pool history at the reference block. No price feed answer or timestamp is overwritten.','Week-long quiet periods and normal peg changes are covered by separate unit tests; the actual Base pool is over 24 hours quiet at the fork block.','Reward funding uses actual local USDC transfers and permissionless surplus syncing; upstream weekly harvest and bridge delivery are outside this check.','The 0x quote branch intentionally returns unavailable; compounding uses actual native pool quotes, contracts and swaps.']};
  await writeFile(resolve(out,'RESULT.json'),serialize(result));console.log(serialize({status:'PASS',checks:checks.length,walletRequests:walletRequests.length,safeTxHash:safeTx.safeTxHash,runtime}));
}catch(error){await writeFile(resolve(out,'RESULT.json'),serialize({status:'FAIL',error:error.stack,checks,transactions,walletRequests,observations,productionBroadcast:false}));throw error;}
finally{if(mining)clearInterval(mining);if(vite)await vite.close();}
