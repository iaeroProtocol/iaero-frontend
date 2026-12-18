import {formatUnits} from 'viem';
import {usePreview} from '../store';
import {Icon} from '../icons';
import {acceptedReadCoverage} from '../protocol-data/read-coverage';
import {SERVER_CLOCK_SKEW_MS} from '../protocol-data/yield-freshness';
import {useReadExpiry} from './use-retained-read';
import type {XiPositionScope} from './position-model';
import type {Bootstrap} from './types';
import {REVIEWED_LIQ_BINDING} from '../protocol/liq-v3-deployment';
import depositManifest from '../../config/aero-deposit.json' with {type:'json'};
const sameAddress=(a:unknown,b:unknown)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
// [C-M1/D-M4, C-L2: 17 Nov 2026 audit] Each row names what the contract is.
// The protocol NFT holder is labelled by identity (the AeroStakeVault contract
// today), never as the Safe. The protocol Safe is the deposit contract's
// treasury link (verified on chain at bootstrap; else the reviewed manifest
// value). LIQ staking is the live LIQ USDC pool, the only core the reviewed
// LIQ binding accepts. No address is listed twice.
export function transparencyContracts(b:Bootstrap|undefined,xi?:XiPositionScope,currentOnly=false):[string,string][]{
 if(!b)return [];
 const id=b.registry.aero.protocolNft,holder=b.metrics.protocolNftOwner,vault=b.deposit?.vault,safe=b.deposit?.treasury??depositManifest.treasury;
 const holderLabel=sameAddress(holder,vault)?'AeroStakeVault (holds #'+id+')':sameAddress(holder,safe)?'Protocol Safe (holds #'+id+')':'Holder of #'+id;
 const rows:[string,unknown][]=[['iAERO',b.registry.legacy.iAERO],['Protocol sAERO NFT',b.registry.aero.votingEscrow],[holderLabel,holder],['Protocol Safe',safe],...(!currentOnly?[['Previous staking',b.registry.legacy.epochDistributor] as [string,unknown]]:[]),...(xi?.deployment?[['xiAERO staking',xi.deployment.core],['aXiAERO compounding',xi.deployment.vault],['Reward converter',xi.deployment.converter],['Swap policy',xi.deployment.policy],['iAERO price oracle',xi.deployment.oracle]] as [string,unknown][]:[]),['LIQ staking (USDC pool)',REVIEWED_LIQ_BINDING.core],...(!currentOnly?[['Previous LIQ staking',b.registry.liqStaking?.distributor] as [string,unknown]]:[]),['Deposit contract',b.deposit?.address],['AeroStakeVault',vault],...Object.entries(currentOnly?{}:b.newStack?.addresses??{}).filter(([k])=>!['chainId','iAERO','USDC','epochDistributor','stiAERO','autoVault'].includes(k))];
 const seen=new Set<string>(),out:[string,string][]=[];
 for(const [name,address] of rows)if(typeof address==='string'&&/^0x[\da-fA-F]{40}$/.test(address)&&!seen.has(address.toLowerCase())){seen.add(address.toLowerCase());out.push([name,address]);}
 return out;
}
export const TRANSPARENCY_CHAIN_NAMES:Record<string,string>={'0':'Unallocated','8453':'Base','1':'Ethereum','4663':'Robinhood Chain','42161':'Arbitrum','10':'Optimism','57073':'Ink','99901':'Elysium'};
export function ProtocolTransparency({xi,currentOnly=false}:{xi?:XiPositionScope;currentOnly?:boolean}={}){
 const b=usePreview().live?.boot,m=b?.metrics.market,priceExpired=useReadExpiry(m?.readAtMs,120000,SERVER_CLOCK_SKEW_MS),priceFresh=!!m&&!priceExpired&&Number.isSafeInteger(m.readAtMs)&&m.asOfBlock===b?.snapshot.block&&m.blockTimestamp===b?.snapshot.timestamp&&acceptedReadCoverage(m.readProviders,b?.readCoverage),uint=(n:unknown):n is string=>typeof n==='string'&&/^\d{1,78}$/.test(n),units=(n:string|undefined|null,d=18)=>!uint(n)?'—':Number(formatUnits(BigInt(n),d)).toLocaleString('en-US',{maximumFractionDigits:4}),names=TRANSPARENCY_CHAIN_NAMES,addresses=transparencyContracts(b,xi,currentOnly),backing=uint(b?.metrics.backingAero)?BigInt(b!.metrics.backingAero):0n;
 return <details className="card protocol-transparency"><summary><span><Icon name="shield" size={19}/><strong>Protocol transparency</strong></span><Icon name="chevron" size={16}/></summary><div><p>Backing, supply, custody and current allocation from the same finalized Base block. Each amount belongs to this observed protocol snapshot.</p><dl className="transparency-metrics"><div><dt>iAERO supply</dt><dd>{units(priceFresh?m?.iaeroTotalSupply:null,m?.iaeroDecimals??18)} iAERO</dd></div><div><dt>Backing per iAERO</dt><dd>{units(priceFresh?m?.backingPerIaeroWad:null)} AERO</dd></div><div><dt>Direct iAERO price</dt><dd>{units(priceFresh?m?.iaeroPriceUsdcWad:null)} USDC</dd></div><div><dt>Primary protocol NFT</dt><dd>#{b?.registry.aero.protocolNft??'—'}</dd></div><div><dt>Finalized block</dt><dd>{b?.snapshot.block??'—'}</dd></div></dl><h3>Primary stake allocation</h3>{b?.metrics.allocations?<div className="allocation-list">{b.metrics.allocations.map(a=><div key={a.chainId}><span>{names[a.chainId]??'Chain '+a.chainId}</span><strong>{units(a.amount)} AERO</strong><small>{backing>0n&&uint(a.amount)?(Number(BigInt(a.amount)*10000n/backing)/100).toFixed(2)+'%':'—'}</small></div>)}</div>:<p>Allocation readback unavailable; no empty allocation is inferred.</p>}<h3>Connected contracts</h3><div className="contract-directory">{addresses.map(([name,address])=><a key={name} href={'https://basescan.org/address/'+address} target="_blank" rel="noreferrer"><strong>{name}</strong><span>{address.slice(0,8)}…{address.slice(-6)} <Icon name="up-right" size={13}/></span></a>)}</div>{xi?.enabled&&<p>{xi.snapshot?xi.snapshot.verificationErrors?.length?'Some staking verification is unavailable. Only verified principal is included; see Stake & claim for available actions.':'Principal and receipt contract runtimes verified. Entry configuration is checked on Stake & claim.':'xiAERO deployment verification is pending. Previous claims remain available.'}</p>}{!xi?.enabled&&!b?.newStackReady&&<p>{b?.deposit?.verified?'Deposit contract verified. The replacement staking stream and wrappers remain gated pending deployment.':'New deposit and staking connections await verified deployment.'}</p>}</div></details>;
}
