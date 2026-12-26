# Wallfade

Most routers in Indian apartments sit right next to the foyer fiber ONT, behind two monolithic RCC concrete walls from the bedroom. Wallfade shows you the dead zones in 2D and a furnished 3D cutaway before you drill a single hole, then snaps your router (or 2-node mesh) to the powered wall socket that lifts the worst room the most.

Live app: https://wallfade.prince.sh | Demo video (56s): [LinkedIn](https://www.linkedin.com/feed/update/urn:li:activity:7540541873883344896/) | Reel: [Instagram](https://www.instagram.com/reel/DhL84p5hXer/)

No account, no backend, and zero external runtime requests. Every asset (fonts, Draco decoder, and 6 PBR 3D models totaling 585 KB) is served same-origin and runs locally in the browser.

![Wallfade Dark RF Lab 3D cutaway hero](docs/hero-dark-16x9.png)

## What happens on the default Indian Mivan 2BHK (5 GHz)

| Placement | WFH Study | Master Bedroom | Mean Throughput |
| :--- | :---: | :---: | :---: |
| Default Foyer Fiber ONT | `-91.4 dBm` (Dead, 1 Mbps) | `-85.9 dBm` (Dead, 7 Mbps) | `428 Mbps` |
| Hallway Arch Socket (1-click Optimize) | `-64.3 dBm` (Fair, 343 Mbps) | `-53.3 dBm` (Strong, 702 Mbps) | `695 Mbps` |

Moving one router from the foyer to the hallway arch socket lifts the worst room by `+27.1 dB`.

![Wallfade 3D cutaway after optimization](docs/3d-hero-after.png)

## Dark RF Lab and 3BHK mesh backhaul check

The `3BHK Trap` preset includes a metal lift shaft and three bedrooms spaced down a long corridor. Switching to `2-Node Mesh` shows whether wireless backhaul between Node 1 and Node 2 is choked through concrete (`< -68 dBm`), then compares against `Cat6 Wired` backhaul with a live animated link arc.

![Wallfade Dark RF Lab 3BHK mesh](docs/3d-dark-mesh.png)

## 2D drafting studio

Flip to `2D Studio` to drag routers freely, repaint individual walls (concrete RCC, brick, plasterboard, glass, wood door, metal, open doorway), draw custom partitions, upload a local floorplan image underlay, hover any pixel for an exact ray-cast link budget, or enter a real phone RSSI reading to check predicted vs measured error.

![Wallfade 2D studio after optimization](docs/2d-studio.png)

## Bring your own floorplan (`Custom Flat` + local auto-trace)

Select `Custom Flat` in the top bar and switch to `2D Studio` to set exact apartment dimensions (`5 to 20 m` by `4 to 16 m`), upload a local builder brochure PNG/JPG, click `Auto-Trace Walls` (100% local Otsu polarity-aware line extraction supporting light brochures and dark CAD blueprints, with `Undo` support), place or remove custom powered wall sockets, and share the complete layout inside a `#s=` URL hash.

![Wallfade Custom Flat auto-traced from floorplan PNG](docs/custom-flat-trace.png)

## Physics and honest limits

Reported dBm and Mbps numbers come strictly from a deterministic ray-casting engine: Friis free-space path loss, thickness-scaled calibrated synthetic wall losses, a one-bend knife-edge approximation through open doorways, and a Wi-Fi 6 throughput curve. Wireless mesh goodput is capped by the weaker parent backhaul link.

The animated wave rings come from a 256x200 CFL-locked 2D scalar FDTD solver running in TypeScript `Float32Array` buffers using ITU-R P.2040-3 dielectric constants for wave slowness and damping. It is a visual aid to make diffraction and reflection intuitive, not a wavelength-resolved GHz electromagnetic solver, and it never feeds the reported dBm values. Apartment losses are synthetic defaults for planning, not a certified RF site survey.

## Built with Kepler

Wallfade was built during **First Orbit: Build using Kepler** (AiChargeLabs) using `KeplerCrew 8.6.17-beta.2` (`Apex V8.5.30`):

| Stage | Run / Commit | Details | Result |
| :--- | :--- | :--- | :--- |
| Run 1 & 2 | [`apex_20261221_010305_097e97`](https://github.com/princejain756/wallfade/tree/apex/apex_20261221_010305_097e97) (deep, `912s`), [`apex_20261221_012305_add557`](https://github.com/princejain756/wallfade/tree/apex/apex_20261221_012305_add557) (moderate, `146s`) | Core ITU-R P.2040-3 RF engine, FDTD wave solver, apartment presets, minimax optimizer (merged in `28c4ede`, `+5,008` lines) | Aborted at P3 |
| Run 3 | [`apex_20261221_015907_a85bfd`](https://github.com/princejain756/wallfade/tree/apex/apex_20261221_015907_a85bfd) (moderate, `opencode/deepseek-v4.1-flash-free`, `364s`) | Interactive 2D drafting studio, wave canvas, optimizer rail, physics console (`1b03abc`, `+3,104` lines) | `loss: 0.0` |
| Run 4 | [`apex_20261221_020907_d791d0`](https://github.com/princejain756/wallfade/tree/apex/apex_20261221_020907_d791d0) (moderate, `opencode/deepseek-v4.1-flash-free`, `732s`) | Three.js 3D cutaway view, bilinear wave rendering, URL hash sharing, Markdown RF report export, 102 Vitest tests (`88a04da`, `+1,709` lines), plus `kepler-start.cmd` and `kepler-start.command` | `loss: 0.05` |
| Post-run polish | `e661dec` (`+870 / -233` lines), `79c0478`, `3a84df9` | 6 local Draco-compressed Meshy AI Pro (`meshy-6-lite`) PBR 3D models (`585 KB` total), soft shadows, warm oak plank floors, global 2-node mesh pair search, `Custom Flat` sizing + local floorplan wall auto-trace, custom sockets, and 121 total passing tests | Done |

The core RF engine, 2D studio, 3D cutaway, and 102 tests were built in 4 KeplerCrew runs, followed by transparent post-run 3D furniture, audit-hardening, and custom-floorplan passes.

- 121 passing Vitest tests across 6 suites (`rf`, `fdtd`, `optimizer`, `physics`, `studio`, `run4`), including a 7-check live in-app self-test.
- 0 external network requests at runtime; bundled Inter and JetBrains Mono fonts plus local Draco-compressed Meshy PBR 3D furniture and Wi-Fi 6E router assets.
- Shareable `#s=` URL hashes and 1-click Markdown RF report export.

## Run locally

Requires Node.js 22.12 or newer.

```sh
npm ci
npm run dev
```

Run checks and build:

```sh
npm run typecheck && npm test && npm run build
```

MIT licensed. See `LICENSE`.
