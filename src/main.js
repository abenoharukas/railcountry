import { TerrainSystem } from './core/terrain.js';
import { RailwayAutoPlanner, TRACK_SPECS } from './core/planner.js';
import { UrbanRailPlanner } from './core/metro.js';
import { applyUrbanViaductsAndGradeSeparation } from './core/gradeSeparation.js';
import { UrbanWorldGenerator } from './core/urban.js';
import { RailwayScene } from './scene/RailwayScene.js';
import { ElevationChart } from './ui/ElevationChart.js';

class RailCountryApp {
  constructor() {
    this.state = {
      widthKm: 80,
      heightKm: 50,
      preset: 'bay_mountain',
      mountainScale: 1.0,
      stationCount: 12,
      seed: 202618,
      trackPolicy: 'auto',
      networkDensity: 'balanced',
      tunnelPreference: 1.0,
      selectedLineId: null,
      followedTrainId: null,
      followMode: 'track',
      rideSeat: 'front',
      activeRightTab: 'lines',
      addingStation: false,
      timeHours: 14.5,
      weatherMode: 'clear',
      timeCycling: false
    };

    this.terrain = null;
    this.planner = null;
    this.urbanRailPlanner = null;
    this.urbanRailData = null;
    this.urbanGen = null;
    this.urbanData = null;
    this.stations = [];
    this.lines = [];
    this.summary = null;

    this.viewportEl = document.getElementById('viewport');
    this.elevationChart = new ElevationChart(document.getElementById('elevation-canvas'));

    this.scene = new RailwayScene(this.viewportEl, {
      onSelectLine: lineId => this.handleSelectLine(lineId),
      onSelectTrain: (simTrain, mode, seat) => this.handleFollowTrainChange(simTrain, mode, seat),
      onHoverCoords: info => this.updateCoordReadout(info),
      onAddStationClick: (wx, wz) => this.handleAddCustomStation(wx, wz),
      onConstructionProgress: prog => this.updateConstructionTicker(prog),
      onCameraChange: cam => this.updateCameraHud(cam),
      onAtmosphereChange: (hours, mode) => this._syncAtmosphereUI(hours, mode, true),
      onChunkDetailProgress: stats => this._updateRegionSubtitle(stats)
    });

    // Default 1x real-time simulation & construction playback speed
    this.scene.setConstructionSpeed(1.0);
    this.scene.setTrainTimeMultiplier(1.0);

    this._bindUI();
    this.generateWorldAndPlan({ resetCamera: true, regenerateStations: true });

    // Live UI refresh loop (4 Hz) for train roster speeds & followed train cab HUD
    setInterval(() => this._refreshLiveTrainTelemetry(), 220);
  }

  _bindUI() {
    const elArea = document.getElementById('select-area');
    const elPreset = document.getElementById('select-preset');
    const elMountain = document.getElementById('input-mountain');
    const elStations = document.getElementById('input-stations');
    const elSeed = document.getElementById('input-seed');
    const elTrackPolicy = document.getElementById('select-track-policy');
    const elDensity = document.getElementById('select-density');
    const elTunnelPref = document.getElementById('input-tunnel-pref');
    const elTrainSpeed = document.getElementById('input-train-speed');
    const elChkBadges = document.getElementById('chk-train-badges');

    elArea.addEventListener('change', () => {
      const [w, h] = elArea.value.split('x').map(Number);
      this.state.widthKm = w;
      this.state.heightKm = h;
      // Scale recommended city count naturally with map size
      const autoCount = w >= 115 ? 18 : w >= 95 ? 15 : w >= 75 ? 12 : 9;
      this.state.stationCount = autoCount;
      elStations.value = String(autoCount);
      document.getElementById('val-stations').textContent = `${autoCount} 城`;
      this.generateWorldAndPlan({ resetCamera: true, regenerateStations: true });
    });

    elPreset.addEventListener('change', () => {
      this.state.preset = elPreset.value;
      this.generateWorldAndPlan({ resetCamera: false, regenerateStations: true });
    });

    elMountain.addEventListener('input', () => {
      this.state.mountainScale = Number(elMountain.value);
      document.getElementById('val-mountain').textContent = `${this.state.mountainScale.toFixed(2)}×`;
    });
    elMountain.addEventListener('change', () => {
      this.generateWorldAndPlan({ resetCamera: false, regenerateStations: true });
    });

    elStations.addEventListener('input', () => {
      this.state.stationCount = Number(elStations.value);
      document.getElementById('val-stations').textContent = `${this.state.stationCount} 城`;
    });
    elStations.addEventListener('change', () => {
      this.stations = this.terrain.generateStations(this.state.stationCount);
      this.rebuildNetworkAndUrban({ animateConstruction: true });
    });

    elSeed.addEventListener('change', () => {
      this.state.seed = Number(elSeed.value) || 100001;
      this.generateWorldAndPlan({ resetCamera: false, regenerateStations: true });
    });

    document.getElementById('btn-random-terrain').addEventListener('click', () => {
      this.state.seed = Math.floor(100000 + Math.random() * 900000);
      elSeed.value = String(this.state.seed);
      this.generateWorldAndPlan({ resetCamera: false, regenerateStations: true });
    });

    elTrackPolicy.addEventListener('change', () => {
      this.state.trackPolicy = elTrackPolicy.value;
      this.rebuildNetworkAndUrban({ animateConstruction: true });
    });

    elDensity.addEventListener('change', () => {
      this.state.networkDensity = elDensity.value;
      this.rebuildNetworkAndUrban({ animateConstruction: true });
    });

    elTunnelPref.addEventListener('input', () => {
      const v = Number(elTunnelPref.value);
      this.state.tunnelPreference = v;
      const lbl =
        v <= 0.85 ? '积极开凿穿山长隧' :
        v >= 1.15 ? '优先沿等高线绕山展线' :
        '均衡经济选线';
      document.getElementById('val-tunnel-pref').textContent = lbl;
    });
    elTunnelPref.addEventListener('change', () => {
      this.rebuildNetworkAndUrban({ animateConstruction: true });
    });

    elTrainSpeed.addEventListener('input', () => {
      this.setSimSpeed(Number(elTrainSpeed.value));
    });

    elChkBadges.addEventListener('change', () => {
      this.scene.setShowTrainBadges(elChkBadges.checked);
    });

    document.getElementById('btn-replan-only').addEventListener('click', () => {
      this.rebuildNetworkAndUrban({ animateConstruction: true });
    });

    const btnAddSt = document.getElementById('btn-add-station-mode');
    btnAddSt.addEventListener('click', () => {
      this.state.addingStation = !this.state.addingStation;
      btnAddSt.classList.toggle('is-active', this.state.addingStation);
      btnAddSt.textContent = this.state.addingStation ? '点击陆地建城 (取消)' : '+ 点击地图新建城镇';
      this.scene.setInteractionMode(this.state.addingStation ? 'add_station' : 'inspect');
    });

    // 2D Map Layer Switcher (Topographic Contours On / Clean Digital Map Off)
    const contourToggle = document.getElementById('contour-mode-toggle');
    contourToggle.querySelectorAll('.seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        contourToggle.querySelectorAll('.seg-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        this.scene.setContoursVisible(btn.dataset.contours === 'on');
      });
    });

    document.getElementById('btn-zoom-in').addEventListener('click', () => {
      this.scene.zoomByFactor(0.68);
    });
    document.getElementById('btn-zoom-out').addEventListener('click', () => {
      this.scene.zoomByFactor(1.45);
    });

    document.getElementById('btn-reset-cam').addEventListener('click', () => {
      this.scene.resetCameraOverview();
    });

    document.getElementById('btn-toggle-2d3d')?.addEventListener('click', () => {
      this.scene.toggle2D3D();
    });
    document.getElementById('btn-gimbal-2d3d')?.addEventListener('click', () => {
      this.scene.toggle2D3D();
    });
    document.getElementById('btn-compass-north')?.addEventListener('click', () => {
      this.scene.resetNorth();
    });
    document.getElementById('btn-orbit-left')?.addEventListener('click', () => {
      this.scene.orbitBy(-0.32);
    });
    document.getElementById('btn-orbit-right')?.addEventListener('click', () => {
      this.scene.orbitBy(0.32);
    });
    document.getElementById('btn-tilt-down')?.addEventListener('click', () => {
      this.scene.tiltBy(-0.16);
    });
    document.getElementById('btn-tilt-up')?.addEventListener('click', () => {
      this.scene.tiltBy(0.16);
    });

    // Collapsible Left & Right Side Panels (collapsed by default)
    const appEl = document.getElementById('app');
    const leftPanelEl = document.getElementById('left-panel');
    const rightPanelEl = document.getElementById('right-panel');
    const setLeftPanelOpen = open => {
      leftPanelEl?.classList.toggle('is-collapsed', !open);
      appEl?.classList.toggle('left-open', open);
      if (this.state.selectedLineId) {
        setTimeout(() => {
          const line = this.lines.find(l => l.id === this.state.selectedLineId);
          if (line) this.elevationChart.render(line);
        }, 230);
      }
    };
    const setRightPanelOpen = open => {
      rightPanelEl?.classList.toggle('is-collapsed', !open);
      appEl?.classList.toggle('right-open', open);
      if (this.state.selectedLineId) {
        setTimeout(() => {
          const line = this.lines.find(l => l.id === this.state.selectedLineId);
          if (line) this.elevationChart.render(line);
        }, 230);
      }
    };
    document.getElementById('btn-toggle-left-panel')?.addEventListener('click', () => setLeftPanelOpen(true));
    document.getElementById('btn-close-left-panel')?.addEventListener('click', () => setLeftPanelOpen(false));
    document.getElementById('btn-toggle-right-panel')?.addEventListener('click', () => setRightPanelOpen(true));
    document.getElementById('btn-close-right-panel')?.addEventListener('click', () => setRightPanelOpen(false));

    // Outer Top-Bar Train Tracking Mode Toggle (Enter / Exit) & Inner Sub-Menu HUD Controls
    document.getElementById('btn-follow-random').addEventListener('click', () => {
      if (this.state.followedTrainId) {
        this.scene.followTrain(null);
      } else {
        this.cycleFollowedTrain('track');
      }
    });
    document.getElementById('hud-train-select')?.addEventListener('change', e => {
      const targetId = e.target.value;
      if (!targetId) return;
      if (this.scene.isConstructing) this.scene.finishConstructionImmediately();
      this.scene.followTrain(targetId, this.state.followMode);
    });
    document.getElementById('btn-next-train').addEventListener('click', () => {
      this.cycleFollowedTrain(this.state.followMode, { forceNext: true });
    });
    document.getElementById('btn-exit-follow').addEventListener('click', () => {
      this.scene.followTrain(null);
    });
    document.getElementById('btn-hud-mode-track')?.addEventListener('click', () => {
      this.scene.setFollowMode('track');
    });
    document.getElementById('btn-hud-mode-ride')?.addEventListener('click', () => {
      this.scene.setFollowMode('ride');
    });
    document.querySelectorAll('#hud-seat-group .pill-btn[data-seat]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.scene.setRideSeat(btn.dataset.seat);
      });
    });
    document.getElementById('btn-hud-reset-look')?.addEventListener('click', () => {
      this.scene.resetRideLook();
    });
    document.getElementById('btn-hud-depart')?.addEventListener('click', () => {
      this.scene.triggerFollowedTrainDeparture();
    });
    const btnSound = document.getElementById('btn-hud-sound');
    if (btnSound) {
      btnSound.addEventListener('click', () => {
        const on = this.scene.soundEngine?.toggleEnabled() ?? false;
        btnSound.classList.toggle('active', on);
        const icon = document.getElementById('hud-sound-icon');
        const lbl = document.getElementById('hud-sound-label');
        if (icon) icon.textContent = on ? '🔊' : '🔇';
        if (lbl) lbl.textContent = on ? '阿尔斯通牵引音' : '静音';
      });
    }

    // Right Panel Tabs (Lines vs Live Trains)
    const tabToggle = document.getElementById('right-tab-toggle');
    tabToggle.querySelectorAll('.seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        tabToggle.querySelectorAll('.seg-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const tab = btn.dataset.tab;
        this.state.activeRightTab = tab;
        document.getElementById('tab-pane-lines').classList.toggle('hidden', tab !== 'lines');
        document.getElementById('tab-pane-urban').classList.toggle('hidden', tab !== 'urban');
        document.getElementById('tab-pane-trains').classList.toggle('hidden', tab !== 'trains');
        if (tab === 'trains') this._renderTrainRosterUI();
      });
    });

    // Unified simulation & construction speed buttons (1x / 3.5x / 10x) & replay button
    document.querySelectorAll('.speed-pills .pill-btn[data-speed]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.setSimSpeed(Number(btn.dataset.speed));
      });
    });

    document.getElementById('btn-replay').addEventListener('click', () => {
      this.scene.followTrain(null);
      this.scene.setNetwork(this.stations, this.lines, { animateConstruction: true });
    });

    document.getElementById('btn-close-profile').addEventListener('click', () => {
      this.handleSelectLine(null);
    });

    document.querySelectorAll('#line-spec-override .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.overrideSelectedLineSpec(btn.dataset.spec);
      });
    });

    // 24h Time-of-Day & Weather Controls
    const elTimeSlider = document.getElementById('input-time-hours');
    if (elTimeSlider) {
      elTimeSlider.addEventListener('input', () => {
        const h = Number(elTimeSlider.value);
        this.setAtmosphereState(h, this.state.weatherMode);
      });
    }
    document.querySelectorAll('#atm-time-presets .atm-chip[data-hour]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.setAtmosphereState(Number(btn.dataset.hour), this.state.weatherMode);
      });
    });
    const btnCycle = document.getElementById('btn-time-cycle');
    if (btnCycle) {
      btnCycle.addEventListener('click', () => {
        this.state.timeCycling = !this.state.timeCycling;
        btnCycle.classList.toggle('is-active', this.state.timeCycling);
        this.scene.setTimeCycleSpeed(this.state.timeCycling ? 0.55 : 0);
      });
    }
    document.querySelectorAll('#atm-weather-group .atm-chip[data-weather]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.setAtmosphereState(this.state.timeHours, btn.dataset.weather);
      });
    });
    this._syncAtmosphereUI(this.state.timeHours, this.state.weatherMode, false);

    window.addEventListener('resize', () => {
      if (this.state.selectedLineId) {
        const line = this.lines.find(l => l.id === this.state.selectedLineId);
        if (line) this.elevationChart.render(line);
      }
    });
  }

  setAtmosphereState(hours, weatherMode) {
    this.state.timeHours = ((Number(hours) % 24) + 24) % 24;
    this.state.weatherMode = weatherMode || this.state.weatherMode;
    this.scene.setAtmosphere(this.state.timeHours, this.state.weatherMode);
    this._syncAtmosphereUI(this.state.timeHours, this.state.weatherMode, false);
  }

  _syncAtmosphereUI(hours, weatherMode, fromAutoCycle = false) {
    const h = ((Number(hours) % 24) + 24) % 24;
    this.state.timeHours = h;
    this.state.weatherMode = weatherMode;

    const totalMins = Math.round(h * 60) % 1440;
    const hh = String(Math.floor(totalMins / 60)).padStart(2, '0');
    const mm = String(totalMins % 60).padStart(2, '0');
    const period =
      h >= 5.2 && h < 8.5 ? '朝' :
      h >= 8.5 && h < 16.5 ? '昼' :
      h >= 16.5 && h < 19.2 ? '夕' : '夜';

    const labelEl = document.getElementById('atm-time-label');
    if (labelEl) {
      const nextText = `${period} ${hh}:${mm}`;
      if (labelEl.textContent !== nextText) labelEl.textContent = nextText;
    }
    const sliderEl = document.getElementById('input-time-hours');
    if (sliderEl && (fromAutoCycle || Math.abs(Number(sliderEl.value) - h) > 0.02)) {
      sliderEl.value = h.toFixed(2);
    }

    document.querySelectorAll('#atm-time-presets .atm-chip[data-hour]').forEach(btn => {
      const targetH = Number(btn.dataset.hour);
      const dist = Math.min(Math.abs(h - targetH), 24 - Math.abs(h - targetH));
      btn.classList.toggle('is-active', dist < 0.45);
    });
    document.querySelectorAll('#atm-weather-group .atm-chip[data-weather]').forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.weather === weatherMode);
    });
  }

  setSimSpeed(mult) {
    const clamped = Math.max(0.5, Math.min(20, Number(mult) || 1.0));
    this.scene.setTrainTimeMultiplier(clamped);
    this.scene.setConstructionSpeed(clamped);

    const elTrainSpeed = document.getElementById('input-train-speed');
    if (elTrainSpeed) elTrainSpeed.value = String(clamped);
    const valEl = document.getElementById('val-train-speed');
    if (valEl) {
      valEl.textContent = Math.abs(clamped - 1.0) < 0.05 ? '1.0× 真实时间' : `${clamped.toFixed(1)}× 加速仿真`;
    }
    const rateEl = document.getElementById('hud-sim-rate');
    if (rateEl) rateEl.textContent = `${clamped.toFixed(1)}×`;

    document.querySelectorAll('.speed-pills .pill-btn[data-speed]').forEach(b => {
      const sp = Number(b.dataset.speed);
      b.classList.toggle('active', Math.abs(sp - clamped) < 0.05);
    });
  }

  generateWorldAndPlan({ resetCamera = false, regenerateStations = true } = {}) {
    this.scene.followTrain(null);

    this.terrain = new TerrainSystem({
      widthKm: this.state.widthKm,
      heightKm: this.state.heightKm,
      seed: this.state.seed,
      preset: this.state.preset,
      mountainScale: this.state.mountainScale
    });

    this.planner = new RailwayAutoPlanner(this.terrain);
    this.urbanRailPlanner = new UrbanRailPlanner(this.terrain);
    this.urbanGen = new UrbanWorldGenerator(this.terrain);

    if (regenerateStations) {
      this.stations = this.terrain.generateStations(this.state.stationCount);
    }

    this.rebuildNetworkAndUrban({ animateConstruction: true, resetCamera });
  }

  rebuildNetworkAndUrban({ animateConstruction = true, resetCamera = false } = {}) {
    const result = this.planner.planNetwork(this.stations, {
      trackPolicy: this.state.trackPolicy,
      tunnelPreference: this.state.tunnelPreference,
      networkDensity: this.state.networkDensity
    });

    this.lines = result.lines;
    this.summary = result.summary;

    // Plan Tokyo 23-ward style intra-city loops, subways, streetcars & 2.5km suburban railway towns
    this.urbanRailData = this.urbanRailPlanner.planAllCities(this.stations, this.lines);

    // Elevate urban-core railways onto viaducts, descend to ground in rural stretches, and grade-separate all crossings
    applyUrbanViaductsAndGradeSeparation(this.terrain, this.stations, this.lines, this.urbanRailData);
    this.summary = this.planner._computeNetworkSummary(this.lines, this.stations);

    // Generate cities, 1km TOD station neighborhoods, intercity highways & forests respecting all rail corridors!
    this.urbanData = this.urbanGen.generate(this.stations, this.lines, this.urbanRailData);

    this._updateRegionSubtitle(this.urbanData.loadedStats);

    this.scene.setWorld(this.terrain, this.stations, this.lines, this.urbanData, this.urbanRailData, { animateConstruction });
    if (resetCamera) {
      this.scene.resetCameraOverview();
    }

    this._renderLedgerUI();
    this._renderTrainRosterUI();

    if (this.state.selectedLineId) {
      const stillExists = this.lines.find(l => l.id === this.state.selectedLineId);
      this.handleSelectLine(stillExists ? stillExists.id : null);
    }
  }

  _updateRegionSubtitle(loadedStats = null) {
    if (!this.urbanRailData || !this.urbanData) return;
    const areaKm2 = (this.state.widthKm * this.state.heightKm).toLocaleString();
    const uSum = this.urbanRailData.summary;
    const stats = loadedStats || this.urbanData.loadedStats;
    const bldgNum = (stats ? stats.buildings : this.urbanData.buildings.length) + this.urbanData.stationStructures.length;
    const detailSuffix =
      stats && stats.bldgChunks > 0
        ? `已按需细化建筑 ${bldgNum.toLocaleString()} 栋`
        : '主干路网就绪 · 放大视角按区块生成支路与建筑';
    const el = document.getElementById('region-subtitle');
    if (el) {
      el.textContent =
        `幅面 ${this.state.widthKm} × ${this.state.heightKm} km (${areaKm2} km²) · ${uSum.totalStationNodes} 座车站 · 主线 ${this.lines.length + uSum.trunkLineCount} 条 + 支线 ${uSum.branchLineCount} 条 (含海岸线 ${uSum.coastalLineCount} 条) · ${detailSuffix}`;
    }
  }

  _getSortedTrainFleet() {
    const tierOrder = [
      'express_emu',
      'intercity',
      'regional_dmu',
      'freight',
      'metro_subway',
      'metro_loop',
      'coastal_scenic',
      'urban_tram'
    ];
    const rankOf = code => {
      const idx = tierOrder.indexOf(code);
      return idx >= 0 ? idx : 99;
    };
    return [...this.scene.trainSim.trains].sort((a, b) => {
      const ra = rankOf(a.cls.code);
      const rb = rankOf(b.cls.code);
      if (ra !== rb) return ra - rb;
      return a.trainNo.localeCompare(b.trainNo, undefined, { numeric: true });
    });
  }

  cycleFollowedTrain(mode = null, { forceNext = false } = {}) {
    const fleet = this._getSortedTrainFleet();
    if (!fleet.length) return;
    if (this.scene.isConstructing) {
      this.scene.finishConstructionImmediately();
    }
    if (mode && !forceNext && this.state.followedTrainId && this.state.followMode !== mode) {
      this.scene.setFollowMode(mode);
      return;
    }
    const filterCode = this.state.trainClassFilter || 'all';
    const pool = filterCode === 'all' ? fleet : fleet.filter(t => t.cls.code === filterCode);
    const activePool = pool.length ? pool : fleet;
    const curIdx = activePool.findIndex(t => t.id === this.state.followedTrainId);
    const nextTrain = activePool[(curIdx + 1) % activePool.length];
    this.scene.followTrain(nextTrain.id, mode || this.state.followMode);
  }

  handleFollowTrainChange(simTrain, mode = null, seat = null) {
    this.state.followedTrainId = simTrain ? simTrain.id : null;
    if (mode) this.state.followMode = mode;
    if (seat) this.state.rideSeat = seat;

    const followBtn = document.getElementById('btn-follow-random');
    if (followBtn) {
      followBtn.classList.toggle('is-tracking', Boolean(simTrain));
      followBtn.textContent = simTrain ? '✕ 退出追踪' : '🚁 追踪列车';
    }

    const hud = document.getElementById('train-follow-hud');
    if (!simTrain) {
      hud.classList.add('hidden');
      this._highlightFollowedTrainCard();
      return;
    }

    hud.classList.remove('hidden');
    document.getElementById('btn-hud-mode-track')?.classList.toggle('active', this.state.followMode === 'track');
    document.getElementById('btn-hud-mode-ride')?.classList.toggle('active', this.state.followMode === 'ride');
    document.getElementById('hud-seat-group')?.classList.toggle('hidden', this.state.followMode !== 'ride');
    document.querySelectorAll('#hud-seat-group .pill-btn[data-seat]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.seat === this.state.rideSeat);
    });
    const rateEl = document.getElementById('hud-sim-rate');
    if (rateEl) {
      rateEl.textContent = `${this.scene.trainSim.simTimeMultiplier.toFixed(1)}×`;
    }

    this._updateFollowHud(simTrain);
    this._highlightFollowedTrainCard();
  }

  _updateFollowHud(tr) {
    document.getElementById('hud-train-no').textContent = tr.trainNo;
    document.getElementById('hud-train-no').className = `hud-train-no cls-${tr.cls.code}`;
    const trainTypeText = `${tr.cls.typeName} (${tr.cls.carCount}节编组)`;
    const trainLineText = `${tr.routeTitle || tr.line.fullTitle} · 当前 ${tr.line.name}`;
    const typeEl = document.getElementById('hud-train-type');
    const lineEl = document.getElementById('hud-train-line');
    if (typeEl) {
      typeEl.textContent = trainTypeText;
      typeEl.title = trainTypeText;
    }
    if (lineEl) {
      lineEl.textContent = trainLineText;
      lineEl.title = trainLineText;
    }
    document.getElementById('hud-speed-val').textContent = String(Math.round(tr.speedKmh));
    const statusEl = document.getElementById('hud-status');
    if (statusEl) {
      statusEl.textContent = tr.statusText;
      statusEl.title = tr.statusText;
    }
    const nextBoxEl = document.getElementById('hud-next-stop');
    const nextLabelEl = document.getElementById('hud-next-label');
    const nextNameEl = document.getElementById('hud-next-name');
    const nextDistEl = document.getElementById('hud-next-dist');
    if (nextBoxEl && nextNameEl && nextDistEl) {
      if (tr.nextStationName) {
        nextBoxEl.classList.remove('is-empty');
        const distM = Math.max(0, tr.nextStationDistM || 0);
        const distStr = distM >= 10000
          ? `${(distM / 1000).toFixed(1)} km`
          : distM >= 1000
            ? `${(distM / 1000).toFixed(2)} km`
            : `${Math.round(distM)} m`;
        if (nextLabelEl) {
          nextLabelEl.textContent = tr.state === 'dwelling' ? '发车后' : '下一站';
        }
        nextNameEl.textContent = tr.nextStationName;
        nextNameEl.title = tr.nextStationName;
        nextDistEl.textContent = `距 ${distStr}`;
      } else {
        nextBoxEl.classList.add('is-empty');
        if (nextLabelEl) nextLabelEl.textContent = '下一站';
        nextNameEl.textContent = '—';
        nextNameEl.title = '';
        nextDistEl.textContent = '—';
      }
    }
    const sel = document.getElementById('hud-train-select');
    if (sel && sel.value !== tr.id) sel.value = tr.id;

    const se = this.scene.soundEngine;
    const soundIcon = document.getElementById('hud-sound-icon');
    const soundLbl = document.getElementById('hud-sound-label');
    const soundBtn = document.getElementById('btn-hud-sound');
    if (se && soundLbl && soundBtn) {
      soundBtn.classList.toggle('active', se.enabled);
      const labelText = se.enabled ? (se.currentStageLabel || '阿尔斯通牵引音') : '静音';
      if (soundIcon) soundIcon.textContent = se.enabled ? '🔊' : '🔇';
      soundLbl.textContent = labelText;
      soundBtn.title = se.enabled
        ? `当前音效：${labelText}（点击静音）`
        : '当前已静音（点击开启车内轮轨滚动声与阿尔斯通 ONIX 牵引音）';
    }
  }

  _refreshLiveTrainTelemetry() {
    if (this.state.followedTrainId) {
      const tr = this.scene.trainSim.trains.find(t => t.id === this.state.followedTrainId);
      if (tr) this._updateFollowHud(tr);
    }

    if (this.state.activeRightTab === 'trains') {
      const cards = document.querySelectorAll('.train-card');
      cards.forEach(card => {
        const tr = this.scene.trainSim.trains.find(t => t.id === card.dataset.id);
        if (!tr) return;
        const spdEl = card.querySelector('.js-tr-spd');
        const stEl = card.querySelector('.js-tr-status');
        const epEl = card.querySelector('.js-tr-route');
        if (spdEl) spdEl.textContent = `${Math.round(tr.speedKmh)} km/h`;
        if (stEl) stEl.textContent = tr.statusText;
        if (epEl) epEl.textContent = `${tr.routeTitle || tr.line.fullTitle} · 当前 ${tr.line.name}`;
      });
    }
  }

  handleAddCustomStation(wx, wz) {
    const elev = this.terrain.sampleElevationWorld(wx, wz);
    if (elev < 1.2) {
      document.getElementById('ticker-text').textContent = '海域无法设立陆上城镇车站，请点击海岸平原或山谷陆地！';
      return;
    }

    const { c, r } = this.terrain.worldToGrid(wx, wz);
    const customIndex = this.stations.length;
    const newStation = {
      id: `ST-${String(customIndex + 1).padStart(2, '0')}`,
      index: customIndex,
      name: elev > 170 ? `新岭${customIndex + 1}镇` : `新都${customIndex + 1}城`,
      tier: '二等区段站',
      roleLabel: '新建开发城镇',
      archetype: elev > 170 ? 'mountain' : 'plain',
      populationWan: 56,
      c,
      r,
      x: wx,
      z: wz,
      elevation: Math.round(elev)
    };

    this.stations.push(newStation);
    this.state.stationCount = this.stations.length;
    document.getElementById('input-stations').value = String(Math.min(20, this.stations.length));
    document.getElementById('val-stations').textContent = `${this.stations.length} 城`;

    this.state.addingStation = false;
    const btnAddSt = document.getElementById('btn-add-station-mode');
    btnAddSt.classList.remove('is-active');
    btnAddSt.textContent = '+ 点击地图新建城镇';
    this.scene.setInteractionMode('inspect');

    this.rebuildNetworkAndUrban({ animateConstruction: true });
  }

  overrideSelectedLineSpec(newSpecCode) {
    const idx = this.lines.findIndex(l => l.id === this.state.selectedLineId);
    if (idx < 0) return;

    const oldLine = this.lines[idx];
    const newSpec = TRACK_SPECS[newSpecCode];
    if (!newSpec || oldLine.trackType === newSpecCode) return;

    const replanned = this.planner.planSingleCorridor(
      oldLine.fromStation,
      oldLine.toStation,
      newSpec,
      {
        tunnelPreference: this.state.tunnelPreference,
        corridorIndex: oldLine.corridorIndex,
        flow: oldLine.flow,
        isBackbone: oldLine.isBackbone,
        throatSignA: oldLine.throatSignA,
        throatSignB: oldLine.throatSignB
      }
    );

    if (replanned) {
      this.lines[idx] = replanned;
      applyUrbanViaductsAndGradeSeparation(this.terrain, this.stations, this.lines, this.urbanRailData);
      this.summary = this.planner._computeNetworkSummary(this.lines, this.stations);
      this.scene.setNetwork(this.stations, this.lines, { animateConstruction: false });
      this._renderLedgerUI();
      this._renderTrainRosterUI();
      this.handleSelectLine(replanned.id);
    }
  }

  handleSelectLine(lineId) {
    this.state.selectedLineId = lineId;
    this.scene.selectLine(lineId);

    document.querySelectorAll('.corridor-card').forEach(card => {
      card.classList.toggle('is-selected', card.dataset.id === lineId);
    });

    const drawer = document.getElementById('profile-drawer');
    const gimbal = document.getElementById('earth-gimbal');
    const atmBar = document.getElementById('atmosphere-bar');
    const line = this.lines.find(l => l.id === lineId);
    if (!line) {
      drawer.classList.add('hidden');
      gimbal?.classList.remove('profile-open');
      atmBar?.classList.remove('profile-open');
      return;
    }

    drawer.classList.remove('hidden');
    gimbal?.classList.add('profile-open');
    atmBar?.classList.add('profile-open');
    const badge = document.getElementById('prof-spec-badge');
    badge.textContent = line.trackSpec.shortLabel;
    badge.style.background = line.trackSpec.colorHex;

    document.getElementById('prof-title').textContent = `${line.name.split(' ')[0]} (${line.fullTitle})`;
    const s = line.stats;
    const sidingNote = s.passingSidingCount > 0 ? ` · 会让站 ${s.passingSidingCount}处` : '';
    document.getElementById('prof-metrics').textContent =
      `全长 ${s.lengthKm}km · 桥 ${s.bridgeKm}km / 隧 ${s.tunnelKm}km (桥隧比 ${s.bridgeTunnelRatio}%) · 最大坡度 ${s.maxGradePermille}‰ · 最小半径 R=${s.minCurveRadiusM}m${sidingNote} · 概算 ${s.costYi}亿`;

    document.querySelectorAll('#line-spec-override .seg-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.spec === line.trackType);
    });

    requestAnimationFrame(() => this.elevationChart.render(line));
  }

  _renderLedgerUI() {
    const sum = this.summary;
    const uSum = this.urbanRailData?.summary || { lineCount: 0, totalKm: 0, wardCount: 0 };
    const trainCount = this.scene.trainSim.trains.length;
    const combinedRouteKm = Number((sum.totalRouteKm + uSum.totalKm).toFixed(1));

    document.getElementById('kpi-route-km').innerHTML = `${combinedRouteKm} <small>km</small>`;
    document.getElementById('kpi-track-km').innerHTML = `${sum.totalTrackKm} <small>km</small>`;
    document.getElementById('kpi-bt-ratio').innerHTML = `${sum.bridgeTunnelRatio} <small>%</small>`;
    document.getElementById('kpi-train-cnt').innerHTML = `${trainCount} <small>列</small>`;

    document.getElementById('cnt-quad').textContent = String(sum.quadCount);
    document.getElementById('cnt-double').textContent = String(sum.doubleCount);
    document.getElementById('cnt-single').textContent = String(sum.singleCount);
    const cntUrbanEl = document.getElementById('cnt-urban');
    if (cntUrbanEl) cntUrbanEl.textContent = String(uSum.lineCount);

    this._renderUrbanLedgerUI();

    const listEl = document.getElementById('corridor-list');
    listEl.innerHTML = '';

    for (const line of this.lines) {
      const card = document.createElement('div');
      card.className = `corridor-card type-${line.trackType}`;
      card.dataset.id = line.id;
      if (line.id === this.state.selectedLineId) card.classList.add('is-selected');

      const s = line.stats;
      const structSummary = [];
      if (s.bridgeCount > 0) structSummary.push(`桥${s.bridgeCount}(${s.bridgeKm}km)`);
      if (s.tunnelCount > 0) structSummary.push(`隧${s.tunnelCount}(${s.tunnelKm}km)`);
      if (s.passingSidingCount > 0) structSummary.push(`会让×${s.passingSidingCount}`);
      const structText = structSummary.length ? structSummary.join(' · ') : '平原路基';

      card.innerHTML = `
        <div class="corr-top">
          <span class="corr-name">${line.id.replace('LINE-', '#')} ${line.name}</span>
          <span class="corr-tag">${line.trackSpec.shortLabel}</span>
        </div>
        <div class="corr-endpoints">${line.fullTitle} · 断面流量 ${line.flow}</div>
        <div class="corr-meta">
          <span>${s.lengthKm}km</span>
          <span>坡≤${s.maxGradePermille}‰</span>
          <span>${structText}</span>
          <span>¥${s.costYi}亿</span>
        </div>
      `;

      card.addEventListener('click', () => {
        this.handleSelectLine(line.id === this.state.selectedLineId ? null : line.id);
      });
      listEl.appendChild(card);
    }
  }

  _renderUrbanLedgerUI() {
    const listEl = document.getElementById('urban-corridor-list');
    if (!listEl) return;
    listEl.innerHTML = '';
    const urbanLines = this.urbanRailData?.urbanLines || [];
    for (const ul of urbanLines) {
      const isBranch = Boolean(ul.isBranch);
      const card = document.createElement('div');
      card.className = `corridor-card urban-card${isBranch ? ' branch-card' : ''}${ul.isCoastal ? ' coastal-card' : ''}`;
      card.style.borderLeftColor = ul.colorHex;

      if (isBranch) {
        const newStops = ul.stops.slice(1);
        const branchStopNames = newStops.map(s => s.name).join(' · ');
        card.innerHTML = `
          <div class="corr-top">
            <span class="corr-name">↳ ${ul.name}</span>
            <span class="corr-tag" style="background:${ul.colorHex};color:#fff;">${ul.spec.shortLabel} · ${newStops.length}站</span>
          </div>
          <div class="corr-endpoints">自 <b>${ul.junctionName || ul.stops[0]?.name}</b> 分岐 → ${branchStopNames}</div>
          <div class="corr-meta">
            <span>${ul.lengthKm}km</span>
            <span>${ul.trackCount === 1 ? '单线折返支线' : '双轨分岐支线'}</span>
            <span class="follow-link">定位支线 →</span>
          </div>
        `;
      } else {
        const xferCount = ul.stops.filter(s => s.isHub || s.ward?.isTransfer).length;
        const stopNames = ul.stops.slice(0, 4).map(s => s.name).join(' · ') + (ul.stops.length > 4 ? ' …' : '');
        const modeDesc =
          ul.isCoastal ? '海滨观光铁道 (C列车)' :
          ul.isLoop ? '双向环状本线 (外/内环)' :
          ul.spec.code === 'urban_tram' ? '路面电铁本线' :
          '双轨地铁本线';
        card.innerHTML = `
          <div class="corr-top">
            <span class="corr-name">${ul.name}</span>
            <span class="corr-tag" style="background:${ul.colorHex};color:#fff;">${ul.spec.shortLabel} · ${ul.stops.length}站</span>
          </div>
          <div class="corr-endpoints">${ul.cityName} · 共 ${ul.stops.length} 站 / 换乘×${xferCount} (${stopNames})</div>
          <div class="corr-meta">
            <span>${ul.lengthKm}km</span>
            <span>${modeDesc}</span>
            <span class="follow-link">定位本线 →</span>
          </div>
        `;
      }

      card.addEventListener('click', () => {
        this.scene.focusPoint(ul.cityX, ul.cityZ, isBranch ? 22 : 36);
      });
      listEl.appendChild(card);
    }
  }

  _renderTrainRosterUI() {
    const listEl = document.getElementById('train-roster-list');
    const filterEl = document.getElementById('train-class-filters');
    const hudSelectEl = document.getElementById('hud-train-select');
    if (!listEl) return;

    const TIERS = [
      { code: 'express_emu', prefix: 'G', shortLabel: 'G 动车', title: '特快动车组 · 高速', speed: 205 },
      { code: 'intercity', prefix: 'D', shortLabel: 'D 城际', title: '城际快速列 · 准高速', speed: 150 },
      { code: 'regional_dmu', prefix: 'S', shortLabel: 'S 通勤', title: '地方通勤列 · 市域', speed: 110 },
      { code: 'freight', prefix: 'H', shortLabel: 'H 货运', title: '重载货运列 · 干线', speed: 96 },
      { code: 'metro_subway', prefix: 'M', shortLabel: 'M 地铁', title: '市内地铁 · 地下双轨', speed: 90 },
      { code: 'metro_loop', prefix: 'Y', shortLabel: 'Y 环线', title: '环状电车 · 都市环线', speed: 85 },
      { code: 'coastal_scenic', prefix: 'C', shortLabel: 'C 海岸', title: '海岸观光列 · 滨海', speed: 78 },
      { code: 'urban_tram', prefix: 'T', shortLabel: 'T 电车', title: '路面电车 · 有轨电车', speed: 55 }
    ];

    const sortedFleet = this._getSortedTrainFleet();
    const byTier = new Map();
    for (const tier of TIERS) byTier.set(tier.code, []);
    for (const tr of sortedFleet) {
      if (!byTier.has(tr.cls.code)) byTier.set(tr.cls.code, []);
      byTier.get(tr.cls.code).push(tr);
    }

    if (hudSelectEl) {
      hudSelectEl.innerHTML = '';
      for (const tier of TIERS) {
        const list = byTier.get(tier.code) || [];
        if (!list.length) continue;
        const optgroup = document.createElement('optgroup');
        optgroup.label = `${tier.prefix} ${tier.title} (${tier.speed} km/h · ${list.length}列)`;
        for (const tr of list) {
          const opt = document.createElement('option');
          opt.value = tr.id;
          const routeLabel = tr.routeTitle || tr.line.name;
          opt.textContent = `${tr.trainNo} · ${routeLabel}`;
          optgroup.appendChild(opt);
        }
        hudSelectEl.appendChild(optgroup);
      }
      if (this.state.followedTrainId) {
        hudSelectEl.value = this.state.followedTrainId;
      }
    }

    const activeFilter = this.state.trainClassFilter || 'all';
    if (filterEl) {
      filterEl.innerHTML = '';
      const makeChip = (code, label, count) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `train-tier-chip ${code === 'all' ? 'chip-all' : `cls-${code}`} ${activeFilter === code ? 'is-active' : ''}`;
        btn.innerHTML = `<span>${label}</span><b>${count}</b>`;
        btn.addEventListener('click', () => {
          this.state.trainClassFilter = code;
          this._renderTrainRosterUI();
        });
        return btn;
      };
      filterEl.appendChild(makeChip('all', '全部', sortedFleet.length));
      for (const tier of TIERS) {
        const cnt = (byTier.get(tier.code) || []).length;
        if (cnt > 0) filterEl.appendChild(makeChip(tier.code, tier.shortLabel, cnt));
      }
    }

    listEl.innerHTML = '';
    for (const tier of TIERS) {
      if (activeFilter !== 'all' && activeFilter !== tier.code) continue;
      const groupList = byTier.get(tier.code) || [];
      if (!groupList.length) continue;

      const header = document.createElement('div');
      header.className = `train-tier-group-header cls-${tier.code}`;
      header.innerHTML = `
        <span class="tier-head-left">
          <b class="tr-inline-badge cls-${tier.code}">${tier.prefix}</b>
          <strong>${tier.title}</strong>
        </span>
        <span class="tier-head-right">${tier.speed} km/h · ${groupList.length}列</span>
      `;
      listEl.appendChild(header);

      for (const tr of groupList) {
        const card = document.createElement('div');
        card.className = `corridor-card train-card tr-border-${tr.cls.code}`;
        card.dataset.id = tr.id;
        if (tr.id === this.state.followedTrainId) card.classList.add('is-selected');

        card.innerHTML = `
          <div class="corr-top">
            <span class="corr-name"><b class="tr-inline-badge cls-${tr.cls.code}">${tr.trainNo}</b> ${tr.cls.typeName} (${tr.cls.carCount}辆)</span>
            <span class="mono-val js-tr-spd">${Math.round(tr.speedKmh)} km/h</span>
          </div>
          <div class="corr-endpoints js-tr-route">${tr.routeTitle || tr.line.fullTitle} · 当前 ${tr.line.name}</div>
          <div class="corr-meta" style="justify-content: space-between; align-items: center;">
            <span class="js-tr-status">${tr.statusText}</span>
            <span class="train-card-actions">
              <button type="button" class="train-mini-btn js-btn-track" title="空中直升机追踪并绘制行迹线">🚁 追踪</button>
              <button type="button" class="train-mini-btn ride-mini-btn js-btn-ride" title="坐进车厢内透过车窗游览风景">🪟 游览</button>
            </span>
          </div>
        `;

        card.querySelector('.js-btn-track')?.addEventListener('click', e => {
          e.stopPropagation();
          if (this.scene.isConstructing) this.scene.finishConstructionImmediately();
          this.scene.followTrain(tr.id, 'track');
        });
        card.querySelector('.js-btn-ride')?.addEventListener('click', e => {
          e.stopPropagation();
          if (this.scene.isConstructing) this.scene.finishConstructionImmediately();
          this.scene.followTrain(tr.id, 'ride');
        });
        card.addEventListener('click', () => {
          if (this.scene.isConstructing) this.scene.finishConstructionImmediately();
          this.scene.followTrain(this.state.followedTrainId === tr.id ? null : tr.id, 'track');
        });
        listEl.appendChild(card);
      }
    }
  }

  _highlightFollowedTrainCard() {
    document.querySelectorAll('.train-card').forEach(card => {
      card.classList.toggle('is-selected', card.dataset.id === this.state.followedTrainId);
    });
  }

  updateConstructionTicker(prog) {
    const dot = document.getElementById('ticker-dot');
    const txt = document.getElementById('ticker-text');

    if (prog.done || !prog.activeLine) {
      dot.classList.remove('is-active');
      const trCnt = this.scene.trainSim.trains.length;
      txt.textContent =
        `全网贯通运营中：${this.summary.lineCount} 条铁道 (${this.summary.totalRouteKm} km)，共 ${trCnt} 列特快/城际/重载货列正在城镇与山海间真实运行`;
      return;
    }

    dot.classList.add('is-active');
    const l = prog.activeLine;
    const st = prog.currentStake;
    const km = (st.distM / 1000).toFixed(1);
    const actionDesc =
      st.struct === 'tunnel' ? `穿山开凿隧道 (埋深 ${Math.max(11, Math.round(st.terrainY - st.designY))}m)` :
      st.struct === 'bridge' ? `架设跨海河高架桥 (标高 +${Math.round(st.designY)}m)` :
      `沿街区与等高线铺轨 (坡度 ${st.gradePermille.toFixed(1)}‰)`;

    txt.textContent =
      `[自动铺轨 ${Math.round(prog.ratio * 100)}%] ${l.fullTitle} (${l.trackSpec.shortLabel}) — K${km} ${actionDesc}`;
  }

  updateCameraHud(cam) {
    const rotor = document.getElementById('compass-rotor');
    if (rotor) {
      rotor.style.transform = `rotate(${cam.yawDeg.toFixed(1)}deg)`;
    }
    const modeLabel = cam.is2D ? '2D' : '3D';
    const topBtn = document.getElementById('btn-toggle-2d3d');
    if (topBtn) {
      topBtn.textContent = modeLabel;
      topBtn.classList.toggle('is-3d', !cam.is2D);
    }
    const gimBtn = document.getElementById('btn-gimbal-2d3d');
    if (gimBtn) {
      gimBtn.textContent = modeLabel;
      gimBtn.classList.toggle('is-3d', !cam.is2D);
    }
    const attEl = document.getElementById('cam-attitude-readout');
    if (attEl) {
      const altStr = cam.altitudeKm >= 1.0
        ? `${cam.altitudeKm.toFixed(1)}km`
        : `${Math.max(15, Math.round(cam.altitudeKm * 1000))}m`;
      attEl.textContent = `俯角 ${Math.round(cam.pitchDeg)}° · 视高 ${altStr}`;
    }
  }

  updateCoordReadout(info) {
    const landOrSea = info.elev < 0 ? `水深 ${info.elev}m` : `海拔 +${info.elev}m`;
    document.getElementById('coord-readout').textContent =
      `坐标 E ${info.kmX.toFixed(1)}km · N ${info.kmZ.toFixed(1)}km | ${landOrSea} | 坡度 ${info.slope}‰`;
  }
}

window.addEventListener('DOMContentLoaded', () => {
  const app = new RailCountryApp();
  window.__RAILCOUNTRY_APP__ = app;

  const applyCameraHash = () => {
    const m = window.location.hash.match(/^#cam=([-\d.]+),([-\d.]+),([-\d.]+)(?:,([-\d.]+))?(?:,([-\d.]+))?/);
    if (!m || !app.scene) return;
    const [, wx, wz, dist, pitchDeg, yawDeg] = m;
    if (app.scene.isConstructing) app.scene.finishConstructionImmediately();
    app.scene.followTrain(null);
    const ux = Number(wx) * 0.01;
    const uz = Number(wz) * 0.01;
    const uy = Math.max(0, app.scene._sampleTerrainMeshY(ux, uz));
    app.scene.desiredTarget = { x: ux, y: uy, z: uz };
    app.scene.camTarget = { x: ux, y: uy, z: uz };
    app.scene.desiredDistance = app.scene.camDistance = Math.max(0.14, Number(dist));
    if (pitchDeg !== undefined) {
      app.scene.desiredPitch = app.scene.camPitch = (Number(pitchDeg) * Math.PI) / 180;
    }
    if (yawDeg !== undefined) {
      app.scene.desiredYaw = app.scene.camYaw = (Number(yawDeg) * Math.PI) / 180;
    }
    app.scene._syncCameraTransform();
  };

  window.addEventListener('hashchange', applyCameraHash);
  if (window.location.hash.startsWith('#cam=')) {
    requestAnimationFrame(applyCameraHash);
  }
});
