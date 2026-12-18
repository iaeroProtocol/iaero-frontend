// Test-only parent: production Earn, LiveProvider, guarded sender and journal
// are mounted unchanged. Controls vary parent props/lifecycle, never the guard.
import React, {useEffect, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {LiveProvider} from '../../src/live/provider';
import {usePreview} from '../../src/store';
import {XiaeroEarn} from '../../src/live/xiaero-view';
import {parseXiDeployment, type XiDeployment} from '../../src/live/xiaero-client';
import '../../src/styles.css';
import '../../src/readability.css';
import '../../src/visual-upgrade.css';

function Harness() {
    const app = usePreview();
    const [deployment, setDeployment] = useState<XiDeployment>();
    const [visible, setVisible] = useState(true);
    useEffect(() => { void fetch('/xiaero-config.json').then(r => r.json()).then(v => setDeployment(parseXiDeployment(v) ?? undefined)); }, []);
    return <main className="main-container">
        <section aria-label="Regression parent controls">
            <h1>Earn lifecycle test</h1>
            <output aria-label="Harness wallet">{app.live?.address?.toLowerCase() ?? 'disconnected'}:{app.live?.chainId ?? 'unknown'}</output>
            <button disabled={!app.live?.wallets.length} onClick={() => void app.liveControls!.connectWallet('local-test-wallet')}>Connect test wallet</button>
            <button onClick={() => setVisible(v => !v)}>{visible ? 'Hide Earn' : 'Show Earn'}</button>
            <button disabled={!deployment} onClick={() => setDeployment(d => d ? {...d, codeHashes: {...d.codeHashes}} : d)}>Replace deployment proof</button>
        </section>
        {visible && deployment && <XiaeroEarn deployment={deployment} openPanel={() => {}}/>}
    </main>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><LiveProvider><Harness/></LiveProvider></React.StrictMode>);
