import {REALISED_CONFIGURATION_HASH,realisedTotals,type RealisedReceipt,type RealisedYield} from '../../src/protocol-data/realised-yield';
import config from '../../config/realised-rewards.json';
export function realisedReport(now=Date.now()):RealisedYield{
 const end=Math.floor(now/1000)-600,tx='0x'+'11'.repeat(32),hash='0x'+'22'.repeat(32);
 const receipts:RealisedReceipt[]=[{id:`8453:${tx}:1`,converter:config.converters[0].address,beneficiary:'iAERO',kind:'swap',token:'0x'+'33'.repeat(20),amount:'1000000000000000000',usdc:'7000000',block:'120',blockHash:hash,timestamp:end-10,transactionHash:tx,logIndex:1},
  {id:`8453:${tx}:2`,converter:config.converters[2].address,beneficiary:'LIQ',kind:'direct-usdc',token:config.usdc,amount:'5000000',usdc:'5000000',block:'120',blockHash:hash,timestamp:end-10,transactionHash:tx,logIndex:2}];
 return {version:1,scope:'staking-converters',configurationHash:REALISED_CONFIGURATION_HASH,status:'complete',reason:null,windowStart:end-604800,windowEnd:end,
  asOfBlock:'123',blockHash:hash,readAtMs:now,providers:1,scannedFromBlock:'1',scannedFromTimestamp:end-604800,
  ...realisedTotals(receipts),inventoryComplete:true,unsold:[],unsoldPartial:false,unsoldValueUsdcWad:'0',receipts,trackedTokens:[config.usdc,'0x'+'33'.repeat(20)]};
}
