import {it,expect} from 'vitest';
import {observedIaeroYield,selectIaeroYieldEstimate,selectYieldBootstrap} from '../src/live/iaero-yield';
import {annualisedApy,simpleApr} from '../src/protocol-data/yield-model';
import {PREVIOUS_BASIS_REASON} from '../src/protocol-data/yield-display';
import {withBasis} from './helpers/iaero-market';
const E=10n**18n,now=1793170000000,seconds=3*86400;
function fixture(){
 // The report states the window-end basis: 1,000 iAERO supply at 1 USDC, 500 iAERO staked as xiAERO.
 const data:any={readAtMs:now,positionId:'1584',asOfTimestamp:now/1000,assets:[],summary:{annualised:withBasis({windowStart:now/1000-seconds,windowEnd:now/1000,windowSeconds:seconds,earnedApy:annualisedApy(10n*E,1000n*E,seconds),earnedIncomeUsdcWad:(10n*E).toString(),capitalUsdcWad:(1000n*E).toString(),earnedUnavailableReason:null,earnedPriceObservedAt:now/1000},500n*E)}};
 const boot:any={legacyReady:true,newStackReady:false,snapshot:{block:'123',timestamp:now/1000-1200,independentProviders:2},metrics:{iaeroStaking:{pool:'xiAERO',configured:true,verified:true,address:'0x0000000000000000000000000000000000002329',codeHash:'0x'+'11'.repeat(32),totalStaked:(1000n*E).toString(),stakersBps:8000,rewardRate:'0',periodFinish:0,asOfBlock:'123',blockTimestamp:now/1000-1200,readProviders:2},legacyTotalStaked:(1000n*E).toString(),market:{iaeroPriceUsdcWad:(E/2n).toString(),aeroPriceUsdcWad:E.toString(),iaeroPegWad:(E/2n).toString(),iaeroDecimals:18,readAtMs:now,readProviders:2,asOfBlock:'123',blockTimestamp:now/1000-1200}}};return {data,boot};
}

it('shows the report’s own stakers’ figure: 80% of income over staked iAERO, both at the window-end price',()=>{const {data,boot}=fixture(),copy=JSON.stringify(data),r=observedIaeroYield(data,boot,now);
 expect(r.apy).toBe(data.summary.annualised.stakersNetApy);expect(r.apy).toBeCloseTo(annualisedApy(8n*E,500n*E,seconds)!,10);expect(r.apr).toBeCloseTo(simpleApr(8n*E,500n*E,seconds)!,10);
 expect(r).toMatchObject({netIncomeUsdcWad:(8n*E).toString(),capitalUsdcWad:(500n*E).toString(),totalStaked:(500n*E).toString(),priceUsdcWad:E.toString(),priceObservedAt:now/1000,stakersBps:8000,label:'3d estimate',reason:null});expect(JSON.stringify(data)).toBe(copy);});
it('never re-derives the figure from a later browser price, stake or supply',()=>{const {data,boot}=fixture(),before=observedIaeroYield(data,boot,now).apy;boot.metrics.market.iaeroPriceUsdcWad=(E/10n).toString();boot.metrics.iaeroStaking.totalStaked=(7n*E).toString();boot.metrics.market.iaeroTotalSupply=(9n*E).toString();expect(observedIaeroYield(data,boot,now).apy).toBe(before);expect(observedIaeroYield(data,undefined,now).apy).toBe(before);});
it('keeps the genuine zero-income result distinct from unavailable data',()=>{const {data,boot}=fixture(),a=data.summary.annualised;Object.assign(a,withBasis({...a,earnedApy:0,earnedIncomeUsdcWad:'0'},500n*E));expect(observedIaeroYield(data,boot,now).apy).toBe(0);a.stakersNetApy=null;expect(observedIaeroYield(data,boot,now).apy).toBeNull();});
it('shows no stakers’ figure from a report on the previous AERO basis',()=>{const {data,boot}=fixture(),a=data.summary.annualised;for(const k of Object.keys(a))if(/^(capitalBasis|gross|stakers|iaero|xiaero)/.test(k))delete a[k];const r=observedIaeroYield(data,boot,now);expect(r.apy).toBeNull();expect(r.reason).toBe(PREVIOUS_BASIS_REASON);});
it('states the recorded reason when the window end has no verified xiAERO stake',()=>{const {data,boot}=fixture(),a=data.summary.annualised;Object.assign(a,{stakersNetApy:null,stakersNetApr:null,stakersNetIncomeUsdcWad:null,stakersCapitalUsdcWad:null,xiaeroTotalStaked:null,stakersNetUnavailableReason:'The verified xiAERO staking total at the window end is unavailable.'});expect(observedIaeroYield(data,boot,now)).toMatchObject({apy:null,reason:'The verified xiAERO staking total at the window end is unavailable.'});expect(a.earnedApy).not.toBeNull();});
it.each(['stale','future','missing'])('keeps a %s report unavailable',mode=>{const {data,boot}=fixture();if(mode==='stale')data.readAtMs=now-900001;if(mode==='future')data.readAtMs=now+60001;if(mode==='missing')data.readAtMs=null;expect(observedIaeroYield(data,boot,now)).toMatchObject({apy:null,reason:'Waiting for a fresh shared reward observation.'});});
it('switches the same figure to the rolling week label',()=>{const {data,boot}=fixture(),a=data.summary.annualised;Object.assign(a,withBasis({...a,windowStart:a.windowEnd-604800,windowSeconds:604800,earnedApy:annualisedApy(10n*E,1000n*E,604800)},500n*E));const r=observedIaeroYield(data,boot,now);expect(r.label).toBe('rolling 7d');expect(r.apy).toBeCloseTo(annualisedApy(8n*E,500n*E,604800)!,10);});
// Release B, F1 [DECISION 2026-11-13, owner]: the forecast accepts an earned price up to 2 h old.
it('shows the figure with a 40-minute earned price and blanks it after 7,200 s',()=>{
 const {data,boot}=fixture(),a=data.summary.annualised;a.earnedPriceObservedAt=now/1000-2400;expect(selectIaeroYieldEstimate(data,boot,now).rate.apy).not.toBeNull();
 a.earnedPriceObservedAt=now/1000-7201;const gone=selectIaeroYieldEstimate(data,boot,now);expect(gone.rate.apy).toBeNull();expect(gone.rate.reason).toBe('Price observations expired. Refresh for a current earned-yield estimate.');
});
it('ages the window-end iAERO price under the same 7,200 s rule',()=>{const {data,boot}=fixture(),a=data.summary.annualised;a.iaeroPriceObservedAt=now/1000-7200;expect(selectIaeroYieldEstimate(data,boot,now).rate.apy).not.toBeNull();a.iaeroPriceObservedAt=now/1000-7201;expect(selectIaeroYieldEstimate(data,boot,now).rate).toMatchObject({apy:null,reason:'Price observations expired. Refresh for a current earned-yield estimate.'});});
it('keeps the current stream status separate from the figure',()=>{const {data,boot}=fixture(),initial=observedIaeroYield(data,boot,now);expect(initial.fundingActive).toBe(false);boot.metrics.iaeroStaking.rewardRate='1';boot.metrics.iaeroStaking.periodFinish=boot.snapshot.timestamp+604800;const active=observedIaeroYield(data,boot,now);expect(active.apy).toBe(initial.apy);expect(active.fundingActive).toBe(true);boot.metrics.iaeroStaking.verified=false;expect(observedIaeroYield(data,boot,now)).toMatchObject({apy:initial.apy,fundingActive:null});});

it('chooses the newest whole yield basis and expires observations at their own deadline',()=>{
 const older=fixture().boot,newer=fixture().boot;
 older.verifiedAt=new Date(now-10000).toISOString();older.metrics.market.readAtMs=now-10000;
 newer.verifiedAt=new Date(now).toISOString();
 expect(selectYieldBootstrap(older,newer,now)).toBe(newer);expect(selectYieldBootstrap(newer,older,now)).toBe(newer);
 expect(selectYieldBootstrap(older,newer,now+120000)).toBeUndefined();
});
it('preserves a newer explicit failed pool proof over an older independent success',()=>{
 const older=fixture().boot,failed=fixture().boot;
 older.verifiedAt=new Date(now-10000).toISOString();older.metrics.market.readAtMs=now-10000;
 failed.verifiedAt=new Date(now).toISOString();failed.metrics.iaeroStaking.verified=false;
 expect(selectYieldBootstrap(older,failed,now)).toBe(failed);
 // The newer failed proof only clears the stream status; the figure is the report's.
 const valid=fixture();expect(selectIaeroYieldEstimate(valid.data,selectYieldBootstrap(older,failed,now),now).rate).toMatchObject({apy:valid.data.summary.annualised.stakersNetApy,fundingActive:null});
});
it('does not merge a market observation into a newer partial staking response',()=>{
 const missing=fixture().boot,complete=fixture().boot;
 missing.verifiedAt=new Date(now).toISOString();delete missing.metrics.market;
 complete.verifiedAt=new Date(now-1).toISOString();complete.metrics.market.readAtMs=now-1;
 expect(selectYieldBootstrap(missing,complete,now)).toBe(missing);expect(missing.metrics.market).toBeUndefined();
});
