// Read-only preparation: never signs, broadcasts, or changes production services.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createPublicClient,http,parseAbi,encodeAbiParameters,parseAbiParameters,encodeFunctionData,getCreate2Address,keccak256,stringToHex,concatHex,encodePacked,hashTypedData,zeroAddress} from 'viem';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
assert.equal(execFileSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'}).trim(),'','Commit the reviewed source before preparing a signing packet');
const configPath=resolve(root,'ops/oracle-freshness.base.json');
const configRaw=await readFile(configPath,'utf8'),cfg=JSON.parse(configRaw);
const out=resolve(process.argv[2]??resolve(root,'evidence/build/oracle-freshness'));
const rpcURL=process.argv[3]??'http://127.0.0.1:18566';
const client=createPublicClient({transport:http(rpcURL,{retryCount:0,timeout:60000}),cacheTime:0});
assert.equal(cfg.chainId,8453);assert.equal(await client.getChainId(),8453);
assert.equal(cfg.stage,'CHAINLINK_FRESHNESS_ORACLE_AND_EMPTY_VAULT_REPLACEMENT');
const anchorBlock=await client.getBlock({blockNumber:BigInt(cfg.referenceBlock.number)});
assert.equal(anchorBlock.hash,cfg.referenceBlock.hash);
const block=await client.getBlock({blockTag:'finalized'});
const read=(address,s,args=[])=>client.readContract({address,abi:parseAbi([s]),functionName:s.match(/^function (\w+)/)[1],args,blockNumber:block.number});
const data=(s,args=[])=>encodeFunctionData({abi:parseAbi([s]),functionName:s.match(/^function (\w+)/)[1],args});
const code=address=>client.getCode({address,blockNumber:block.number});
const deps=JSON.parse(await readFile(resolve(root,'ops/safe-deployment-dependencies.json'),'utf8'));
for(const dep of Object.values(deps))assert.equal(keccak256(await code(dep.address)),dep.codeHash);
for(const contract of Object.values(cfg.previousContracts))assert.equal(keccak256(await code(contract.address)),contract.runtimeCodeHash);
const oldVault=cfg.previousContracts.CompoundingVault.address;
for(const property of ['totalSupply','accountedReceipts','reservedUSDC'])assert.equal(await read(oldVault,`function ${property}() view returns(uint256)`),0n,`Old vault ${property} must be zero`);
assert.equal((await read(oldVault,'function owner() view returns(address)')).toLowerCase(),cfg.owner.toLowerCase());
const threshold=await read(cfg.owner,'function getThreshold() view returns(uint256)');assert.equal(threshold,3n);
const owners=await read(cfg.owner,'function getOwners() view returns(address[])');
const nonce=await read(cfg.owner,'function nonce() view returns(uint256)');
const latest=await client.getBlock({blockTag:'latest'});
const latestNonce=await client.readContract({address:cfg.owner,abi:parseAbi(['function nonce() view returns(uint256)']),functionName:'nonce',blockNumber:latest.number});
assert.equal(latestNonce,nonce,'Safe nonce has advanced past the finalized planning block; wait for finality and refresh the packet');
const transactions=[],contracts={},artifacts={};
const addCall=(to,s,args=[])=>transactions.push({operation:0,to,value:'0',data:data(s,args),function:s,arguments:args});
if(!await read(oldVault,'function paused() view returns(bool)'))addCall(oldVault,'function pause()');

async function create(name,types,values){
  const artifact=JSON.parse(await readFile(resolve(root,`contracts/out/${name}.sol/${name}.json`),'utf8'));
  const creation=artifact.bytecode.object.startsWith('0x')?artifact.bytecode.object:'0x'+artifact.bytecode.object;
  const encoded=encodeAbiParameters(parseAbiParameters(types.join(',')),values);
  const init=concatHex([creation,encoded]);
  const salt=keccak256(stringToHex(cfg.releaseId+':'+keccak256(stringToHex(configRaw))+':'+name));
  const initHash=keccak256(init),address=getCreate2Address({from:cfg.owner,salt,bytecodeHash:initHash});
  assert.equal((await code(address))??'0x','0x','Predicted address must be unused');
  transactions.push({operation:1,to:deps.createCall.address,value:'0',data:data('function performCreate2(uint256,bytes,bytes32) returns(address)',[0n,init,salt]),function:'performCreate2',contract:name,arguments:{value:'0',deploymentData:init,salt}});
  contracts[name]={address,salt,initCodeHash:initHash,creationCodeHash:keccak256(creation),constructorTypes:types,constructorArguments:values};
  artifacts[name]={creationCodeHash:keccak256(creation),runtimeTemplateHash:keccak256(artifact.deployedBytecode.object)};
  return address;
}

await create('EmptyVaultReplacementGuard',['address','bytes32'],[oldVault,cfg.previousContracts.CompoundingVault.runtimeCodeHash]);
const p=cfg.parameters,a=cfg.addresses;
const feed=await create('AeroIAEROChainlinkFreshTwapFeed',['address','address','address','address','address','uint32','uint32','uint128','uint256'],[a.iAERO,a.AERO,a.pool,a.aeroFeed,a.sequencer,p.twapWindowSeconds,p.maxAEROFeedAgeSeconds,BigInt(p.minRawLiquidity),BigInt(p.poolTimeAnchor)]);
const pair=await create('PairPriceOracle',['address','address','address','uint256'],[feed,a.usdcFeed,a.sequencer,BigInt(p.maxPairAgeSeconds)]);
const vault=await create('CompoundingVault',['address','address','address','uint256','uint256','uint256','bytes32','address'],[cfg.previousContracts.StakedIAERO.address,pair,cfg.owner,BigInt(p.vaultMinQuote24),BigInt(p.vaultMaxQuote24),BigInt(p.maxPairAgeSeconds),keccak256(stringToHex('iAERO / USDC')),cfg.previousContracts.SwapPolicy.address]);
addCall(vault,'function setKeeper(address,bool)',[cfg.keeper,true]);
addCall(vault,'function sealBootstrap()');
const packed=concatHex(transactions.map(t=>encodePacked(['uint8','address','uint256','uint256','bytes'],[t.operation,t.to,0n,BigInt((t.data.length-2)/2),t.data])));
const multiData=data('function multiSend(bytes)',[packed]);
const message={to:deps.multiSend.address,value:0n,data:multiData,operation:1,safeTxGas:0n,baseGas:0n,gasPrice:0n,gasToken:zeroAddress,refundReceiver:zeroAddress,nonce};
const types={SafeTx:[{name:'to',type:'address'},{name:'value',type:'uint256'},{name:'data',type:'bytes'},{name:'operation',type:'uint8'},{name:'safeTxGas',type:'uint256'},{name:'baseGas',type:'uint256'},{name:'gasPrice',type:'uint256'},{name:'gasToken',type:'address'},{name:'refundReceiver',type:'address'},{name:'nonce',type:'uint256'}]};
const safeTxHash=hashTypedData({domain:{chainId:8453,verifyingContract:cfg.owner},types,primaryType:'SafeTx',message});
const domainHash=keccak256(encodeAbiParameters(parseAbiParameters('bytes32,uint256,address'),[keccak256(stringToHex('EIP712Domain(uint256 chainId,address verifyingContract)')),8453n,cfg.owner]));
const messageHash=keccak256(encodeAbiParameters(parseAbiParameters('bytes32,address,uint256,bytes32,uint8,uint256,uint256,uint256,address,address,uint256'),[keccak256(stringToHex('SafeTx(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 nonce)')),message.to,0n,keccak256(multiData),1,0n,0n,0n,zeroAddress,zeroAddress,nonce]));
assert.equal(keccak256(concatHex(['0x1901',domainHash,messageHash])),safeTxHash);
assert.equal(await read(cfg.owner,'function domainSeparator() view returns(bytes32)'),domainHash);
assert.equal(await read(cfg.owner,'function getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256) view returns(bytes32)',Object.values(message)),safeTxHash);
const expected=JSON.parse(await readFile(resolve(root,'ops/oracle-replacement.expected.json'),'utf8'));
assert.equal(safeTxHash,expected.safeTxHash,'The current nonce/envelope differs from the reviewed expected packet; refresh the review');
for(const [name,c] of Object.entries(contracts)){
  assert.equal(c.address,expected.contracts[name].address,`${name} address changed`);
  assert.equal(c.creationCodeHash,expected.contracts[name].creationCodeHash,`${name} creation code changed`);
}
const sourceCommit=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
const serialize=value=>JSON.stringify(value,(_,v)=>typeof v==='bigint'?v.toString():v,2)+'\n';
const manifest={status:'PREPARED_UNSIGNED',sourceCommit,sourceDirty:execFileSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'}).trim()!=='',chainId:8453,owner:cfg.owner,safeNonce:nonce,threshold,owners,block:{number:block.number,hash:block.hash,timestamp:block.timestamp},domainHash,messageHash,safeTxHash,transactionCount:transactions.length,contracts,artifacts,parameters:p,dependencies:deps,creationNamespace:'AUTHORIZED_SAFE_DELEGATECALL',previousVault:oldVault,previousCore:cfg.previousContracts.StakedIAERO.address,coreReplaced:false,converterChanged:false,harvesterChanged:false,productionBroadcast:false};
await mkdir(out,{recursive:true});
await writeFile(resolve(out,'manifest.json'),serialize(manifest));
await writeFile(resolve(out,'safe-transaction.json'),serialize({chainId:'8453',safe:cfg.owner,...message,safeTxHash,domainHash,messageHash,status:'UNSIGNED_AWAITING_SAFE_SIGNATURES',sourceCommit}));
await writeFile(resolve(out,'safe-typed-data.json'),serialize({domain:{chainId:8453,verifyingContract:cfg.owner},types:{EIP712Domain:[{name:'chainId',type:'uint256'},{name:'verifyingContract',type:'address'}],...types},primaryType:'SafeTx',message}));
await writeFile(resolve(out,'safe-operations.json'),serialize({schema:'xiaero-safe-operations-v1',chainId:'8453',safe:cfg.owner,sourceCommit,signingRequirement:'Sign the exact Safe transaction envelope; preserve all four inner CREATE2 DELEGATECALL operations. Do not import as a CALL-only batch.',transactions}));
console.log(serialize({status:'PREPARED_UNSIGNED',sourceCommit,safeNonce:nonce,transactionCount:transactions.length,domainHash,messageHash,safeTxHash,contracts:Object.fromEntries(Object.entries(contracts).map(([k,v])=>[k,v.address])),out}));
