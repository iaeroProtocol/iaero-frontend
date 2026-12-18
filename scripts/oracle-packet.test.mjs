import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {hashTypedData,keccak256,stringToHex} from 'viem';
import {validateOraclePacket,validateBatchSimulation,validateExecutionReceipt,SAFE_FIELDS} from './lib/oracle-packet.mjs';

const read=async path=>JSON.parse(await readFile(new URL('../../'+path,import.meta.url),'utf8'));
const packet={tx:await read('evidence/build/oracle-freshness/safe-transaction.json'),typed:await read('evidence/build/oracle-freshness/safe-typed-data.json'),manifest:await read('evidence/build/oracle-freshness/manifest.json'),expected:await read('ops/oracle-replacement.expected.json'),config:await read('ops/oracle-freshness.base.json')};
packet.sourceCommit=packet.manifest.sourceCommit;
const fresh=()=>structuredClone(packet);
const other='0x1111111111111111111111111111111111111111';
const wrongHash='0x'+'a1'.repeat(32);

test('the exact frozen transaction and typed data independently reproduce all reviewed hashes',()=>{
  const proof=validateOraclePacket(fresh());assert.equal(proof.safeTxHash,packet.expected.safeTxHash);
  assert.equal(proof.domainHash,packet.manifest.domainHash);assert.equal(proof.messageHash,packet.manifest.messageHash);
});

for(const field of SAFE_FIELDS)test('changed unsigned envelope field is refused: '+field,()=>{
  const p=fresh();p.tx[field]=field==='data'?p.tx.data+'00':['to','gasToken','refundReceiver'].includes(field)?other:String(BigInt(p.tx[field])+1n);
  assert.throws(()=>validateOraclePacket(p));
});
for(const field of SAFE_FIELDS)test('changed wallet signing field is refused: '+field,()=>{
  const p=fresh();p.typed.message[field]=field==='data'?p.tx.data+'00':['to','gasToken','refundReceiver'].includes(field)?other:String(BigInt(p.tx[field])+1n);
  assert.throws(()=>validateOraclePacket(p));
});
for(const [name,mutate] of [
  ['wrong chain',p=>{p.tx.chainId='1';}],['wrong Safe',p=>{p.tx.safe=other;}],
  ['wrong typed chain',p=>{p.typed.domain.chainId=1;}],['wrong typed Safe',p=>{p.typed.domain.verifyingContract=other;}],
  ['extra typed domain field',p=>{p.typed.domain.name='Unexpected';}],['different primary type',p=>{p.typed.primaryType='OtherTx';}],
  ['changed signing schema',p=>{p.typed.types.SafeTx[3].type='uint256';}],['missing signing field',p=>{delete p.typed.message.nonce;}],
  ['extra signing field',p=>{p.typed.message.extra='0';}],['wrong recorded Safe hash',p=>{p.tx.safeTxHash=wrongHash;}],
  ['wrong recorded domain',p=>{p.tx.domainHash=wrongHash;}],['wrong recorded message',p=>{p.tx.messageHash=wrongHash;}],
  ['wrong manifest hash',p=>{p.manifest.safeTxHash=wrongHash;}],['wrong manifest nonce',p=>{p.manifest.safeNonce='285';}],
  ['wrong manifest domain',p=>{p.manifest.domainHash=wrongHash;}],['wrong manifest message',p=>{p.manifest.messageHash=wrongHash;}],
  ['wrong manifest owner',p=>{p.manifest.owner=other;}],['wrong expected hash',p=>{p.expected.safeTxHash=wrongHash;}],
  ['incorrect call count',p=>{p.manifest.transactionCount=6;}],['dirty preparation source',p=>{p.manifest.sourceDirty=true;}],
  ['wrong transaction source',p=>{p.tx.sourceCommit='0'.repeat(40);}],['wrong manifest source',p=>{p.manifest.sourceCommit='0'.repeat(40);}],
  ['negative numeric field',p=>{p.tx.nonce='-1';}],['unsafe numeric field',p=>{p.tx.nonce=Number.MAX_SAFE_INTEGER+1;}],
])test('packet metadata fault is refused: '+name,()=>{const p=fresh();mutate(p);assert.throws(()=>validateOraclePacket(p));});

test('a consistently relabeled modified payload is still refused by the reviewed expected hash',()=>{
  const p=fresh();p.tx.data+='00';p.typed.message.data=p.tx.data;
  const forged=hashTypedData({domain:p.typed.domain,types:p.typed.types,primaryType:p.typed.primaryType,message:p.typed.message});
  p.tx.safeTxHash=forged;p.manifest.safeTxHash=forged;
  assert.throws(()=>validateOraclePacket(p),/reviewed hash/);
});

const word=n=>BigInt(n).toString(16).padStart(64,'0');
const simulation=(data='0x'+word(1)+word(0))=>({jsonrpc:'2.0',id:1,error:{code:3,message:'execution reverted',data}});
test('full Safe-context simulation success is recognized from its deliberate revert',()=>{
  assert.equal(validateBatchSimulation(simulation()).status,'PASS');
});
for(const [name,value] of [
  ['inner batch revert',simulation('0x'+word(0)+word(0))],['nested forged success',simulation('0x'+word(0)+word(64)+word(1)+word(0))],
  ['nonboolean success',simulation('0x'+word(2)+word(0))],['nonempty return',simulation('0x'+word(1)+word(1)+'00')],
  ['incorrect return length',simulation('0x'+word(1)+word(1))],['truncated return',simulation('0x'+word(1))],
  ['malformed return',simulation('0xz1')],['unstructured revert',simulation({data:'0x'+word(1)+word(0)})],
  ['RPC error without proof',{jsonrpc:'2.0',id:1,error:{code:-32000,message:'unavailable'}}],
  ['successful RPC result',{jsonrpc:'2.0',id:1,result:'0x'+word(1)+word(0)}],
  ['mismatched response id',{...simulation(),id:2}],['wrong RPC version',{...simulation(),jsonrpc:'1.0'}],
  ['missing error code',{jsonrpc:'2.0',id:1,error:{message:'reverted',data:'0x'+word(1)+word(0)}}],
])test('simulation cannot report readiness on '+name,()=>assert.throws(()=>validateBatchSimulation(value)));

function execution(){
  const safe=packet.config.owner,safeTxHash=packet.expected.safeTxHash;
  const blockHash='0x'+'cd'.repeat(32),transactionHash='0x'+'ab'.repeat(32);
  const log={address:safe,topics:[keccak256(stringToHex('ExecutionSuccess(bytes32,uint256)')),safeTxHash],data:'0x'+word(0),blockNumber:100n,blockHash,transactionHash,logIndex:9,removed:false};
  return{safe,safeTxHash,fromBlock:90n,toBlock:110n,event:{...structuredClone(log),eventName:'ExecutionSuccess',args:{txHash:safeTxHash,payment:0n}},receipt:{status:'success',transactionHash,blockNumber:100n,blockHash,to:other,logs:[log]},canonicalBlock:{number:100n,hash:blockHash}};
}
test('a canonical success emitted by the Safe is accepted when receipt.to is a relayer',()=>{
  const p=execution();assert.equal(validateExecutionReceipt(p).executionHash,p.receipt.transactionHash);
});
test('success at the exact finalized range boundary is accepted',()=>{
  const p=execution();p.fromBlock=100n;p.toBlock=100n;assert.equal(validateExecutionReceipt(p).executionHash,p.receipt.transactionHash);
});
for(const [name,mutate] of [
  ['RPC returns another address',p=>{p.event.address=other;}],['RPC returns another indexed hash',p=>{p.event.topics[1]=wrongHash;}],
  ['wrong decoded hash',p=>{p.event.args.txHash=wrongHash;}],['removed event',p=>{p.event.removed=true;}],
  ['wrong event signature',p=>{p.event.topics[0]=wrongHash;}],['extra event topic',p=>{p.event.topics.push(wrongHash);}],
  ['wrong event name',p=>{p.event.eventName='ExecutionFailure';}],['refund inconsistent with packet',p=>{p.event.data='0x'+word(1);}],
  ['event beyond finality',p=>{p.event.blockNumber=111n;}],['event before reference range',p=>{p.event.blockNumber=89n;}],
  ['missing log index',p=>{p.event.logIndex=null;}],['wrong event transaction',p=>{p.event.transactionHash=wrongHash;}],
  ['wrong event block',p=>{p.event.blockHash=wrongHash;}],['failed receipt',p=>{p.receipt.status='reverted';}],
  ['wrong receipt transaction',p=>{p.receipt.transactionHash=wrongHash;}],['wrong receipt block',p=>{p.receipt.blockHash=wrongHash;}],
  ['wrong receipt height',p=>{p.receipt.blockNumber=101n;}],['wrong canonical hash',p=>{p.canonicalBlock.hash=wrongHash;}],
  ['wrong canonical height',p=>{p.canonicalBlock.number=101n;}],['missing receipt success log',p=>{p.receipt.logs=[];}],
  ['duplicate receipt success log',p=>{p.receipt.logs.push(structuredClone(p.receipt.logs[0]));}],
  ['wrong receipt log address',p=>{p.receipt.logs[0].address=other;}],['wrong receipt log Safe hash',p=>{p.receipt.logs[0].topics[1]=wrongHash;}],
  ['wrong receipt log data',p=>{p.receipt.logs[0].data='0x'+word(1);}],['wrong receipt log index',p=>{p.receipt.logs[0].logIndex=8;}],
  ['wrong receipt log transaction',p=>{p.receipt.logs[0].transactionHash=wrongHash;}],['wrong receipt log block',p=>{p.receipt.logs[0].blockHash=wrongHash;}],
  ['wrong receipt log height',p=>{p.receipt.logs[0].blockNumber=101n;}],['removed receipt log',p=>{p.receipt.logs[0].removed=true;}],
])test('execution proof refuses '+name,()=>{const p=execution();mutate(p);assert.throws(()=>validateExecutionReceipt(p));});
