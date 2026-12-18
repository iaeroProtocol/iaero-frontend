import type {XiSnapshot} from './xiaero-client';

type CurrentStake=Pick<XiSnapshot,'xi'|'axiPrincipal'|'cash'|'exitCash'>;
function subtotal(values:(bigint|undefined)[]){
 const known=values.filter((n):n is bigint=>n!==undefined);
 return {total:known.length?known.reduce((sum,n)=>sum+n,0n):undefined,complete:known.length===values.length};
}

// Current holdings and payable USDC only. Legacy claims and old vaults are
// deliberately absent, and aXiAERO contributes its underlying principal once.
export function postCutoverOverview(liquid:bigint|undefined,position?:CurrentStake){
 return {principal:subtotal([liquid,position?.xi,position?.axiPrincipal]),cash:subtotal([position?.cash,position?.exitCash])};
}
