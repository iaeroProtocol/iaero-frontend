import type {BaseClient} from './client';
import {parseAbi,type Address} from 'viem';
import type {BaseRegistry} from './types';
import {AXI_ABI,XI_ABI,verifyXiDeployment,type XiDeployment} from './xiaero-client';

// A migration withdrawal depends on a verified destination. Ordinary legacy
// withdrawals never depend on the health of the replacement contracts.
export async function assertMigrationReady(client:BaseClient,deployment:XiDeployment){
  if(!deployment.migration)throw Error('The migration schedule is unavailable. Refresh before migrating.');
  const block=await verifyXiDeployment(client,deployment);
  if(typeof block.timestamp!=='bigint')throw Error('The migration opening time could not be verified. Refresh to retry.');
  if(block.timestamp<BigInt(Math.ceil(Date.parse(deployment.migration.legacyClaimUtc)/1000)))throw Error('Migration opens after the 5 November legacy reward distribution.');
  const [corePaused,vaultPaused]=await Promise.all([
    client.readContract({address:deployment.core,abi:XI_ABI,functionName:'paused',blockNumber:block.number}),
    client.readContract({address:deployment.vault,abi:AXI_ABI,functionName:'paused',blockNumber:block.number})
  ]);
  if(corePaused!==false||vaultPaused!==false)throw Error('New staking is not open. Your legacy stake can stay in place; retry after the new pools are unpaused.');
  const after=await client.getBlock({blockNumber:block.number});
  if(after.hash!==block.hash)throw Error('The migration readiness snapshot changed. Refresh to retry.');
  return block;
}

export type MigrationPositions={principal?:bigint;receipts?:bigint;autoShares?:bigint;liquid?:bigint;errors:string[];block:bigint};
const POSITIONS_ABI=parseAbi(['function balanceOf(address) view returns(uint256)','function sharesOf(address) view returns(uint256)']);
export async function readMigrationPositions(client:BaseClient,deployment:XiDeployment,user:Address,legacy:BaseRegistry['legacy']):Promise<MigrationPositions>{
  if(deployment.iAERO.toLowerCase()!==legacy.iAERO.toLowerCase())throw Error('The migration destination uses a different staking token. Refresh the configuration.');
  const block=await assertMigrationReady(client,deployment);
  // Read principal independently of the page-wide reward refresh. A completed
  // compound may have increased the old stake before that refresh finishes.
  const jobs=[['principal',legacy.epochDistributor,'balanceOf'],['receipts',legacy.stiAERO,'balanceOf'],['autoShares',legacy.autoVault,'sharesOf'],['liquid',legacy.iAERO,'balanceOf']] as const;
  const result:MigrationPositions={block:block.number,errors:[]};
  const values=await Promise.allSettled(jobs.map(([,address,functionName])=>client.readContract({address,abi:POSITIONS_ABI,functionName,args:[user],blockNumber:block.number})));
  const labels=['Legacy stake','Legacy staking receipts','Legacy AutoVault shares','Wallet iAERO'];
  values.forEach((value,i)=>{if(value.status==='fulfilled'&&typeof value.value==='bigint'&&value.value>=0n)result[jobs[i][0]]=value.value;else result.errors.push(labels[i]+' could not be read. Recheck before using that balance.');});
  if((await client.getBlock({blockNumber:block.number})).hash!==block.hash)throw Error('The migration balance snapshot changed. Refresh to retry.');
  return result;
}
