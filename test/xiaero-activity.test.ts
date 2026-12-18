import {it,expect} from 'vitest';
import {xiConfirmedActivity} from '../src/live/xiaero-activity';
import type {Address,Hash} from 'viem';
import type {XiDeployment} from '../src/live/xiaero-client';
const d={iAERO:'0x'+'11'.repeat(20),core:'0x'+'22'.repeat(20),USDC:'0x'+'33'.repeat(20),vault:'0x'+'44'.repeat(20)} as XiDeployment,hash=('0x'+'55'.repeat(32)) as Hash;
it('does not report an old reward preview as the exact amount paid',()=>{
 for(const fn of ['getReward','claimUSDC'])expect(xiConfirmedActivity(d,d.core,fn,[],hash)).toMatchObject({hash,amount:'Contract-set amount',token:'USDC',direction:'in'});
});
it('records the actual sent principal amount and distinguishes receipts from compounding shares',()=>{
 expect(xiConfirmedActivity(d,d.core,'stake',[5n*10n**18n],hash)).toMatchObject({amount:'5.000000',token:'iAERO',direction:'out'});
 expect(xiConfirmedActivity(d,d.vault,'wrap',[5n*10n**18n],hash).token).toBe('xiAERO');
 expect(xiConfirmedActivity(d,d.vault,'redeem',[5n*10n**18n],hash).token).toBe('aXiAERO');
});
