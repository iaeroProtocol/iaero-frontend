import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {createServer} from 'vite';
import {createPublicClient,http,decodeFunctionData,parseAbi} from 'viem';
import {base} from 'viem/chains';
const origin='https://app.iaero.finance',out='artifacts/wallet-response';await mkdir(out,{recursive:true});
const client=createPublicClient({chain:base,transport:http(origin+'/api/base',{retryCount:0,timeout:30000,fetchOptions:{headers:{Origin:origin}}}),ccipRead:false});
const server=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom',logLevel:'error'});
try{
 const {submitWithChainRecovery}=await server.ssrLoadModule('/src/live/submission-recovery.ts');
 const wanted='0x88cce15eef7a5f73a23f643db6eb246db1c6a61f7e751cea9c718aeb0a0023aa',tx=await client.getTransaction({hash:wanted});
 const abi=parseAbi(['function claimMany(address[],uint256[])']),decoded=decodeFunctionData({abi,data:tx.input});let heads=0,writes=0;
 const historical={...client,getBlock:r=>r?.blockNumber!==undefined?client.getBlock(r):client.getBlock({blockNumber:++heads===1?tx.blockNumber-2n:tx.blockNumber})};
 const recovered=await submitWithChainRecovery(historical,{account:tx.from,address:tx.to,data:tx.input,value:tx.value,nonce:tx.nonce},()=>{writes++;return new Promise(()=>{});});
 assert.equal(recovered,wanted);assert.equal(writes,1);
 const proof={status:'PASS',recovered,account:tx.from,block:String(tx.blockNumber),nonce:tx.nonce,scope:'Public historical Base reads only; the submission function never calls a wallet and never returns. Zero signatures or chain writes.'};await writeFile(out+'/historical-recovery.json',JSON.stringify(proof,null,2)+'\n');console.log(JSON.stringify(proof));
 const boot=await fetch(origin+'/api/contracts').then(r=>r.json()),{buildSweepPreview}=await server.ssrLoadModule('/src/live/sweep.ts');
 const inputs=[{token:boot.registry.legacy.USDC,symbol:'USDC',decimals:6,amount:4590874613n},{token:boot.registry.legacy.WETH,symbol:'WETH',decimals:18,amount:2959410823599399n}];
 const preview=await buildSweepPreview(client,boot,tx.from,inputs,'iAERO',100,(path,options)=>fetch(new URL(path,origin),options));
 assert.equal(preview.quotes.length,2,JSON.stringify(preview.skipped));assert(preview.minimumOutput>0n&&preview.minimumIaero>0n);
 const compound={status:'PASS',account:tx.from,inputs:inputs.map(i=>({symbol:i.symbol,amount:String(i.amount)})),quotes:preview.quotes.length,minimumAero:String(preview.minimumOutput),minimumIaero:String(preview.minimumIaero),scope:'Actual public balances, allowances, live quotes and unsigned EVM simulations. Zero approvals, signatures or chain writes.'};await writeFile(out+'/compound-read-only.json',JSON.stringify(compound,null,2)+'\n');console.log(JSON.stringify(compound));
}finally{await server.close();}
