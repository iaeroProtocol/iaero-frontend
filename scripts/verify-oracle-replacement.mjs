// Public read-only pre/post verification; never signs or broadcasts.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createPublicClient,http,parseAbi,parseAbiItem,keccak256,encodeFunctionData,toHex} from 'viem';
import {validateOraclePacket,validateBatchSimulation,validateExecutionReceipt,SAFE_FIELDS} from './lib/oracle-packet.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const cfg=JSON.parse(await readFile(resolve(root,'ops/oracle-freshness.base.json'),'utf8'));
const manifest=JSON.parse(await readFile(resolve(root,'evidence/build/oracle-freshness/manifest.json'),'utf8'));
const expected=JSON.parse(await readFile(resolve(root,'ops/oracle-replacement.expected.json'),'utf8'));
const deployment=JSON.parse(await readFile(resolve(root,'frontend/public/xiaero-config.json'),'utf8'));
const tx=JSON.parse(await readFile(resolve(root,'evidence/build/oracle-freshness/safe-transaction.json'),'utf8'));
const typed=JSON.parse(await readFile(resolve(root,'evidence/build/oracle-freshness/safe-typed-data.json'),'utf8'));
const sourceCommit=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
assert.equal(execFileSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'}).trim(),'','Use the clean frozen review source');
const packetProof=validateOraclePacket({tx,typed,manifest,expected,config:cfg,sourceCommit});
const post=process.argv.includes('--post');
const rpcIndex=process.argv.indexOf('--rpc-url');
const url=rpcIndex===-1?'http://127.0.0.1:18566':process.argv[rpcIndex+1];
const client=createPublicClient({transport:http(url,{retryCount:0,timeout:60000}),cacheTime:0});
assert.equal(await client.getChainId(),8453);
assert.equal(expected.safeTxHash,manifest.safeTxHash);
const block=await client.getBlock({blockTag:post?'finalized':'latest'});
const read=(address,s,args=[])=>client.readContract({address,abi:parseAbi([s]),functionName:s.match(/^function (\w+)/)[1],args,blockNumber:block.number});
const code=address=>client.getCode({address,blockNumber:block.number});
assert.equal(await read(cfg.owner,'function domainSeparator() view returns(bytes32)'),packetProof.domainHash);
assert.equal(await read(cfg.owner,'function getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256) view returns(bytes32)',SAFE_FIELDS.map(field=>packetProof.message[field])),packetProof.safeTxHash);
const oldVault=cfg.previousContracts.CompoundingVault.address;
const newVault=manifest.contracts.CompoundingVault.address;
assert.equal((await read(cfg.owner,'function getThreshold() view returns(uint256)')),3n);
const actualOwners=await read(cfg.owner,'function getOwners() view returns(address[])');
assert.deepEqual(actualOwners.map(a=>a.toLowerCase()).sort(),manifest.owners.map(a=>a.toLowerCase()).sort());
const nonce=await read(cfg.owner,'function nonce() view returns(uint256)');
assert(post?nonce>=BigInt(manifest.safeNonce)+1n:nonce===BigInt(manifest.safeNonce),`Safe nonce ${nonce} does not match packet nonce ${manifest.safeNonce} in this phase`);
for(const previous of Object.values(cfg.previousContracts))assert.equal(keccak256(await code(previous.address)),previous.runtimeCodeHash);
for(const dep of Object.values(manifest.dependencies))assert.equal(keccak256(await code(dep.address)),dep.codeHash);
for(const [name,c] of Object.entries(expected.contracts)){
  assert.equal(c.address,manifest.contracts[name].address);
  const runtime=await code(c.address);
  if(post)assert.equal(keccak256(runtime),c.runtimeCodeHash,`${name} runtime`);
  else assert.equal(runtime??'0x','0x',`${name} address is already used`);
}
for(const property of ['totalSupply','accountedReceipts','reservedUSDC'])assert.equal(await read(oldVault,`function ${property}() view returns(uint256)`),0n,`Old vault ${property}`);
assert.equal((await read(cfg.addresses.harvester,'function stakingDistributor() view returns(address)')).toLowerCase(),'0x781a80fa817b5a146c440f03ef8643f4aca6588a');
assert.equal(await read(cfg.previousContracts.RewardConverter.address,'function paused() view returns(bool)'),true);
assert.equal(await read(cfg.previousContracts.StakedIAERO.address,'function paused() view returns(bool)'),false);
assert.equal(deployment.core.toLowerCase(),cfg.previousContracts.StakedIAERO.address.toLowerCase());
assert.equal(deployment.vault.toLowerCase(),newVault.toLowerCase());
assert.equal(deployment.oracle.toLowerCase(),manifest.contracts.PairPriceOracle.address.toLowerCase());
assert.equal(deployment.codeHashes.vault,expected.contracts.CompoundingVault.runtimeCodeHash);
assert.equal(deployment.codeHashes.oracle,expected.contracts.PairPriceOracle.runtimeCodeHash);
let executionHash=null,round=null,pairPrice=null,batchSimulation=null;
if(post){
  assert.equal(await read(oldVault,'function paused() view returns(bool)'),true);
  assert.equal(await read(newVault,'function paused() view returns(bool)'),false);
  assert.equal(await read(newVault,'function bootstrap() view returns(bool)'),false);
  assert.equal(await read(newVault,'function keepers(address) view returns(bool)',[cfg.keeper]),true);
  assert.equal((await read(newVault,'function owner() view returns(address)')).toLowerCase(),cfg.owner.toLowerCase());
  assert.equal((await read(newVault,'function stream() view returns(address)')).toLowerCase(),deployment.core.toLowerCase());
  assert.equal((await read(newVault,'function underlyingOracle() view returns(address)')).toLowerCase(),deployment.oracle.toLowerCase());
  round=await read(manifest.contracts.AeroIAEROChainlinkFreshTwapFeed.address,'function latestRoundData() view returns(uint80,int256,uint256,uint256,uint80)');
  const upstream=await read(cfg.addresses.aeroFeed,'function latestRoundData() view returns(uint80,int256,uint256,uint256,uint80)');
  assert.equal(round[3],upstream[3]);
  pairPrice=await read(deployment.oracle,'function price() view returns(uint256)');assert(pairPrice>0n);
  assert((await read(newVault,'function price() view returns(uint256)'))>0n);
  const logs=await client.getLogs({address:cfg.owner,event:parseAbiItem('event ExecutionSuccess(bytes32 indexed txHash,uint256 payment)'),args:{txHash:manifest.safeTxHash},fromBlock:BigInt(manifest.block.number),toBlock:block.number});
  assert.equal(logs.length,1,'One exact Safe success event is required');
  const event=logs[0];
  const receipt=await client.getTransactionReceipt({hash:event.transactionHash});
  const canonicalBlock=await client.getBlock({blockNumber:receipt.blockNumber});
  executionHash=validateExecutionReceipt({event,receipt,canonicalBlock,safe:cfg.owner,safeTxHash:packetProof.safeTxHash,fromBlock:manifest.block.number,toBlock:block.number}).executionHash;
}else{
  for(const feed of [cfg.addresses.aeroFeed,cfg.addresses.usdcFeed]){
    const r=await read(feed,'function latestRoundData() view returns(uint80,int256,uint256,uint256,uint80)');
    assert(r[0]>0n&&r[1]>0n&&r[4]>=r[0]&&r[3]>0n&&r[3]<=block.timestamp&&block.timestamp-r[3]<=86400n,'Fresh valid upstream Chainlink round required');
  }
  const points=await read(cfg.addresses.pool,'function observe(uint32[]) view returns(int56[],uint160[])',[[cfg.parameters.twapWindowSeconds,0]]);
  assert.equal(points[0].length,2);assert.equal(points[1].length,2);
  const simulationData=encodeFunctionData({abi:parseAbi(['function simulateAndRevert(address,bytes)']),functionName:'simulateAndRevert',args:[tx.to,tx.data]});
  const response=await fetch(url,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(60000),body:JSON.stringify({jsonrpc:'2.0',id:1,method:'eth_call',params:[{from:cfg.owner,to:cfg.owner,data:simulationData,gas:toHex(16000000n)},toHex(block.number)]})});
  assert(response.ok,'Full-batch simulation RPC is unavailable');
  batchSimulation=validateBatchSimulation(await response.json());
}
console.log(JSON.stringify({status:'PASS',phase:post?'POST_REPLACEMENT':'PRE_REPLACEMENT',checkedAtUTC:new Date().toISOString(),sourceCommit,packetIntegrity:'PASS',block:{number:block.number,hash:block.hash},safeTxHash:packetProof.safeTxHash,safeNonce:nonce,executionHash,round,pairPrice,batchSimulation,productionBroadcast:false},(_,v)=>typeof v==='bigint'?v.toString():v,2));
