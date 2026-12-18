import {it,expect} from 'vitest';
import {liqYieldReadProblem} from '../src/live/liq-yield-view';
it('accepts a fresh verified empty pool instead of retaining the earlier estimate',()=>{expect(liqYieldReadProblem({stakingVersion:'v3-usdc',status:'unavailable',aprPct:null,totalStaked:'0',reason:'No LIQ is staked in the new USDC pool yet.'} as any)).toBeUndefined();});
it('accepts a fresh paused pool result',()=>{expect(liqYieldReadProblem({stakingVersion:'v3-usdc',status:'unavailable',aprPct:null,totalStaked:'10',reason:'LIQ staking is paused.'} as any)).toBeUndefined();});
it('keeps transient proof outages separate from authoritative empty results',()=>{expect(liqYieldReadProblem({stakingVersion:'v3-usdc',status:'unavailable',aprPct:null,totalStaked:null,reason:'Verified LIQ staking totals are unavailable.'} as any)).toBeTruthy();});
