import {expect,it} from 'vitest';
import {matchingCurrentPositionRead,sameDisplayDeployment,transientCurrentReadError} from '../src/live/current-position-state';
const a='0x'+'11'.repeat(20),b='0x'+'22'.repeat(20),h='0x'+'aa'.repeat(32);
function fixture(){const data={address:a,wallet:{address:a},at:1000} as any;return {address:a,chainId:8453,confirmedHashes:[h],currentPositionRead:{address:a,walletChain:8453,generation:3,confirmation:h,data,loading:false}} as any;}
it('binds every shared display to account, wallet chain, generation and confirmation',()=>{
 const state=fixture();expect(matchingCurrentPositionRead(state,3)).toBe(state.currentPositionRead);
 for(const patch of [{address:b},{chainId:1},{confirmedHashes:[]},{confirmedHashes:['0x'+'bb'.repeat(32)]}])expect(matchingCurrentPositionRead({...state,...patch},3)).toBeUndefined();
 expect(matchingCurrentPositionRead(state,4)).toBeUndefined();
 state.currentPositionRead.data.address=b;expect(matchingCurrentPositionRead(state,3)).toBeUndefined();
 state.currentPositionRead.data.address=a;state.currentPositionRead.data.wallet.address=b;expect(matchingCurrentPositionRead(state,3)).toBeUndefined();
});
it('compares complete deployment bindings without depending on JSON key order or hex case',()=>{
 expect(sameDisplayDeployment({core:a,codeHashes:{core:h},enabled:true},{enabled:true,codeHashes:{core:h.toUpperCase()},core:a})).toBe(true);
 expect(sameDisplayDeployment({core:a,enabled:true},{core:b,enabled:true})).toBe(false);expect(sameDisplayDeployment(undefined,{})).toBe(false);
});
it('permits bounded retention only for connection failures, never a semantic or snapshot failure',()=>{
 expect(transientCurrentReadError(Object.assign(Error('unavailable'),{name:'HttpRequestError'}))).toBe(true);
 expect(transientCurrentReadError({cause:{name:'TimeoutError'}})).toBe(true);
 expect(transientCurrentReadError(Error('Staking runtime does not match'))).toBe(false);
 expect(transientCurrentReadError(Error('The principal snapshot changed'))).toBe(false);
});
