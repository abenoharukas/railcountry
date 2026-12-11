# RailCountry

2D orthographic procedural railway & urban auto-planning sandbox built with Vite and Three.js. Generates bay, strait, and mountain-valley terrains, solves civil-engineering intercity alignments and intra-city/coastal transit networks, builds polycentric 1km 3-ring TOD cities, and simulates live multi-corridor trains.

## Quick Start

```bash
npm install
npm run dev      # Start Vite dev server
npm run build    # Production bundle in dist/
```

## Architecture

| Module | Responsibility |
| --- | --- |
| `src/core/terrain.js` | Procedural heightfield (`bay_mountain`, `strait_basin`, `peninsula_range`), river network, coastlines, and primary settlement placement. |
| `src/core/planner.js` | Gravity-model OD demand, MST + trunk shortcut topology, 16-direction cost-minimizing A*, biharmonic curvature relaxation, and vertical bridge/tunnel profiles. |
| `src/core/metro.js` | Intra-city loop/subway/crosstown/tram lines, shoreline-hugging coastal scenic lines (`>= 15` trunk stops + `2–5` stop short branches), geometric crossing transfer hubs (`◎`), and `2.4 km` suburban commuter towns. |
| `src/core/urban.js` | Unified world occupancy grid, station forecourts, intercity highways, perpendicular `>= 52°` rail level crossings (`踏切`), street/alley subdivision, and 1km 3-ring TOD footprints (commercial/office core → apartment slabs → detached houses). |
| `src/core/trains.js` | Through-running `G`/`D`/`H`/`S` intercity trains (express overtaking at `2.4 km` towns), `Y`/`M`/`T` urban fleets, and `C` coastal scenic consists. |
| `src/scene/RailwayScene.js` | 2D orthographic Three.js renderer with screen-space slender tracks/trains, double-ring `◎` transfer markers, multi-scale label decluttering, and construction replay. |
| `src/ui/ElevationChart.js` | Longitudinal elevation & grade profile chart for selected intercity corridors. |

## Engineering & Rendering Rules

- **Intercity Track Hierarchy (`src/core/planner.js`)**:
  - **Quad (`复复线`, 4 tracks)**: max grade `14‰`, min radius `1400m`, `200 km/h`, `#7a2048` (inner express `#d93829`).
  - **Double (`复线`, 2 tracks)**: max grade `18‰`, min radius `950m`, `160 km/h`, `#b83a28`.
  - **Single (`单线`, 1 track + passing sidings)**: max grade `25‰`, min radius `520m`, `100 km/h`, solid `#2b5b6c`.
- **Intra-City, Coastal & Trunk-Branch Transit (`src/core/metro.js`)**:
  - Main trunk lines (`环状本线`, `地铁本线`, `横贯本线`, `海岸观光本线`, `电铁本线`) guarantee `15–22` stations; intermediate `◎` transfer junctions spawn `2–5` station short branch lines (`支线`).
  - Every Urban/Coastal × Urban/Coastal and Urban/Coastal × Intercity crossing on buildable land resolves into a shared `◎` transfer hub.
- **Solid Open-Air Tracks & Non-Overlapping Roads (`src/scene/RailwayScene.js`, `src/core/urban.js`)**:
  - All open-air tracks render as solid colored lines; underground tunnels render dashed.
  - Global fine occupancy grid (`7–9m`) and spatial segment hashes prevent non-grade-separated road/building overlaps while permitting perpendicular `>= 52°` level crossings across surface tracks.
