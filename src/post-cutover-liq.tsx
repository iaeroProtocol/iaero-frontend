import type {OpenPanel} from './screens';
import {LiqV3Staking} from './live/liq-v3-view';

export function PostCutoverLiq({openPanel}:{openPanel:OpenPanel}){
 return <LiqV3Staking openPanel={openPanel}/>;
}
export default PostCutoverLiq;
