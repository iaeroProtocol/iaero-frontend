import {describe,expect,it} from 'vitest';
import {historyHealth} from '../worker/health';
import {realisedReport} from './helpers/realised-report';
describe('realised receipt health',()=>{
 it('reports a conversion evidence outage without treating it as zero income or a healthy collector result',()=>{
  const now=Date.now(),legacy={complete:true,readAtMs:now},base={readAtMs:now,summary:{historyComplete:true,independentCoverageComplete:false,pendingPartial:false},assets:[],errors:[]};
  expect(historyHealth(base,legacy,true,now)).toMatchObject({healthy:true,realisedReceiptsComplete:null});
  expect(historyHealth({...base,realised:realisedReport(now)},legacy,true,now)).toMatchObject({healthy:true,realisedReceiptsComplete:true});
  expect(historyHealth({...base,realised:realisedReport(now-900001)},legacy,true,now)).toMatchObject({healthy:false,realisedReceiptsComplete:false});
  expect(historyHealth({...base,realised:{...realisedReport(now),status:'unavailable'}},legacy,true,now)).toMatchObject({healthy:false,status:'partial',realisedReceiptsComplete:false});
 });
});
