import {annualisedApy,simpleApr,CAPITAL_BASIS,type YieldIaeroMarket} from '../../src/protocol-data/yield-model';
const E=10n**18n;
/** A window-end iAERO market at 1 USDC per iAERO, so its gross capital equals `capital` (USDC wad). */
export function marketWorth(capital:bigint|string,observedAt:number,staked:bigint|string=capital):YieldIaeroMarket{
 return {block:'1',observedAt,aeroPriceUsdcWad:E.toString(),iaeroPegWad:E.toString(),iaeroPriceUsdcWad:E.toString(),iaeroTotalSupply:BigInt(capital).toString(),iaeroDecimals:18,xiaeroTotalStaked:BigInt(staked).toString(),xiaeroCore:'0x44d8172b95a208082327f58c5b42269d48a34847',stakersBps:8000,errors:[]};
}
/** Adds the iAERO window-end basis fields to a test annualised rate, priced at 1 USDC per iAERO with the whole supply staked. */
export function withBasis<T extends {earnedApy:number|null;earnedIncomeUsdcWad:string|null;capitalUsdcWad:string|null;windowSeconds:number|null;windowEnd:number;earnedUnavailableReason:string|null}>(a:T,staked?:bigint){
 const capital=a.capitalUsdcWad===null?null:BigInt(a.capitalUsdcWad),stake=staked??capital,net=a.earnedApy!==null&&a.earnedIncomeUsdcWad!==null?BigInt(a.earnedIncomeUsdcWad)*8000n/10000n:null;
 const netApy=net!==null&&stake!==null&&a.windowSeconds!==null?annualisedApy(net,stake,a.windowSeconds):null;
 return {...a,capitalBasis:capital===null?null:CAPITAL_BASIS,grossApy:a.earnedApy,grossApr:a.earnedApy===null?null:simpleApr(BigInt(a.earnedIncomeUsdcWad!),capital!,a.windowSeconds!),stakersNetApy:netApy,stakersNetApr:netApy===null?null:simpleApr(net!,stake!,a.windowSeconds!),stakersNetIncomeUsdcWad:netApy===null?null:net!.toString(),stakersCapitalUsdcWad:netApy===null?null:stake!.toString(),stakersBps:8000,iaeroPriceUsdcWad:capital===null?null:E.toString(),iaeroPriceObservedAt:capital===null?null:a.windowEnd,iaeroPriceBlock:capital===null?null:'1',iaeroTotalSupply:capital===null?null:capital.toString(),iaeroDecimals:capital===null?null:18,xiaeroTotalStaked:capital===null?null:stake!.toString(),stakersNetUnavailableReason:netApy===null?a.earnedUnavailableReason??'The stakers’ return could not be annualised.':null};
}
