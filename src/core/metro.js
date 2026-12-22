// Japanese Rail-First Metropolis, Coastal Scenic Railway & Trunk+Branch Network Planner
// - Every Main Trunk Line (本线 / 环状线 / 横贯本线 / 海岸观光本线 / 电铁本线) has >= 15 stations (15-22 stops).
// - Authentic Trunk + Short Branch Topology (主线 + 分岐短支线):
//     * Trunk lines spawn 2-5 station short branch lines (支线) from ◎ junction transfer hubs
//       toward capes, piers, parks, hot springs, and residential sub-districts.
// - Dedicated Seaside / Coastal Scenic Railway Lines (海岸观光本线 + 岬角支线, 江之电 / 伊豆急行风格):
//     * Hugs the 0m shoreline contour (100-320m inland, elev 2-38m) around bays, beaches & headlands
//       with 15-22 seaside stations and dedicated C-series Coastal Scenic Trains.
// - Automatic Geometric Crossing -> Shared Transfer Station Solver (◎ 多线换乘站):
//     * Every Urban/Coastal x Urban/Coastal and Urban/Coastal x Intercity JR crossing on buildable land
//       becomes a shared Transfer Hub.
// - Suburban Commuter Railway Towns (沿线町站) every ~2.4 km along intercity railways.

import { createRNG } from './noise.js';

export const URBAN_LINE_SPECS = {
  urban_loop: {
    code: 'urban_loop',
    trackCount: 2,
    label: '市内环状电车',
    shortLabel: '环状电车',
    maxGradePermille: 30,
    minRadiusM: 240,
    designSpeedKmh: 85,
    colorHex: '#5ca92c' // Yamanote green
  },
  coastal_rail: {
    code: 'coastal_rail',
    trackCount: 2,
    label: '海岸观光电车',
    shortLabel: '海岸电车',
    maxGradePermille: 36,
    minRadiusM: 160,
    designSpeedKmh: 78,
    colorHex: '#0b6bcb' // Izukyu / Odakyu Pacific marine blue
  },
  coastal_branch: {
    code: 'coastal_rail',
    trackCount: 1,
    label: '海岸观光支线',
    shortLabel: '海岸支线',
    maxGradePermille: 40,
    minRadiusM: 120,
    designSpeedKmh: 65,
    colorHex: '#228be6'
  },
  urban_metro_a: {
    code: 'urban_metro',
    trackCount: 2,
    label: '都市观光电铁',
    shortLabel: '都市电铁',
    maxGradePermille: 35,
    minRadiusM: 200,
    designSpeedKmh: 90,
    colorHex: '#009bbf' // Sky cyan
  },
  urban_metro_b: {
    code: 'urban_metro',
    trackCount: 2,
    label: '都市观光电铁',
    shortLabel: '都市电铁',
    maxGradePermille: 35,
    minRadiusM: 200,
    designSpeedKmh: 90,
    colorHex: '#f08c00' // Amber orange
  },
  urban_metro_c: {
    code: 'urban_metro',
    trackCount: 2,
    label: '都市观光电铁',
    shortLabel: '都市电铁',
    maxGradePermille: 35,
    minRadiusM: 200,
    designSpeedKmh: 90,
    colorHex: '#e02424' // Crimson
  },
  urban_metro_d: {
    code: 'urban_metro',
    trackCount: 2,
    label: '横贯观光电铁',
    shortLabel: '联络电铁',
    maxGradePermille: 35,
    minRadiusM: 200,
    designSpeedKmh: 88,
    colorHex: '#0d9488' // Emerald teal
  },
  urban_tram: {
    code: 'urban_tram',
    trackCount: 2,
    label: '路面观光电车',
    shortLabel: '路面电车',
    maxGradePermille: 45,
    minRadiusM: 90,
    designSpeedKmh: 55,
    colorHex: '#8b5cf6' // Toden / Enoden violet
  }
};

const WARD_NAMES_METRO = [
  '锦座通', '绫织通', '绯羽门', '苍穹桥', '白鹭桥', '琴弦桥', '御风通', '钟楼前',
  '司政厅', '霞苑口', '千鹤桥', '瑶川通', '银杏坂', '朝雾台', '夕颜町', '橘本通',
  '瑞穗桥', '宝生町', '星满坂', '观弦桥', '明神口', '神铃通', '万世苑', '文苑台',
  '风见坂', '星见台', '月影丘', '花散里', '椿叶台', '桐叶坂', '琥珀町', '琉璃坂',
  '翡翠台', '茜云丘', '鸢尾町', '白桦坂', '青岚台', '澄空丘', '晓星口', '暮钟宿',
  '追风宿', '柳荫桥', '铃音坂', '琴音台', '鹤舞丘', '鹿鸣苑', '燕归町', '千羽台',
  '苇风宿', '舟见桥', '水车町', '茜染川', '织锦町', '折纸桥', '青铜通', '锻冶洲',
  '盐风桥', '米藏前', '酒泉町', '茗香坂', '灯笼町', '扇屋通', '伞松台', '鸣鼓桥',
  '苇笛町', '古琴坂', '墨香川', '砚水町', '笔架台', '书院前', '学林口', '讲堂前',
  '苍林学园', '星陵大前', '白鸥学园', '翠微公园', '澄泉寺前', '云栖神宫', '枫叶神宫', '春风苑',
  '夏影台', '冬青坂', '初风町', '朔风台', '望月坂', '晴岚口', '朝露町', '晚霞台',
  '晴虹口', '鸣雀丘', '白鸠台', '青鹭洲', '锦鲤坂', '萤川桥', '菖蒲园', '牡丹台',
  '芙蓉町', '木槿坂', '海棠口', '山茶台', '紫藤苑', '银桂町', '楠木坂', '榉并木',
  '槐荫通', '榆林台', '鸥见洲', '帆影港', '锚地口', '船渠前', '浮栈通', '潮音洲',
  '运河口', '晴帆台', '海风通', '汐音坂', '澪标町', '芦花洲', '白帆台', '碧波桥',
  '远帆口', '灯影洲', '浮岛通', '临汐台', '望潮桥', '北星陵', '南星陵', '东绫川',
  '西绫川', '新绯羽', '新白鹭', '上风见', '下风见', '中琴音', '东琥珀', '西椿叶'
];

const WARD_NAMES_LOCAL = [
  '本町通', '初番街', '双叶丁', '三叶町', '樱并木', '绿荫丘', '朝霞町', '夕日町',
  '北原口', '南原口', '溪端通', '大社前', '城垣下', '松风原', '花见坂', '嫩叶台',
  '曙光町', '幸乐町', '荣和町', '东荣町', '西荣町', '仲町通', '新荣町', '元宿町',
  '柳风通', '楠荫町', '枫叶台', '星影丘', '青叶坂', '白桦原', '向阳坂', '青果市场',
  '狐铃坂', '北高校前', '市民公园', '翠汤温泉', '溪谷入口', '梅香丘', '竹林坂', '清泉町',
  '早春坂', '春风町', '铃音台', '紫阳坂', '见晴丘', '水车坂', '石叠町', '钟撞堂'
];

const COASTAL_STATION_NAMES = [
  '八重滨', '汐风海岸', '白鸥高校前', '潮音滨', '千帆崎', '月影海岸', '星砂滨', '琴音海岸',
  '海鸣岬', '风车岬', '白帆浦', '夕凪滨', '朝凪海岸', '珊瑚崎', '灯塔下', '碧浪滨',
  '银波海岸', '鸥鸣浦', '鲸见岬', '青贝滨', '珍珠浦', '海月滨', '海鸥高校前', '松风海岸',
  '白浪崎', '黑岩岬', '霞海滨', '晴海岬', '夏影海岸', '远浅滨', '千羽浦', '海猫崎',
  '渔火滨', '帆影海岸', '贝壳滨', '海萤浦', '望洋台', '潮骚公园前', '望汐坂下', '落日岬',
  '苍波海岸', '翠岛口', '浮鸥滨', '浪花浦', '风待岬', '潮彩滨', '琉璃海岸', '琥珀浦',
  '镜海滨', '星岬口', '月见浦', '海风台', '渚之原', '海原町', '汐鸣滨', '白砂岬'
];

const SUBURBAN_TOWN_ROOTS = [
  '青羽', '樱野', '鹤原', '藤影', '追风', '苍野', '星原', '白桦', '月野', '若竹',
  '樟原', '桂木', '长风', '山吹', '澄水', '苇风', '茜坂', '宝生', '箕谷', '千羽',
  '琴川', '鸥津', '小春', '温溪', '汐泽', '清露', '晓云', '秋穗', '磐溪', '稻穗',
  '津云', '舟见', '花溪', '松影', '翠柏', '取星', '翠浦', '石楠', '友鹤', '晴和',
  '云宫', '上风', '橘川', '鸿羽', '鹿谷', '深翠', '本澄', '高风', '安澄', '风咏'
];
const SUBURBAN_TOWN_SUFFIXES = ['町', '台', '野', '宿', '丘', '原', '川', '滨'];

function segIntersect2D(ax, az, bx, bz, cx, cz, dx, dz) {
  const rx = bx - ax;
  const rz = bz - az;
  const sx = dx - cx;
  const sz = dz - cz;
  const denom = rx * sz - rz * sx;
  if (Math.abs(denom) < 1e-6) return null;
  const qpx = cx - ax;
  const qpz = cz - az;
  const t = (qpx * sz - qpz * sx) / denom;
  const u = (qpx * rz - qpz * rx) / denom;
  if (t >= 0.0 && t <= 1.0 && u >= 0.0 && u <= 1.0) {
    return { x: ax + rx * t, z: az + rz * t, t, u };
  }
  return null;
}

function evalCentripetalCR(p0, p1, p2, p3, u) {
  const distPow = (a, b) => {
    const d = Math.hypot(b.x - a.x, b.z - a.z);
    return Math.pow(Math.max(1e-3, d), 0.5); // alpha = 0.5 (centripetal: zero cusps/loops)
  };
  const t0 = 0;
  const t1 = t0 + distPow(p0, p1);
  const t2 = t1 + distPow(p1, p2);
  const t3 = t2 + distPow(p2, p3);
  const t = t1 + (t2 - t1) * u;

  const lerp2 = (a, b, ta, tb) => {
    const denom = tb - ta;
    const w = Math.abs(denom) > 1e-6 ? (t - ta) / denom : 0;
    return { x: a.x + (b.x - a.x) * w, z: a.z + (b.z - a.z) * w };
  };

  const A1 = lerp2(p0, p1, t0, t1);
  const A2 = lerp2(p1, p2, t1, t2);
  const A3 = lerp2(p2, p3, t2, t3);
  const B1 = lerp2(A1, A2, t0, t2);
  const B2 = lerp2(A2, A3, t1, t3);
  return lerp2(B1, B2, t1, t2);
}

function catmullRomSample(pts, isClosed, stepM = 45) {
  if (!pts || pts.length < 2) return [];

  // Deduplicate near-coincident control points (< 8m) so spliced transfer hubs never create kinks
  const clean = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const prev = clean[clean.length - 1];
    if (Math.hypot(pts[i].x - prev.x, pts[i].z - prev.z) >= 8) {
      clean.push(pts[i]);
    }
  }
  if (isClosed && clean.length > 2) {
    const first = clean[0];
    const last = clean[clean.length - 1];
    if (Math.hypot(last.x - first.x, last.z - first.z) < 8) clean.pop();
  }
  const n = clean.length;
  if (n < 2) return [];

  const getP = i => {
    if (isClosed) return clean[((i % n) + n) % n];
    if (i < 0) return { x: 2 * clean[0].x - clean[1].x, z: 2 * clean[0].z - clean[1].z };
    if (i >= n) return { x: 2 * clean[n - 1].x - clean[n - 2].x, z: 2 * clean[n - 1].z - clean[n - 2].z };
    return clean[i];
  };

  const dense = [];
  const segCount = isClosed ? n : n - 1;
  for (let i = 0; i < segCount; i++) {
    const p0 = getP(i - 1);
    const p1 = getP(i);
    const p2 = getP(i + 1);
    const p3 = getP(i + 2);
    const span = Math.hypot(p2.x - p1.x, p2.z - p1.z);
    const subs = Math.max(6, Math.ceil(span / 18));
    for (let s = 0; s < subs; s++) {
      dense.push(evalCentripetalCR(p0, p1, p2, p3, s / subs));
    }
  }
  dense.push(isClosed ? { x: clean[0].x, z: clean[0].z } : { x: clean[n - 1].x, z: clean[n - 1].z });

  const stakes = [];
  let accDist = 0;
  stakes.push({ x: dense[0].x, z: dense[0].z, distM: 0 });
  let carry = 0;

  for (let i = 1; i < dense.length; i++) {
    let x0 = dense[i - 1].x;
    let z0 = dense[i - 1].z;
    const x1 = dense[i].x;
    const z1 = dense[i].z;
    let segLen = Math.hypot(x1 - x0, z1 - z0);
    if (segLen < 1e-4) continue;
    const ux = (x1 - x0) / segLen;
    const uz = (z1 - z0) / segLen;

    while (carry + segLen >= stepM) {
      const need = stepM - carry;
      x0 += ux * need;
      z0 += uz * need;
      segLen -= need;
      accDist += stepM;
      stakes.push({ x: x0, z: z0, distM: accDist });
      carry = 0;
    }
    carry += segLen;
  }

  const last = dense[dense.length - 1];
  const tail = stakes[stakes.length - 1];
  const rem = Math.hypot(last.x - tail.x, last.z - tail.z);
  if (rem > 8) {
    stakes.push({ x: last.x, z: last.z, distM: accDist + rem });
  } else {
    tail.x = last.x;
    tail.z = last.z;
  }

  // Horizontal curvature fairing (8 passes) so railway curves transition smoothly without tight bends
  const m = stakes.length;
  if (m >= 4) {
    const tmpX = new Float32Array(m);
    const tmpZ = new Float32Array(m);
    for (let pass = 0; pass < 8; pass++) {
      for (let i = 0; i < m; i++) {
        if (!isClosed && (i === 0 || i === m - 1)) {
          tmpX[i] = stakes[i].x;
          tmpZ[i] = stakes[i].z;
          continue;
        }
        const iPrev = i > 0 ? i - 1 : m - 2;
        const iNext = i < m - 1 ? i + 1 : 1;
        tmpX[i] = 0.25 * stakes[iPrev].x + 0.5 * stakes[i].x + 0.25 * stakes[iNext].x;
        tmpZ[i] = 0.25 * stakes[iPrev].z + 0.5 * stakes[i].z + 0.25 * stakes[iNext].z;
      }
      if (isClosed) {
        tmpX[m - 1] = tmpX[0];
        tmpZ[m - 1] = tmpZ[0];
      }
      for (let i = 0; i < m; i++) {
        stakes[i].x = tmpX[i];
        stakes[i].z = tmpZ[i];
      }
    }
  }

  // Recompute cumulative distM & unit tangents after fairing
  let cum = 0;
  stakes[0].distM = 0;
  for (let i = 1; i < stakes.length; i++) {
    cum += Math.hypot(stakes[i].x - stakes[i - 1].x, stakes[i].z - stakes[i - 1].z);
    stakes[i].distM = cum;
  }

  for (let i = 0; i < stakes.length; i++) {
    let pPrev, pNext;
    if (isClosed && (i === 0 || i === stakes.length - 1)) {
      pPrev = stakes[stakes.length - 2];
      pNext = stakes[1];
    } else {
      pPrev = stakes[Math.max(0, i - 1)];
      pNext = stakes[Math.min(stakes.length - 1, i + 1)];
    }
    const tx = pNext.x - pPrev.x;
    const tz = pNext.z - pPrev.z;
    const len = Math.hypot(tx, tz) || 1;
    stakes[i].tx = tx / len;
    stakes[i].tz = tz / len;
  }

  return stakes;
}

export class UrbanRailPlanner {
  /**
   * @param {import('./terrain.js').TerrainSystem} terrain
   */
  constructor(terrain) {
    this.terrain = terrain;
  }

  planAllCities(stations, railwayLines = []) {
    const rng = createRNG(this.terrain.seed + 4242);
    const urbanLines = [];
    const wardStations = [];
    const commuterTowns = [];
    let lineSeq = 1;
    let wardSeq = 1;

    for (const line of railwayLines) {
      line.commuterStops = [];
    }

    const globalUsedNames = new Set(stations.map(s => s.name));

    // Shuffle coastal station names globally so coastal lines get authentic seaside names
    const coastalPool = [...COASTAL_STATION_NAMES];
    for (let i = coastalPool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [coastalPool[i], coastalPool[j]] = [coastalPool[j], coastalPool[i]];
    }
    let coastalNameCursor = 0;
    let coastalFallbackSeq = 1;
    const nextCoastalName = cityShort => {
      while (coastalNameCursor < coastalPool.length) {
        const cand = coastalPool[coastalNameCursor++];
        if (!globalUsedNames.has(cand)) {
          globalUsedNames.add(cand);
          return cand;
        }
      }
      const gen = `${cityShort}海岸${coastalFallbackSeq++}站`;
      globalUsedNames.add(gen);
      return gen;
    };

    const isDryBuildPoint = (wx, wz, refElev = 20, maxElevRise = 185, maxSlope = 64) => {
      if (Math.abs(wx) > this.terrain.widthM * 0.488 || Math.abs(wz) > this.terrain.heightM * 0.488) return null;
      const h = this.terrain.sampleElevationWorld(wx, wz);
      if (h < 1.6 || h > refElev + maxElevRise) return null;
      if (this.terrain.sampleRiverWorld(wx, wz) > 0.36) return null;
      const { c, r: gr } = this.terrain.worldToGrid(wx, wz);
      const sl = this.terrain.slope[this.terrain.idx(c, gr)];
      if (sl > maxSlope) return null;
      return { h, sl };
    };

    const isChordNavigable = (x0, z0, x1, z1, strictDryCoast = false) => {
      const minH = strictDryCoast ? -0.4 : -3.5;
      for (const t of [0.2, 0.4, 0.6, 0.8]) {
        const mx = x0 + (x1 - x0) * t;
        const mz = z0 + (z1 - z0) * t;
        if (this.terrain.sampleElevationWorld(mx, mz) < minH) return false;
      }
      return true;
    };

    // Measure proximity and direction to open sea (h < -1.4m) for coastal scenic line tracing
    const measureSeaProximity = (wx, wz) => {
      let minDist = Infinity;
      let seaNx = 0;
      let seaNz = 0;
      for (const rad of [100, 190, 290, 410, 540]) {
        let hitCount = 0;
        for (let a = 0; a < 12; a++) {
          const ang = (a / 12) * Math.PI * 2;
          const sx = wx + Math.sin(ang) * rad;
          const sz = wz + Math.cos(ang) * rad;
          if (this.terrain.sampleElevationWorld(sx, sz) < -1.4) {
            if (rad < minDist) minDist = rad;
            seaNx += Math.sin(ang);
            seaNz += Math.cos(ang);
            hitCount++;
          }
        }
        if (hitCount > 0 && minDist <= rad) break;
      }
      const nLen = Math.hypot(seaNx, seaNz) || 1;
      return {
        seaDistM: minDist,
        seaNx: seaNx / nLen,
        seaNz: seaNz / nLen
      };
    };

    const distToIntercityRail = (wx, wz, ignoreCitySt) => {
      if (ignoreCitySt && Math.hypot(wx - ignoreCitySt.x, wz - ignoreCitySt.z) < 480) return 9999;
      let minD = 9999;
      for (const line of railwayLines) {
        const stakes = line.stakes;
        for (let i = 0; i < stakes.length; i += 3) {
          const d = Math.hypot(stakes[i].x - wx, stakes[i].z - wz);
          if (d < minD) minD = d;
        }
      }
      return minD;
    };

    // Keep all per-city drafts first so we can also run coastal lines & cross-line transfer injection cleanly
    const allCityBundles = [];
    const mainHubUrbanClaimedIds = new Set();
    const plazaSeqByCity = new Map();

    const countGlobalStopLines = stopId => {
      let cnt = 0;
      for (const b of allCityBundles) {
        for (const d of b.cityLineDrafts) {
          if (d.stops.some(s => s.id === stopId)) cnt++;
        }
      }
      for (const jr of railwayLines) {
        if (jr.commuterStops && jr.commuterStops.some(cs => cs.id === stopId)) cnt++;
      }
      return cnt;
    };

    const resolveMainCityAnchor = (targetSt, theta, colorHex, registerWardFn, isCoastal = false) => {
      if (!mainHubUrbanClaimedIds.has(targetSt.id)) {
        mainHubUrbanClaimedIds.add(targetSt.id);
        return {
          id: targetSt.id,
          name: targetSt.name,
          x: targetSt.x,
          z: targetSt.z,
          isHub: true,
          isPlazaHub: false,
          ward: null
        };
      }
      const cShort = targetSt.name.replace(/(中央|新都|港)$/, '') || targetSt.name.slice(0, 2);
      const suffixes = isCoastal
        ? ['海岸口', '临海站前', '海滨口', '栈桥前']
        : ['站前', '中央口', '电铁口', '南口', '北口', '东口', '西口'];
      const seqIdx = plazaSeqByCity.get(targetSt.id) || 0;
      plazaSeqByCity.set(targetSt.id, seqIdx + 1);
      let customName = null;
      for (let si = 0; si < suffixes.length; si++) {
        const cand = `${cShort}${suffixes[(seqIdx + si) % suffixes.length]}`;
        if (!globalUsedNames.has(cand)) {
          globalUsedNames.add(cand);
          customName = cand;
          break;
        }
      }
      if (!customName) {
        customName = `${cShort}电铁${seqIdx + 1}站`;
        globalUsedNames.add(customName);
      }

      let bestSite = null;
      let bestSc = -Infinity;
      const perpAngles = [
        theta + Math.PI * 0.5,
        theta - Math.PI * 0.5,
        theta + Math.PI * 0.34,
        theta - Math.PI * 0.34,
        theta + Math.PI * 0.66,
        theta - Math.PI * 0.66,
        theta + Math.PI * 0.22,
        theta - Math.PI * 0.22,
        theta + Math.PI * 0.78,
        theta - Math.PI * 0.78
      ];
      for (const rad of [295, 350, 410, 250, 470]) {
        for (const ang of perpAngles) {
          const wx = targetSt.x + Math.sin(ang) * rad;
          const wz = targetSt.z + Math.cos(ang) * rad;
          const ok = isDryBuildPoint(wx, wz, targetSt.elevation, 185, 72);
          if (!ok) continue;
          if (stations.some(ms => Math.hypot(ms.x - wx, ms.z - wz) < 230)) continue;
          if (wardStations.some(ws => Math.hypot(ws.x - wx, ws.z - wz) < 195)) continue;
          const dJr = distToIntercityRail(wx, wz, null);
          const jrPen = dJr < 115 ? 95 : dJr < 185 ? 32 : 0;
          const sc = 140 - jrPen - Math.abs(rad - 325) * 0.12 - ok.sl * 0.5;
          if (sc > bestSc) {
            bestSc = sc;
            bestSite = { x: wx, z: wz, elevation: Math.round(ok.h), customName };
          }
        }
        if (bestSite && bestSc > 95) break;
      }
      if (!bestSite) {
        for (let a = 0; a < 24; a++) {
          const ang = (a / 24) * Math.PI * 2;
          for (const rad of [285, 365, 445, 525]) {
            const wx = targetSt.x + Math.sin(ang) * rad;
            const wz = targetSt.z + Math.cos(ang) * rad;
            const ok = isDryBuildPoint(wx, wz, targetSt.elevation, 220, 80);
            if (!ok) continue;
            if (stations.some(ms => Math.hypot(ms.x - wx, ms.z - wz) < 215)) continue;
            if (wardStations.some(ws => Math.hypot(ws.x - wx, ws.z - wz) < 175)) continue;
            bestSite = { x: wx, z: wz, elevation: Math.round(ok.h), customName };
            break;
          }
          if (bestSite) break;
        }
      }
      if (bestSite) {
        const pw = registerWardFn(bestSite, 'subcenter', colorHex, isCoastal);
        pw.isPlazaHub = true;
        return { id: pw.id, name: pw.name, x: pw.x, z: pw.z, isHub: false, isPlazaHub: true, ward: pw };
      }
      return {
        id: targetSt.id,
        name: targetSt.name,
        x: targetSt.x,
        z: targetSt.z,
        isHub: true,
        isPlazaHub: false,
        ward: null
      };
    };

    for (const st of stations) {
      const pop = st.populationWan;
      const cityShort = st.name.replace(/(中央|新都|港)$/, '') || st.name.slice(0, 2);
      const isMetropolis = pop >= 95;
      const isMajor = pop >= 38;

      const primaryPool = isMajor ? [...WARD_NAMES_METRO] : [...WARD_NAMES_LOCAL];
      const backupPool = isMajor ? [...WARD_NAMES_LOCAL] : [...WARD_NAMES_METRO];
      for (const pool of [primaryPool, backupPool]) {
        for (let i = pool.length - 1; i > 0; i--) {
          const j = Math.floor(rng() * (i + 1));
          [pool[i], pool[j]] = [pool[j], pool[i]];
        }
      }
      const combinedPool = [...primaryPool, ...backupPool];
      let nameCursor = 0;
      let fallbackIdx = 1;
      const usedInCity = new Set([st.name]);
      const nextWardName = (isCoastal = false) => {
        if (isCoastal) return nextCoastalName(cityShort);
        while (nameCursor < combinedPool.length) {
          const cand = combinedPool[nameCursor++];
          if (!usedInCity.has(cand)) {
            usedInCity.add(cand);
            globalUsedNames.add(cand);
            return cand;
          }
        }
        const gen = `${cityShort}${fallbackIdx++}丁目`;
        usedInCity.add(gen);
        globalUsedNames.add(gen);
        return gen;
      };

      const cityWards = [];
      const cityLineDrafts = [];

      const isNearOtherMainCity = (wx, wz, minDistM = 1250) => {
        for (const other of stations) {
          if (other.id === st.id) continue;
          if (Math.hypot(wx - other.x, wz - other.z) < minDistM) return true;
        }
        return false;
      };

      const registerWard = (site, tier, lineColorHex, isCoastal = false) => {
        const w = {
          id: `WARD-${String(wardSeq++).padStart(3, '0')}`,
          cityId: st.id,
          cityName: st.name,
          name: site.customName || nextWardName(isCoastal),
          x: site.x,
          z: site.z,
          elevation: site.elevation ?? Math.round(this.terrain.sampleElevationWorld(site.x, site.z)),
          tier, // 'subcenter' | 'ward' | 'tram_stop' | 'commuter_town'
          isCoastal,
          colorHex: lineColorHex,
          trackAngle: 0,
          isTransfer: false,
          lineIds: []
        };
        cityWards.push(w);
        wardStations.push(w);
        return w;
      };

      // Incident JR departure directions ~1.4 km out from st so metro lines avoid running parallel on JR
      const jrOutAngles = [];
      for (const line of railwayLines) {
        if (line.fromStation.id === st.id && line.stakes.length >= 16) {
          const p = line.stakes[Math.min(18, line.stakes.length - 1)];
          jrOutAngles.push(Math.atan2(p.x - st.x, p.z - st.z));
        } else if (line.toStation.id === st.id && line.stakes.length >= 16) {
          const p = line.stakes[Math.max(0, line.stakes.length - 19)];
          jrOutAngles.push(Math.atan2(p.x - st.x, p.z - st.z));
        }
      }

      const baseAxis = st.axisAngle ?? 0;

      // Wide-fan terrain/coast-following transit arm tracer (curves smoothly around bays & foothills!)
      const traceArmFrom = (
        ox,
        oz,
        initAngle,
        maxStops,
        stepM,
        minSepM,
        tier,
        colorHex,
        usedIdsOnLine,
        allowTransferSnap = true,
        isCoastal = false
      ) => {
        const armStops = [];
        let curX = ox;
        let curZ = oz;
        let curAngle = initAngle;
        const maxRise = tier === 'tram_stop' ? 245 : 185;
        const maxSlp = tier === 'tram_stop' ? 84 : 64;

        for (let step = 0; step < maxStops; step++) {
          // 1. Snap to existing ward station in forward cone -> 2-Line Transfer Hub (cap at <= 2 lines!)
          if (allowTransferSnap) {
            let snapped = null;
            let bestSnapSc = -Infinity;
            for (const w of cityWards) {
              if (usedIdsOnLine.has(w.id)) continue;
              const existingCnt = countGlobalStopLines(w.id) + cityLineDrafts.filter(dr => dr.stops.some(s => s.id === w.id)).length;
              if (existingCnt >= 2) continue;
              const d = Math.hypot(w.x - curX, w.z - curZ);
              if (d < stepM * 0.54 || d > stepM * 1.45) continue;
              const angToW = Math.atan2(w.x - curX, w.z - curZ);
              const da = Math.atan2(Math.sin(angToW - curAngle), Math.cos(angToW - curAngle));
              if (Math.abs(da) > 0.65) continue;
              if (!isChordNavigable(curX, curZ, w.x, w.z)) continue;
              const sc = 135 - Math.abs(d - stepM) * 0.09 - Math.abs(da) * 60;
              if (sc > bestSnapSc) {
                bestSnapSc = sc;
                snapped = { ward: w, ang: angToW };
              }
            }

            if (snapped) {
              const w = snapped.ward;
              w.tier = 'subcenter';
              w.isTransfer = true;
              usedIdsOnLine.add(w.id);
              armStops.push({ id: w.id, name: w.name, x: w.x, z: w.z, isHub: false, ward: w });
              curX = w.x;
              curZ = w.z;
              curAngle =
                curAngle + Math.atan2(Math.sin(snapped.ang - curAngle), Math.cos(snapped.ang - curAngle)) * 0.55;
              continue;
            }
          }

          // 2. Wide steering fan [-82 deg .. +82 deg]: goes straight on open plains, bends along coast/valleys when blocked!
          let bestCand = null;
          let bestScore = -Infinity;
          for (const da of [0, -0.16, 0.16, -0.32, 0.32, -0.50, 0.50, -0.70, 0.70, -0.94, 0.94, -1.20, 1.20, -1.42, 1.42]) {
            const candAng = curAngle + da;
            const ux = Math.sin(candAng);
            const uz = Math.cos(candAng);
            for (const mult of [1.0, 0.86, 1.15]) {
              const dist = stepM * mult;
              const wx = curX + ux * dist;
              const wz = curZ + uz * dist;

              const ok = isDryBuildPoint(wx, wz, st.elevation, maxRise, maxSlp);
              if (!ok) continue;
              if (Math.hypot(wx - st.x, wz - st.z) < Math.max(255, stepM * 0.46)) continue;
              if (isNearOtherMainCity(wx, wz, 1200)) continue;
              if (!isChordNavigable(curX, curZ, wx, wz)) continue;

              // Prevent tight U-turn folding back onto earlier stops of the same line
              let tooClose = false;
              for (const w of cityWards) {
                const onSameLine = usedIdsOnLine.has(w.id);
                const sep = onSameLine ? stepM * 0.74 : minSepM;
                if (Math.hypot(w.x - wx, w.z - wz) < sep) {
                  tooClose = true;
                  break;
                }
              }
              if (tooClose) continue;

              const dJr = distToIntercityRail(wx, wz, st);
              const jrPenalty = dJr < 145 ? 54 : dJr < 270 ? 20 : 0;

              const score =
                100 -
                jrPenalty -
                Math.abs(da) * 34 -
                Math.abs(mult - 1.0) * 20 -
                ok.sl * 0.65 -
                Math.abs(ok.h - st.elevation) * 0.20;
              if (score > bestScore) {
                bestScore = score;
                bestCand = { x: wx, z: wz, elevation: Math.round(ok.h), ang: candAng };
              }
            }
          }

          if (!bestCand) break;

          const newWard = registerWard(bestCand, tier, colorHex, isCoastal);
          usedIdsOnLine.add(newWard.id);
          armStops.push({
            id: newWard.id,
            name: newWard.name,
            x: newWard.x,
            z: newWard.z,
            isHub: false,
            ward: newWard
          });
          curX = bestCand.x;
          curZ = bestCand.z;
          curAngle = bestCand.ang;
        }

        return armStops;
      };

      // Guarantee >= minStops (15) on every Main Trunk Line via tail extension + long-chord infill!
      const ensureMinTrunkStops = (stops, minStops, stepM, minSepM, tier, colorHex, isLoop = false) => {
        const usedIds = new Set(stops.map(s => s.id));

        if (!isLoop && stops.length < minStops && stops.length >= 2) {
          // 1. Try extending tail end
          const needTail = minStops - stops.length;
          const tail = stops[stops.length - 1];
          const prevT = stops[stops.length - 2];
          const tailAng = Math.atan2(tail.x - prevT.x, tail.z - prevT.z);
          const extTail = traceArmFrom(
            tail.x,
            tail.z,
            tailAng,
            needTail + 1,
            stepM * 0.9,
            minSepM * 0.85,
            tier,
            colorHex,
            usedIds
          );
          stops.push(...extTail);

          // 2. Try extending head end if still under minStops
          if (stops.length < minStops) {
            const needHead = minStops - stops.length;
            const head = stops[0];
            const nextH = stops[1];
            const headAng = Math.atan2(head.x - nextH.x, head.z - nextH.z);
            const extHead = traceArmFrom(
              head.x,
              head.z,
              headAng,
              needHead + 1,
              stepM * 0.9,
              minSepM * 0.85,
              tier,
              colorHex,
              usedIds
            );
            stops.unshift(...extHead.reverse());
          }
        }

        // 3. Subdivide longest inter-station spans (> 430m) with dry-land neighborhood stops until >= minStops
        let guard = 0;
        const maxRise = tier === 'tram_stop' ? 250 : 195;
        const maxSlp = tier === 'tram_stop' ? 86 : 68;
        while (stops.length < minStops && guard < 24) {
          guard++;
          let bestIdx = -1;
          let bestSpan = 410;
          let bestMid = null;

          const segLim = isLoop ? stops.length : stops.length - 1;
          for (let i = 0; i < segLim; i++) {
            const a = stops[i];
            const b = stops[(i + 1) % stops.length];
            const span = Math.hypot(b.x - a.x, b.z - a.z);
            if (span <= bestSpan) continue;

            const mx = (a.x + b.x) * 0.5;
            const mz = (a.z + b.z) * 0.5;
            const nx = -(b.z - a.z) / (span || 1);
            const nz = (b.x - a.x) / (span || 1);

            for (const latOff of [0, 45, -45, 90, -90]) {
              const cx = mx + nx * latOff;
              const cz = mz + nz * latOff;
              const ok = isDryBuildPoint(cx, cz, st.elevation, maxRise, maxSlp);
              if (!ok) continue;
              if (stops.some(s => Math.hypot(s.x - cx, s.z - cz) < 200)) continue;
              bestSpan = span;
              bestIdx = i;
              bestMid = { x: cx, z: cz, elevation: Math.round(ok.h) };
              break;
            }
          }

          if (bestIdx < 0 || !bestMid) break;
          const nw = registerWard(bestMid, tier, colorHex, false);
          usedIds.add(nw.id);
          stops.splice(bestIdx + 1, 0, {
            id: nw.id,
            name: nw.name,
            x: nw.x,
            z: nw.z,
            isHub: false,
            ward: nw
          });
        }

        return stops;
      };

      // Spawn a 2 to 5 stop Short Branch Line (分岐支线) from an intermediate station of a parent Trunk Line!
      const spawnShortBranchFromTrunk = (trunkDraft, desiredBranchNewStops, branchStepM, tier, branchColorHex, isCoastal = false) => {
        const tStops = trunkDraft.stops;
        if (tStops.length < 10) return null;

        // Candidate junction stops away from both terminals and central hub (strictly < 2 existing lines)
        const candIndices = [];
        for (let i = 3; i <= tStops.length - 4; i++) {
          const existCnt = countGlobalStopLines(tStops[i].id) + cityLineDrafts.filter(dr => dr.stops.some(s => s.id === tStops[i].id)).length;
          if (!tStops[i].isHub && tStops[i].ward && existCnt < 2) candIndices.push(i);
        }
        // Shuffle candidates deterministically
        for (let i = candIndices.length - 1; i > 0; i--) {
          const j = Math.floor(rng() * (i + 1));
          [candIndices[i], candIndices[j]] = [candIndices[j], candIndices[i]];
        }

        for (const idx of candIndices) {
          const junc = tStops[idx];
          const prev = tStops[idx - 1];
          const next = tStops[idx + 1];
          const trunkAng = Math.atan2(next.x - prev.x, next.z - prev.z);

          for (const side of rng() < 0.5 ? [1, -1] : [-1, 1]) {
            const branchAng = trunkAng + side * (Math.PI * 0.44 + (rng() - 0.5) * 0.22);
            const usedIds = new Set(tStops.map(s => s.id));
            usedIds.add(st.id);

            const branchArm = traceArmFrom(
              junc.x,
              junc.z,
              branchAng,
              desiredBranchNewStops,
              branchStepM,
              Math.max(290, branchStepM * 0.62),
              tier,
              branchColorHex,
              usedIds,
              false,
              isCoastal
            );

            if (branchArm.length >= 2 && branchArm.length <= 5) {
              junc.ward.isTransfer = true;
              junc.ward.tier = 'subcenter';
              const termStop = branchArm[branchArm.length - 1];
              const trunkPrefix = trunkDraft.name.replace(/本线$/, '');
              return {
                id: `ULINE-${String(lineSeq++).padStart(2, '0')}`,
                name: `${trunkPrefix}·${termStop.name}支线`,
                spec: {
                  ...trunkDraft.spec,
                  trackCount: branchArm.length <= 3 ? 1 : 2,
                  shortLabel: '支线',
                  colorHex: branchColorHex
                },
                isLoop: false,
                isBranch: true,
                parentLineId: trunkDraft.id,
                parentLineName: trunkDraft.name,
                junctionName: junc.name,
                branchNewStopCount: branchArm.length,
                stops: [{ ...junc }, ...branchArm]
              };
            }
          }
        }
        return null;
      };

      const pickHubCorridorAxis = (desiredAngle, usedAxes, stepM) => {
        let bestAng = desiredAngle;
        let bestSc = -Infinity;
        for (let k = 0; k < 18; k++) {
          const cand = (k / 18) * Math.PI;
          if (usedAxes.some(ua => Math.abs(Math.sin(cand - ua)) < 0.64)) continue;

          let jrAlignPen = 0;
          for (const ja of jrOutAngles) {
            const diff = Math.min(
              Math.abs(Math.atan2(Math.sin(cand - ja), Math.cos(cand - ja))),
              Math.abs(Math.atan2(Math.sin(cand + Math.PI - ja), Math.cos(cand + Math.PI - ja)))
            );
            if (diff < 0.46) jrAlignPen += (0.46 - diff) * 140;
          }

          let reach = 0;
          for (const sign of [1, -1]) {
            let ax = st.x;
            let az = st.z;
            for (let s = 1; s <= 8; s++) {
              ax += Math.sin(cand) * sign * stepM;
              az += Math.cos(cand) * sign * stepM;
              if (isDryBuildPoint(ax, az, st.elevation, !isMajor ? 245 : 185, !isMajor ? 84 : 64)) reach += 1;
              else break;
            }
          }

          const angleDiff = Math.min(
            Math.abs(Math.atan2(Math.sin(cand - desiredAngle), Math.cos(cand - desiredAngle))),
            Math.abs(Math.atan2(Math.sin(cand + Math.PI - desiredAngle), Math.cos(cand + Math.PI - desiredAngle)))
          );
          const sc = reach * 10 - jrAlignPen - angleDiff * 6;
          if (sc > bestSc) {
            bestSc = sc;
            bestAng = cand;
          }
        }
        usedAxes.push(bestAng);
        return bestAng;
      };

      // === 1. YAMANOTE-STYLE CONVEX OVAL LOOP TRUNK LINE (pop >= 58万: 15 to 20 stations!) ===
      let hasLoop = false;
      if (isMetropolis || pop >= 58) {
        const candRadii = isMetropolis ? [2150, 1880, 1620] : [1680, 1460];
        let bestLoopPlan = null;
        let bestLoopScore = -Infinity;

        for (const loopR of candRadii) {
          for (let k = 0; k < 16; k++) {
            const dir = baseAxis + (k / 16) * Math.PI * 2;
            const cx = st.x + Math.sin(dir) * loopR;
            const cz = st.z + Math.cos(dir) * loopR;
            let dryPts = 0;
            for (let a = 0; a < 18; a++) {
              const ang = (a / 18) * Math.PI * 2;
              const px = cx + Math.sin(ang) * loopR;
              const pz = cz + Math.cos(ang) * loopR;
              if (isDryBuildPoint(px, pz, st.elevation, 175, 62)) dryPts++;
            }
            const perpBonus = Math.abs(Math.sin(dir - baseAxis)) * 1.5;
            const sc = dryPts * 10 + (loopR / 1000) * 3.2 + perpBonus;
            if (sc > bestLoopScore) {
              bestLoopScore = sc;
              bestLoopPlan = { loopR, lcx: cx, lcz: cz };
            }
          }
          if (bestLoopScore >= 148) break;
        }

        if (bestLoopPlan) {
          const { loopR, lcx, lcz } = bestLoopPlan;
          const hubAngleFromLoop = Math.atan2(st.x - lcx, st.z - lcz);
          const circumM = 2 * Math.PI * loopR;
          const totalLoopStops = Math.max(16, Math.min(21, Math.round(circumM / 610)));
          const minSepLoop = Math.max(360, Math.min(480, (circumM / totalLoopStops) * 0.64));

          const ringSites = [];
          for (let k = 1; k < totalLoopStops; k++) {
            const ang = hubAngleFromLoop + (k / totalLoopStops) * Math.PI * 2;
            let bestSite = null;
            let bestSc = -Infinity;
            for (let da = -0.22; da <= 0.22; da += 0.055) {
              const ca = ang + da;
              for (let r = loopR * 0.66; r <= loopR * 1.24; r += 80) {
                const wx = lcx + Math.sin(ca) * r;
                const wz = lcz + Math.cos(ca) * r;
                const ok = isDryBuildPoint(wx, wz, st.elevation, 175, 62);
                if (!ok || Math.hypot(wx - st.x, wz - st.z) < 400 || isNearOtherMainCity(wx, wz, 1250)) continue;
                if (ringSites.some(rs => Math.hypot(rs.x - wx, rs.z - wz) < minSepLoop)) continue;
                const sc = 100 - Math.abs(r - loopR) * 0.08 - Math.abs(da) * 55 - ok.sl * 0.72;
                if (sc > bestSc) {
                  bestSc = sc;
                  bestSite = { x: wx, z: wz, elevation: Math.round(ok.h), loopAng: Math.atan2(wx - lcx, wz - lcz) };
                }
              }
            }
            if (bestSite) {
              const prevPt = ringSites.length > 0 ? ringSites[ringSites.length - 1] : st;
              if (isChordNavigable(prevPt.x, prevPt.z, bestSite.x, bestSite.z)) {
                ringSites.push(bestSite);
              }
            }
          }

          if (ringSites.length >= 12) {
            const spec = URBAN_LINE_SPECS.urban_loop;
            const lineId = `ULINE-${String(lineSeq++).padStart(2, '0')}`;
            const loopWards = ringSites.map((s, idx) =>
              registerWard(s, idx % 3 === 1 ? 'subcenter' : 'ward', spec.colorHex, false)
            );
            let orderedStops = [
              { id: st.id, name: st.name, x: st.x, z: st.z, isHub: true, ward: null, ang: hubAngleFromLoop },
              ...loopWards.map((w, idx) => ({
                id: w.id,
                name: w.name,
                x: w.x,
                z: w.z,
                isHub: false,
                ward: w,
                ang: ringSites[idx].loopAng
              }))
            ].sort((a, b) => a.ang - b.ang);

            orderedStops = ensureMinTrunkStops(orderedStops, 16, 560, 350, 'ward', spec.colorHex, true);
            if (orderedStops.length >= 15) {
              hasLoop = true;
              mainHubUrbanClaimedIds.add(st.id);
              cityLineDrafts.push({
                id: lineId,
                name: `${cityShort}环状本线`,
                spec,
                isLoop: true,
                isBranch: false,
                stops: orderedStops
              });
            }
          }
        }
      }

      const usedHubAxes = [];
      const builtHubMetroDrafts = [];

      // === 2. RADIAL CROSS-CITY SUBWAY TRUNK LINES (>= 15-20 STATIONS) + SHORT BRANCH LINES (2-5 STATIONS) ===
      const hubMetroSpecs = isMetropolis
        ? [
            { spec: URBAN_LINE_SPECS.urban_metro_a, name: `${cityShort}东西本线`, offsetAngle: Math.PI * 0.5, targetStops: 19, branchStops: 3 },
            { spec: URBAN_LINE_SPECS.urban_metro_b, name: `${cityShort}南北本线`, offsetAngle: Math.PI * 0.18, targetStops: 18, branchStops: 4 }
          ]
        : isMajor
          ? [
              { spec: URBAN_LINE_SPECS.urban_metro_a, name: `${cityShort}中央本线`, offsetAngle: Math.PI * 0.5, targetStops: 17, branchStops: 3 },
              {
                spec: URBAN_LINE_SPECS.urban_metro_c,
                name: st.archetype === 'port' || st.archetype === 'estuary_metro' ? `${cityShort}港湾本线` : `${cityShort}南北本线`,
                offsetAngle: Math.PI * 0.22,
                targetStops: 16,
                branchStops: 3
              }
            ]
          : [];

      for (const cfg of hubMetroSpecs) {
        const stepM = isMetropolis ? 640 : 590;
        const minSepM = 380;
        const theta = pickHubCorridorAxis(baseAxis + cfg.offsetAngle, usedHubAxes, stepM);
        const hubAnchor = resolveMainCityAnchor(st, theta, cfg.spec.colorHex, registerWard, false);
        const usedIds = new Set([st.id, hubAnchor.id]);

        const halfGoal = Math.ceil((cfg.targetStops - 1) * 0.5);
        const armPos = traceArmFrom(hubAnchor.x, hubAnchor.z, theta, halfGoal, stepM, minSepM, 'ward', cfg.spec.colorHex, usedIds);
        const remNeg = Math.max(halfGoal, cfg.targetStops - 1 - armPos.length);
        const armNeg = traceArmFrom(hubAnchor.x, hubAnchor.z, theta + Math.PI, remNeg, stepM, minSepM, 'ward', cfg.spec.colorHex, usedIds);

        if (1 + armPos.length + armNeg.length < cfg.targetStops && armPos.length > 0) {
          const extra = cfg.targetStops - (1 + armPos.length + armNeg.length);
          const tail = armPos[armPos.length - 1];
          const prev = armPos.length >= 2 ? armPos[armPos.length - 2] : hubAnchor;
          const tailAng = Math.atan2(tail.x - prev.x, tail.z - prev.z);
          const more = traceArmFrom(tail.x, tail.z, tailAng, extra, stepM, minSepM, 'ward', cfg.spec.colorHex, usedIds);
          armPos.push(...more);
        }

        let stops = [
          ...armNeg.slice().reverse(),
          hubAnchor,
          ...armPos
        ];
        stops = ensureMinTrunkStops(stops, 15, stepM, minSepM, 'ward', cfg.spec.colorHex, false);

        if (stops.length >= 15) {
          const draft = {
            id: `ULINE-${String(lineSeq++).padStart(2, '0')}`,
            name: cfg.name,
            spec: cfg.spec,
            isLoop: false,
            isBranch: false,
            stops,
            armPos,
            armNeg
          };
          cityLineDrafts.push(draft);
          builtHubMetroDrafts.push(draft);

          // Spawn a 2-5 station Short Branch Line (支线) off this main trunk line!
          const wantBranchLen = 2 + Math.floor(rng() * 3) + (isMetropolis ? 1 : 0); // 2..5 stops
          const branchDraft = spawnShortBranchFromTrunk(
            draft,
            Math.min(5, wantBranchLen),
            520,
            'ward',
            cfg.spec.colorHex
          );
          if (branchDraft) {
            cityLineDrafts.push(branchDraft);
          }
        }
      }

      // === 3. OFFSET CROSSTOWN / SUBCENTER CHORD TRUNK LINES (>= 15 STATIONS, 副都心本线 / 横贯本线) ===
      if (builtHubMetroDrafts.length >= 2) {
        const dA = builtHubMetroDrafts[0];
        const dB = builtHubMetroDrafts[1];

        const pickAnchorOnDraft = (draft, preferFirstHalf = true) => {
          const hubIdx = draft.stops.findIndex(s => s.isHub || s.isPlazaHub);
          const sideA = hubIdx > 0 ? draft.stops.slice(0, hubIdx).reverse() : [];
          const sideB = hubIdx >= 0 ? draft.stops.slice(hubIdx + 1) : draft.stops;
          const ordered = preferFirstHalf ? [sideB, sideA] : [sideA, sideB];
          for (const arm of ordered) {
            const valid = arm.filter(s => {
              if (!s.ward) return false;
              const cnt = countGlobalStopLines(s.id) + cityLineDrafts.filter(dr => dr.stops.some(x => x.id === s.id)).length;
              return cnt < 2;
            });
            if (valid.length >= 2) {
              return valid[Math.min(valid.length - 1, valid.length >= 5 ? 3 : 2)];
            }
          }
          return null;
        };

        const ancA1 = pickAnchorOnDraft(dA, true);
        const ancB1 = pickAnchorOnDraft(dB, true);
        if (ancA1 && ancB1 && ancA1.id !== ancB1.id) {
          const chordSpec = isMetropolis ? URBAN_LINE_SPECS.urban_metro_c : URBAN_LINE_SPECS.urban_metro_b;
          const chordName = isMetropolis ? `${cityShort}副都心本线` : `${cityShort}横贯本线`;
          const chordDraft = this._buildCrosstownChordDraft(
            `ULINE-${String(lineSeq++).padStart(2, '0')}`,
            chordName,
            chordSpec,
            ancA1,
            ancB1,
            isMetropolis ? 18 : 16,
            isMetropolis ? 600 : 570,
            traceArmFrom,
            ensureMinTrunkStops,
            registerWard,
            cityWards,
            isDryBuildPoint,
            st
          );
          if (chordDraft && chordDraft.stops.length >= 15) {
            cityLineDrafts.push(chordDraft);
            if (isMetropolis) {
              const chordBranch = spawnShortBranchFromTrunk(chordDraft, 3, 500, 'ward', chordSpec.colorHex);
              if (chordBranch) cityLineDrafts.push(chordBranch);
            }
          }
        }

        // Second opposite-side crosstown line in Metropolises
        if (isMetropolis) {
          const ancA2 = pickAnchorOnDraft(dA, false);
          const ancB2 = pickAnchorOnDraft(dB, false);
          if (ancA2 && ancB2 && ancA2.id !== ancB2.id && (!ancA1 || ancA2.id !== ancA1.id)) {
            const chord2Spec = URBAN_LINE_SPECS.urban_metro_d;
            const chord2Draft = this._buildCrosstownChordDraft(
              `ULINE-${String(lineSeq++).padStart(2, '0')}`,
              `${cityShort}环湾联络本线`,
              chord2Spec,
              ancA2,
              ancB2,
              16,
              580,
              traceArmFrom,
              ensureMinTrunkStops,
              registerWard,
              cityWards,
              isDryBuildPoint,
              st
            );
            if (chord2Draft && chord2Draft.stops.length >= 15) {
              cityLineDrafts.push(chord2Draft);
            }
          }
        }
      }

      // === 4. STREETCAR / REGIONAL ELECTRIC TRAMWAY TRUNK (>= 15 STATIONS) + 1-2 SHORT BRANCHES (2-4 STATIONS) ===
      if (isMetropolis || !isMajor) {
        const spec = URBAN_LINE_SPECS.urban_tram;
        const stepM = 465;
        const minSepM = 295;
        const targetTramStops = 17;
        const theta = pickHubCorridorAxis(
          baseAxis + (isMetropolis ? Math.PI * 0.74 : Math.PI * 0.48),
          usedHubAxes,
          stepM
        );
        const tramHubAnchor = resolveMainCityAnchor(st, theta, spec.colorHex, registerWard, false);
        const usedIds = new Set([st.id, tramHubAnchor.id]);
        const halfGoal = Math.ceil((targetTramStops - 1) * 0.5);

        const armPos = traceArmFrom(tramHubAnchor.x, tramHubAnchor.z, theta, halfGoal, stepM, minSepM, 'tram_stop', spec.colorHex, usedIds);
        const remNeg = Math.max(halfGoal, targetTramStops - 1 - armPos.length);
        const armNeg = traceArmFrom(tramHubAnchor.x, tramHubAnchor.z, theta + Math.PI, remNeg, stepM, minSepM, 'tram_stop', spec.colorHex, usedIds);

        let stops = [
          ...armNeg.slice().reverse(),
          tramHubAnchor,
          ...armPos
        ];
        stops = ensureMinTrunkStops(stops, 15, stepM, minSepM, 'tram_stop', spec.colorHex, false);

        if (stops.length >= 15) {
          const tramTrunk = {
            id: `ULINE-${String(lineSeq++).padStart(2, '0')}`,
            name: isMetropolis ? `${cityShort}都电本线` : `${cityShort}电铁本线`,
            spec,
            isLoop: false,
            isBranch: false,
            stops
          };
          cityLineDrafts.push(tramTrunk);

          // Spawn 1 short tram branch in metropolises, or 2 short intersecting tram branches (2-4 stops) in regional towns!
          const branchCountGoal = isMajor ? 1 : 2;
          let addedBranches = 0;
          for (let att = 0; att < 3 && addedBranches < branchCountGoal; att++) {
            const bColor = addedBranches === 0 ? '#9333ea' : '#0d9488';
            const bLen = 2 + Math.floor(rng() * 3); // 2..4 new stops!
            const tBranch = spawnShortBranchFromTrunk(tramTrunk, bLen, 440, 'tram_stop', bColor);
            if (tBranch) {
              cityLineDrafts.push(tBranch);
              addedBranches++;
            }
          }
        }
      }

      allCityBundles.push({
        st,
        cityShort,
        cityWards,
        cityLineDrafts,
        registerWard,
        ensureMinTrunkStops,
        spawnShortBranchFromTrunk
      });
    }

    // === 5. SEASIDE / COASTAL SCENIC RAILWAY LINES (海岸观光本线 >= 15-22站 + 岬角/海滨短支线 2-4站!) ===
    const coveredCoastPts = [];
    const coastalBundles = [...allCityBundles].sort((a, b) => {
      const aPort = a.st.archetype === 'port' || a.st.archetype === 'estuary_metro' ? 1 : 0;
      const bPort = b.st.archetype === 'port' || b.st.archetype === 'estuary_metro' ? 1 : 0;
      if (bPort !== aPort) return bPort - aPort;
      return b.st.populationWan - a.st.populationWan;
    });

    for (const bundle of coastalBundles) {
      const { st, cityShort, cityWards, cityLineDrafts, registerWard } = bundle;

      // Find nearest scenic shoreline anchor within 3.2 km of this city
      let bestShore = null;
      let bestShoreDist = Infinity;
      for (let rad = 160; rad <= 3200; rad += 160) {
        const samples = Math.max(16, Math.round((2 * Math.PI * rad) / 150));
        for (let a = 0; a < samples; a++) {
          const ang = (a / samples) * Math.PI * 2;
          const sx = st.x + Math.sin(ang) * rad;
          const sz = st.z + Math.cos(ang) * rad;
          const ok = isDryBuildPoint(sx, sz, 15, 36, 66);
          if (!ok || ok.h > 34) continue;
          const sea = measureSeaProximity(sx, sz);
          if (sea.seaDistM >= 95 && sea.seaDistM <= 290) {
            // Skip shoreline segments already served by an earlier coastal line or occupied by an existing urban corridor
            if (coveredCoastPts.some(cp => Math.hypot(cp.x - sx, cp.z - sz) < 1100)) continue;
            if (wardStations.some(w => Math.hypot(w.x - sx, w.z - sz) < 260)) continue;
            let nearExistingChord = false;
            for (const b of allCityBundles) {
              for (const dr of b.cityLineDrafts) {
                const lim = dr.isLoop ? dr.stops.length : dr.stops.length - 1;
                for (let si = 0; si < lim; si++) {
                  const p0 = dr.stops[si];
                  const p1 = dr.stops[(si + 1) % dr.stops.length];
                  const vx = p1.x - p0.x;
                  const vz = p1.z - p0.z;
                  const l2 = vx * vx + vz * vz || 1;
                  const t = Math.max(0, Math.min(1, ((sx - p0.x) * vx + (sz - p0.z) * vz) / l2));
                  if (Math.hypot(p0.x + vx * t - sx, p0.z + vz * t - sz) < 165) {
                    nearExistingChord = true;
                    break;
                  }
                }
                if (nearExistingChord) break;
              }
              if (nearExistingChord) break;
            }
            if (nearExistingChord) continue;
            if (rad < bestShoreDist) {
              bestShoreDist = rad;
              bestShore = { x: sx, z: sz, elevation: Math.round(ok.h), ...sea };
            }
          }
        }
        if (bestShore) break;
      }

      if (!bestShore) continue;

      const coastSpec = URBAN_LINE_SPECS.coastal_rail;
      const stepM = 610;
      const minSepM = 370;

      // Trace shoreline-hugging arm along the 0m contour in either tangent direction
      const traceCoastalShoreArm = (ox, oz, initTanAngle, maxStops, usedIds) => {
        const arm = [];
        let curX = ox;
        let curZ = oz;
        let curAng = initTanAngle;

        for (let s = 0; s < maxStops; s++) {
          // Eagerly snap to any coastal ward or another coastal city station along the bay!
          let snapTarget = null;
          let bestSnapSc = -Infinity;

          for (const otherSt of stations) {
            if (usedIds.has(otherSt.id) || mainHubUrbanClaimedIds.has(otherSt.id)) continue;
            const d = Math.hypot(otherSt.x - curX, otherSt.z - curZ);
            if (d >= stepM * 0.55 && d <= stepM * 1.45) {
              const ang = Math.atan2(otherSt.x - curX, otherSt.z - curZ);
              const da = Math.atan2(Math.sin(ang - curAng), Math.cos(ang - curAng));
              if (Math.abs(da) <= 0.85 && isChordNavigable(curX, curZ, otherSt.x, otherSt.z, true)) {
                snapTarget = { isMainSt: true, stObj: otherSt, ang };
                break;
              }
            }
          }

          if (!snapTarget) {
            for (const w of wardStations) {
              if (usedIds.has(w.id) || countGlobalStopLines(w.id) >= 2) continue;
              const d = Math.hypot(w.x - curX, w.z - curZ);
              if (d < stepM * 0.55 || d > stepM * 1.38) continue;
              const sea = measureSeaProximity(w.x, w.z);
              if (sea.seaDistM > 460) continue;
              const ang = Math.atan2(w.x - curX, w.z - curZ);
              const da = Math.atan2(Math.sin(ang - curAng), Math.cos(ang - curAng));
              if (Math.abs(da) > 0.78) continue;
              if (!isChordNavigable(curX, curZ, w.x, w.z, true)) continue;
              const sc = 150 - Math.abs(d - stepM) * 0.08 - Math.abs(da) * 45;
              if (sc > bestSnapSc) {
                bestSnapSc = sc;
                snapTarget = { isMainSt: false, ward: w, ang };
              }
            }
          }

          if (snapTarget) {
            if (snapTarget.isMainSt) {
              const ost = snapTarget.stObj;
              mainHubUrbanClaimedIds.add(ost.id);
              usedIds.add(ost.id);
              arm.push({ id: ost.id, name: ost.name, x: ost.x, z: ost.z, isHub: true, ward: null });
              curX = ost.x;
              curZ = ost.z;
              curAng = snapTarget.ang;
              continue;
            } else {
              const w = snapTarget.ward;
              w.isTransfer = true;
              w.tier = 'subcenter';
              w.isCoastal = true;
              usedIds.add(w.id);
              arm.push({ id: w.id, name: w.name, x: w.x, z: w.z, isHub: false, ward: w });
              curX = w.x;
              curZ = w.z;
              curAng = curAng + Math.atan2(Math.sin(snapTarget.ang - curAng), Math.cos(snapTarget.ang - curAng)) * 0.6;
              continue;
            }
          }

          // Search wide coastal fan [-85 deg .. +85 deg] to hug headlands, coves & beaches
          let bestCand = null;
          let bestSc = -Infinity;
          for (let da = -1.48; da <= 1.481; da += 0.148) {
            const candAng = curAng + da;
            const ux = Math.sin(candAng);
            const uz = Math.cos(candAng);
            for (const mult of [1.0, 0.85, 1.15]) {
              const dist = stepM * mult;
              const wx = curX + ux * dist;
              const wz = curZ + uz * dist;

              const ok = isDryBuildPoint(wx, wz, 16, 46, 68);
              if (!ok || ok.h > 52) continue;
              if (!isChordNavigable(curX, curZ, wx, wz, true)) continue;

              const sea = measureSeaProximity(wx, wz);
              if (sea.seaDistM > 540) continue; // Stay genuinely coastal!

              if (coveredCoastPts.some(cp => Math.hypot(cp.x - wx, cp.z - wz) < 460)) continue;
              if (stations.some(ms => !usedIds.has(ms.id) && Math.hypot(ms.x - wx, ms.z - wz) < 420)) continue;

              let tooClose = false;
              for (const w of wardStations) {
                const sep = usedIds.has(w.id) ? stepM * 0.72 : minSepM;
                if (Math.hypot(w.x - wx, w.z - wz) < sep) {
                  tooClose = true;
                  break;
                }
              }
              if (tooClose) continue;

              const dJr = distToIntercityRail(wx, wz, st);
              const jrPen = dJr < 140 ? 50 : dJr < 240 ? 18 : 0;

              // Ideal seaside railway sweet spot: 110m to 280m from open sea!
              const seaBonus =
                sea.seaDistM >= 100 && sea.seaDistM <= 285
                  ? 72 - Math.abs(sea.seaDistM - 180) * 0.14
                  : sea.seaDistM < 100
                    ? 42
                    : 36 - (sea.seaDistM - 285) * 0.12;

              const sc = 80 + seaBonus - jrPen - Math.abs(da) * 26 - ok.sl * 0.55 - ok.h * 0.35;
              if (sc > bestSc) {
                bestSc = sc;
                bestCand = { x: wx, z: wz, elevation: Math.round(ok.h), ang: candAng };
              }
            }
          }

          if (!bestCand) break;

          const cw = registerWard(bestCand, 'ward', coastSpec.colorHex, true);
          usedIds.add(cw.id);
          arm.push({ id: cw.id, name: cw.name, x: cw.x, z: cw.z, isHub: false, ward: cw });
          curX = bestCand.x;
          curZ = bestCand.z;
          curAng = bestCand.ang;
        }

        return arm;
      };

      const tanA = Math.atan2(-bestShore.seaNz, bestShore.seaNx);
      const tanB = Math.atan2(bestShore.seaNz, -bestShore.seaNx);
      const usedCoastIds = new Set();

      let centerStop;
      if (bestShoreDist <= 780) {
        centerStop = resolveMainCityAnchor(st, tanA, coastSpec.colorHex, registerWard, true);
        usedCoastIds.add(st.id);
        usedCoastIds.add(centerStop.id);
      } else {
        const anchorWard = registerWard(
          { x: bestShore.x, z: bestShore.z, elevation: bestShore.elevation },
          'subcenter',
          coastSpec.colorHex,
          true
        );
        usedCoastIds.add(anchorWard.id);
        centerStop = {
          id: anchorWard.id,
          name: anchorWard.name,
          x: anchorWard.x,
          z: anchorWard.z,
          isHub: false,
          ward: anchorWard
        };
      }

      const armA = traceCoastalShoreArm(bestShore.x, bestShore.z, tanA, 10, usedCoastIds);
      const remB = Math.max(10, 19 - 1 - armA.length);
      const armB = traceCoastalShoreArm(bestShore.x, bestShore.z, tanB, remB, usedCoastIds);

      if (1 + armA.length + armB.length < 17 && armA.length > 0) {
        const tail = armA[armA.length - 1];
        const prev = armA.length >= 2 ? armA[armA.length - 2] : centerStop;
        const moreA = traceCoastalShoreArm(
          tail.x,
          tail.z,
          Math.atan2(tail.x - prev.x, tail.z - prev.z),
          18 - (1 + armA.length + armB.length),
          usedCoastIds
        );
        armA.push(...moreA);
      }

      let coastStops = [...armB.slice().reverse(), centerStop, ...armA];

      // Infill scenic beach/cape halts on long coastal spans if needed to reach >= 15 stations!
      let guard = 0;
      while (coastStops.length >= 9 && coastStops.length < 15 && guard < 18) {
        guard++;
        let bestIdx = -1;
        let bestSpan = 410;
        let bestMid = null;
        for (let i = 0; i < coastStops.length - 1; i++) {
          const a = coastStops[i];
          const b = coastStops[i + 1];
          const span = Math.hypot(b.x - a.x, b.z - a.z);
          if (span <= bestSpan) continue;
          const mx = (a.x + b.x) * 0.5;
          const mz = (a.z + b.z) * 0.5;
          const nx = -(b.z - a.z) / (span || 1);
          const nz = (b.x - a.x) / (span || 1);
          for (const off of [0, 40, -40, 80, -80]) {
            const cx = mx + nx * off;
            const cz = mz + nz * off;
            const ok = isDryBuildPoint(cx, cz, 16, 48, 70);
            if (!ok) continue;
            if (coastStops.some(s => Math.hypot(s.x - cx, s.z - cz) < 200)) continue;
            bestSpan = span;
            bestIdx = i;
            bestMid = { x: cx, z: cz, elevation: Math.round(ok.h) };
            break;
          }
        }
        if (bestIdx < 0 || !bestMid) break;
        const nw = registerWard(bestMid, 'ward', coastSpec.colorHex, true);
        coastStops.splice(bestIdx + 1, 0, {
          id: nw.id,
          name: nw.name,
          x: nw.x,
          z: nw.z,
          isHub: false,
          ward: nw
        });
      }

      if (coastStops.length >= 15) {
        for (const cs of coastStops) coveredCoastPts.push({ x: cs.x, z: cs.z });

        const coastTrunk = {
          id: `ULINE-${String(lineSeq++).padStart(2, '0')}`,
          name: `${cityShort}海岸观光本线`,
          spec: coastSpec,
          isLoop: false,
          isBranch: false,
          isCoastal: true,
          stops: coastStops
        };
        cityLineDrafts.push(coastTrunk);

        // If `st` was inland of `centerStop`, link `st` <-> `centerStop` with a 2-4 stop Harbour Connector Branch!
        if (!centerStop.isHub && centerStop.ward && countGlobalStopLines(centerStop.id) < 2 && bestShoreDist > 780 && bestShoreDist <= 2800) {
          centerStop.ward.isTransfer = true;
          centerStop.ward.tier = 'subcenter';
          const connOrigin = resolveMainCityAnchor(st, Math.atan2(centerStop.x - st.x, centerStop.z - st.z), '#228be6', registerWard, true);
          const connStops = [connOrigin];
          const segs = Math.max(2, Math.min(4, Math.round(bestShoreDist / 560)));
          for (let k = 1; k < segs; k++) {
            const t = k / segs;
            const mx = st.x + (centerStop.x - st.x) * t;
            const mz = st.z + (centerStop.z - st.z) * t;
            const ok = isDryBuildPoint(mx, mz, st.elevation, 120, 65);
            if (ok && !wardStations.some(w => Math.hypot(w.x - mx, w.z - mz) < 260)) {
              const cw = registerWard({ x: mx, z: mz, elevation: Math.round(ok.h) }, 'ward', '#228be6', true);
              connStops.push({ id: cw.id, name: cw.name, x: cw.x, z: cw.z, isHub: false, ward: cw });
            }
          }
          connStops.push({ ...centerStop });
          if (connStops.length >= 3 && connStops.length <= 6) {
            cityLineDrafts.push({
              id: `ULINE-${String(lineSeq++).padStart(2, '0')}`,
              name: `${cityShort}海岸·临港联络支线`,
              spec: URBAN_LINE_SPECS.coastal_branch,
              isLoop: false,
              isBranch: true,
              isCoastal: true,
              parentLineId: coastTrunk.id,
              parentLineName: coastTrunk.name,
              junctionName: centerStop.name,
              branchNewStopCount: connStops.length - 1,
              stops: connStops
            });
          }
        } else {
          // Otherwise spawn a 2-4 stop Scenic Cape / Seaside Hill Branch Line off the Coastal Trunk!
          const capeBranch = bundle.spawnShortBranchFromTrunk(
            coastTrunk,
            2 + Math.floor(rng() * 3),
            470,
            'ward',
            URBAN_LINE_SPECS.coastal_branch.colorHex,
            true
          );
          if (capeBranch) {
            capeBranch.spec = URBAN_LINE_SPECS.coastal_branch;
            capeBranch.isCoastal = true;
            cityLineDrafts.push(capeBranch);
          }
        }
      }
    }

    // === 6. GEOMETRIC CROSSING -> AUTOMATIC SHARED TRANSFER HUB SOLVER & GEOMETRY FINALIZATION ===
    for (const bundle of allCityBundles) {
      const { st, cityWards, cityLineDrafts, registerWard } = bundle;

      this._injectTransferHubsAtCrossings(
        st,
        cityLineDrafts,
        cityWards,
        railwayLines,
        registerWard,
        isDryBuildPoint,
        allCityBundles,
        stations
      );

      for (const draft of cityLineDrafts) {
        // Enforce strict rule: Main lines >= 15 stations; Short branches 2-5 new stops (3-6 total stops)
        if (!draft.isBranch && draft.stops.length < 15) continue;
        if (draft.isBranch && draft.stops.length > 6) {
          draft.stops = draft.stops.slice(0, 6);
          draft.branchNewStopCount = draft.stops.length - 1;
        }

        const built = this._buildUrbanLineGeometry(draft, st);
        if (built) {
          urbanLines.push(built);
          for (const s of built.stops) {
            if (s.ward && !s.ward.lineIds.includes(draft.id)) {
              s.ward.lineIds.push(draft.id);
            }
          }
        }
      }

      for (const w of cityWards) {
        if (w.lineIds.length >= 2) {
          w.isTransfer = true;
          if (w.tier === 'ward' || w.tier === 'tram_stop') w.tier = 'subcenter';
        }
      }
    }

    // Order urbanLines neatly so each Trunk Line is immediately followed by its child Branch Lines!
    const orderedUrbanLines = [];
    const branchesByParent = new Map();
    for (const ul of urbanLines) {
      if (ul.isBranch && ul.parentLineId) {
        if (!branchesByParent.has(ul.parentLineId)) branchesByParent.set(ul.parentLineId, []);
        branchesByParent.get(ul.parentLineId).push(ul);
      }
    }
    const emittedIds = new Set();
    for (const ul of urbanLines) {
      if (ul.isBranch && ul.parentLineId && urbanLines.some(p => p.id === ul.parentLineId)) continue;
      orderedUrbanLines.push(ul);
      emittedIds.add(ul.id);
      const kids = branchesByParent.get(ul.id) || [];
      for (const kb of kids) {
        orderedUrbanLines.push(kb);
        emittedIds.add(kb.id);
      }
    }
    for (const ul of urbanLines) {
      if (!emittedIds.has(ul.id)) orderedUrbanLines.push(ul);
    }

    // === 7. SUBURBAN COMMUTER TOWNS EVERY ~2.4 KM ALONG INTERCITY RAILWAYS (沿线近郊町站) ===
    let townSeq = 1;
    const pickTownName = () => {
      for (let tries = 0; tries < 95; tries++) {
        const root = SUBURBAN_TOWN_ROOTS[Math.floor(rng() * SUBURBAN_TOWN_ROOTS.length)];
        const suf = SUBURBAN_TOWN_SUFFIXES[Math.floor(rng() * SUBURBAN_TOWN_SUFFIXES.length)];
        if (root.endsWith(suf)) continue;
        const cand = root + suf;
        if (!globalUsedNames.has(cand)) {
          globalUsedNames.add(cand);
          return cand;
        }
      }
      return `沿线${townSeq}町`;
    };

    for (const line of railwayLines) {
      const stakes = line.stakes;
      if (!stakes || stakes.length < 10) continue;
      const totalM = stakes[stakes.length - 1].distM;
      if (totalM < 4200) continue;

      const targetIntervalM = 2400;
      let nextTargetM = 2150;

      while (nextTargetM <= totalM - 1900) {
        let bestStake = null;
        let bestScore = -Infinity;

        for (let i = 4; i < stakes.length - 4; i++) {
          const s = stakes[i];
          const diff = Math.abs(s.distM - nextTargetM);
          if (diff > 850) continue;
          if (s.struct !== 'ground') continue;
          if (stakes[i - 1].struct !== 'ground' || stakes[i + 1].struct !== 'ground') continue;

          const h = this.terrain.sampleElevationWorld(s.x, s.z);
          if (h < 1.8 || h > 440) continue;
          if (this.terrain.sampleRiverWorld(s.x, s.z) > 0.32) continue;
          const { c, r: gr } = this.terrain.worldToGrid(s.x, s.z);
          const sl = this.terrain.slope[this.terrain.idx(c, gr)];
          if (sl > 54) continue;

          if (stations.some(st => Math.hypot(st.x - s.x, st.z - s.z) < 1800)) continue;
          if (commuterTowns.some(ct => Math.hypot(ct.x - s.x, ct.z - s.z) < 1800)) continue;
          if (wardStations.some(ws => Math.hypot(ws.x - s.x, ws.z - s.z) < 760)) continue;

          const score = 100 - diff * 0.05 - sl * 1.0 - (s.gradePermille || 0) * 1.4;
          if (score > bestScore) {
            bestScore = score;
            bestStake = { stake: s, h, sl };
          }
        }

        if (bestStake) {
          const s = bestStake.stake;
          const townPopWan = Math.round(7 + rng() * 14);
          const town = {
            id: `TOWN-${String(townSeq++).padStart(3, '0')}`,
            cityId: line.fromStation.id,
            cityName: line.name.split(' ')[0],
            lineId: line.id,
            name: pickTownName(),
            x: s.x,
            z: s.z,
            distM: s.distM,
            elevation: Math.round(bestStake.h),
            populationWan: townPopWan,
            tier: 'commuter_town',
            isCoastal: measureSeaProximity(s.x, s.z).seaDistM <= 360,
            isTransfer: false,
            colorHex: line.trackSpec.colorHex,
            trackAngle: Math.atan2(s.tx, s.tz),
            lineIds: [line.id]
          };
          commuterTowns.push(town);
          wardStations.push(town);
          line.commuterStops.push(town);
          nextTargetM = s.distM + targetIntervalM;
        } else {
          nextTargetM += 1100;
        }
      }
      line.commuterStops.sort((a, b) => a.distM - b.distM);
    }

    let totalKm = 0;
    let loopCount = 0;
    let metroCount = 0;
    let tramCount = 0;
    let coastalLineCount = 0;
    let trunkLineCount = 0;
    let branchLineCount = 0;

    for (const ul of orderedUrbanLines) {
      totalKm += ul.lengthKm;
      if (ul.isBranch) branchLineCount++;
      else trunkLineCount++;
      if (ul.spec.code === 'coastal_rail') coastalLineCount++;
      else if (ul.spec.code === 'urban_loop') loopCount++;
      else if (ul.spec.code === 'urban_metro') metroCount++;
      else tramCount++;
    }
    const activeWardStations = wardStations.filter(w => w.lineIds && w.lineIds.length > 0);
    const transferCount = activeWardStations.filter(w => w.isTransfer).length + stations.length;

    return {
      urbanLines: orderedUrbanLines,
      wardStations: activeWardStations,
      commuterTowns,
      summary: {
        lineCount: orderedUrbanLines.length,
        trunkLineCount,
        branchLineCount,
        coastalLineCount,
        wardCount: activeWardStations.length - commuterTowns.length,
        commuterTownCount: commuterTowns.length,
        transferCount,
        totalStationNodes: stations.length + activeWardStations.length,
        loopCount,
        metroCount,
        tramCount,
        totalKm: Number(totalKm.toFixed(1))
      }
    };
  }

  _buildCrosstownChordDraft(
    lineId,
    lineName,
    spec,
    anchorA,
    anchorB,
    targetStops,
    stepM,
    traceArmFrom,
    ensureMinTrunkStops,
    registerWard,
    cityWards,
    isDryBuildPoint,
    citySt
  ) {
    if (anchorA.ward) {
      anchorA.ward.isTransfer = true;
      anchorA.ward.tier = 'subcenter';
    }
    if (anchorB.ward) {
      anchorB.ward.isTransfer = true;
      anchorB.ward.tier = 'subcenter';
    }

    const usedIds = new Set([citySt.id, anchorA.id, anchorB.id]);
    const chordDx = anchorB.x - anchorA.x;
    const chordDz = anchorB.z - anchorA.z;
    const chordDist = Math.hypot(chordDx, chordDz);
    if (chordDist < 550) return null;

    const midStops = [];
    const midSegs = Math.max(2, Math.round(chordDist / stepM));
    const midX = (anchorA.x + anchorB.x) * 0.5;
    const midZ = (anchorA.z + anchorB.z) * 0.5;
    let bowX = midX - citySt.x;
    let bowZ = midZ - citySt.z;
    const bowLen = Math.hypot(bowX, bowZ) || 1;
    bowX /= bowLen;
    bowZ /= bowLen;

    for (let k = 1; k < midSegs; k++) {
      const t = k / midSegs;
      const arcPush = Math.sin(t * Math.PI) * Math.min(480, chordDist * 0.16);
      const tx = anchorA.x + chordDx * t + bowX * arcPush;
      const tz = anchorA.z + chordDz * t + bowZ * arcPush;

      const nearW = cityWards.find(
        w => !usedIds.has(w.id) && (!w.isTransfer && !w.isPlazaHub) && Math.hypot(w.x - tx, w.z - tz) < 380
      );
      if (nearW) {
        nearW.isTransfer = true;
        nearW.tier = 'subcenter';
        usedIds.add(nearW.id);
        midStops.push({ id: nearW.id, name: nearW.name, x: nearW.x, z: nearW.z, isHub: false, ward: nearW });
      } else {
        const ok = isDryBuildPoint(tx, tz, citySt.elevation, 185, 62);
        if (ok) {
          const nw = registerWard({ x: tx, z: tz, elevation: Math.round(ok.h) }, 'ward', spec.colorHex, false);
          usedIds.add(nw.id);
          midStops.push({ id: nw.id, name: nw.name, x: nw.x, z: nw.z, isHub: false, ward: nw });
        }
      }
    }

    const coreStops = [anchorA, ...midStops, anchorB];
    const remTotal = Math.max(4, targetStops - coreStops.length);
    const halfExt = Math.ceil(remTotal * 0.5);

    const prevForB = coreStops[coreStops.length - 2];
    const angOutB = Math.atan2(anchorB.x - prevForB.x, anchorB.z - prevForB.z);
    const extB = traceArmFrom(anchorB.x, anchorB.z, angOutB, halfExt, stepM, 370, 'ward', spec.colorHex, usedIds);

    const nextForA = coreStops[1];
    const angOutA = Math.atan2(anchorA.x - nextForA.x, anchorA.z - nextForA.z);
    const remA = Math.max(halfExt, targetStops - coreStops.length - extB.length);
    const extA = traceArmFrom(anchorA.x, anchorA.z, angOutA, remA, stepM, 370, 'ward', spec.colorHex, usedIds);

    let fullStops = [...extA.slice().reverse(), ...coreStops, ...extB];
    fullStops = ensureMinTrunkStops(fullStops, 15, stepM, 360, 'ward', spec.colorHex, false);
    if (fullStops.length < 15) return null;

    return {
      id: lineId,
      name: lineName,
      spec,
      isLoop: false,
      isBranch: false,
      stops: fullStops
    };
  }

  _injectTransferHubsAtCrossings(
    citySt,
    cityLineDrafts,
    cityWards,
    railwayLines,
    registerWard,
    isDryBuildPoint,
    allCityBundles = [],
    allMainStations = []
  ) {
    const ptSegDist = (px, pz, ax, az, bx, bz) => {
      const vx = bx - ax;
      const vz = bz - az;
      const l2 = vx * vx + vz * vz || 1;
      const t = Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / l2));
      return Math.hypot(ax + vx * t - px, az + vz * t - pz);
    };

    const allDraftsGlobal = [];
    for (const b of allCityBundles) {
      for (const d of b.cityLineDrafts) allDraftsGlobal.push(d);
    }
    for (const d of cityLineDrafts) {
      if (!allDraftsGlobal.includes(d)) allDraftsGlobal.push(d);
    }

    const countLinesNear = (wx, wz, rad = 68) => {
      let cnt = 0;
      for (const d of allDraftsGlobal) {
        let hit = d.stops.some(s => Math.hypot(s.x - wx, s.z - wz) < rad);
        if (!hit && d.stops.length >= 2) {
          const lim = d.isLoop ? d.stops.length : d.stops.length - 1;
          for (let si = 0; si < lim; si++) {
            const p0 = d.stops[si];
            const p1 = d.stops[(si + 1) % d.stops.length];
            if (ptSegDist(wx, wz, p0.x, p0.z, p1.x, p1.z) < rad) {
              hit = true;
              break;
            }
          }
        }
        if (hit) cnt++;
      }
      for (const jr of railwayLines) {
        const stks = jr.stakes || [];
        for (let k = 0; k < stks.length; k += 2) {
          if (stks[k].struct !== 'tunnel' && Math.hypot(stks[k].x - wx, stks[k].z - wz) < rad) {
            cnt++;
            break;
          }
        }
      }
      return cnt;
    };

    // 1. Urban/Coastal Line x Urban/Coastal Line crossings (strictly 2-line grade-separated hubs only)
    for (let a = 0; a < cityLineDrafts.length; a++) {
      for (let b = a + 1; b < cityLineDrafts.length; b++) {
        const dA = cityLineDrafts[a];
        const dB = cityLineDrafts[b];
        const lenA = dA.isLoop ? dA.stops.length : dA.stops.length - 1;
        const lenB = dB.isLoop ? dB.stops.length : dB.stops.length - 1;

        let resolvedPair = false;
        for (let i = 0; i < lenA && !resolvedPair; i++) {
          const a0 = dA.stops[i];
          const a1 = dA.stops[(i + 1) % dA.stops.length];
          for (let j = 0; j < lenB && !resolvedPair; j++) {
            const b0 = dB.stops[j];
            const b1 = dB.stops[(j + 1) % dB.stops.length];
            if (a0.id === b0.id || a0.id === b1.id || a1.id === b0.id || a1.id === b1.id) continue;

            const hit = segIntersect2D(a0.x, a0.z, a1.x, a1.z, b0.x, b0.z, b1.x, b1.z);
            if (!hit) continue;
            if (Math.hypot(hit.x - citySt.x, hit.z - citySt.z) < 420) continue;
            if (allMainStations.some(ms => Math.hypot(hit.x - ms.x, hit.z - ms.z) < 420)) continue;

            const nearStopA = [a0, a1].find(s => !s.isHub && Math.hypot(s.x - hit.x, s.z - hit.z) < 300);
            const nearStopB = [b0, b1].find(s => !s.isHub && Math.hypot(s.x - hit.x, hit.z - s.z) < 300);

            if (nearStopA && nearStopA.ward && countLinesNear(nearStopA.x, nearStopA.z, 72) < 2) {
              nearStopA.ward.isTransfer = true;
              nearStopA.ward.tier = 'subcenter';
              if (!dB.stops.some(s => s.id === nearStopA.id) && (!dB.isBranch || dB.stops.length < 6)) {
                dB.stops.splice(j + 1, 0, { ...nearStopA });
              }
              resolvedPair = true;
            } else if (nearStopB && nearStopB.ward && countLinesNear(nearStopB.x, nearStopB.z, 72) < 2) {
              nearStopB.ward.isTransfer = true;
              nearStopB.ward.tier = 'subcenter';
              if (!dA.stops.some(s => s.id === nearStopB.id) && (!dA.isBranch || dA.stops.length < 6)) {
                dA.stops.splice(i + 1, 0, { ...nearStopB });
              }
              resolvedPair = true;
            } else if (countLinesNear(hit.x, hit.z, 78) <= 2 && !cityWards.some(w => Math.hypot(w.x - hit.x, w.z - hit.z) < 175)) {
              const ok = isDryBuildPoint(hit.x, hit.z, citySt.elevation, 185, 62);
              if (ok) {
                const xferWard = registerWard(
                  { x: hit.x, z: hit.z, elevation: Math.round(ok.h) },
                  'subcenter',
                  dA.spec.colorHex,
                  Boolean(dA.isCoastal || dB.isCoastal)
                );
                xferWard.isTransfer = true;
                const stopObj = {
                  id: xferWard.id,
                  name: xferWard.name,
                  x: xferWard.x,
                  z: xferWard.z,
                  isHub: false,
                  ward: xferWard
                };
                if (!dA.isBranch || dA.stops.length < 6) dA.stops.splice(i + 1, 0, stopObj);
                if (!dB.isBranch || dB.stops.length < 6) dB.stops.splice(j + 1, 0, { ...stopObj });
                resolvedPair = true;
              }
            }
          }
        }
      }
    }

    // 2. Urban/Coastal Line x Intercity JR Railway crossings -> Outer 2-Line Transfer Hubs (1 JR + 1 Urban max)
    for (const draft of cityLineDrafts) {
      if (draft.isBranch && draft.stops.length >= 6) continue;
      for (const jrLine of railwayLines) {
        const stakes = jrLine.stakes;
        if (!stakes || stakes.length < 8) continue;

        let addedJrXfer = false;
        const uSegCount = draft.isLoop ? draft.stops.length : draft.stops.length - 1;

        for (let i = 0; i < uSegCount && !addedJrXfer; i++) {
          const u0 = draft.stops[i];
          const u1 = draft.stops[(i + 1) % draft.stops.length];
          if (u0.isHub || u1.isHub) continue;

          for (let k = 4; k < stakes.length - 5; k++) {
            const s0 = stakes[k];
            const s1 = stakes[k + 1];
            if (s0.struct !== 'ground' && s0.struct !== 'bridge') continue;
            if (Math.hypot(s0.x - citySt.x, s0.z - citySt.z) < 760) continue;
            if (allMainStations.some(ms => Math.hypot(s0.x - ms.x, s0.z - ms.z) < 760)) continue;

            const hit = segIntersect2D(u0.x, u0.z, u1.x, u1.z, s0.x, s0.z, s1.x, s1.z);
            if (!hit) continue;

            // If an existing JR transfer stop already sits within 420m, it already serves 2 lines (JR + 1 urban):
            // do NOT pile a 3rd line onto that stop; let this urban line cross on its own staggered viaduct!
            const existingJrStop = jrLine.commuterStops.find(cs => Math.hypot(cs.x - hit.x, cs.z - hit.z) < 420);
            if (existingJrStop) {
              addedJrXfer = true;
              break;
            }
            if (countLinesNear(hit.x, hit.z, 78) > 2) break;

            const ok = isDryBuildPoint(hit.x, hit.z, citySt.elevation, 185, 62);
            if (!ok) break;

            const hitDistM = s0.distM + (s1.distM - s0.distM) * hit.u;
            const jrAngle = Math.atan2(s0.tx, s0.tz);

            const snapStop = [u0, u1].find(
              s =>
                !s.isHub &&
                s.ward &&
                !s.ward.isTransfer &&
                !s.ward.isPlazaHub &&
                Math.hypot(s.x - hit.x, s.z - hit.z) < 220 &&
                countLinesNear(s.x, s.z, 72) <= 2
            );
            let xferWard;
            if (snapStop) {
              xferWard = snapStop.ward;
              xferWard.x = hit.x;
              xferWard.z = hit.z;
              snapStop.x = hit.x;
              snapStop.z = hit.z;
            } else if (!cityWards.some(w => Math.hypot(w.x - hit.x, w.z - hit.z) < 175)) {
              xferWard = registerWard(
                { x: hit.x, z: hit.z, elevation: Math.round(ok.h) },
                'subcenter',
                draft.spec.colorHex,
                Boolean(draft.isCoastal)
              );
              draft.stops.splice(i + 1, 0, {
                id: xferWard.id,
                name: xferWard.name,
                x: hit.x,
                z: hit.z,
                isHub: false,
                ward: xferWard
              });
            } else {
              break;
            }

            xferWard.tier = 'subcenter';
            xferWard.isTransfer = true;
            xferWard.distM = hitDistM;
            xferWard.trackAngle = jrAngle;
            xferWard.lineIds.push(jrLine.id);
            jrLine.commuterStops.push(xferWard);
            addedJrXfer = true;
            break;
          }
        }
      }
    }
  }

  _buildUrbanLineGeometry(draft, cityStation) {
    const { id, name, stops, spec, isLoop } = draft;
    const stakes = catmullRomSample(stops, isLoop, 45);
    if (stakes.length < 4) return null;

    const isLoopViaduct = spec.code === 'urban_loop';
    const isCoastal = Boolean(draft.isCoastal || spec.code === 'coastal_rail');
    let deepSeaCount = 0;

    // 100% open-air above-ground sightseeing elevation for ALL urban/coastal/tram lines (ZERO underground tunnels)
    for (let i = 0; i < stakes.length; i++) {
      const h = this.terrain.sampleElevationWorld(stakes[i].x, stakes[i].z);
      const rf = this.terrain.sampleRiverWorld(stakes[i].x, stakes[i].z);
      stakes[i].terrainY = h;
      if (h < -12) deepSeaCount++;

      if (isLoopViaduct) {
        stakes[i].designY = Math.max(8.5, (h < 0 ? 5.0 : h) + 6.2);
      } else if (isCoastal) {
        stakes[i].designY = h < 0.2 ? 9.5 : rf > 0.34 ? h + 6.4 : Math.max(6.2, h + 6.0);
      } else {
        stakes[i].designY = h < 0.2 ? 8.2 : rf > 0.34 ? h + 6.2 : Math.max(6.2, h + 6.0);
      }
      stakes[i].struct = 'bridge';
    }
    if (deepSeaCount > Math.max(4, stakes.length * 0.16)) return null;

    // Smooth vertical profile across 5 passes while strictly keeping >= +5.6m above-ground viaduct clearance
    const nSt = stakes.length;
    for (let pass = 0; pass < 5; pass++) {
      const nextY = new Float32Array(nSt);
      for (let i = 0; i < nSt; i++) {
        if (!isLoop && (i === 0 || i === nSt - 1)) {
          nextY[i] = stakes[i].designY;
          continue;
        }
        const iPrev = isLoop ? (i - 1 + nSt - 1) % (nSt - 1) : i - 1;
        const iNext = isLoop ? (i + 1) % (nSt - 1) : i + 1;
        let avg = (stakes[iPrev].designY + stakes[i].designY * 2 + stakes[iNext].designY) * 0.25;
        const minClear = isLoopViaduct ? Math.max(7.8, stakes[i].terrainY + 5.6) : Math.max(6.0, stakes[i].terrainY + 5.6);
        avg = Math.max(minClear, avg);
        nextY[i] = avg;
      }
      if (isLoop) nextY[nSt - 1] = nextY[0];
      for (let i = 0; i < nSt; i++) stakes[i].designY = nextY[i];
    }

    const stopDistances = stops.map(stop => {
      let bestIdx = 0;
      let bestErr = Infinity;
      const limit = isLoop ? stakes.length - 1 : stakes.length;
      for (let i = 0; i < limit; i++) {
        const err = Math.hypot(stakes[i].x - stop.x, stakes[i].z - stop.z);
        if (err < bestErr) {
          bestErr = err;
          bestIdx = i;
        }
      }
      if (stop.ward && stop.ward.trackAngle === 0) {
        stop.ward.trackAngle = Math.atan2(stakes[bestIdx].tx, stakes[bestIdx].tz);
      }
      return { ...stop, distM: stakes[bestIdx].distM };
    });

    if (!isLoop) {
      for (let i = 1; i < stopDistances.length; i++) {
        if (stopDistances[i].distM <= stopDistances[i - 1].distM + 35) {
          stopDistances[i].distM = Math.min(
            stakes[stakes.length - 1].distM,
            stopDistances[i - 1].distM + 100
          );
        }
      }
    }

    const totalM = stakes[stakes.length - 1].distM;
    return {
      id,
      name,
      cityId: cityStation.id,
      cityName: cityStation.name,
      cityX: stops[Math.floor(stops.length * 0.5)].x,
      cityZ: stops[Math.floor(stops.length * 0.5)].z,
      isLoop,
      isBranch: Boolean(draft.isBranch),
      isCoastal: Boolean(draft.isCoastal),
      parentLineId: draft.parentLineId || null,
      parentLineName: draft.parentLineName || null,
      junctionName: draft.junctionName || null,
      branchNewStopCount: draft.branchNewStopCount || 0,
      spec,
      colorHex: spec.colorHex,
      trackCount: spec.trackCount,
      stakes,
      stops: stopDistances,
      totalM,
      lengthKm: Number((totalM / 1000).toFixed(2))
    };
  }
}
