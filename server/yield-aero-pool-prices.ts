import {isAddress,stringToHex} from 'viem';
import registry from '../config/base.registry.json' with {type:'json'};
import type {UnsoldReward} from '../src/protocol-data/realised-yield.ts';
import type {RealisationContext} from './yield-realised.ts';
import {readBoundedJson} from './read-rpc-relay.ts';

const E18=10n**18n,USDC=registry.legacy.USDC.toLowerCase(),WETH=registry.legacy.WETH.toLowerCase();
const same=(a:unknown,b:unknown)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
type PoolPrice={pool:string;quote:string;price:bigint;quoteBalance:bigint};
type TokenPrice={price:bigint;pool:string;viaPool?:string};
/** Discovery returns candidate addresses only. Every price and liquidity value
 * comes from the registered Aero pool at the report's finalized Base block. */
export function createUnsoldAeroPricer(options:{fetchImpl?:typeof fetch;minQuoteLiquidityUsdc?:bigint;budgetMs?:number}={}){
 const fetcher=options.fetchImpl??fetch,minDepth=options.minQuoteLiquidityUsdc??5000n*E18;
 return async function priceUnsold(assets:UnsoldReward[],ctx:RealisationContext){
  const deadline=Date.now()+(options.budgetMs??20000),withinBudget=()=>Date.now()<deadline;
  const tokens=new Map<string,Promise<TokenPrice|null>>(),candidates=new Map<string,Promise<string[]>>();
  let factoriesPromise:Promise<string[]>|undefined;
  const read=(address:string,signature:string,args:readonly unknown[]=[])=>ctx.read(address,signature,args,ctx.block);
  function discover(token:string){
   if(!candidates.has(token))candidates.set(token,(async()=>{
    try{
     if(!withinBudget())return [];
     const response=await fetcher('https://api.dexscreener.com/token-pairs/v1/base/'+token,{headers:{accept:'application/json'},redirect:'manual',signal:AbortSignal.timeout(Math.max(1,Math.min(12000,deadline-Date.now())))});
     if(response.status>=300&&response.status<400||!response.ok){await response.body?.cancel();return [];}
     const rows=await readBoundedJson(response,1_000_000);if(!Array.isArray(rows)||rows.length>1000)return [];
     // External liquidity only orders bounded discovery. It never enters a price.
     return [...new Set(rows.filter(row=>row?.chainId==='base'&&isAddress(row.pairAddress??'')
      &&[row.baseToken?.address,row.quoteToken?.address].some(address=>same(address,token)))
      .sort((a,b)=>(Number.isFinite(b.liquidity?.usd)?b.liquidity.usd:0)-(Number.isFinite(a.liquidity?.usd)?a.liquidity.usd:0))
      .map(row=>row.pairAddress.toLowerCase()))].slice(0,8) as string[];
    }catch{return [];}
   })());
   return candidates.get(token)!;
  }
  async function poolPrice(pool:string,token:string,decimals:number):Promise<PoolPrice|null>{
   try{
    factoriesPromise??=read(registry.sweep.factoryRegistry,'function targetFactories() view returns(address[])');
    const [factories,factory,targetFactory,t0,t1]=await Promise.all([factoriesPromise,
     read(pool,'function factory() view returns(address)'),read(registry.sweep.factoryRegistry,'function targetToFactory(address) view returns(address)',[pool]),
     read(pool,'function token0() view returns(address)'),read(pool,'function token1() view returns(address)')]);
    if(!isAddress(factory)||!same(factory,targetFactory)||!factories.some(value=>same(value,factory))
     ||await read(factory,'function isPool(address) view returns(bool)',[pool])!==true)return null;
    const asset0=same(t0,token),quote=String(asset0?t1:t0).toLowerCase();
    if(!asset0&&!same(t1,token)||![USDC,WETH].includes(quote)||same(quote,token))return null;
    const [actualDecimals,quoteDecimals,balance]=await Promise.all([read(token,'function decimals() view returns(uint8)'),read(quote,'function decimals() view returns(uint8)'),
     read(quote,'function balanceOf(address) view returns(uint256)',[pool])]);
    if(actualDecimals!==decimals||quoteDecimals!==(quote===USDC?6:18)||balance<=0n)return null;
    let price:bigint,quoteDepth=BigInt(balance);
    try{
     const [slot,liquidity]=await Promise.all([read(pool,'function slot0() view returns(uint160,int24,uint16,uint16,uint16,bool)'),read(pool,'function liquidity() view returns(uint128)')]);
     if(!Array.isArray(slot)||slot.length!==6||slot[5]!==true||liquidity<=0n||slot[0]<=0n||slot[0]>=2n**160n)return null;
     const square=BigInt(slot[0])**2n,Q192=2n**192n;
     price=(asset0?square:Q192)*10n**BigInt(decimals)*E18/((asset0?Q192:square)*10n**BigInt(quoteDecimals));
     const virtualQuote=asset0?BigInt(liquidity)*BigInt(slot[0])/2n**96n:BigInt(liquidity)*2n**96n/BigInt(slot[0]);
     if(virtualQuote<quoteDepth)quoteDepth=virtualQuote;
    }catch{
     const [reserves,type]=await Promise.all([read(pool,'function getReserves() view returns(uint256,uint256,uint256)'),read(pool,'function POOL_TYPE() view returns(bytes32)')]);
     const rin=BigInt(reserves[asset0?0:1]),rout=BigInt(reserves[asset0?1:0]);
     if(rin<=0n||rout<=0n)return null;
     if(rout<quoteDepth)quoteDepth=rout;
     const inputScale=10n**BigInt(decimals),outputScale=10n**BigInt(quoteDecimals);
     if(same(type,stringToHex('V2_VOLATILE',{size:32})))price=rout*inputScale*E18/(rin*outputScale);
     else if(same(type,stringToHex('V2_STABLE',{size:32}))){
      const x=rin*E18/inputScale,y=rout*E18/outputScale;
      if(x<=0n||y<=0n)return null;
      price=E18*y*(3n*x*x+y*y)/(x*(x*x+3n*y*y));
     }else return null;
    }
    return price>0n&&price<2n**256n?{pool,quote,price,quoteBalance:quoteDepth}:null;
   }catch{return null;}
  }
  function tokenPrice(token:string,decimals:number):Promise<TokenPrice|null>{
   if(tokens.has(token))return tokens.get(token)!;
   const job=(async()=>{
    let best:{value:TokenPrice;depth:bigint}|undefined;
    for(const pool of await discover(token)){
     if(!withinBudget())break;
     const candidate=await poolPrice(pool,token,decimals);if(!candidate)continue;
     let price=candidate.price,depth=candidate.quoteBalance*10n**12n,viaPool:string|undefined;
     if(candidate.quote===WETH){
      if(token===WETH)continue;
      const hub=await tokenPrice(WETH,18);if(!hub)continue;
      price=price*hub.price/E18;depth=candidate.quoteBalance*hub.price/E18;viaPool=hub.pool;
     }
     if(depth<minDepth||price<=0n)continue;
     if(!best||depth>best.depth)best={depth,value:{price,pool,...(viaPool?{viaPool}:{})}};
    }
    return best?.value??null;
   })();tokens.set(token,job);return job;
  }
  for(const asset of assets){
   if(!withinBudget())break;
   if(asset.valueUsdcWad!==null||asset.decimals===null)continue;
   const price=await tokenPrice(BigInt(asset.token)===0n?WETH:asset.token.toLowerCase(),asset.decimals);if(!price)continue;
   asset.valueUsdcWad=(BigInt(asset.amount)*price.price/10n**BigInt(asset.decimals)).toString();
   asset.poolPrice={pool:price.pool,...(price.viaPool?{viaPool:price.viaPool}:{}),block:ctx.block.toString()};
  }
 };
}
