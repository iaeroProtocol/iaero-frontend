// A-M1 (17 Nov 2026 full website audit): the sweep opened with every scanned
// balance selected at 100%, including principal (USDC, WETH, AERO, old AERO,
// LIQ), and its footnote said otherwise. Now no wallet balance starts
// selected; only amounts this flow itself received (receipt-reconciled).
import {describe,expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import type {Address} from 'viem';
import registry from '../config/base.registry.json';
import depositManifest from '../config/aero-deposit.json';
import {initialSweepSelection,sweepIncludesPrincipal,sweepPrincipalTokens,type SweepToken} from '../src/live/sweep';
import type {Bootstrap} from '../src/live/types';

const boot={registry} as unknown as Bootstrap,E=10n**18n;
const rndr='0x0000000000000000000000000000000012345678' as Address;
const token=(address:string,symbol:string,balance:bigint,decimals:number|null=18):SweepToken=>({token:address as Address,symbol,decimals,balance});
const wallet=[
 token(registry.legacy.USDC,'USDC',50_000000n,6),token(registry.legacy.WETH,'WETH',2n*E),token(registry.aero.token,'AERO',300n*E),
 token(depositManifest.oldAero,'AERO (legacy)',40n*E),token(registry.legacy.LIQ,'LIQ',9000n*E),token(rndr,'(RNDR)',7n*E)
];
const key=(a:string)=>a.toLowerCase();

describe('A-M1: sweep default selection',()=>{
 it('treats USDC, WETH, AERO, pre-upgrade AERO and LIQ as principal, from the reviewed registry and deposit manifest',()=>{
  expect([...sweepPrincipalTokens(boot)].sort()).toEqual([registry.legacy.USDC,registry.legacy.WETH,registry.aero.token,depositManifest.oldAero,registry.legacy.LIQ].map(key).sort());
  expect(sweepPrincipalTokens(boot).has(key(rndr))).toBe(false);
 });
 it('opens a wallet sweep (Sweep to USDC, Convert to liquid iAERO, Customise, Use tokens already in my wallet) with nothing selected',()=>{
  const {selected,amounts}=initialSweepSelection(boot,wallet,undefined);
  expect(selected.size).toBe(0);
  // Ticking a row still offers the whole balance, as before.
  expect(amounts[key(registry.legacy.WETH)]).toBe('2');expect(amounts[key(rndr)]).toBe('7');expect(amounts[key(registry.legacy.USDC)]).toBe('50');
 });
 it('after claims in this flow, selects only the received amounts, never the wallet balance of any token',()=>{
  const received=new Map<string,bigint>([[key(rndr),3n*E],[key(registry.legacy.WETH),E/2n],[key(registry.legacy.USDC),7_000000n]]);
  const {selected,amounts}=initialSweepSelection(boot,wallet,received);
  expect([...selected].sort()).toEqual([key(rndr),key(registry.legacy.WETH),key(registry.legacy.USDC)].sort());
  // Exactly the receipt amounts, never the larger wallet balance.
  expect(amounts[key(rndr)]).toBe('3');expect(amounts[key(registry.legacy.WETH)]).toBe('0.5');expect(amounts[key(registry.legacy.USDC)]).toBe('7');
  // AERO, pre-upgrade AERO and LIQ were not received: unselected at their wallet balance.
  for(const t of [registry.aero.token,depositManifest.oldAero,registry.legacy.LIQ])expect(selected.has(key(t))).toBe(false);
  expect(amounts[key(registry.legacy.LIQ)]).toBe('9000');
  // A USDC sweep never selects USDC, received or not.
  expect(initialSweepSelection(boot,wallet,received,true,'USDC').selected.has(key(registry.legacy.USDC))).toBe(false);
 });
 it('labels principal only when an amount goes beyond what this flow received',()=>{
  const received=new Map<string,bigint>([[key(registry.legacy.USDC),7_000000n]]);
  expect(sweepIncludesPrincipal(boot,registry.legacy.USDC,7_000000n,received)).toBe(false);
  expect(sweepIncludesPrincipal(boot,registry.legacy.USDC,7_000001n,received)).toBe(true);
  expect(sweepIncludesPrincipal(boot,registry.legacy.WETH,1n,undefined)).toBe(true);
  expect(sweepIncludesPrincipal(boot,depositManifest.oldAero,1n,received)).toBe(true);
  expect(sweepIncludesPrincipal(boot,rndr,10n*E,undefined)).toBe(false);
 });
 it('caps a received amount at the wallet balance and selects nothing once the received amounts are no longer valid',()=>{
  expect(initialSweepSelection(boot,wallet,new Map([[key(rndr),70n*E]])).amounts[key(rndr)]).toBe('7');
  const invalid=initialSweepSelection(boot,wallet,new Map([[key(rndr),3n*E]]),false);
  expect(invalid.selected.size).toBe(0);expect(Object.values(invalid.amounts).every(v=>v==='0')).toBe(true);
 });
 it('uses that selection in the dialog, labels principal in the rows and the review, and states the rule in the footnote',()=>{
  const view=readFileSync('src/live/sweep-view.tsx','utf8');
  expect(view).toContain('initialSweepSelection(boot,data.tokens,claimed.current,receivedSelectionValid.current,mode)');
  expect(view).not.toContain("if(amount>0n&&(!usdc||mode!=='USDC'))next.add(key)");
  expect(view).toContain("'Principal token · never pre-selected'");
  expect(view).toContain("sweepIncludesPrincipal(boot,t.token,t.amount,claimed.current)?' · principal':''");
  expect(view).toContain('This sweep includes principal: ');
  expect(view).toContain('Nothing starts selected except amounts received in this flow. Your USDC, WETH, AERO, pre-upgrade AERO and LIQ balances are principal and are never selected automatically.');
  expect(view).not.toContain('USDC already in your wallet is used only if selected.');
 });
});
