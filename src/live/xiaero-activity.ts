import type {Address,Hash} from 'viem';
import {tokenText,type Activity} from '../domain';
import type {XiDeployment} from './xiaero-client';

// Record confirmed sends, including approvals and a completed first step when
// a later step fails. A reward review is not proof of the exact payout amount.
export function xiConfirmedActivity(d:XiDeployment,address:Address,fn:string,args:readonly unknown[],hash:Hash):Activity{
 const token=address.toLowerCase()===d.USDC.toLowerCase()?'USDC':address.toLowerCase()===d.core.toLowerCase()?'xiAERO':'iAERO';
 const approval=fn==='approve';
 const title=approval?(args[1]===0n?'Reset '+token+' allowance':'Approve unlimited '+token+' allowance'):{stake:'Stake iAERO',withdraw:'Withdraw iAERO',getReward:'Claim xiAERO USDC',wrap:'Join aXiAERO compounding',redeem:'Redeem aXiAERO',claimUSDC:'Claim reserved USDC'}[fn];
 if(!title)throw Error('Unrecognized confirmed staking action');
 const claim=fn==='getReward'||fn==='claimUSDC';
 return {id:hash,hash,title,token:approval?'':claim?'USDC':fn==='wrap'?'xiAERO':fn==='redeem'?'aXiAERO':'iAERO',amount:approval?'Allowance only':claim?'Contract-set amount':tokenText(args[0] as bigint,18,6),direction:approval||['stake','wrap','redeem'].includes(fn)?'out':'in',time:Date.now()};
}
