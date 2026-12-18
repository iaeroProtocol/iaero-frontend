import {afterEach,describe,expect,it,vi} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {RealisedRewardsDetails,realisedAvailable,unsoldAvailable} from '../src/live/realised-rewards-view';
import {realisedReport} from './helpers/realised-report';
import {validateYieldReport} from '../src/protocol-data/validate-report';

afterEach(()=>vi.useRealTimers());
describe('actual USDC and separate unsold estimates',()=>{
 it('labels the beneficiary scope, old-inventory timing and each distinct USDC component',()=>{
  const html=renderToStaticMarkup(createElement(RealisedRewardsDetails,{data:realisedReport()}));
  expect(html).toContain('iAERO staking share');expect(html).toContain('LIQ staking share');
  expect(html).toContain('Swap proceeds: 7.00 USDC. Direct harvest USDC: 5.00 USDC.');
  expect(html).toContain('previously accrued or recovered rewards');expect(html).toContain('not added to realised proceeds');
  expect(html).toContain('Single-provider observation.');
 });
 it('shows unavailable evidence as unknown and never falls back to a partial historical claim subtotal',()=>{
  const html=renderToStaticMarkup(createElement(RealisedRewardsDetails,{data:undefined}));
  expect(html).toContain('being collected');expect(html).not.toContain('0.00');
  const stale=realisedReport(Date.now()-900001);expect(realisedAvailable(stale)).toBe(false);
 });
 it('expires pool estimates independently while the already realised proceeds remain usable',()=>{
  const now=Date.now(),report=realisedReport(now);report.windowStart-=1500;report.windowEnd-=1500;report.windowStart=report.windowEnd-604800;
  vi.useFakeTimers();vi.setSystemTime(now);
  expect(realisedAvailable(report)).toBe(true);expect(unsoldAvailable(report)).toBe(false);
  expect(renderToStaticMarkup(createElement(RealisedRewardsDetails,{data:report}))).toContain('Pool estimates expired');
 });
 it('validates the new report without requiring old stored reports to contain it',()=>{
  const report={positionId:'1584',readAtMs:Date.now(),summary:{historyComplete:true,receivedValueUsdcWad:'7508135544588099574874',receivedPartial:true,pendingValueUsdcWad:'0',pendingPartial:false,receivedApy7d:null,earnedApy7d:null,apyUnavailableReason:null},chains:[],assets:[],claims:[],errors:[],storedClaims:410,storedObservations:1};
  expect(()=>validateYieldReport(report)).not.toThrow();
  const realised=realisedReport(report.readAtMs);expect(()=>validateYieldReport({...report,realised})).not.toThrow();
  expect(()=>validateYieldReport({...report,realised:{...realised,totalUsdcWad:'0'}})).toThrow();
 });
});
