import {describe,expect,it} from 'vitest';
import {postCutoverOverview} from '../src/live/overview-model-current';
const unit=10n**18n;

describe('post-cutover overview',()=>{
 it('counts liquid, xiAERO and aXiAERO underlying once, excluding old positions',()=>{
  const position={xi:20n*unit,axiPrincipal:10n*unit,legacyPrincipal:500n*unit,legacyAutoShares:300n*unit,cash:2000000n,exitCash:1000000n};
  expect(postCutoverOverview(100n*unit,position)).toEqual({principal:{total:130n*unit,complete:true},cash:{total:3000000n,complete:true}});
 });
 it('keeps unavailable amounts unknown, including the initial unloaded state',()=>{
  expect(postCutoverOverview(undefined)).toEqual({principal:{total:undefined,complete:false},cash:{total:undefined,complete:false}});
 });
 it('labels partially read holdings and payable USDC as incomplete subtotals',()=>{
  expect(postCutoverOverview(100n*unit,{xi:20n*unit,cash:2000000n})).toEqual({principal:{total:120n*unit,complete:false},cash:{total:2000000n,complete:false}});
 });
 it('preserves verified zero balances without manufacturing unavailable ones',()=>{
  expect(postCutoverOverview(0n,{xi:0n,axiPrincipal:0n,cash:0n,exitCash:0n})).toEqual({principal:{total:0n,complete:true},cash:{total:0n,complete:true}});
 });
});
