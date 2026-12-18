// C-M2 (17 Nov 2026 full website audit): owner rule "never claim the protocol
// or Safe CANNOT do something it can". The Safe can move a stake the vault
// holds (AeroStakeVault.rescueNFT, Safe only), so the deposit copy now states
// what the USER cannot do, with an equally strong warning.
import {describe,expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {Context,type Store} from '../src/store';
import {DepositPanel} from '../src/live/deposit-view';
import {initialLiveState} from '../src/live/types';

const deposit=readFileSync('src/live/deposit-view.tsx','utf8'),app=readFileSync('src/App.tsx','utf8');
const FORBIDDEN=['cannot be returned','permanently locked','stays locked','becomes permanent protocol backing','Your permanent backing is recorded','One permanent deposit'];

describe('C-M2: deposit wording describes the user, not the Safe',()=>{
 it('renders the route note as a user-facing restriction',()=>{
  const store={mode:'live',live:{...initialLiveState()},connected:false,liveControls:{readClient:()=>({})}} as unknown as Store;
  const html=renderToStaticMarkup(createElement(Context.Provider,{value:store},createElement(DepositPanel,{})));
  expect(html).toContain('<strong>Not redeemable</strong><p>You cannot withdraw deposited AERO or exchange your iAERO back for it. Your iAERO can be transferred, sold or staked.</p>');
  expect(html).not.toContain('stays locked');
 });
 it('removes every claim that the AERO or stake can never leave the protocol',()=>{
  for(const phrase of FORBIDDEN){expect(deposit).not.toContain(phrase);expect(app).not.toContain(phrase);}
 });
 it('keeps the warning just as strong, in the confirmation, the mode heading and How it works',()=>{
  expect(deposit).toContain('You receive liquid iAERO and LIQ. Deposits are not redeemable: your iAERO cannot be exchanged back for your AERO or stake.');
  expect(deposit).toContain("'Your new AERO goes into a permanent-lock stake held by the protocol vault. '}You cannot withdraw it or exchange your iAERO back for it.");
  expect(deposit).toContain('Your entire stake goes to the protocol vault as a permanent-lock stake. Not redeemable.');
  expect(app).toContain('Deposits are not redeemable: deposited AERO goes into a permanent-lock stake held by the protocol vault, and your iAERO cannot be exchanged back for it.');
 });
});
