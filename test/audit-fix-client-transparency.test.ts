// C-M1 = D-M4 and C-L2 (17 Nov 2026 full website audit): "Owner Safe" showed
// the AeroStakeVault contract (the holder of #1584), the protocol Safe was not
// listed, the vault appeared twice, and "LIQ staking" linked the legacy
// distributor instead of the live LIQ USDC pool.
import {describe,expect,it} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import registry from '../config/base.registry.json';
import depositManifest from '../config/aero-deposit.json';
import {Context,type Store} from '../src/store';
import {ProtocolTransparency,transparencyContracts} from '../src/live/transparency';
import {initialLiveState,type Bootstrap} from '../src/live/types';

const VAULT='0xA21cA21973681bB68A42B8387E86cA7c144D2de2',SAFE='0x1039CB48254a3150fC604d4B9ea08F66f4739D37',LIQ_POOL='0xb72e2d351ad60b97542227ccf58cf9846d1866d1';
const boot=(extra:Partial<Bootstrap['metrics']>={},deposit:Bootstrap['deposit']={verified:true,reason:'ok',address:depositManifest.address as `0x${string}`,vault:VAULT,treasury:SAFE})=>({registry,deposit,snapshot:{block:'1',hash:'0x'+'11'.repeat(32),timestamp:1,independentProviders:2},metrics:{protocolNftOwner:VAULT,...extra}}) as unknown as Bootstrap;
const render=(b:Bootstrap,currentOnly=false)=>renderToStaticMarkup(createElement(Context.Provider,{value:{mode:'live',live:{...initialLiveState(),boot:b}} as unknown as Store},createElement(ProtocolTransparency as (p:{currentOnly?:boolean})=>ReturnType<typeof ProtocolTransparency>,{currentOnly})));

describe('C-M1/D-M4 and C-L2: protocol transparency contracts',()=>{
 it('labels the NFT holder as the AeroStakeVault, lists the protocol Safe once, and never calls the vault the Safe',()=>{
  const rows=transparencyContracts(boot());
  expect(rows).toContainEqual(['AeroStakeVault (holds #1584)',VAULT]);
  expect(rows).toContainEqual(['Protocol Safe',SAFE]);
  expect(rows.some(([name])=>name==='Owner Safe')).toBe(false);
  const addresses=rows.map(([,a])=>a.toLowerCase());expect(new Set(addresses).size).toBe(addresses.length);
  expect(rows.filter(([,a])=>a.toLowerCase()===VAULT.toLowerCase())).toHaveLength(1);
 });
 it('points LIQ staking at the live LIQ USDC pool; the legacy distributor is only a labelled previous contract',()=>{
  expect(transparencyContracts(boot())).toContainEqual(['LIQ staking (USDC pool)',LIQ_POOL]);
  expect(transparencyContracts(boot())).toContainEqual(['Previous LIQ staking',registry.liqStaking.distributor]);
  const current=transparencyContracts(boot(),undefined,true);
  expect(current.some(([,a])=>a.toLowerCase()===registry.liqStaking.distributor.toLowerCase())).toBe(false);
  expect(current).toContainEqual(['LIQ staking (USDC pool)',LIQ_POOL]);
 });
 it('takes the Safe from the reviewed deposit manifest when the deposit link is unverified, and labels a holder by identity',()=>{
  const unverified=transparencyContracts(boot({},{verified:false,reason:'unavailable'}));
  expect(unverified).toContainEqual(['Protocol Safe',depositManifest.treasury]);
  // Without the vault link, the holder is not named as anything it is not proven to be.
  expect(unverified).toContainEqual(['Holder of #1584',VAULT]);
  expect(transparencyContracts(boot({protocolNftOwner:SAFE as `0x${string}`}))).toContainEqual(['Protocol Safe (holds #1584)',SAFE]);
 });
 it('renders the corrected labels on the page',()=>{
  const html=render(boot());
  expect(html).toContain('AeroStakeVault (holds #1584)');expect(html).toContain('Protocol Safe');
  expect(html).not.toContain('Owner Safe');expect(html).not.toContain('Backing vault');
  expect(html).toContain('https://basescan.org/address/'+SAFE);expect(html).toContain('https://basescan.org/address/'+LIQ_POOL);
  expect(html.split('https://basescan.org/address/'+VAULT).length-1).toBe(1);
 });
});
