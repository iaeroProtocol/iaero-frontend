import assert from 'node:assert/strict';
import {encodeAbiParameters,parseAbiParameters,hashTypedData,keccak256,stringToHex,zeroAddress} from 'viem';

export const SAFE_FIELDS=['to','value','data','operation','safeTxGas','baseGas','gasPrice','gasToken','refundReceiver','nonce'];
const SAFE_TYPES={SafeTx:[{name:'to',type:'address'},{name:'value',type:'uint256'},{name:'data',type:'bytes'},{name:'operation',type:'uint8'},{name:'safeTxGas',type:'uint256'},{name:'baseGas',type:'uint256'},{name:'gasPrice',type:'uint256'},{name:'gasToken',type:'address'},{name:'refundReceiver',type:'address'},{name:'nonce',type:'uint256'}]};
const DOMAIN_TYPES=[{name:'chainId',type:'uint256'},{name:'verifyingContract',type:'address'}];
const hashPattern=/^0x[\da-f]{64}$/i,addressPattern=/^0x[\da-f]{40}$/i;
const hex=(value,label)=>{assert.equal(typeof value,'string',label);assert(/^0x(?:[\da-f]{2})*$/i.test(value),label);return value.toLowerCase();};
const hash=(value,label)=>{assert(hashPattern.test(value??'')&&!/^0x0{64}$/i.test(value),label);return value.toLowerCase();};
const address=(value,label)=>{assert(addressPattern.test(value??''),label);return value.toLowerCase();};
const uint=(value,label)=>{
  assert(typeof value==='bigint'||typeof value==='number'&&Number.isSafeInteger(value)||typeof value==='string'&&/^(0|[1-9]\d*)$/.test(value),label);
  const result=BigInt(value);assert(result>=0n&&result<2n**256n,label);return result;
};
const normalize=(field,value)=>field==='data'?hex(value,'transaction data'):['to','gasToken','refundReceiver'].includes(field)?address(value,field):uint(value,field);

export function validateOraclePacket({tx,typed,manifest,expected,config,sourceCommit}){
  const safe=address(config.owner,'configured Safe');
  assert.equal(address(tx.safe,'transaction Safe'),safe);
  assert.equal(address(manifest.owner,'manifest Safe'),safe);
  assert.equal(uint(tx.chainId,'transaction chain'),8453n);
  assert.equal(uint(manifest.chainId,'manifest chain'),8453n);
  assert.deepEqual(Object.keys(typed).sort(),['domain','message','primaryType','types']);
  assert.deepEqual(Object.keys(typed.domain).sort(),['chainId','verifyingContract']);
  assert.equal(uint(typed.domain.chainId,'typed chain'),8453n);
  assert.equal(address(typed.domain.verifyingContract,'typed Safe'),safe);
  assert.equal(typed.primaryType,'SafeTx');
  assert.deepEqual(typed.types,{EIP712Domain:DOMAIN_TYPES,...SAFE_TYPES},'Unexpected signing types');
  assert.deepEqual(Object.keys(typed.message).sort(),[...SAFE_FIELDS].sort(),'Unexpected signing fields');
  for(const field of SAFE_FIELDS)assert(normalize(field,typed.message[field])===normalize(field,tx[field]),`Typed signing field differs: ${field}`);
  assert.equal(address(tx.to,'target'),address(manifest.dependencies.multiSend.address,'MultiSend'));
  assert.equal(uint(tx.operation,'operation'),1n);
  for(const field of ['value','safeTxGas','baseGas','gasPrice'])assert.equal(uint(tx[field],field),0n,field);
  for(const field of ['gasToken','refundReceiver'])assert.equal(address(tx[field],field),zeroAddress);
  assert.equal(uint(tx.nonce,'nonce'),uint(manifest.safeNonce,'manifest nonce'));
  assert.equal(manifest.transactionCount,7);
  assert.equal(manifest.sourceDirty,false);
  assert.equal(tx.sourceCommit,sourceCommit);
  assert.equal(manifest.sourceCommit,sourceCommit);
  assert.match(sourceCommit,/^[\da-f]{40}$/);
  const message=Object.fromEntries(SAFE_FIELDS.map(field=>[field,normalize(field,tx[field])]));
  message.operation=Number(message.operation);
  const domain={chainId:8453,verifyingContract:config.owner};
  const safeTxHash=hashTypedData({domain,types:SAFE_TYPES,primaryType:'SafeTx',message});
  const typedHash=hashTypedData({domain:typed.domain,types:typed.types,primaryType:typed.primaryType,message:typed.message});
  const domainHash=keccak256(encodeAbiParameters(parseAbiParameters('bytes32,uint256,address'),[keccak256(stringToHex('EIP712Domain(uint256 chainId,address verifyingContract)')),8453n,config.owner]));
  const messageHash=keccak256(encodeAbiParameters(parseAbiParameters('bytes32,address,uint256,bytes32,uint8,uint256,uint256,uint256,address,address,uint256'),[keccak256(stringToHex('SafeTx(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 nonce)')),message.to,message.value,keccak256(message.data),message.operation,message.safeTxGas,message.baseGas,message.gasPrice,message.gasToken,message.refundReceiver,message.nonce]));
  assert.equal(typedHash,safeTxHash,'Typed data hashes a different transaction');
  for(const candidate of [tx.safeTxHash,manifest.safeTxHash,expected.safeTxHash])assert.equal(hash(candidate,'Safe hash'),safeTxHash,'Safe envelope does not match reviewed hash');
  for(const candidate of [tx.domainHash,manifest.domainHash])assert.equal(hash(candidate,'domain hash'),domainHash);
  for(const candidate of [tx.messageHash,manifest.messageHash])assert.equal(hash(candidate,'message hash'),messageHash);
  return{safeTxHash,domainHash,messageHash,message};
}

// Safe StorageAccessible deliberately reverts with [success, length, response].
// MultiSend returns no bytes on success. An inner revert cannot impersonate this
// result because it is wrapped with success=0 by simulateAndRevert.
export function validateBatchSimulation(response){
  assert.equal(response?.jsonrpc,'2.0','Invalid simulation RPC response');
  assert.equal(response.id,1,'Mismatched simulation RPC response');
  assert.equal(response.result,undefined,'Safe simulation must deliberately revert');
  assert(response.error&&typeof response.error==='object','Simulation revert proof is missing');
  assert(Number.isInteger(response.error.code)&&typeof response.error.message==='string','Malformed simulation RPC error');
  const data=hex(response.error.data,'Simulation revert proof is missing or malformed');
  assert.equal(data.length,130,'Unexpected simulation response length');
  assert.equal(BigInt('0x'+data.slice(2,66)),1n,'Full Safe batch simulation reverted');
  assert.equal(BigInt('0x'+data.slice(66,130)),0n,'Unexpected MultiSend return data');
  return{status:'PASS',scope:'FULL_BATCH_IN_SAFE_CONTEXT_READ_ONLY',returnBytes:0};
}

export function validateExecutionReceipt({event,receipt,canonicalBlock,safe,safeTxHash,fromBlock,toBlock}){
  const success=keccak256(stringToHex('ExecutionSuccess(bytes32,uint256)'));
  assert.equal(address(event.address,'success event address'),address(safe,'expected Safe'));
  assert.equal(event.eventName,'ExecutionSuccess');
  assert.equal(event.removed===true,false,'Success event was removed');
  assert.equal(event.topics?.length,2,'Wrong success event topics');
  assert.equal(hash(event.topics[0],'event signature'),success);
  assert.equal(hash(event.topics[1],'indexed Safe hash'),hash(safeTxHash,'expected Safe hash'));
  assert.equal(hash(event.args?.txHash,'decoded Safe hash'),hash(safeTxHash,'expected Safe hash'));
  assert.equal(hex(event.data,'success payment data'),'0x'+'0'.repeat(64),'Unexpected refund for zero-gas-price packet');
  assert.equal(typeof event.blockNumber,'bigint');
  assert(event.blockNumber>=BigInt(fromBlock)&&event.blockNumber<=BigInt(toBlock),'Success event outside finalized range');
  assert(Number.isSafeInteger(event.logIndex)&&event.logIndex>=0,'Missing success log index');
  assert.equal(receipt.status,'success');
  assert.equal(hash(receipt.transactionHash,'receipt transaction'),hash(event.transactionHash,'event transaction'));
  assert.equal(hash(receipt.blockHash,'receipt block'),hash(event.blockHash,'event block'));
  assert.equal(receipt.blockNumber,event.blockNumber);
  assert.equal(canonicalBlock.number,receipt.blockNumber);
  assert.equal(hash(canonicalBlock.hash,'canonical block'),hash(receipt.blockHash,'receipt block'));
  const matches=receipt.logs.filter(log=>{
    try{return address(log.address,'receipt log address')===address(safe,'Safe')&&log.logIndex===event.logIndex&&log.blockNumber===event.blockNumber&&hash(log.blockHash,'log block')===hash(event.blockHash,'event block')&&hash(log.transactionHash,'log transaction')===hash(event.transactionHash,'event transaction')&&log.removed!==true&&log.topics.length===2&&hash(log.topics[0],'signature')===success&&hash(log.topics[1],'Safe hash')===hash(safeTxHash,'Safe hash')&&hex(log.data,'log data')===hex(event.data,'event data');}catch{return false;}
  });
  assert.equal(matches.length,1,'Exact Safe success event is missing or duplicated in its receipt');
  // receipt.to can be a relayer. Only the canonical Safe-address log is proof.
  return{executionHash:receipt.transactionHash,blockHash:receipt.blockHash,blockNumber:receipt.blockNumber};
}
