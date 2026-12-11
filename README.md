# RailCountry

2D orthographic procedural railway & urban auto-planning sandbox built with Vite and Three.js. Generates bay/mountain/valley terrains, assigns multi-tier railway corridors via gravity-model traffic flow, solves civil-engineering alignments and vertical profiles, builds Japanese 400m TOD towns and non-overlapping road networks, and simulates live multi-corridor through-running trains.

## Quick Start

```bash
npm install
npm run dev      # Start Vite dev server
npm run build    # Production bundle in dist/
```

## Architecture

| Module | Responsibility |
| --- | --- |
| `src/core/terrain.js` | Procedural heightfield (`bay_mountain`, etc.), river network, bicubic/vector coastlines, and settlement placement. |
| `src/core/planner.js` | Gravity-model OD demand, MST + trunk shortcut topology, 16-direction engineering A*, multi-scale curvature solver, and vertical grade/bridge/tunnel design. |
| `src/core/urban.js` | Station forecourt plazas, intercity highways, split Ekimae rotaries, 400m TOD street grids, and building/POI footprints. |
| `src/core/trains.js` | Multi-corridor through-running train dispatch, physical throat crossovers, and cab reversal simulation. |
| `src/scene/RailwayScene.js` | 2D orthographic Three.js renderer with screen-space slender tracks/trains, contour toggle, and construction replay. |
| `src/ui/ElevationChart.js` | Longitudinal elevation & grade profile chart for selected railway corridors. |

## Engineering & Rendering Rules

### Railway Alignment (`src/core/planner.js`)
- **Track Hierarchy**:
  - **Quad (`复复线`, 4 tracks)**: max grade `14‰`, min curve radius `1400m`, design speed `200 km/h`, color `#7a2048`.
  - **Double (`复线`, 2 tracks)**: max grade `18‰`, min curve radius `950m`, design speed `160 km/h`, color `#b83a28`.
  - **Single (`单线`, 1 track + passing sidings)**: max grade `25‰`, min curve radius `520m`, design speed `100 km/h`, color `#2b5b6c`.
- **Cost-Minimizing 16-Direction A\***: Each step evaluates `min(surfaceCost, tunnelCost) + turnPenalty` on land (or sea-bridge cost over water). Cut-and-cover / portal / mountain tunnel boring is always available as an alternative on steep hill flanks (no hard overburden cliff blocking tunnel portals), scaled by track class (`2.55` / `3.45` / `4.65`) and `Math.pow(tunnelPreference, 2.6)` so the UI slider (`0.70` aggressive tunnels to `1.35` contour winding) responds smoothly while preserving river-crossing bridge costs.
- **Curvature & Vertical Profile**: Station platform axes lock `0°` tangential throat departures, followed by 3-stage Euler-Bernoulli biharmonic relaxation (`300m → 150m → 75m`) and forward/backward ruling-grade clamping to classify `ground`, `bridge` (`> 8.5m` clearance or water), and `tunnel` (`> 10.5m` overburden).

### Track Rendering (`src/scene/RailwayScene.js`, `index.html`)
- All open-air track classes render as **solid colored lines** (single-track uses solid `#2b5b6c` rather than alternating black/white dashes).
- Underground tunnel segments render as dashed lines (75m stake alternation).

### Non-Overlapping Urban & Road Network (`src/core/urban.js`)
- Station canopies and terminals are placed before road generation and rasterized into the railway exclusion grid.
- Intercity highways anchor to dry-land station forecourt plazas and avoid railway/platform corridors.
- Ekimae rotaries split into north/south arcs outside the track/platform clearance band; radial spokes exclude highway departure angles and railway axis angles.
- Urban streets and alleys validate against a 6m local occupancy grid and 110m spatial segment hash (`>= 35.5°` intersection angle filter, highway avoidance, T-junction snapping, and building setback clearance) to eliminate non-grade-separated overlaps.
