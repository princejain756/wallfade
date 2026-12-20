# Wallfade

Local Wi-Fi propagation estimates for Indian RCC and Mivan apartments. Run 1 contains a TypeScript RF engine, an illustrative scalar-wave solver, synthetic floorplans, socket-constrained placement optimizers and a self-test screen. The interactive 2D/3D studio is outside this run.

## Run locally

Use Node.js 22.12 or newer.

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite. The page runs seven deterministic physics checks and reports each result and elapsed time. The rerun button executes the checks again.

```sh
npm run typecheck && npm run build && npm test
```

`npm run build` creates static files in `dist/`. Serve that directory with a local static server. Runtime code, styles and fonts are bundled locally; there is no backend, account, external CDN or runtime network dependency. Dependency installation needs network access. This foundation does not register an offline service worker or promise offline reloads of a previously visited remote deployment.

## Models and limits

The ray engine uses the specified Friis free-space formula, crossed-wall losses and a one-bend doorway diffraction approximation. Material metadata keeps the supplied ITU-R P.2040-3 coefficients separate from the calibrated single-wall attenuation targets. Wall thickness scales the calibrated loss. These values describe synthetic apartment scenarios, not measurements of a particular building.

The FDTD solver is a two-dimensional scalar-wave illustration. Its grid, time step and source period are chosen for visible, stable propagation, not wavelength-resolved GHz simulation. It never supplies the reported RSSI or throughput. Its absorbing boundary is a sponge layer, not a full electromagnetic PML.

Mbps values are simplified Wi-Fi 6 estimates, not speed-test predictions. Real performance also depends on channel width, interference, client hardware, antenna placement and building details. Wireless mesh capacity is limited by the parent link; wired backhaul avoids that RF bottleneck but does not model Ethernet contention.

The three synthetic layouts are `mivan-2bhk`, `concrete-3bhk` and `open-loft`. Sockets constrain placement to plausible powered wall locations. Room sample points are synthetic probes; a room summary does not certify every position inside it.

## Source map

| File | Responsibility |
| :--- | :--- |
| `src/core/types.ts` | Shared metre-based geometry, node, budget and coverage contracts |
| `src/core/materials.ts` | Material coefficients, calibrated wall losses and wave parameters |
| `src/core/rfEngine.ts` | Ray budgets, doorway paths, Wi-Fi curves and backhaul-aware coverage |
| `src/core/fdtdWave.ts` | Scalar-wave stepping, wall rasterization and RGBA compositing |
| `src/core/presets.ts` | Synthetic layouts, room probes and powered sockets |
| `src/core/optimizer.ts` | Single-router minimax, dual mesh and timed self-tests |
| `tests/physics.test.ts` | Independent Run 1 acceptance tests |

MIT licensed. See `LICENSE`.
