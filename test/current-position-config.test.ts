import {expect,it} from 'vitest';
import xi from '../public/xiaero-config.json';
import liq from '../public/liq-v3-config.json';
import {fetchCurrentPositionConfig} from '../src/live/current-position-config';
const xiDeployment=(xi as any).deployment??xi,liqDeployment=(liq as any).deployment??liq;
it('keeps the LIQ configuration independent of an unavailable xiAERO configuration',async()=>{
 const result=await fetchCurrentPositionConfig((async path=>String(path).includes('xiaero')?new Response('',{status:503}):Response.json(liq)) as typeof fetch);
 expect(result.xi).toBeUndefined();expect(result.xiError).toBeTruthy();expect(result.liq?.core).toBe(liqDeployment.core);
});
it('honours disabled routes and never replaces them with active compiled guesses',async()=>{
 const result=await fetchCurrentPositionConfig((async path=>Response.json(String(path).includes('xiaero')?{...xiDeployment,enabled:false}:{deployment:{...liqDeployment,enabled:false}})) as typeof fetch);
 expect(result.xi).toBeUndefined();expect(result.liq).toBeUndefined();expect(result.xiError).toBeUndefined();expect(result.liqError).toBeUndefined();
});
it('rejects a changed principal-token namespace without affecting a valid LIQ route',async()=>{
 const result=await fetchCurrentPositionConfig((async path=>Response.json(String(path).includes('xiaero')?{...xiDeployment,iAERO:'0x'+'11'.repeat(20)}:liq)) as typeof fetch);
 expect(result.xi).toBeUndefined();expect(result.xiError).toBeTruthy();expect(result.liq?.core).toBe(liqDeployment.core);
});
