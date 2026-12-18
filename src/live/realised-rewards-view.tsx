import {formatUnits} from 'viem';
import {Icon} from '../icons';
import type {RealisedYield} from '../protocol-data/realised-yield';
import {REALISED_CONFIGURATION_HASH} from '../protocol-data/realised-yield';
import policy from '../../config/protocol-yield.json';
import {freshYieldPrice} from '../protocol-data/yield-price';
import {SERVER_CLOCK_SKEW_MS,YIELD_REPORT_MAX_AGE_MS} from '../protocol-data/yield-freshness';

const cash=(value:string|null|undefined)=>value==null?'—':Number(formatUnits(BigInt(value),18)).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const date=(seconds:number)=>new Date(seconds*1000).toLocaleString('en-GB',{timeZone:'UTC'});
export const realisedAvailable=(data:RealisedYield|undefined,now=Date.now())=>!!data&&data.status==='complete'&&data.configurationHash===REALISED_CONFIGURATION_HASH&&now-data.readAtMs<=YIELD_REPORT_MAX_AGE_MS&&data.readAtMs<=now+SERVER_CLOCK_SKEW_MS;
export const unsoldAvailable=(data:RealisedYield,now=Date.now())=>freshYieldPrice(data.windowEnd,policy.pricing.maxAgeSeconds,policy.pricing.maxFutureSeconds,now/1000);

export function RealisedRewardsDetails({data}:{data:RealisedYield|undefined}){
 const available=realisedAvailable(data),poolPricesFresh=data?unsoldAvailable(data):false;
 return <details className="yield-details realised-reward-details"><summary>USDC receipts & awaiting conversion <Icon name="chevron" size={15}/></summary><div>
  <p>USDC realised for the iAERO and LIQ staking shares: successful swaps plus direct harvest USDC, counted once. Peg and protocol treasury allocations are separate. Pushes into staking streams are a later step of the same income.</p>
  <p>These are actual proceeds at the sale or funding time. They can include previously accrued or recovered rewards; they are not a measure of income newly earned this week.</p>
  {!available?<p role="status">{data?.reason??'Finalized USDC receipt evidence is being collected. Saved claim history remains available.'}</p>:<>
   <p>Realised window: {date(data!.windowStart)} – {date(data!.windowEnd)} UTC. {data!.providers===1?'Single-provider observation.':'Two providers agree on the receipts.'}</p>
   <div className="yield-chain-totals" aria-label="Realised staking revenue">
    {data!.beneficiaries.map(row=><div key={row.name}><span>{row.name} staking share</span><strong>{cash(row.valueUsdcWad)} <small>USDC</small></strong><p>Actual swaps and direct USDC</p></div>)}
    <div><span>{data!.unsoldPartial?'Priced subtotal awaiting conversion':'Awaiting conversion'}</span><strong>{cash(poolPricesFresh?data!.unsoldValueUsdcWad:null)} <small>USDC</small></strong><p>{!data!.inventoryComplete?'Some converter balances could not be read.':!poolPricesFresh?'Pool estimates expired; token amounts are retained.':data!.unsoldPartial?'Some assets have no verified pool estimate.':'Estimate from finalized Aero pools'}</p></div>
   </div>
   <p>Swap proceeds: {cash(data!.swapUsdcWad)} USDC. Direct harvest USDC: {cash(data!.directUsdcWad)} USDC. Rewards awaiting conversion are shown separately and are not added to realised proceeds.</p>
   {data!.unsold.map(asset=><div className="yield-asset" key={asset.converter+asset.token}><span><strong>{asset.symbol}</strong><small>{asset.beneficiary} converter</small></span><span><strong>{asset.decimals===null?asset.amount+' raw units':formatUnits(BigInt(asset.amount),asset.decimals)}</strong><small>{asset.valueUsdcWad===null||!poolPricesFresh?'Pool estimate unavailable':'≈ '+cash(asset.valueUsdcWad)+' USDC'}</small></span></div>)}
   <div aria-label="Verified USDC receipts">{data!.receipts.slice(-12).reverse().map(receipt=><div className="yield-claim" key={receipt.id}><span><strong>{receipt.beneficiary} · {receipt.kind==='swap'?'converted to USDC':'direct USDC'}</strong><small>{date(receipt.timestamp)} UTC</small><small>{formatUnits(BigInt(receipt.usdc),6)} USDC</small></span><a href={'https://basescan.org/tx/'+receipt.transactionHash} target="_blank" rel="noreferrer">Receipt <Icon name="up-right" size={13}/></a></div>)}</div>
  </>}
 </div></details>;
}
