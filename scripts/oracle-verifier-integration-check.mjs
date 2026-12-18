import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createPublicClient,http,parseAbi,encodeFunctionData,toHex} from 'viem';

const root=resolve('..'),baseline=process.env.ORACLE_BASELINE_DIR;
if(!baseline)throw Error('Set ORACLE_BASELINE_DIR to the baseline oracle-freshness checkout before running this check.');
const out=resolve('artifacts/oracle-verifier-audit');await mkdir(out,{recursive:true});
const manifest=JSON.parse(await readFile(resolve(root,'evidence/build/oracle-freshness/manifest.json'),'utf8'));
const cfg=JSON.parse(await readFile(resolve(root,'ops/oracle-freshness.base.json'),'utf8'));
const url='http://127.0.0.1:18572',proxy='http://127.0.0.1:18573';
const client=createPublicClient({transport:http(url,{retryCount:0,timeout:120000}),cacheTime:0});
assert.match(await client.request({method:'web3_clientVersion'}),/anvil\/v1\.9/i);
assert.equal(await client.getChainId(),8453);
const read=(address,s,args=[])=>client.readContract({address,abi:parseAbi([s]),functionName:s.match(/^function (\w+)/)[1],args});
const run=async(source,mode,rpc,logName)=>{
  const child=spawn(process.execPath,[resolve(source,'frontend/scripts/verify-oracle-replacement.mjs'),...(mode==='post'?['--post']:[]),'--rpc-url',rpc],{cwd:source,stdio:['ignore','pipe','pipe']});
  let output='';child.stdout.on('data',b=>{output+=b;});child.stderr.on('data',b=>{output+=b;});
  const deadline=setTimeout(()=>child.kill('SIGTERM'),120000);
  const code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});clearTimeout(deadline);
  await writeFile(resolve(out,logName+'.log'),output);return{code,output};
};
if(process.argv[2]==='pre'){
  assert.equal((await client.getBlock()).hash,manifest.block.hash);
  const snapshot=await client.request({method:'evm_snapshot'});
  try{
    const positive=await run(root,'pre',url,'pre-correct');assert.equal(positive.code,0,positive.output);
    const proof=JSON.parse(positive.output);assert.equal(proof.packetIntegrity,'PASS');assert.equal(proof.batchSimulation.status,'PASS');
    assert.equal(await read(cfg.owner,'function nonce() view returns(uint256)'),BigInt(manifest.safeNonce));
    for(const c of Object.values(manifest.contracts))assert.equal((await client.getCode({address:c.address}))??'0x','0x');
    await client.request({method:'anvil_impersonateAccount',params:[cfg.owner]});
    await client.request({method:'anvil_setBalance',params:[cfg.owner,toHex(10n**18n)]});
    const data=encodeFunctionData({abi:parseAbi(['function pause()']),functionName:'pause'});
    const tx=await client.request({method:'eth_sendTransaction',params:[{from:cfg.owner,to:cfg.previousContracts.CompoundingVault.address,data,gas:toHex(300000n)}]});
    let receipt;for(let n=0;n<600;n++){try{receipt=await client.getTransactionReceipt({hash:tx});break;}catch(e){if(e.name!=='TransactionReceiptNotFoundError')throw e;await new Promise(r=>setTimeout(r,100));}}
    assert.equal(receipt.status,'success');
    const old=await run(baseline,'pre',url,'pre-paused-baseline'),fixed=await run(root,'pre',url,'pre-paused-fixed');
    assert.equal(old.code,0,old.output);assert.notEqual(fixed.code,0);assert.match(fixed.output,/Full Safe batch simulation reverted/);
    const result={status:'PASS',sourceCommit:manifest.sourceCommit,safeTxHash:manifest.safeTxHash,checks:[{name:'full-batch simulation succeeds without signature or persistent deployment',status:'PASS'},{name:'old-vault pause makes the actual batch revert but baseline preflight incorrectly passes',status:'BASELINE_FAULT_REPRODUCED'},{name:'updated preflight refuses the same real execution failure',status:'PASS'}],productionBroadcast:false,tokenStorageOverrides:false,contractCodeOverrides:false};
    await writeFile(resolve(out,'PRE_RESULT.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
  }finally{assert.equal(await client.request({method:'evm_revert',params:[snapshot]}),true);assert.equal((await client.getBlock()).hash,manifest.block.hash);}
}else{
  assert.equal(process.argv[2],'post');
  const allowed=new Set(['eth_chainId','eth_call','eth_getCode','eth_getBlockByNumber','eth_getTransactionReceipt','eth_getLogs']);
  const wrong='0x'+'a1'.repeat(32);
  const server=createServer(async(req,res)=>{
    try{
      let input='';for await(const chunk of req)input+=chunk;
      const body=JSON.parse(input);assert(allowed.has(body.method),'Read-only fault proxy rejects writes');
      const upstream=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      const response=await upstream.json(),mode=req.url;
      if(body.method==='eth_getLogs'&&Array.isArray(response.result)){
        if(mode==='/wrong-address')for(const event of response.result)event.address='0x1111111111111111111111111111111111111111';
        if(mode==='/wrong-hash')for(const event of response.result)event.topics[1]=wrong;
      }
      if(body.method==='eth_getTransactionReceipt'&&response.result){
        if(mode==='/missing-receipt-log')response.result.logs=response.result.logs.filter(log=>log.topics?.[0]!=='0x442e715f626346e8c54381002da614f62bee8d27386535b2521ec8540898556e');
        if(mode==='/wrong-receipt-transaction')response.result.transactionHash=wrong;
      }
      res.writeHead(upstream.status,{'Content-Type':'application/json'});res.end(JSON.stringify(response));
    }catch(error){res.writeHead(500,{'Content-Type':'application/json'});res.end(JSON.stringify({error:String(error.message)}));}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(18573,'127.0.0.1',resolve);});
  try{
    const checks=[];
    for(const mode of ['correct','wrong-address','wrong-hash','missing-receipt-log','wrong-receipt-transaction']){
      const old=await run(baseline,'post',proxy+'/'+mode,mode+'-baseline'),fixed=await run(root,'post',proxy+'/'+mode,mode+'-fixed');
      if(mode==='correct'){assert.equal(old.code,0,old.output);assert.equal(fixed.code,0,fixed.output);}
      else assert.notEqual(fixed.code,0,mode+' must be refused');
      checks.push({mode,status:'PASS',baselineAccepted:old.code===0,updatedAccepted:fixed.code===0});
    }
    const bypasses=checks.filter(c=>c.mode!=='correct'&&c.baselineAccepted).length;assert(bypasses>0,'The baseline receipt-binding defect must be reproduced');
    const result={status:'PASS',sourceCommit:manifest.sourceCommit,safeTxHash:manifest.safeTxHash,checks,baselineFalsePasses:bypasses,mode:'Read-only malformed-RPC responses over an actually executed local Base-fork batch',productionBroadcast:false};
    await writeFile(resolve(out,'POST_RESULT.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
  }finally{await new Promise(resolve=>server.close(resolve));}
}
