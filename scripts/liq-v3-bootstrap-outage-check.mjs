// Exercise the ordinary App -> LiveProvider -> dispatcher -> guarded wallet path.
// Only Playwright's synthetic wallet and RPC responses are used. No real wallet
// or remote RPC is connected, and no transaction leaves this browser test.
import {chromium} from 'playwright-core';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {parseAbi,toFunctionSelector,decodeFunctionData,encodeFunctionResult} from 'viem';
const origin=process.env.LIQ_PREVIEW_ORIGIN??'http://127.0.0.1:4395';
const out=resolve('../checks/bootstrap-outage-browser');await mkdir(out,{recursive:true});
const runtime=JSON.parse(await readFile('test/fixtures/liq-v3-runtime.json','utf8')),d=runtime.deployment;
const user='0x'+'11'.repeat(20),blockHash='0x'+'cd'.repeat(32),E=10n**18n;
const abi=parseAbi([
 'function stakingToken() view returns(address)','function rewardToken() view returns(address)','function LOCK_PERIOD() view returns(uint256)',
 'function balanceOf(address) view returns(uint256)','function unlockTime(address) view returns(uint256)','function earned(address) view returns(uint256)','function totalStaked() view returns(uint256)','function paused() view returns(bool)',
 'function owner() view returns(address)','function pendingOwner() view returns(address)','function staking() view returns(address)','function USDC() view returns(address)','function WETH() view returns(address)','function swapPolicy() view returns(address)','function bootstrap() view returns(bool)','function requireOracle() view returns(bool)','function retiredReserve() view returns(address)','function converter() view returns(address)','function harvester() view returns(address)','function treasury() view returns(address)','function liqReserve() view returns(address)','function treasuryDistributor() view returns(address)','function allowedFunders(address) view returns(bool)','function keepers(address) view returns(bool)','function allowed(address,bytes4) view returns(bool)','function rewardNotifiers(address) view returns(bool)',
 'function withdraw(uint256)','function getReward()'
]);
const signatures=new Map(abi.map(fn=>[toFunctionSelector(fn),fn]));
const checks=[],errors=[],walletCalls=[],rpcCalls=[];let bootstrapFailures=0,stake=10n*E,earned=3_000_000n;
const txs=new Map(),hex=n=>'0x'+BigInt(n).toString(16);
function rpc(call){
 rpcCalls.push(call.method);let result;
 const params=call.params??[];
 if(call.method==='eth_chainId')result='0x2105';
 else if(call.method==='eth_blockNumber')result='0x64';
 else if(call.method==='eth_getBlockByNumber')result={number:'0x64',hash:blockHash,parentHash:'0x'+'ab'.repeat(32),timestamp:hex(Math.floor(Date.now()/1000)),transactions:[],baseFeePerGas:'0x1',gasLimit:'0x1c9c380',gasUsed:'0x0',difficulty:'0x0',extraData:'0x',logsBloom:'0x'+'00'.repeat(256),miner:'0x'+'00'.repeat(20),nonce:'0x0000000000000000',size:'0x1',totalDifficulty:'0x0',uncles:[],sha3Uncles:'0x'+'00'.repeat(32),receiptsRoot:'0x'+'00'.repeat(32),stateRoot:'0x'+'00'.repeat(32),transactionsRoot:'0x'+'00'.repeat(32)};
 else if(call.method==='eth_getCode')result=runtime.codes[params[0].toLowerCase()]??'0x';
 else if(call.method==='eth_getBalance')result=hex(E);
 else if(call.method==='eth_getTransactionCount')result='0x7';
 else if(call.method==='eth_gasPrice'||call.method==='eth_maxPriorityFeePerGas')result='0x1';
 else if(call.method==='eth_estimateGas')result='0x30d40';
 else if(call.method==='eth_getTransactionByHash')result=txs.has(params[0])?{...txs.get(params[0]),hash:params[0],blockHash,blockNumber:'0x64',transactionIndex:'0x0',nonce:'0x7',value:'0x0',gas:'0x30d40',gasPrice:'0x1',input:txs.get(params[0]).data,type:'0x0',v:'0x1b',r:'0x1',s:'0x1'}:null;
 else if(call.method==='eth_getTransactionReceipt')result=txs.has(params[0])?{transactionHash:params[0],blockHash,blockNumber:'0x64',transactionIndex:'0x0',from:user,to:d.core,status:'0x1',type:'0x2',logs:[],logsBloom:'0x'+'00'.repeat(256),gasUsed:'0x100',cumulativeGasUsed:'0x100',effectiveGasPrice:'0x1',contractAddress:null}:null;
 else if(call.method==='eth_call'){
  const request=params[0],fn=signatures.get(request.data?.slice(0,10));if(!fn)throw Error('Unexpected synthetic contract selector');
  const name=fn.name,values={stakingToken:d.LIQ,rewardToken:d.USDC,LOCK_PERIOD:604800n,unlockTime:0n,earned,totalStaked:stake,paused:false,owner:d.owner,pendingOwner:'0x'+'00'.repeat(20),staking:d.core,USDC:d.USDC,WETH:d.WETH,swapPolicy:d.policy,bootstrap:false,requireOracle:true,retiredReserve:d.owner,converter:d.converter,harvester:d.harvester,treasury:d.owner,liqReserve:d.owner,treasuryDistributor:d.router,allowedFunders:true,keepers:true,allowed:true,rewardNotifiers:true};
  if(name==='withdraw'||name==='getReward')result='0x';
  else result=encodeFunctionResult({abi:[fn],functionName:name,result:name==='balanceOf'?(request.to.toLowerCase()===d.LIQ.toLowerCase()?100n*E:stake):values[name]});
 }else throw Error('Unexpected synthetic RPC '+call.method);
 return {jsonrpc:'2.0',id:call.id,result};
}
const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
try{
 const context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'reduce'});
 const page=await context.newPage();page.setDefaultTimeout(12000);page.on('pageerror',error=>errors.push(error.message));
 await page.exposeFunction('liqSyntheticWalletRequest',async request=>{
  walletCalls.push(request.method);
  if(request.method==='eth_accounts'||request.method==='eth_requestAccounts')return [user];
  if(request.method==='eth_chainId')return '0x2105';
  if(request.method==='eth_sendTransaction'){
   const tx=request.params[0];assert.equal(tx.to.toLowerCase(),d.core.toLowerCase());assert.equal(tx.from.toLowerCase(),user.toLowerCase());
   const decoded=decodeFunctionData({abi,data:tx.data});assert(['withdraw','getReward'].includes(decoded.functionName));
   if(decoded.functionName==='withdraw')stake-=decoded.args[0];else earned=0n;
   const hash='0x'+(txs.size+1).toString(16).padStart(64,'0');txs.set(hash,tx);return hash;
  }
  throw Error('Unexpected wallet request '+request.method);
 });
 await page.addInitScript(()=>{
  const provider={isMetaMask:true,request:request=>window.liqSyntheticWalletRequest(request),on:()=>{},removeListener:()=>{}};
  Object.defineProperty(window,'ethereum',{value:provider,configurable:true});
  window.addEventListener('DOMContentLoaded',()=>{
   const banner=document.createElement('div');banner.textContent='AUTOMATED OUTAGE TEST · SYNTHETIC WALLET AND BALANCES';
   banner.style.cssText='background:#fff3cf;color:#3a2d00;padding:12px;font-size:12px;overflow-wrap:anywhere';document.body.prepend(banner);
  });
 });
 await page.route('**/*',async route=>{
  const url=new URL(route.request().url());
  if(url.origin!==origin){await route.abort();return;}
  if(url.pathname==='/liq-v3-config.json'){await route.fulfill({json:{deployment:d}});return;}
  if(url.pathname==='/api/contracts'){bootstrapFailures++;await route.fulfill({status:503,json:{error:'Synthetic legacy bootstrap outage'}});return;}
  if(url.pathname==='/api/base'){
   const body=route.request().postDataJSON();
   try{await route.fulfill({json:Array.isArray(body)?body.map(rpc):rpc(body)});}catch(e){await route.fulfill({json:{jsonrpc:'2.0',id:body.id,error:{code:-32601,message:e.message}}});}
   return;
  }
  if(url.pathname.startsWith('/api/')){await route.fulfill({status:503,json:{error:'Synthetic optional API outage'}});return;}
  await route.continue();
 });
 await page.goto(origin+'/#liq');
 await page.getByRole('button',{name:'Connect wallet',exact:true}).first().click();
 await page.getByRole('button',{name:'MetaMask',exact:true}).click();
 await page.getByRole('tab',{name:'Withdraw LIQ',exact:true}).waitFor();
 assert(bootstrapFailures>0);checks.push('Actual app connected a synthetic wallet while /api/contracts fails');
 await page.getByRole('tab',{name:'Withdraw LIQ',exact:true}).click();
 await page.getByRole('textbox',{name:'LIQ to withdraw',exact:true}).fill('1');
 await page.getByRole('button',{name:'Review LIQ withdrawal',exact:true}).click();
 const dialog=page.getByRole('dialog');await dialog.getByRole('button',{name:'Confirm in wallet',exact:true}).click();
 await dialog.getByRole('heading',{name:'Confirmed on Base.',exact:true}).waitFor();
 assert.equal(txs.size,1);assert.equal(stake,9n*E);checks.push('Unlocked V3 withdrawal completed through real LiveProvider, dispatcher, simulation, wallet journal and canonical receipt');
 await dialog.getByRole('button',{name:'Back to LIQ staking',exact:true}).click();
 await page.getByRole('button',{name:'Claim USDC',exact:true}).click();
 await page.getByRole('dialog').getByRole('button',{name:'Confirm in wallet',exact:true}).click();
 await page.getByRole('dialog').getByRole('heading',{name:'Confirmed on Base.',exact:true}).waitFor();
 assert.equal(txs.size,2);assert.equal(earned,0n);checks.push('Separate V3 USDC claim completed despite the continuing legacy bootstrap outage');
 await page.getByRole('dialog').getByRole('button',{name:'Back to LIQ staking',exact:true}).click();
 await page.setViewportSize({width:390,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
 await page.screenshot({path:resolve(out,'actual-provider-bootstrap-outage-mobile.png'),fullPage:true});checks.push('Actual app with the outage remains usable at 390px');
 assert.deepEqual(errors,[]);
 const result={status:'PASS',checks,bootstrapFailures,walletCalls,rpcCalls,syntheticTransactions:txs.size,noRealWalletOrRPC:true,pageErrors:errors};
 await writeFile(resolve(out,'RESULTS.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({status:result.status,checks:checks.length,bootstrapFailures,syntheticTransactions:txs.size}));
}finally{await browser.close();}
