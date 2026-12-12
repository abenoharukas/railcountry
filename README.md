# RailCountry

3D procedural Japanese-style railway & urban auto-planning sandbox with Google Earth navigation, built with Vite and Three.js. Generates bay, strait, and mountain-valley 3D terrains, solves civil-engineering intercity alignments and intra-city/coastal transit networks, builds polycentric 1km 3-ring 3D TOD cities, and simulates live 3D multi-corridor trains across viaducts and mountain tunnels.

![RailCountry screenshot](docs/screenshot.png)

## Quick Start

```bash
npm install
npm run dev      # Start Vite dev server
npm run build    # Production bundle in dist/
```

## Architecture

| Module | Responsibility |
| --- | --- |
| `src/core/terrain.js` | Procedural 3D heightfield (`bay_mountain`, `strait_basin`, `peninsula_range`), river network, coastlines, and fictional Japanese-style settlement placement. |
| `src/core/planner.js` | Gravity-model OD demand, MST + trunk shortcut topology, 16-direction cost-minimizing A*, biharmonic curvature relaxation, and vertical bridge/tunnel profiles. |
| `src/core/metro.js` | Elevated urban loops, subways, crosstown lines, streetcars, and shoreline-hugging coastal scenic lines (`15–22` trunk stops + `2–5` stop short branches), geometric crossing transfer hubs (`◎`), and `2.4 km` suburban commuter towns. |
| `src/core/urban.js` | Unified world occupancy grid, station forecourts, intercity highways, perpendicular `>= 52°` rail level crossings (`踏切`), street/alley subdivision, and 1km 3-ring 3D TOD volumes (high-rise commercial/office core → apartment slabs → detached houses). |
| `src/core/trains.js` | Through-running `G`/`D`/`H`/`S` intercity trains (express overtaking at `2.4 km` towns), `Y`/`M`/`T` urban fleets, and `C` coastal scenic consists with 3D grade pitch. |
| `src/scene/RailwayScene.js` | 3D Three.js renderer with Google Earth spherical ground-pivot camera, barycentric terrain draping, instanced 3D buildings/trees/piers/tunnel portals, box-girder viaducts, per-vertex perspective zoom-adaptive rails, and 3D train chase cam. |
| `src/ui/ElevationChart.js` | Longitudinal elevation & grade profile chart for selected intercity corridors. |

## Navigation & Controls (Google Earth Style)

- **Left-drag**: 1:1 ray-ground grab pan across terrain and cities.
- **Right-drag / Middle-drag / `Option`/`Shift`/`Ctrl` + Left-drag**: 3D orbit heading (`yaw`) and tilt (`pitch`, `11.5°` horizon to `89°` top-down).
- **Scroll wheel / Trackpad pinch**: Cursor-anchored exponential 3D zoom (`115 m` street closeup to `120 km` aerial overview).
- **Double-click**: Smooth 3D fly-to zoom toward any mountain, bay, or neighborhood.
- **Keyboard**: `WASD` / Arrow keys to fly horizontally, `Q`/`E` to orbit heading, `R`/`F` to tilt pitch, `Esc` to exit train chase cam.
- **On-screen Gimbal**: Live rotating North compass (`N` reset), `3D / 2D` view mode toggle, and orbit/tilt buttons.

## Engineering & Rendering Rules

- **Intercity Track Hierarchy (`src/core/planner.js`)**:
  - **Quad (`复复线`, 4 tracks)**: max grade `14‰`, min radius `1400m`, `200 km/h`, `#7a2048` (inner express `#d93829`).
  - **Double (`复线`, 2 tracks)**: max grade `18‰`, min radius `950m`, `160 km/h`, `#b83a28`.
  - **Single (`单线`, 1 track + passing sidings)**: max grade `25‰`, min radius `520m`, `100 km/h`, solid `#2b5b6c`.
- **Intra-City, Coastal & Trunk-Branch Transit (`src/core/metro.js`)**:
  - Main trunk lines (`环状本线`, `地铁本线`, `横贯本线`, `海岸观光本线`, `电铁本线`) guarantee `15–22` stations; intermediate `◎` transfer junctions spawn `2–5` station short branch lines (`支线`).
  - Every Urban/Coastal × Urban/Coastal and Urban/Coastal × Intercity crossing on buildable land resolves into a shared `◎` transfer hub.
- **3D Surface Fidelity & Non-Overlapping Roads (`src/scene/RailwayScene.js`, `src/core/urban.js`)**:
  - All open-air tracks render as solid colored 3D ribbons; mountain tunnels bore beneath the 3D terrain with concrete portal arches and subtle subsurface dashed guides.
  - Exact mesh-triangle barycentric sampling eliminates terrain pokethrough for draped streets, rivers, buildings, and surface tracks.

## Credits

Train models and tree style are adapted from the MIT-licensed [ownerofglory/transport-simulator](https://github.com/ownerofglory/transport-simulator) — see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Open `/train-gallery.html` on the dev server to inspect every rolling-stock model up close.
