import proj4 from 'proj4';
import * as turf from '@turf/turf';

export interface WatershedDEM {
  data: Float32Array;
  slope?: Float32Array;
  width: number;
  height: number;
  min: number;
  max: number;
  xll: number;
  yll: number;
  cellSize: number;
}

export interface TcMetrics {
  kirpichHours: number;
  giandottiHours: number;
  scsLagHours: number;
  scsTcHours: number;
}

export interface WatershedStats {
  id: string;
  label: string;
  color: string;
  cellCount: number;
  areaM2: number;
  areaHa: number;
  areaKm2: number;
  perimeterM: number;
  minElevM: number;
  maxElevM: number;
  meanElevM: number;
  meanSlopePct: number;
  pourElevM: number;
  longestPathM: number;
  elevationDropM: number;
  thalwegSlopeRatio: number;
  thalwegSlopePct: number;
  touchesBoundary: boolean;
  tc: TcMetrics;
  polygonsWgs: [number, number][][];
  longestPathWgs: [number, number][];
  mainStreamsWgs?: [number, number][][];
  tributaryStreamsWgs?: [number, number][][];
  pourPointWgs: [number, number];
  clickedPointWgs?: [number, number];
  snapDistanceM?: number;
}

export interface WaterBodyStats {
  id: string;
  kind: 'sea' | 'lake';
  label: string;
  areaKm2: number;
  meanElevM: number;
  polygonsWgs: [number, number][][];
}

export interface ReservoirCurvePoint {
  heightM: number;
  elevM: number;
  areaHa: number;
  volumeMillionM3: number;
}

export interface DamReservoirResult {
  watershedId: string;
  watershedLabel: string;
  damHeightM: number;
  baseElevM: number;
  crestElevM: number;
  cellCount: number;
  surfaceAreaM2: number;
  surfaceAreaHa: number;
  surfaceAreaKm2: number;
  volumeM3: number;
  volumeMillionM3: number;
  maxDepthM: number;
  meanDepthM: number;
  reservoirLengthM: number;
  damLengthM: number;
  abutsClosed: boolean;
  hasRimSpillRisk: boolean;
  rimSpillElevM?: number;
  maxSafeHeightM?: number;
  usedContainedFallback?: boolean;
  spillPointWgs?: [number, number];
  damAxisWgs: [number, number][];
  polygonsWgs: [number, number][][];
  storageCurve: ReservoirCurvePoint[];
}

export interface StreamCurvePoint {
  thresholdCells: number;
  branchCount: number;
  areaKm2: number;
}

export interface WatershedPreprocessSummary {
  width: number;
  height: number;
  validCells: number;
  sinkCellsFilled: number;
  flatCellsResolved: number;
  maxFlowAccCells: number;
  effectiveCellSizeM: number;
  totalDrainageAreaKm2: number;
  seaCellCount?: number;
  lakeCellCount?: number;
  waterBodyCount?: number;
  streamCurve?: StreamCurvePoint[];
  minSafeThresholdCells?: number;
  recommendedThresholdCells?: number;
  maxStreamLimit?: number;
}

export interface StreamSegmentInfo {
  id: string;
  label: string;
  outletIdx: number;
  outletWgs: [number, number];
  headWgs: [number, number];
  lengthM: number;
  areaKm2: number;
  peakAcc: number;
  lineWgs: [number, number][];
}

export interface RunoffRationalResult {
  method: 'rational';
  cCoeff: number;
  intensityMmH: number;
  areaKm2: number;
  peakFlowM3s: number;
  largeBasinWarning: boolean;
}

export interface ScsHydrographPoint {
  timeHours: number;
  flowM3s: number;
  excessRainMm: number;
}

export interface RunoffScsResult {
  method: 'scs-cn';
  cn: number;
  rainfallMm: number;
  stormDurationHours: number;
  tcHours: number;
  retentionSMm: number;
  iaMm: number;
  runoffDepthMm: number;
  runoffVolumeM3: number;
  timeToPeakHours: number;
  peakFlowM3s: number;
  points: ScsHydrographPoint[];
}

export const RATIONAL_C_PRESETS: Array<{ label: string; value: number }> = [
  { label: 'Orman / Yoğun Bitki (0.25)', value: 0.25 },
  { label: 'Çayır / Mera Alanı (0.35)', value: 0.35 },
  { label: 'Tarım Arazisi (0.45)', value: 0.45 },
  { label: 'Yarı Kentsel / Seyrek Yerleşim (0.60)', value: 0.60 },
  { label: 'Yoğun Kentsel / Asfalt (0.85)', value: 0.85 },
];

export const SCS_CN_PRESETS: Array<{ label: string; value: number }> = [
  { label: 'İyi Durumlu Orman / Bitki Örtüsü (CN 55)', value: 55 },
  { label: 'Mera / Otlak Alan (CN 68)', value: 68 },
  { label: 'Tarım Arazisi — Karma Toprak (CN 75)', value: 75 },
  { label: 'Çıplak Arazi / Az Geçirimli (CN 82)', value: 82 },
  { label: 'Kentsel / Geçirimsiz Ağırlıklı (CN 89)', value: 89 },
];

/**
 * Computes approximate metric cell size (meters) even when DEM coordinates are geographic degrees (EPSG:4326).
 */
export function getEffectiveCellSizeMeters(dem: WatershedDEM, crsCode: string): number {
  if (crsCode === 'EPSG:4326' || dem.cellSize < 0.1) {
    const centerLat = dem.yll + (dem.height * dem.cellSize) / 2;
    const latRad = (centerLat * Math.PI) / 180;
    const mPerLat = 111320;
    const mPerLon = 111320 * Math.max(0.2, Math.cos(latRad));
    return dem.cellSize * ((mPerLat + mPerLon) / 2);
  }
  return dem.cellSize;
}

/**
 * Converts grid coordinate (gx, gy) — where gy=0 is top (North) — into WGS84 [lat, lon].
 */
export function gridCoordToWgs84(
  gx: number,
  gy: number,
  dem: WatershedDEM,
  crsDef: string,
  crsCode: string
): [number, number] {
  const projX = dem.xll + gx * dem.cellSize;
  const projY = dem.yll + (dem.height - gy) * dem.cellSize;
  if (crsCode === 'EPSG:4326') {
    return [projY, projX];
  }
  try {
    const [lon, lat] = proj4(crsDef, 'EPSG:4326', [projX, projY]);
    return [lat, lon];
  } catch {
    return [projY, projX];
  }
}

/**
 * Converts WGS84 [lat, lon] into continuous grid coordinates [gx, gy].
 */
export function wgs84ToGridCoord(
  lat: number,
  lon: number,
  dem: WatershedDEM,
  crsDef: string,
  crsCode: string
): [number, number] {
  let px = lon;
  let py = lat;
  if (crsCode !== 'EPSG:4326') {
    const projected = proj4('EPSG:4326', crsDef, [lon, lat]);
    px = projected[0];
    py = projected[1];
  }
  const gx = (px - dem.xll) / dem.cellSize;
  const gy = dem.height - (py - dem.yll) / dem.cellSize;
  return [gx, gy];
}

/**
 * Computes Time of Concentration (Tc) using Kirpich, Giandotti, and SCS Lag equations.
 */
export function computeTcMetrics(params: {
  areaKm2: number;
  longestPathM: number;
  elevationDropM: number;
  meanElevM: number;
  pourElevM: number;
  meanSlopePct: number;
  cn?: number;
}): TcMetrics {
  const L = Math.max(10, params.longestPathM);
  const Lkm = L / 1000;
  const dH = Math.max(0.2, params.elevationDropM);
  const S = Math.max(0.0005, dH / L);

  // Kirpich (1940): Tc(min) = 0.01947 * L(m)^0.77 * S^-0.385
  const kirpichMin = 0.01947 * Math.pow(L, 0.77) * Math.pow(S, -0.385);
  const kirpichHours = Math.max(0.05, kirpichMin / 60);

  // Giandotti (DSİ Turkey standard): Tc(h) = (4*sqrt(A_km2) + 1.5*L_km) / (0.8*sqrt(H_mean - H_out))
  const hDiffMean = Math.max(0.5, params.meanElevM - params.pourElevM);
  const giandottiHours = Math.max(
    0.05,
    (4 * Math.sqrt(Math.max(0.001, params.areaKm2)) + 1.5 * Lkm) / (0.8 * Math.sqrt(hDiffMean))
  );

  // SCS Lag: TL(h) = (L_ft^0.8 * (S_inch + 1)^0.7) / (1900 * Y_pct^0.5)
  const cn = Math.min(98, Math.max(30, params.cn ?? 75));
  const sInch = 1000 / cn - 10;
  const lFt = L * 3.28084;
  const slopePct = Math.max(0.2, params.meanSlopePct);
  const scsLagHours = Math.max(
    0.05,
    (Math.pow(lFt, 0.8) * Math.pow(sInch + 1, 0.7)) / (1900 * Math.pow(slopePct, 0.5))
  );
  const scsTcHours = scsLagHours / 0.6;

  return {
    kirpichHours,
    giandottiHours,
    scsLagHours,
    scsTcHours,
  };
}

/**
 * Rational Method peak runoff: Q = 0.278 * C * i(mm/h) * A(km2) [m3/s]
 */
export function computeRationalRunoff(
  areaKm2: number,
  cCoeff: number,
  intensityMmH: number
): RunoffRationalResult {
  const safeC = Math.min(1.0, Math.max(0.01, cCoeff));
  const safeI = Math.max(0, intensityMmH);
  const safeA = Math.max(0, areaKm2);
  const peakFlowM3s = 0.278 * safeC * safeI * safeA;

  return {
    method: 'rational',
    cCoeff: safeC,
    intensityMmH: safeI,
    areaKm2: safeA,
    peakFlowM3s,
    largeBasinWarning: safeA > 25,
  };
}

// Standard SCS Dimensionless Unit Hydrograph ratios (t/Tp vs q/qp)
const SCS_DUH_TABLE: Array<[number, number]> = [
  [0.0, 0.0],
  [0.1, 0.03],
  [0.2, 0.1],
  [0.3, 0.19],
  [0.4, 0.31],
  [0.5, 0.47],
  [0.6, 0.66],
  [0.7, 0.82],
  [0.8, 0.93],
  [0.9, 0.99],
  [1.0, 1.0],
  [1.1, 0.99],
  [1.2, 0.93],
  [1.3, 0.86],
  [1.4, 0.78],
  [1.5, 0.68],
  [1.6, 0.56],
  [1.7, 0.46],
  [1.8, 0.39],
  [1.9, 0.33],
  [2.0, 0.28],
  [2.2, 0.207],
  [2.4, 0.147],
  [2.6, 0.107],
  [2.8, 0.077],
  [3.0, 0.055],
  [3.2, 0.04],
  [3.4, 0.029],
  [3.6, 0.021],
  [3.8, 0.015],
  [4.0, 0.011],
  [4.5, 0.005],
  [5.0, 0.0],
];

function interpScsDuh(ratioT: number): number {
  if (ratioT <= 0 || ratioT >= 5.0) return 0;
  for (let i = 0; i < SCS_DUH_TABLE.length - 1; i++) {
    const [t1, q1] = SCS_DUH_TABLE[i];
    const [t2, q2] = SCS_DUH_TABLE[i + 1];
    if (ratioT >= t1 && ratioT <= t2) {
      const f = (ratioT - t1) / (t2 - t1);
      return q1 + (q2 - q1) * f;
    }
  }
  return 0;
}

/**
 * SCS-CN Synthetic Unit Hydrograph convolution over a storm duration.
 * Uses SCS Type-II-like centered bell rainfall distribution for realistic peak runoff.
 */
export function computeScsHydrograph(params: {
  areaKm2: number;
  tcHours: number;
  cn: number;
  rainfallMm: number;
  stormDurationHours: number;
}): RunoffScsResult {
  const cn = Math.min(98, Math.max(30, params.cn));
  const areaKm2 = Math.max(0.0001, params.areaKm2);
  const tcHours = Math.max(0.08, params.tcHours);
  const rainfallMm = Math.max(0, params.rainfallMm);
  const stormDurationHours = Math.max(0.25, params.stormDurationHours);

  const retentionSMm = 25400 / cn - 254;
  const iaMm = 0.2 * retentionSMm;
  const runoffDepthMm =
    rainfallMm > iaMm
      ? Math.pow(rainfallMm - iaMm, 2) / (rainfallMm - iaMm + retentionSMm)
      : 0;
  const runoffVolumeM3 = runoffDepthMm * areaKm2 * 1000;

  // Choose time step dt <= 0.2 * Tc and yielding clean discrete steps
  const rawDt = Math.min(tcHours * 0.15, stormDurationHours / 12);
  const dt = Math.max(0.02, Math.min(0.5, rawDt));
  const stormSteps = Math.max(4, Math.round(stormDurationHours / dt));
  const effDt = stormDurationHours / stormSteps;

  // SCS Unit Hydrograph parameters for step duration effDt
  const tpUH = effDt / 2 + 0.6 * tcHours;
  const qpPerMm = (0.208 * areaKm2) / tpUH; // m3/s per 1 mm excess rainfall

  // Centered bell-shaped rainfall distribution (peaks near mid-storm, similar to alternating block)
  const weights: number[] = [];
  let wSum = 0;
  const mid = (stormSteps - 1) / 2;
  const sigma = Math.max(1, stormSteps * 0.24);
  for (let k = 0; k < stormSteps; k++) {
    const z = (k - mid) / sigma;
    const w = Math.exp(-0.5 * z * z) + 0.15;
    weights.push(w);
    wSum += w;
  }

  // Incremental excess rainfall via cumulative SCS-CN equation
  const excessSteps: number[] = [];
  let cumP = 0;
  let prevQd = 0;
  for (let k = 0; k < stormSteps; k++) {
    cumP += (weights[k] / wSum) * rainfallMm;
    const curQd =
      cumP > iaMm ? Math.pow(cumP - iaMm, 2) / (cumP - iaMm + retentionSMm) : 0;
    excessSteps.push(Math.max(0, curQd - prevQd));
    prevQd = curQd;
  }

  // Normalize UH ordinates at step intervals so mass conservation is exact
  const uhStepsCount = Math.ceil((5.0 * tpUH) / effDt) + 2;
  const uhOrdinates: number[] = [];
  for (let j = 0; j < uhStepsCount; j++) {
    const t = j * effDt;
    uhOrdinates.push(qpPerMm * interpScsDuh(t / tpUH));
  }

  const totalOutSteps = stormSteps + uhStepsCount + 1;
  const rawFlows = new Float64Array(totalOutSteps);
  for (let k = 0; k < stormSteps; k++) {
    const ex = excessSteps[k];
    if (ex <= 0) continue;
    for (let j = 0; j < uhStepsCount; j++) {
      rawFlows[k + j] += ex * uhOrdinates[j];
    }
  }

  // Downsample to <= 120 chart points if very dense while preserving exact peak
  let peakFlowM3s = 0;
  let peakIdx = 0;
  for (let i = 0; i < totalOutSteps; i++) {
    if (rawFlows[i] > peakFlowM3s) {
      peakFlowM3s = rawFlows[i];
      peakIdx = i;
    }
  }
  const timeToPeakHours = peakIdx * effDt;

  const stride = Math.max(1, Math.floor(totalOutSteps / 110));
  const points: ScsHydrographPoint[] = [];
  for (let i = 0; i < totalOutSteps; i += stride) {
    points.push({
      timeHours: Number((i * effDt).toFixed(3)),
      flowM3s: Number(rawFlows[i].toFixed(4)),
      excessRainMm: i < stormSteps ? Number(excessSteps[i].toFixed(3)) : 0,
    });
  }
  // Ensure exact peak step and final 0-return step are present
  if (peakIdx % stride !== 0) {
    points.push({
      timeHours: Number((peakIdx * effDt).toFixed(3)),
      flowM3s: Number(rawFlows[peakIdx].toFixed(4)),
      excessRainMm: peakIdx < stormSteps ? Number(excessSteps[peakIdx].toFixed(3)) : 0,
    });
    points.sort((a, b) => a.timeHours - b.timeHours);
  }
  if (points.length === 0 || points[points.length - 1].flowM3s > 0.001) {
    points.push({
      timeHours: Number((totalOutSteps * effDt).toFixed(3)),
      flowM3s: 0,
      excessRainMm: 0,
    });
  }

  return {
    method: 'scs-cn',
    cn,
    rainfallMm,
    stormDurationHours,
    tcHours,
    retentionSMm,
    iaMm,
    runoffDepthMm,
    runoffVolumeM3,
    timeToPeakHours,
    peakFlowM3s,
    points,
  };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function hexToKmlColor(hex: string, alphaHex = 'ff'): string {
  const clean = hex.replace('#', '').padStart(6, '0');
  const r = clean.slice(0, 2);
  const g = clean.slice(2, 4);
  const b = clean.slice(4, 6);
  return `${alphaHex}${b}${g}${r}`.toLowerCase();
}

export function buildWatershedKmlString(params: {
  watersheds: WatershedStats[];
  streamLinesWgs: [number, number][][];
  waterBodies?: WaterBodyStats[];
  reservoir?: DamReservoirResult | null;
  crsCode: string;
  rationalResult?: RunoffRationalResult | null;
  scsResult?: RunoffScsResult | null;
  activeWatershedId?: string | null;
}): string {
  const {
    watersheds,
    streamLinesWgs,
    waterBodies = [],
    reservoir = null,
    crsCode,
    rationalResult,
    scsResult,
    activeWatershedId,
  } = params;

  const styles = watersheds
    .map((ws) => {
      const kmlFill = hexToKmlColor(ws.color, '55');
      const kmlLine = hexToKmlColor(ws.color, 'ff');
      return `    <Style id="ws_style_${escapeXml(ws.id)}">
      <LineStyle><color>${kmlLine}</color><width>3</width></LineStyle>
      <PolyStyle><color>${kmlFill}</color></PolyStyle>
    </Style>`;
    })
    .join('\n');

  const basinPlacemarks = watersheds
    .map((ws) => {
      const isSelected = ws.id === activeWatershedId;
      const runoffBlock =
        isSelected && (rationalResult || scsResult)
          ? [
              rationalResult
                ? `Rasyonel Debi Q = ${rationalResult.peakFlowM3s.toFixed(2)} m3/s (C=${rationalResult.cCoeff.toFixed(2)}, i=${rationalResult.intensityMmH.toFixed(1)} mm/sa)`
                : '',
              scsResult
                ? `SCS-CN Pik Debi Qp = ${scsResult.peakFlowM3s.toFixed(2)} m3/s (CN=${scsResult.cn}, P=${scsResult.rainfallMm.toFixed(1)} mm, Hacim=${Math.round(scsResult.runoffVolumeM3).toLocaleString('tr-TR')} m3)`
                : '',
            ]
              .filter(Boolean)
              .join('\n')
          : '';

      const desc = [
        `Havza: ${ws.label}`,
        `CRS: ${crsCode}`,
        `Alan: ${ws.areaKm2.toFixed(4)} km2 (${ws.areaHa.toFixed(2)} ha)`,
        `Çevre: ${ws.perimeterM.toFixed(1)} m`,
        `Kot (Min / Ort / Maks): ${ws.minElevM.toFixed(2)} / ${ws.meanElevM.toFixed(2)} / ${ws.maxElevM.toFixed(2)} m`,
        `Ortalama Havza Eğimi: %${ws.meanSlopePct.toFixed(2)}`,
        `En Uzun Akış Yolu (L): ${ws.longestPathM.toFixed(1)} m (ΔH=${ws.elevationDropM.toFixed(2)} m, Talveg Eğimi=%${ws.thalwegSlopePct.toFixed(2)})`,
        `Toplanma Süresi (Tc): Kirpich ${(ws.tc.kirpichHours * 60).toFixed(1)} dk · Giandotti ${(ws.tc.giandottiHours * 60).toFixed(1)} dk · SCS ${(ws.tc.scsTcHours * 60).toFixed(1)} dk`,
        ws.touchesBoundary ? 'UYARI: Havza sınırı DEM veri kenarına temas ediyor (kısmi kapsam olabilir).' : '',
        runoffBlock,
      ]
        .filter(Boolean)
        .join('\n');

      const polyXml = ws.polygonsWgs
        .map((ring) => {
          const closed = [...ring];
          if (closed.length >= 3) {
            const f = closed[0];
            const l = closed[closed.length - 1];
            if (f[0] !== l[0] || f[1] !== l[1]) closed.push(f);
          }
          const coordsStr = closed.map(([lat, lon]) => `${lon.toFixed(6)},${lat.toFixed(6)},0`).join(' ');
          return `        <Polygon>
          <tessellate>1</tessellate>
          <outerBoundaryIs>
            <LinearRing>
              <coordinates>${coordsStr}</coordinates>
            </LinearRing>
          </outerBoundaryIs>
        </Polygon>`;
        })
        .join('\n');

      return `      <Placemark>
        <name>${escapeXml(ws.label)} (${ws.areaKm2.toFixed(3)} km2)</name>
        <description>${escapeXml(desc)}</description>
        <styleUrl>#ws_style_${escapeXml(ws.id)}</styleUrl>
        <MultiGeometry>
${polyXml}
        </MultiGeometry>
      </Placemark>`;
    })
    .join('\n');

  const allMainLines = watersheds.flatMap((ws) =>
    (ws.mainStreamsWgs ?? [])
      .filter((line) => line.length >= 2)
      .map((line, idx, arr) => ({
        wsLabel: ws.label,
        idx,
        multiInWs: arr.length > 1,
        line,
      }))
  );
  const allTribLines = watersheds.flatMap((ws) =>
    (ws.tributaryStreamsWgs ?? [])
      .filter((line) => line.length >= 2)
      .map((line, idx) => ({
        wsLabel: ws.label,
        idx,
        line,
      }))
  );
  const hasClassifiedStreams = allMainLines.length > 0 || allTribLines.length > 0;
  const multiWs = watersheds.length > 1;

  const mainStreamPlacemarks = allMainLines
    .map((item) => {
      const coordsStr = item.line.map(([lat, lon]) => `${lon.toFixed(6)},${lat.toFixed(6)},0`).join(' ');
      const suffix = item.multiInWs ? ` ${item.idx + 1}` : '';
      const name = multiWs ? `Ana Dere${suffix} - ${item.wsLabel}` : `Ana Dere${suffix}`;
      return `      <Placemark>
        <name>${escapeXml(name)}</name>
        <styleUrl>#main_stream_style</styleUrl>
        <LineString>
          <tessellate>1</tessellate>
          <coordinates>${coordsStr}</coordinates>
        </LineString>
      </Placemark>`;
    })
    .join('\n');

  const tribStreamPlacemarks = allTribLines
    .map((item) => {
      const coordsStr = item.line.map(([lat, lon]) => `${lon.toFixed(6)},${lat.toFixed(6)},0`).join(' ');
      const name = multiWs
        ? `Yan Dere ${item.idx + 1} - ${item.wsLabel}`
        : `Yan Dere ${item.idx + 1}`;
      return `      <Placemark>
        <name>${escapeXml(name)}</name>
        <styleUrl>#trib_stream_style</styleUrl>
        <LineString>
          <tessellate>1</tessellate>
          <coordinates>${coordsStr}</coordinates>
        </LineString>
      </Placemark>`;
    })
    .join('\n');

  const streamPlacemarks = (!hasClassifiedStreams ? streamLinesWgs : [])
    .filter((line) => line.length >= 2)
    .map((line, idx) => {
      const coordsStr = line.map(([lat, lon]) => `${lon.toFixed(6)},${lat.toFixed(6)},0`).join(' ');
      return `      <Placemark>
        <name>Dere Kolu ${idx + 1}</name>
        <styleUrl>#stream_style</styleUrl>
        <LineString>
          <tessellate>1</tessellate>
          <coordinates>${coordsStr}</coordinates>
        </LineString>
      </Placemark>`;
    })
    .join('\n');

  const longestPathPlacemarks = watersheds
    .filter((ws) => ws.longestPathWgs.length >= 2)
    .map((ws) => {
      const coordsStr = ws.longestPathWgs
        .map(([lat, lon]) => `${lon.toFixed(6)},${lat.toFixed(6)},0`)
        .join(' ');
      return `      <Placemark>
        <name>En Uzun Akış Yolu - ${escapeXml(ws.label)} (${ws.longestPathM.toFixed(0)} m)</name>
        <styleUrl>#lfp_style</styleUrl>
        <LineString>
          <tessellate>1</tessellate>
          <coordinates>${coordsStr}</coordinates>
        </LineString>
      </Placemark>`;
    })
    .join('\n');

  const pourPointPlacemarks = watersheds
    .map((ws) => {
      const snappedXml = `      <Placemark>
        <name>Çıkış Noktası (Kenetlenmiş) - ${escapeXml(ws.label)}</name>
        <description>Kot: ${ws.pourElevM.toFixed(2)} m${ws.snapDistanceM !== undefined ? ` · Kaydırma: ${ws.snapDistanceM.toFixed(1)} m` : ''}</description>
        <styleUrl>#pour_snapped_style</styleUrl>
        <Point>
          <coordinates>${ws.pourPointWgs[1].toFixed(6)},${ws.pourPointWgs[0].toFixed(6)},${ws.pourElevM.toFixed(2)}</coordinates>
        </Point>
      </Placemark>`;

      if (ws.clickedPointWgs) {
        return `${snappedXml}
      <Placemark>
        <name>Seçilen Ham Nokta - ${escapeXml(ws.label)}</name>
        <styleUrl>#pour_raw_style</styleUrl>
        <Point>
          <coordinates>${ws.clickedPointWgs[1].toFixed(6)},${ws.clickedPointWgs[0].toFixed(6)},0</coordinates>
        </Point>
      </Placemark>`;
      }
      return snappedXml;
    })
    .join('\n');

  const waterBodyPlacemarks = waterBodies
    .filter((wb) => wb.polygonsWgs.length > 0)
    .map((wb) => {
      const styleId = wb.kind === 'sea' ? 'water_sea_style' : 'water_lake_style';
      const polyXml = wb.polygonsWgs
        .map((ring) => {
          const closed = [...ring];
          if (closed.length >= 3) {
            const f = closed[0];
            const l = closed[closed.length - 1];
            if (f[0] !== l[0] || f[1] !== l[1]) closed.push(f);
          }
          const coordsStr = closed.map(([lat, lon]) => `${lon.toFixed(6)},${lat.toFixed(6)},0`).join(' ');
          return `        <Polygon>
          <tessellate>1</tessellate>
          <outerBoundaryIs>
            <LinearRing>
              <coordinates>${coordsStr}</coordinates>
            </LinearRing>
          </outerBoundaryIs>
        </Polygon>`;
        })
        .join('\n');

      return `      <Placemark>
        <name>${escapeXml(wb.label)} (${wb.areaKm2.toFixed(2)} km2)</name>
        <description>${escapeXml(`${wb.kind === 'sea' ? 'Deniz / Kıyı Suyu' : 'Göl / Büyük Su Kütlesi'}\nAlan: ${wb.areaKm2.toFixed(3)} km2\nOrtalama Kot: ${wb.meanElevM.toFixed(2)} m`)}</description>
        <styleUrl>#${styleId}</styleUrl>
        <MultiGeometry>
${polyXml}
        </MultiGeometry>
      </Placemark>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>HydroFlood - Havza Analizi Sonuçları</name>
    <Style id="stream_style">
      <LineStyle><color>ffff9900</color><width>2.5</width></LineStyle>
    </Style>
    <Style id="main_stream_style">
      <LineStyle><color>ffeb6325</color><width>4</width></LineStyle>
    </Style>
    <Style id="trib_stream_style">
      <LineStyle><color>ff0b9ef5</color><width>2.5</width></LineStyle>
    </Style>
    <Style id="lfp_style">
      <LineStyle><color>ff0066ff</color><width>3.5</width></LineStyle>
    </Style>
    <Style id="pour_snapped_style">
      <IconStyle><color>ff0000ff</color><scale>1.1</scale></IconStyle>
    </Style>
    <Style id="pour_raw_style">
      <IconStyle><color>ff00ffff</color><scale>0.85</scale></IconStyle>
    </Style>
    <Style id="water_sea_style">
      <LineStyle><color>ffa16903</color><width>2</width></LineStyle>
      <PolyStyle><color>66c78402</color></PolyStyle>
    </Style>
    <Style id="water_lake_style">
      <LineStyle><color>ffb29108</color><width>2</width></LineStyle>
      <PolyStyle><color>66d4b606</color></PolyStyle>
    </Style>
    <Style id="reservoir_water_style">
      <LineStyle><color>ffc78402</color><width>2.5</width></LineStyle>
      <PolyStyle><color>aaeb6325</color></PolyStyle>
    </Style>
    <Style id="dam_axis_style">
      <LineStyle><color>ff0b9ef5</color><width>5</width></LineStyle>
    </Style>
${styles}
    <Folder>
      <name>1. Havza Sınırları</name>
${basinPlacemarks}
    </Folder>
${
  hasClassifiedStreams
    ? `    <Folder>
      <name>2A. Ana Dere</name>
${mainStreamPlacemarks}
    </Folder>
    <Folder>
      <name>2B. Yan Dereler</name>
${tribStreamPlacemarks}
    </Folder>`
    : `    <Folder>
      <name>2. Otomatik Dere Ağı</name>
${streamPlacemarks}
    </Folder>`
}
    <Folder>
      <name>3. En Uzun Akış Yolları</name>
${longestPathPlacemarks}
    </Folder>
    <Folder>
      <name>4. Çıkış Noktaları</name>
${pourPointPlacemarks}
    </Folder>${
      waterBodyPlacemarks
        ? `
    <Folder>
      <name>5. Tespit Edilen Su Kütleleri (Deniz / Göl)</name>
${waterBodyPlacemarks}
    </Folder>`
        : ''
    }${
      reservoir && reservoir.polygonsWgs.length > 0
        ? `
    <Folder>
      <name>6. Baraj &amp; Rezervuar Simülasyonu (H=${reservoir.damHeightM.toFixed(1)} m)</name>
      <Placemark>
        <name>Baraj Gölü / Rezervuar (${reservoir.volumeMillionM3.toFixed(3)} hm³)</name>
        <description>${escapeXml(
          [
            `Havza: ${reservoir.watershedLabel}`,
            `Sed Yüksekliği (H): ${reservoir.damHeightM.toFixed(1)} m`,
            `Taban Kotu: ${reservoir.baseElevM.toFixed(2)} m · Kret Kotu: ${reservoir.crestElevM.toFixed(2)} m`,
            `Depolama Hacmi: ${reservoir.volumeMillionM3.toFixed(4)} hm³ (${Math.round(reservoir.volumeM3).toLocaleString('tr-TR')} m³)`,
            `Göl Yüzey Alanı: ${reservoir.surfaceAreaHa.toFixed(2)} ha (${reservoir.surfaceAreaKm2.toFixed(4)} km²)`,
            `Maks / Ort Derinlik: ${reservoir.maxDepthM.toFixed(2)} / ${reservoir.meanDepthM.toFixed(2)} m`,
            `Göl Uzunluğu: ${Math.round(reservoir.reservoirLengthM)} m · Sed Kret Uzunluğu: ${Math.round(reservoir.damLengthM)} m`,
            !reservoir.abutsClosed ? 'UYARI: Sed uçlarından en az biri kret kotuna ulaşamadı.' : '',
            reservoir.hasRimSpillRisk && reservoir.rimSpillElevM !== undefined
              ? `UYARI: Havza kenarında ${reservoir.rimSpillElevM.toFixed(1)} m kotunda yan taşma (gedik) riski var.`
              : '',
          ]
            .filter(Boolean)
            .join('\n')
        )}</description>
        <styleUrl>#reservoir_water_style</styleUrl>
        <MultiGeometry>
${reservoir.polygonsWgs
  .map((ring) => {
    const closed = [...ring];
    if (closed.length >= 3) {
      const f = closed[0];
      const l = closed[closed.length - 1];
      if (f[0] !== l[0] || f[1] !== l[1]) closed.push(f);
    }
    const coordsStr = closed.map(([lat, lon]) => `${lon.toFixed(6)},${lat.toFixed(6)},0`).join(' ');
    return `          <Polygon>
            <tessellate>1</tessellate>
            <outerBoundaryIs>
              <LinearRing>
                <coordinates>${coordsStr}</coordinates>
              </LinearRing>
            </outerBoundaryIs>
          </Polygon>`;
  })
  .join('\n')}
        </MultiGeometry>
      </Placemark>${
        reservoir.damAxisWgs.length >= 2
          ? `
      <Placemark>
        <name>Baraj Sed Ekseni (H=${reservoir.damHeightM.toFixed(1)} m, L=${Math.round(reservoir.damLengthM)} m)</name>
        <styleUrl>#dam_axis_style</styleUrl>
        <LineString>
          <tessellate>1</tessellate>
          <coordinates>${reservoir.damAxisWgs
            .map(([lat, lon]) => `${lon.toFixed(6)},${lat.toFixed(6)},${reservoir.crestElevM.toFixed(2)}`)
            .join(' ')}</coordinates>
        </LineString>
      </Placemark>`
          : ''
      }
    </Folder>`
        : ''
    }
  </Document>
</kml>`;
}

/**
 * Helper to compute metric polygon perimeter from WGS84 rings cleanly using Turf.
 */
export function computeWgsRingPerimeterM(ring: [number, number][]): number {
  if (ring.length < 2) return 0;
  try {
    const closed = [...ring];
    const first = closed[0];
    const last = closed[closed.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      closed.push(first);
    }
    const line = turf.lineString(closed.map(([lat, lon]) => [lon, lat]));
    return turf.length(line, { units: 'meters' });
  } catch {
    return 0;
  }
}
