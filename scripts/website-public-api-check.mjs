import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {createPublicClient,http,zeroAddress} from 'viem';
import {base} from 'viem/chains';
import {parseXiDeployment,readXi,verifyXiDeployment} from '../src/live/xiaero-client.ts';

// Read-only check through the same public RPC route used by the hosted website.
// There is no wallet, signer, or transaction submission in this script.
const client=createPublicClient({chain:base,transport:http('https://app.iaero.finance/api/base',{retryCount:1,timeout:30000})});
const deployment=parseXiDeployment(JSON.parse(await readFile('public/xiaero-config.json','utf8')));
assert(deployment);
const registry=JSON.parse(await readFile('config/base.registry.json','utf8'));
await verifyXiDeployment(client,deployment);
const snapshot=await readXi(client,deployment,zeroAddress,registry.legacy);
for(const key of ['iaero','xi','axi','axiPrincipal','axiCash','legacyPrincipal','legacyAutoShares','cash','exitCash','totalStaked','periodFinish','rewardRate','precision'])assert.equal(typeof snapshot[key],'bigint',key+' must be readable');
assert.equal(snapshot.precision,10n**30n);
assert.equal(snapshot.legacyObserved,true);
await mkdir('artifacts/website-public-api',{recursive:true});
await writeFile('artifacts/website-public-api/RESULT.json',JSON.stringify({status:'PASS',scope:'Read-only hosted RPC; all seven runtime hashes and links checked; no wallet or transactions',observedAt:new Date().toISOString(),snapshot},(_,value)=>typeof value==='bigint'?value.toString():value,2)+'\n');
console.log(JSON.stringify({status:'PASS',block:snapshot.block.toString(),corePaused:snapshot.corePaused,vaultPaused:snapshot.vaultPaused}));
