import registry from '../config/base.registry.json' with {type:'json'};
import xiDeployment from '../public/xiaero-config.json' with {type:'json'};
import {readIaeroMarketPrice} from './protocol-metrics.ts';
import {readXiYieldMetrics} from './xiaero-yield.ts';
import type {YieldIaeroMarket} from '../src/protocol-data/yield-model.ts';
type Reader=(address:string,signature:string,args?:readonly unknown[])=>Promise<any>;
type Code=(address:`0x${string}`)=>Promise<`0x${string}`|undefined>;
// The capital basis of every APY, read at the recorder's own Base boundary
// block: the iAERO price (AERO/USDC pool × iAERO/AERO CL pool), iAERO supply
// and the verified xiAERO global stake. The Pages bootstrap reads the same
// values with the same functions (readProtocolMarketMetrics, readXiYieldMetrics).
// A failed leg is stored as null with its reason; nothing is substituted.
export async function readIaeroMarketAt(read:Reader,code:Code,at:{block:string;timestamp:number;independentProviders:number}):Promise<YieldIaeroMarket>{
 const [price,xi]=await Promise.all([readIaeroMarketPrice(read,registry),readXiYieldMetrics(read,code,xiDeployment,registry,{block:at.block,timestamp:at.timestamp,independentProviders:at.independentProviders})]);
 const staked=xi.verified&&typeof xi.totalStaked==='string'&&typeof xi.address==='string';
 return {block:at.block,observedAt:at.timestamp,aeroPriceUsdcWad:price.aeroPriceUsdcWad,iaeroPegWad:price.iaeroPegWad,iaeroPriceUsdcWad:price.iaeroPriceUsdcWad,iaeroTotalSupply:price.iaeroTotalSupply,iaeroDecimals:price.iaeroDecimals,xiaeroTotalStaked:staked?xi.totalStaked!:null,xiaeroCore:staked?xi.address!.toLowerCase():null,stakersBps:xi.stakersBps,errors:[...price.errors,...(staked?[]:[xi.reason??'The xiAERO staking total could not be verified at this finalized block.'])].slice(0,20)};
}
