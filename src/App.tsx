import { useState } from 'react';
import { runPhysicsSelfTest } from './core/optimizer';

export default function App() {
  const [result, setResult] = useState(runPhysicsSelfTest);

  return (
    <main className="mx-auto w-full max-w-4xl px-5 py-12 sm:px-10 sm:py-20">
      <header>
        <p className="eyebrow">Wi-Fi through concrete</p>
        <h1>Wallfade<span className="heading-dot">.</span></h1>
        <p className="scope-note">Illustrative 2D FDTD wave propagation paired with deterministic ITU-R P.2040-3 ray-cast dBm math</p>
        <p className="intro">Run 1: the physics foundation. Check the local engine before building a floorplan.</p>
      </header>

      <section className="checks-panel" aria-labelledby="checks-title">
        <div className="panel-heading">
          <div>
            <h2 id="checks-title">Engine self-test</h2>
            <p className="run-summary" role="status" aria-live="polite">
              {result.passedCount} of {result.totalCount} passed in {result.durationMs.toFixed(1)} ms
            </p>
          </div>
          <button type="button" onClick={() => setResult(runPhysicsSelfTest())}>Run checks again</button>
        </div>
        <ul className="checks-list">
          {result.checks.map(check => (
            <li key={check.id}>
              <span className={`result-badge ${check.passed ? 'is-pass' : 'is-fail'}`}>{check.passed ? 'Pass' : 'Fail'}</span>
              <div className="check-copy">
                <h3>{check.name}</h3>
                <p>{check.detail}</p>
              </div>
              <span className="check-time">{check.durationMs.toFixed(1)} ms</span>
            </li>
          ))}
        </ul>
      </section>

      <aside className="model-note" aria-label="Model limitations">
        <h2>Estimates, not a site survey</h2>
        <p>Wall losses use calibrated apartment assumptions alongside ITU material constants. Doorway diffraction and Wi-Fi throughput are simplified estimates. The scalar wave field is illustrative and does not determine dBm.</p>
        <p>The Mivan 2BHK, concrete 3BHK and open loft are synthetic test layouts. The interactive 2D/3D studio comes in later runs.</p>
      </aside>
      <footer>Runs locally. No accounts, backend or external CDN. <span>MIT licensed.</span></footer>
    </main>
  );
}
