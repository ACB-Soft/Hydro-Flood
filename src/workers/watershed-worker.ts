/**
 * ArcMap Spatial Analyst (Hydrology) compatible Web Worker:
 * 1. Optional KML Stream Burning into DEM
 * 2. Priority-Flood (Barnes et al. 2014) Sink Filling + Flat Resolution
 * 3. D8 Flow Direction (1, 2, 4, 8, 16, 32, 64, 128)
 * 4. Linear-time Kahn Topological Flow Accumulation
 * 5. Connected Stream Network Extraction
 * 6. Snap Pour Point + Watershed Delineation + Basin Partitioning + Longest Flow Path + Boundary Tracing
 */

// ArcMap D8 Direction bitmask encoding (y increases downward = South)
// East=1, SE=2, South=4, SW=8, West=16, NW=32, North=64, NE=128
const DX = [1, 1, 0, -1, -1, -1, 0, 1];
const DY = [0, 1, 1, 1, 0, -1, -1, -1];
const D8_CODE = [1, 2, 4, 8, 16, 32, 64, 128];
const STEP_DIST = [1, Math.SQRT2, 1, Math.SQRT2, 1, Math.SQRT2, 1, Math.SQRT2];

const BASIN_PALETTE = [
  '#059669',
  '#2563eb',
  '#d97706',
  '#7c3aed',
  '#db2777',
  '#0891b2',
  '#65a30d',
  '#dc2626',
  '#4f46e5',
  '#0d9488',
  '#ea580c',
  '#9333ea',
];

const MAX_STREAM_POLYLINES = 1200;

interface StreamCurvePoint {
  thresholdCells: number;
  branchCount: number;
  areaKm2: number;
}

interface WaterBodyRaw {
  id: string;
  kind: 'sea' | 'lake';
  label: string;
  areaKm2: number;
  meanElevM: number;
  polygonsGrid: Array<[number, number][]>;
}

interface CachedHydrologyState {
  rawDem: Float32Array;
  filledDem: Float32Array;
  flowDir: Uint8Array;
  flowAcc: Float32Array;
  slopePct: Float32Array;
  waterMask: Uint8Array; // 0 = land, 1 = sea, 2 = lake / large water body
  width: number;
  height: number;
  effectiveCellSizeM: number;
  basinOwner?: Int32Array | null;
  tracedBasins?: Array<{
    id: string;
    outletIdx: number;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  }>;
  activeChildMask?: Uint8Array | null;
}

let cachedState: CachedHydrologyState | null = null;

function isValidElev(val: number): boolean {
  return !Number.isNaN(val) && Number.isFinite(val) && val > -9000 && val < 25000;
}

class ElevMinHeap {
  private indices: Int32Array;
  private values: Float32Array;
  public size = 0;

  constructor(capacity: number) {
    this.indices = new Int32Array(capacity);
    this.values = new Float32Array(capacity);
  }

  push(idx: number, val: number) {
    let i = this.size++;
    this.indices[i] = idx;
    this.values[i] = val;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.values[parent] <= this.values[i]) break;
      const tmpI = this.indices[parent];
      const tmpV = this.values[parent];
      this.indices[parent] = this.indices[i];
      this.values[parent] = this.values[i];
      this.indices[i] = tmpI;
      this.values[i] = tmpV;
      i = parent;
    }
  }

  pop(): { idx: number; val: number } {
    const idx = this.indices[0];
    const val = this.values[0];
    const last = --this.size;
    if (last > 0) {
      this.indices[0] = this.indices[last];
      this.values[0] = this.values[last];
      let i = 0;
      while (true) {
        const left = (i << 1) + 1;
        const right = left + 1;
        let smallest = i;
        if (left < last && this.values[left] < this.values[smallest]) smallest = left;
        if (right < last && this.values[right] < this.values[smallest]) smallest = right;
        if (smallest === i) break;
        const tmpI = this.indices[i];
        const tmpV = this.values[i];
        this.indices[i] = this.indices[smallest];
        this.values[i] = this.values[smallest];
        this.indices[smallest] = tmpI;
        this.values[smallest] = tmpV;
        i = smallest;
      }
    }
    return { idx, val };
  }
}

function burnStreamsIntoDem(
  dem: Float32Array,
  width: number,
  height: number,
  polylinesGrid: Array<[number, number][]>,
  burnDepthM: number
): Float32Array {
  const out = new Float32Array(dem);
  if (!polylinesGrid.length || burnDepthM <= 0) return out;

  const burnedCore = new Uint8Array(width * height);
  const burnedShoulder = new Uint8Array(width * height);

  const markCell = (gx: number, gy: number) => {
    if (gx < 0 || gx >= width || gy < 0 || gy >= height) return;
    const idx = gy * width + gx;
    if (!isValidElev(out[idx])) return;
    burnedCore[idx] = 1;
    for (let k = 0; k < 8; k++) {
      const nx = gx + DX[k];
      const ny = gy + DY[k];
      if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
        const ni = ny * width + nx;
        if (isValidElev(out[ni])) burnedShoulder[ni] = 1;
      }
    }
  };

  for (const line of polylinesGrid) {
    for (let i = 0; i < line.length - 1; i++) {
      let x0 = Math.floor(line[i][0]);
      let y0 = Math.floor(line[i][1]);
      const x1 = Math.floor(line[i + 1][0]);
      const y1 = Math.floor(line[i + 1][1]);

      const dx = Math.abs(x1 - x0);
      const dy = Math.abs(y1 - y0);
      const sx = x0 < x1 ? 1 : -1;
      const sy = y0 < y1 ? 1 : -1;
      let err = dx - dy;

      let guard = 0;
      const maxSteps = width + height + 100;
      while (guard++ < maxSteps) {
        markCell(x0, y0);
        if (x0 === x1 && y0 === y1) break;
        const e2 = 2 * err;
        if (e2 > -dy) {
          err -= dy;
          x0 += sx;
        }
        if (e2 < dx) {
          err += dx;
          y0 += sy;
        }
      }
    }
  }

  for (let i = 0; i < out.length; i++) {
    if (burnedCore[i]) {
      out[i] -= burnDepthM;
    } else if (burnedShoulder[i]) {
      out[i] -= burnDepthM * 0.35;
    }
  }

  return out;
}

function detectWaterBodies(
  rawDem: Float32Array,
  width: number,
  height: number,
  effectiveCellSizeM: number
): {
  waterMask: Uint8Array;
  waterBodies: WaterBodyRaw[];
  seaCellCount: number;
  lakeCellCount: number;
} {
  const total = width * height;
  const waterMask = new Uint8Array(total);
  const waterBodies: WaterBodyRaw[] = [];
  const cellAreaM2 = effectiveCellSizeM * effectiveCellSizeM;

  let validCount = 0;
  for (let i = 0; i < total; i++) {
    if (isValidElev(rawDem[i])) validCount++;
  }
  if (validCount === 0) {
    return { waterMask, waterBodies, seaCellCount: 0, lakeCellCount: 0 };
  }

  const DX4 = [1, 0, -1, 0];
  const DY4 = [0, 1, 0, -1];
  const queue = new Int32Array(total);

  // -------------------------------------------------------------------------
  // 1. Sea Detection (z <= 0.08 m, covers FABDEM 0.0m ocean & Terrarium <= 0m)
  // -------------------------------------------------------------------------
  const visitedSea = new Uint8Array(total);
  const minSeaCells = Math.max(6, Math.round(35_000 / Math.max(1, cellAreaM2)));
  let seaCellCount = 0;
  let seaIdxCounter = 0;

  for (let start = 0; start < total; start++) {
    if (visitedSea[start]) continue;
    const sz = rawDem[start];
    if (!isValidElev(sz) || sz > 0.08) continue;

    visitedSea[start] = 1;
    let qH = 0;
    let qT = 0;
    queue[qT++] = start;

    const comp: number[] = [];
    let minZ = sz;
    let sumZ = 0;
    let touchesEdgeOrNoData = false;
    let minX = width;
    let maxX = 0;
    let minY = height;
    let maxY = 0;

    while (qH < qT) {
      const idx = queue[qH++];
      comp.push(idx);
      const z = rawDem[idx];
      if (z < minZ) minZ = z;
      sumZ += z;

      const x = idx % width;
      const y = (idx / width) | 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      if (x === 0 || x === width - 1 || y === 0 || y === height - 1) {
        touchesEdgeOrNoData = true;
      }

      for (let d = 0; d < 4; d++) {
        const nx = x + DX4[d];
        const ny = y + DY4[d];
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const ni = ny * width + nx;
        const nz = rawDem[ni];
        if (!isValidElev(nz)) {
          touchesEdgeOrNoData = true;
          continue;
        }
        if (!visitedSea[ni] && nz <= 0.08) {
          visitedSea[ni] = 1;
          queue[qT++] = ni;
        }
      }
    }

    const isSea =
      comp.length >= minSeaCells ||
      (touchesEdgeOrNoData && comp.length >= 4) ||
      (minZ < -0.4 && comp.length >= 4);

    if (isSea) {
      seaIdxCounter++;
      for (let k = 0; k < comp.length; k++) {
        waterMask[comp[k]] = 1;
      }
      seaCellCount += comp.length;
      const polygonsGrid = traceMaskPolygons(
        (x, y) => x >= 0 && x < width && y >= 0 && y < height && waterMask[y * width + x] === 1 && visitedSea[y * width + x] === 1,
        minX,
        minY,
        maxX,
        maxY
      );
      if (polygonsGrid.length > 0) {
        waterBodies.push({
          id: `sea_${seaIdxCounter}`,
          kind: 'sea',
          label: seaIdxCounter === 1 ? 'Deniz / Kıyı Su Kütlesi' : `Deniz / Kıyı Suyu #${seaIdxCounter}`,
          areaKm2: (comp.length * cellAreaM2) / 1e6,
          meanElevM: sumZ / comp.length,
          polygonsGrid,
        });
      }
    }
  }

  // -------------------------------------------------------------------------
  // 2. Large Lake / Reservoir Detection (equipotential flat water surfaces
  //    such as Lake Iznik ~85 m, Sapanca, dam reservoirs)
  // -------------------------------------------------------------------------
  const maxLocalDiff = new Float32Array(total);
  const isFlatCand = new Uint8Array(total);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (waterMask[idx] !== 0) continue;
      const z = rawDem[idx];
      if (!isValidElev(z)) continue;

      let validN = 0;
      let maxD = 0;
      for (let d = 0; d < 4; d++) {
        const nx = x + DX4[d];
        const ny = y + DY4[d];
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const nz = rawDem[ny * width + nx];
        if (!isValidElev(nz)) continue;
        validN++;
        const diff = Math.abs(z - nz);
        if (diff > maxD) maxD = diff;
      }
      maxLocalDiff[idx] = maxD;
      if (validN >= 2 && maxD <= 0.25) {
        isFlatCand[idx] = 1;
      }
    }
  }

  const visitedLake = new Uint8Array(total);
  const compTag = new Int32Array(total);
  const minLakeCells = Math.max(25, Math.round(120_000 / Math.max(1, cellAreaM2))); // >= 0.12 km² (12 ha)
  let lakeCellCount = 0;
  let lakeIdxCounter = 0;
  let tagSeq = 0;

  for (let start = 0; start < total; start++) {
    if (!isFlatCand[start] || visitedLake[start] || waterMask[start] !== 0) continue;

    tagSeq++;
    const z0 = rawDem[start];
    visitedLake[start] = 1;
    let qH = 0;
    let qT = 0;
    queue[qT++] = start;

    const comp: number[] = [];
    let sumZ = 0;
    let sumZ2 = 0;
    let minX = width;
    let maxX = 0;
    let minY = height;
    let maxY = 0;

    while (qH < qT) {
      const idx = queue[qH++];
      comp.push(idx);
      compTag[idx] = tagSeq;

      const z = rawDem[idx];
      sumZ += z;
      sumZ2 += z * z;

      const x = idx % width;
      const y = (idx / width) | 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      for (let d = 0; d < 4; d++) {
        const nx = x + DX4[d];
        const ny = y + DY4[d];
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const ni = ny * width + nx;
        if (visitedLake[ni] || waterMask[ni] !== 0) continue;
        const nz = rawDem[ni];
        if (!isValidElev(nz)) continue;
        if (
          maxLocalDiff[ni] <= 0.3 &&
          Math.abs(nz - z) <= 0.18 &&
          Math.abs(nz - z0) <= 0.6
        ) {
          visitedLake[ni] = 1;
          queue[qT++] = ni;
        }
      }
    }

    if (comp.length < minLakeCells || comp.length >= validCount * 0.94) continue;

    const meanZ = sumZ / comp.length;
    const variance = Math.max(0, sumZ2 / comp.length - meanZ * meanZ);
    const stdDev = Math.sqrt(variance);
    if (stdDev > 0.36) continue;

    // Compactness / interior check + surrounding terrain higher-rim check
    let interiorCells = 0;
    let totalRimContacts = 0;
    let higherRimContacts = 0;

    for (let k = 0; k < comp.length; k++) {
      const idx = comp[k];
      const x = idx % width;
      const y = (idx / width) | 0;
      let isInterior = true;

      for (let d = 0; d < 4; d++) {
        const nx = x + DX4[d];
        const ny = y + DY4[d];
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const ni = ny * width + nx;
        if (compTag[ni] !== tagSeq) {
          isInterior = false;
          if (waterMask[ni] === 0 && isValidElev(rawDem[ni])) {
            totalRimContacts++;
            if (rawDem[ni] >= meanZ - 0.15) {
              higherRimContacts++;
            }
          }
        }
      }
      if (isInterior) interiorCells++;
    }

    const interiorRatio = interiorCells / comp.length;
    if (interiorCells < 8 || interiorRatio < 0.18) continue;

    const rimHigherRatio = totalRimContacts > 0 ? higherRimContacts / totalRimContacts : 0;
    if (totalRimContacts < 8 || rimHigherRatio < 0.65) continue;

    // Absorb tiny 1-pixel noise specks surrounded by >= 3 lake neighbors within ±1.0 m
    const extraShore: number[] = [];
    for (let y = Math.max(1, minY); y <= Math.min(height - 2, maxY); y++) {
      for (let x = Math.max(1, minX); x <= Math.min(width - 2, maxX); x++) {
        const idx = y * width + x;
        if (compTag[idx] === tagSeq || waterMask[idx] !== 0 || !isValidElev(rawDem[idx])) continue;
        if (Math.abs(rawDem[idx] - meanZ) > 1.0) continue;
        let adjLake = 0;
        for (let d = 0; d < 4; d++) {
          const ni = (y + DY4[d]) * width + (x + DX4[d]);
          if (compTag[ni] === tagSeq) adjLake++;
        }
        if (adjLake >= 3) extraShore.push(idx);
      }
    }
    for (let k = 0; k < extraShore.length; k++) {
      const idx = extraShore[k];
      compTag[idx] = tagSeq;
      comp.push(idx);
    }

    lakeIdxCounter++;
    for (let k = 0; k < comp.length; k++) {
      waterMask[comp[k]] = 2;
    }
    lakeCellCount += comp.length;

    const polygonsGrid = traceMaskPolygons(
      (x, y) => x >= 0 && x < width && y >= 0 && y < height && compTag[y * width + x] === tagSeq,
      minX,
      minY,
      maxX,
      maxY
    );
    if (polygonsGrid.length > 0) {
      waterBodies.push({
        id: `lake_${lakeIdxCounter}`,
        kind: 'lake',
        label:
          lakeIdxCounter === 1
            ? 'Göl / Büyük Su Kütlesi'
            : `Göl / Büyük Su Kütlesi #${lakeIdxCounter}`,
        areaKm2: (comp.length * cellAreaM2) / 1e6,
        meanElevM: meanZ,
        polygonsGrid,
      });
    }
  }

  return { waterMask, waterBodies, seaCellCount, lakeCellCount };
}

function computePreprocess(
  rawDem: Float32Array,
  width: number,
  height: number,
  effectiveCellSizeM: number,
  burnPolylinesGrid?: Array<[number, number][]>,
  burnDepthM = 0
) {
  const total = width * height;
  self.postMessage({ type: 'progress', percent: 8, status: 'Deniz ve büyük su kütleleri tespit ediliyor...' });
  const { waterMask, waterBodies, seaCellCount, lakeCellCount } = detectWaterBodies(
    rawDem,
    width,
    height,
    effectiveCellSizeM
  );

  const condInput =
    burnPolylinesGrid && burnPolylinesGrid.length > 0 && burnDepthM > 0
      ? burnStreamsIntoDem(rawDem, width, height, burnPolylinesGrid, burnDepthM)
      : rawDem;

  self.postMessage({ type: 'progress', percent: 18, status: 'Çukurlar dolduruluyor (Priority-Flood)...' });

  const filledDem = new Float32Array(condInput);
  const visited = new Uint8Array(total);
  const isOutletBoundary = new Uint8Array(total);
  const heap = new ElevMinHeap(total);

  let validCells = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (!isValidElev(condInput[idx])) {
        visited[idx] = 1;
        continue;
      }
      validCells++;
      let touchesEdgeOrNoData = x === 0 || x === width - 1 || y === 0 || y === height - 1;
      if (!touchesEdgeOrNoData && waterMask[idx] !== 1) {
        for (let k = 0; k < 8; k++) {
          const ni = (y + DY[k]) * width + (x + DX[k]);
          if (!isValidElev(condInput[ni])) {
            touchesEdgeOrNoData = true;
            break;
          }
        }
      }
      if (touchesEdgeOrNoData || waterMask[idx] === 1) {
        visited[idx] = 1;
        isOutletBoundary[idx] = 1;
        heap.push(idx, condInput[idx]);
      }
    }
  }

  let sinkCellsFilled = 0;
  // Priority-Flood: strictly guarantees every valid cell has a monotonic non-increasing path to an outlet
  while (heap.size > 0) {
    const { idx, val } = heap.pop();
    const x = idx % width;
    const y = (idx / width) | 0;

    for (let k = 0; k < 8; k++) {
      const nx = x + DX[k];
      const ny = y + DY[k];
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const ni = ny * width + nx;
      if (visited[ni]) continue;
      visited[ni] = 1;

      const origVal = condInput[ni];
      if (origVal < val) {
        filledDem[ni] = val;
        sinkCellsFilled++;
        heap.push(ni, val);
      } else {
        heap.push(ni, origVal);
      }
    }
  }

  self.postMessage({ type: 'progress', percent: 45, status: 'Düz alanlar yönlendiriliyor...' });

  // Flat resolution: BFS from flat exits (cells touching lower elevation or DEM boundary)
  const distFromOutlet = new Int32Array(total).fill(-1);
  const distFromHigher = new Int32Array(total).fill(0);
  const queueA = new Int32Array(total);
  const queueB = new Int32Array(total);
  let qHead = 0;
  let qTail = 0;
  let flatCellsResolved = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const z = filledDem[idx];
      if (!isValidElev(z)) continue;

      let hasLower = false;
      let hasEqual = false;
      let hasHigher = false;

      for (let k = 0; k < 8; k++) {
        const nx = x + DX[k];
        const ny = y + DY[k];
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const nz = filledDem[ny * width + nx];
        if (!isValidElev(nz)) continue;
        if (nz < z) hasLower = true;
        else if (nz === z) hasEqual = true;
        else hasHigher = true;
      }

      if (hasEqual && (hasLower || isOutletBoundary[idx])) {
        distFromOutlet[idx] = 0;
        queueA[qTail++] = idx;
      }
      if (hasEqual && !hasLower && hasHigher) {
        distFromHigher[idx] = 1;
      }
    }
  }

  while (qHead < qTail) {
    const idx = queueA[qHead++];
    const z = filledDem[idx];
    const d = distFromOutlet[idx];
    const x = idx % width;
    const y = (idx / width) | 0;

    for (let k = 0; k < 8; k++) {
      const nx = x + DX[k];
      const ny = y + DY[k];
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const ni = ny * width + nx;
      if (distFromOutlet[ni] !== -1) continue;
      if (filledDem[ni] === z && !isOutletBoundary[ni]) {
        distFromOutlet[ni] = d + 1;
        flatCellsResolved++;
        queueA[qTail++] = ni;
      }
    }
  }

  // Secondary BFS from cells adjacent to higher terrain to center streams in flat valleys
  let qBHead = 0;
  let qBTail = 0;
  let maxHighDist = 1;
  for (let i = 0; i < total; i++) {
    if (distFromHigher[i] === 1) {
      queueB[qBTail++] = i;
    }
  }
  while (qBHead < qBTail) {
    const idx = queueB[qBHead++];
    const z = filledDem[idx];
    const d = distFromHigher[idx];
    if (d > maxHighDist) maxHighDist = d;
    const x = idx % width;
    const y = (idx / width) | 0;

    for (let k = 0; k < 8; k++) {
      const nx = x + DX[k];
      const ny = y + DY[k];
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const ni = ny * width + nx;
      if (distFromHigher[ni] === 0 && filledDem[ni] === z) {
        distFromHigher[ni] = d + 1;
        queueB[qBTail++] = ni;
      }
    }
  }

  const flatOrder = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    if (distFromOutlet[i] >= 0) {
      flatOrder[i] = distFromOutlet[i] + 0.45 * (1 - distFromHigher[i] / (maxHighDist + 1));
    }
  }

  self.postMessage({ type: 'progress', percent: 70, status: 'D8 Akış Yönü ve Birikimi hesaplanıyor...' });

  const flowDir = new Uint8Array(total);
  const targetIdxArr = new Int32Array(total).fill(-1);
  const indegree = new Uint8Array(total);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const z = filledDem[idx];
      if (!isValidElev(z) || isOutletBoundary[idx]) {
        flowDir[idx] = 0;
        continue;
      }

      let bestK = -1;
      let bestDrop = 0;
      let bestFlatDrop = 0;

      for (let k = 0; k < 8; k++) {
        const nx = x + DX[k];
        const ny = y + DY[k];
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const ni = ny * width + nx;
        const nz = filledDem[ni];
        if (!isValidElev(nz)) continue;

        const drop = (z - nz) / STEP_DIST[k];
        if (drop > bestDrop) {
          bestDrop = drop;
          bestK = k;
        } else if (bestDrop === 0 && drop === 0 && distFromOutlet[idx] >= 0 && distFromOutlet[ni] >= 0) {
          const fDrop = (flatOrder[idx] - flatOrder[ni]) / STEP_DIST[k];
          if (fDrop > bestFlatDrop) {
            bestFlatDrop = fDrop;
            bestK = k;
          }
        }
      }

      if (bestK !== -1) {
        const ni = (y + DY[bestK]) * width + (x + DX[bestK]);
        flowDir[idx] = D8_CODE[bestK];
        targetIdxArr[idx] = ni;
        indegree[ni]++;
      } else {
        flowDir[idx] = 0;
      }
    }
  }

  // Kahn's topological sort for exact O(N) Flow Accumulation
  const flowAcc = new Float32Array(total);
  const kahnQueue = new Int32Array(total);
  let kHead = 0;
  let kTail = 0;

  for (let i = 0; i < total; i++) {
    if (isValidElev(filledDem[i])) {
      flowAcc[i] = 1;
      if (indegree[i] === 0) {
        kahnQueue[kTail++] = i;
      }
    } else {
      flowAcc[i] = 0;
    }
  }

  let maxFlowAccCells = 0;
  while (kHead < kTail) {
    const idx = kahnQueue[kHead++];
    if (flowAcc[idx] > maxFlowAccCells) maxFlowAccCells = flowAcc[idx];
    const target = targetIdxArr[idx];
    if (target >= 0) {
      flowAcc[target] += flowAcc[idx];
      indegree[target]--;
      if (indegree[target] === 0) {
        kahnQueue[kTail++] = target;
      }
    }
  }

  // Compute terrain slope % on rawDem (Horn 3x3) for basin mean slope metrics
  const slopePct = new Float32Array(total);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const cVal = rawDem[i];
      if (!isValidElev(cVal)) continue;
      const g = (ix: number) => (isValidElev(rawDem[ix]) ? rawDem[ix] : cVal);
      const a = g((y - 1) * width + (x - 1));
      const b = g((y - 1) * width + x);
      const c = g((y - 1) * width + (x + 1));
      const d = g(y * width + (x - 1));
      const f = g(y * width + (x + 1));
      const gg = g((y + 1) * width + (x - 1));
      const h = g((y + 1) * width + x);
      const k = g((y + 1) * width + (x + 1));
      const dzdx = (c + 2 * f + k - (a + 2 * d + gg)) / (8 * effectiveCellSizeM);
      const dzdy = (gg + 2 * h + k - (a + 2 * b + c)) / (8 * effectiveCellSizeM);
      slopePct[i] = Math.sqrt(dzdx * dzdx + dzdy * dzdy) * 100;
    }
  }

  cachedState = {
    rawDem,
    filledDem,
    flowDir,
    flowAcc,
    slopePct,
    waterMask,
    width,
    height,
    effectiveCellSizeM,
  };

  const landValidCells = Math.max(0, validCells - seaCellCount);
  const totalDrainageAreaKm2 = (landValidCells * effectiveCellSizeM * effectiveCellSizeM) / 1e6;

  // Build exact O(N) log-spaced branch count curve so the UI can provide a smooth
  // logarithmic slider, accurate branch count preview, smart presets, and safe floor.
  const { streamCurve, minSafeThresholdCells, recommendedThresholdCells } =
    buildStreamDensityCurve(
      flowDir,
      flowAcc,
      waterMask,
      width,
      height,
      maxFlowAccCells,
      effectiveCellSizeM
    );

  self.postMessage({
    type: 'preprocess_complete',
    flowAcc,
    filledDem,
    waterBodies,
    summary: {
      width,
      height,
      validCells,
      sinkCellsFilled,
      flatCellsResolved,
      maxFlowAccCells,
      effectiveCellSizeM,
      totalDrainageAreaKm2,
      seaCellCount,
      lakeCellCount,
      waterBodyCount: waterBodies.length,
      streamCurve,
      minSafeThresholdCells,
      recommendedThresholdCells,
      maxStreamLimit: MAX_STREAM_POLYLINES,
    },
  });
}

function buildStreamDensityCurve(
  flowDir: Uint8Array,
  flowAcc: Float32Array,
  waterMask: Uint8Array,
  width: number,
  height: number,
  maxFlowAccCells: number,
  effectiveCellSizeM: number
): {
  streamCurve: StreamCurvePoint[];
  minSafeThresholdCells: number;
  recommendedThresholdCells: number;
} {
  const total = width * height;
  const maxThreshold = Math.max(50, Math.floor(maxFlowAccCells * 0.75));
  const minBin = 10;
  const numBins = 128;

  const binValues: number[] = [];
  for (let b = 0; b < numBins; b++) {
    const val = Math.round(minBin * Math.pow(maxThreshold / minBin, b / (numBins - 1)));
    if (binValues.length === 0 || val > binValues[binValues.length - 1]) {
      binValues.push(val);
    }
  }
  const B = binValues.length;
  const diff = new Int32Array(B + 1);
  const maxUpAcc = new Float32Array(total);

  // Pass 1: maximum upstream land flowAcc feeding each cell
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      if (waterMask[i] === 1 || flowAcc[i] <= 0) continue;
      const k = d8DirToNeighborOffset(flowDir[i]);
      if (k < 0) continue;
      const nx = x + DX[k];
      const ny = y + DY[k];
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const ni = ny * width + nx;
      if (waterMask[ni] === 1) continue;
      if (flowAcc[i] > maxUpAcc[ni]) {
        maxUpAcc[ni] = flowAcc[i];
      }
    }
  }

  // Pass 2: each land cell i is a headwater for the exact interval (maxUpAcc[i], flowAcc[i]]
  const firstBin = binValues[0];
  for (let i = 0; i < total; i++) {
    if (waterMask[i] === 1) continue;
    const acc = flowAcc[i];
    if (acc < firstBin) continue;
    const up = maxUpAcc[i];
    if (up >= acc) continue;

    // Smallest bin index with binValues[lo] > up
    let l = 0;
    let r = B;
    while (l < r) {
      const m = (l + r) >> 1;
      if (binValues[m] > up) r = m;
      else l = m + 1;
    }
    const lo = l;

    // Largest bin index with binValues[hi] <= acc
    l = lo;
    r = B;
    while (l < r) {
      const m = (l + r) >> 1;
      if (binValues[m] <= acc) l = m + 1;
      else r = m;
    }
    const hi = l - 1;

    if (lo <= hi && lo < B) {
      diff[lo] += 1;
      diff[hi + 1] -= 1;
    }
  }

  const cellAreaKm2 = (effectiveCellSizeM * effectiveCellSizeM) / 1e6;
  const rawCurve: StreamCurvePoint[] = [];
  let running = 0;
  for (let b = 0; b < B; b++) {
    running += diff[b];
    if (running > 0 || b === B - 1) {
      rawCurve.push({
        thresholdCells: binValues[b],
        branchCount: Math.max(0, running),
        areaKm2: binValues[b] * cellAreaKm2,
      });
    }
  }

  // Deduplicate adjacent flat branchCount plateaus? Keep endpoints so interpolation is crisp
  const streamCurve: StreamCurvePoint[] = [];
  for (let i = 0; i < rawCurve.length; i++) {
    const pt = rawCurve[i];
    const prev = rawCurve[i - 1];
    const next = rawCurve[i + 1];
    if (
      i === 0 ||
      i === rawCurve.length - 1 ||
      !prev ||
      !next ||
      pt.branchCount !== prev.branchCount ||
      pt.branchCount !== next.branchCount
    ) {
      streamCurve.push(pt);
    }
  }

  // Lowest threshold that stays safely within MAX_STREAM_POLYLINES
  let minSafeThresholdCells = minBin;
  const safePt = streamCurve.find((p) => p.branchCount <= MAX_STREAM_POLYLINES);
  if (safePt) {
    minSafeThresholdCells = Math.max(minBin, safePt.thresholdCells);
  } else if (streamCurve.length > 0) {
    minSafeThresholdCells = streamCurve[streamCurve.length - 1].thresholdCells;
  }
  minSafeThresholdCells = Math.min(minSafeThresholdCells, maxThreshold);

  // Recommended default: closest to ~80 branches (ideal visual clarity on any DEM size)
  const targetDefaultBranches = 80;
  let recommendedThresholdCells = minSafeThresholdCells;
  let bestDiff = Infinity;
  for (const pt of streamCurve) {
    if (pt.thresholdCells < minSafeThresholdCells || pt.branchCount <= 0) continue;
    const d = Math.abs(Math.log(Math.max(1, pt.branchCount) / targetDefaultBranches));
    if (d < bestDiff) {
      bestDiff = d;
      recommendedThresholdCells = pt.thresholdCells;
    }
  }

  return {
    streamCurve,
    minSafeThresholdCells,
    recommendedThresholdCells,
  };
}

function d8DirToNeighborOffset(code: number): number {
  switch (code) {
    case 1: return 0;
    case 2: return 1;
    case 4: return 2;
    case 8: return 3;
    case 16: return 4;
    case 32: return 5;
    case 64: return 6;
    case 128: return 7;
    default: return -1;
  }
}

interface StreamSegmentGridRaw {
  id: string;
  label: string;
  outletIdx: number;
  outletGrid: [number, number];
  headGrid: [number, number];
  lengthM: number;
  areaKm2: number;
  peakAcc: number;
  line: Array<[number, number]>;
}

function extractStreamPolylines(
  thresholdCells: number,
  maxLines = MAX_STREAM_POLYLINES
): {
  polylines: Array<[number, number][]>;
  segments: StreamSegmentGridRaw[];
  totalFound: number;
  truncated: boolean;
} {
  if (!cachedState) return { polylines: [], segments: [], totalFound: 0, truncated: false };
  const { flowDir, flowAcc, waterMask, width, height, effectiveCellSizeM } = cachedState;
  const total = width * height;
  const cellAreaKm2 = (effectiveCellSizeM * effectiveCellSizeM) / 1e6;

  // Find stream head cells: land stream cells that have NO upstream stream neighbor
  const isStream = new Uint8Array(total);
  const hasUpstreamStream = new Uint8Array(total);

  for (let i = 0; i < total; i++) {
    if (waterMask[i] !== 1 && flowAcc[i] >= thresholdCells) {
      isStream[i] = 1;
    }
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!isStream[i]) continue;
      const k = d8DirToNeighborOffset(flowDir[i]);
      if (k >= 0) {
        const ni = (y + DY[k]) * width + (x + DX[k]);
        if (ni >= 0 && ni < total && isStream[ni]) {
          hasUpstreamStream[ni] = 1;
        }
      }
    }
  }

  const traced = new Uint8Array(total);
  const candidates: Array<{
    line: Array<[number, number]>;
    outletIdx: number;
    headIdx: number;
    lengthM: number;
    peakAcc: number;
    outletAcc: number;
  }> = [];

  for (let i = 0; i < total; i++) {
    if (!isStream[i] || hasUpstreamStream[i] || traced[i]) continue;

    const line: Array<[number, number]> = [];
    let cur = i;
    let prevLandIdx = i;
    let guard = 0;
    let lengthM = 0;
    let peakAcc = flowAcc[i] || 0;
    while (cur >= 0 && guard++ < width * height) {
      const cx = cur % width;
      const cy = (cur / width) | 0;
      line.push([cx + 0.5, cy + 0.5]);
      if (flowAcc[cur] > peakAcc) peakAcc = flowAcc[cur];

      if (traced[cur]) {
        // Reached a confluence with an already-traced stem; keep prevLandIdx so this
        // tributary's outlet delineates strictly its own sub-watershed.
        break;
      }
      traced[cur] = 1;
      prevLandIdx = cur;

      const k = d8DirToNeighborOffset(flowDir[cur]);
      if (k < 0) break;
      const nx = cx + DX[k];
      const ny = cy + DY[k];
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) break;
      const ni = ny * width + nx;
      lengthM += STEP_DIST[k] * effectiveCellSizeM;
      if (waterMask[ni] === 1) {
        // Connect cleanly to the sea shoreline pixel and terminate
        line.push([nx + 0.5, ny + 0.5]);
        break;
      }
      if (!isStream[ni]) break;
      cur = ni;
    }

    if (line.length >= 2) {
      candidates.push({
        line,
        outletIdx: prevLandIdx,
        headIdx: i,
        lengthM,
        peakAcc,
        outletAcc: flowAcc[prevLandIdx] || peakAcc,
      });
    }
  }

  const totalFound = candidates.length;
  const truncated = totalFound > maxLines;
  const sorted = [...candidates].sort((a, b) => b.outletAcc - a.outletAcc || b.peakAcc - a.peakAcc);
  const selected = truncated ? sorted.slice(0, maxLines) : sorted;

  const segments: StreamSegmentGridRaw[] = selected.map((c, idx) => {
    const ox = c.outletIdx % width;
    const oy = (c.outletIdx / width) | 0;
    const hx = c.headIdx % width;
    const hy = (c.headIdx / width) | 0;
    const simplified = simplifyGridPolyline(c.line, 0.5);
    return {
      id: `stream_${c.outletIdx}`,
      label: `Dere #${idx + 1}`,
      outletIdx: c.outletIdx,
      outletGrid: [ox + 0.5, oy + 0.5],
      headGrid: [hx + 0.5, hy + 0.5],
      lengthM: c.lengthM,
      areaKm2: c.outletAcc * cellAreaKm2,
      peakAcc: c.peakAcc,
      line: simplified,
    };
  });

  const polylines = segments.map((s) => s.line);
  return { polylines, segments, totalFound, truncated };
}

function simplifyGridPolyline(pts: Array<[number, number]>, tol: number): Array<[number, number]> {
  if (pts.length <= 2) return pts;
  const sqTol = tol * tol;

  const sqSegDist = (p: [number, number], a: [number, number], b: [number, number]) => {
    let x = a[0];
    let y = a[1];
    let dx = b[0] - x;
    let dy = b[1] - y;
    if (dx !== 0 || dy !== 0) {
      const t = ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy);
      if (t > 1) {
        x = b[0];
        y = b[1];
      } else if (t > 0) {
        x += dx * t;
        y += dy * t;
      }
    }
    dx = p[0] - x;
    dy = p[1] - y;
    return dx * dx + dy * dy;
  };

  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];

  while (stack.length > 0) {
    const [first, last] = stack.pop()!;
    let maxSq = 0;
    let idx = 0;
    for (let i = first + 1; i < last; i++) {
      const d = sqSegDist(pts[i], pts[first], pts[last]);
      if (d > maxSq) {
        maxSq = d;
        idx = i;
      }
    }
    if (maxSq > sqTol) {
      keep[idx] = 1;
      if (idx - first > 1) stack.push([first, idx]);
      if (last - idx > 1) stack.push([idx, last]);
    }
  }

  const out: Array<[number, number]> = [];
  for (let i = 0; i < pts.length; i++) {
    if (keep[i]) out.push(pts[i]);
  }
  return out;
}

/**
 * Traces exact outer polygon rings from a binary mask using directed grid pixel edges.
 */
function traceMaskPolygons(
  maskCheck: (x: number, y: number) => boolean,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): Array<[number, number][]> {
  // Map start corner key -> outgoing end corner keys
  const edges = new Map<number, number[]>();
  const stride = maxX - minX + 3;
  const keyOf = (cx: number, cy: number) => (cy - minY) * stride + (cx - minX);
  const coordOf = (key: number): [number, number] => {
    const ry = (key / stride) | 0;
    const rx = key - ry * stride;
    return [rx + minX, ry + minY];
  };

  const addEdge = (x1: number, y1: number, x2: number, y2: number) => {
    const k1 = keyOf(x1, y1);
    const k2 = keyOf(x2, y2);
    const list = edges.get(k1);
    if (list) list.push(k2);
    else edges.set(k1, [k2]);
  };

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (!maskCheck(x, y)) continue;
      if (!maskCheck(x, y - 1)) addEdge(x, y, x + 1, y);
      if (!maskCheck(x + 1, y)) addEdge(x + 1, y, x + 1, y + 1);
      if (!maskCheck(x, y + 1)) addEdge(x + 1, y + 1, x, y + 1);
      if (!maskCheck(x - 1, y)) addEdge(x, y + 1, x, y);
    }
  }

  const loops: Array<[number, number][]> = [];

  for (const [startKey] of edges) {
    while (true) {
      const outs = edges.get(startKey);
      if (!outs || outs.length === 0) break;

      const loop: Array<[number, number]> = [];
      let curKey = startKey;
      let prevCoord: [number, number] | null = null;
      let guard = 0;

      while (guard++ < 2000000) {
        const nextList = edges.get(curKey);
        if (!nextList || nextList.length === 0) break;

        let nextKey: number;
        if (nextList.length === 1 || !prevCoord) {
          nextKey = nextList.pop()!;
        } else {
          // Turn right preference at touching diagonal corners so outer rings never self-cross
          const [cx, cy] = coordOf(curKey);
          const vx = cx - prevCoord[0];
          const vy = cy - prevCoord[1];
          let bestIdx = 0;
          let bestTurn = -Infinity;
          for (let i = 0; i < nextList.length; i++) {
            const [nx, ny] = coordOf(nextList[i]);
            const ux = nx - cx;
            const uy = ny - cy;
            const cross = vx * uy - vy * ux;
            const dot = vx * ux + vy * uy;
            const angleScore = cross !== 0 ? cross : dot;
            if (angleScore > bestTurn) {
              bestTurn = angleScore;
              bestIdx = i;
            }
          }
          nextKey = nextList.splice(bestIdx, 1)[0];
        }

        const c = coordOf(curKey);
        loop.push(c);
        prevCoord = c;
        curKey = nextKey;
        if (curKey === startKey) break;
      }

      if (loop.length >= 4) {
        // Compute signed shoelace area (CW in grid y-down = positive outer boundary)
        let signedArea = 0;
        for (let i = 0; i < loop.length; i++) {
          const [x1, y1] = loop[i];
          const [x2, y2] = loop[(i + 1) % loop.length];
          signedArea += x1 * y2 - x2 * y1;
        }
        // Keep outer polygons (positive signed area in clockwise y-down grid)
        if (signedArea > 0) {
          // Remove strictly collinear points first, then light smoothing
          const nonCollinear: Array<[number, number]> = [];
          for (let i = 0; i < loop.length; i++) {
            const prev = loop[(i - 1 + loop.length) % loop.length];
            const cur = loop[i];
            const next = loop[(i + 1) % loop.length];
            const dx1 = cur[0] - prev[0];
            const dy1 = cur[1] - prev[1];
            const dx2 = next[0] - cur[0];
            const dy2 = next[1] - cur[1];
            if (dx1 * dy2 !== dy1 * dx2) {
              nonCollinear.push(cur);
            }
          }
          const simplified =
            nonCollinear.length > 6 ? simplifyGridPolyline([...nonCollinear, nonCollinear[0]], 0.75) : nonCollinear;
          if (simplified.length >= 3) {
            loops.push(simplified);
          }
        }
      }
    }
  }

  return loops;
}

function buildReverseAdjacency(flowDir: Uint8Array, width: number, height: number) {
  const total = width * height;
  const childCount = new Uint8Array(total);
  const childMask = new Uint8Array(total); // Bit i (0..7) means neighbor k flows INTO this cell!

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const k = d8DirToNeighborOffset(flowDir[idx]);
      if (k < 0) continue;
      const nx = x + DX[k];
      const ny = y + DY[k];
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const ni = ny * width + nx;
      // Store opposite direction bit on receiver ni: neighbor at (k+4)%8 flows into ni
      const revK = (k + 4) & 7;
      childMask[ni] |= 1 << revK;
      childCount[ni]++;
    }
  }
  return { childMask, childCount };
}

function classifyWatershedStreams(
  ownerGrid: Uint8Array | Int32Array,
  ownerVal: number,
  outletIdx: number,
  childMask: Uint8Array,
  thresholdCells: number,
  minX = 0,
  minY = 0,
  maxXArg?: number,
  maxYArg?: number,
  maxTributaries = MAX_STREAM_POLYLINES
): {
  mainStreamsGrid: Array<[number, number][]>;
  tributaryStreamsGrid: Array<[number, number][]>;
  totalTributaries: number;
  truncated: boolean;
} {
  if (!cachedState) {
    return { mainStreamsGrid: [], tributaryStreamsGrid: [], totalTributaries: 0, truncated: false };
  }
  const { flowDir, flowAcc, waterMask, width, height } = cachedState;
  const maxX = maxXArg !== undefined ? maxXArg : width - 1;
  const maxY = maxYArg !== undefined ? maxYArg : height - 1;
  const boxW = Math.max(1, maxX - minX + 1);
  const boxH = Math.max(1, maxY - minY + 1);
  const boxTotal = boxW * boxH;

  const outletAcc = flowAcc[outletIdx] || 1;
  const effThresh =
    thresholdCells > outletAcc * 0.45
      ? Math.max(3, Math.floor(outletAcc * 0.12))
      : Math.max(2, thresholdCells);

  const isWsStream = new Uint8Array(boxTotal);
  for (let y = minY; y <= maxY; y++) {
    const rowGlobal = y * width;
    const rowLocal = (y - minY) * boxW;
    for (let x = minX; x <= maxX; x++) {
      const gi = rowGlobal + x;
      if (ownerGrid[gi] === ownerVal && waterMask[gi] !== 1 && flowAcc[gi] >= effThresh) {
        isWsStream[rowLocal + (x - minX)] = 1;
      }
    }
  }
  const outX = outletIdx % width;
  const outY = (outletIdx / width) | 0;
  if (outX >= minX && outX <= maxX && outY >= minY && outY <= maxY) {
    isWsStream[(outY - minY) * boxW + (outX - minX)] = 1;
  }

  // 1. Trace Main Stem (Ana Dere) upstream from outlet picking highest flowAcc child at each confluence
  const isMainStem = new Uint8Array(boxTotal);
  const mainPtsReversed: Array<[number, number]> = [];
  let cur = outletIdx;
  let guard = 0;

  while (cur >= 0 && guard++ < boxTotal) {
    const cx = cur % width;
    const cy = (cur / width) | 0;
    if (cx < minX || cx > maxX || cy < minY || cy > maxY) break;
    const cLocal = (cy - minY) * boxW + (cx - minX);
    isMainStem[cLocal] = 1;
    mainPtsReversed.push([cx + 0.5, cy + 0.5]);

    const cm = childMask[cur];
    let bestChild = -1;
    let bestAcc = -1;

    for (let revK = 0; revK < 8; revK++) {
      if ((cm & (1 << revK)) === 0) continue;
      const nx = cx + DX[revK];
      const ny = cy + DY[revK];
      if (nx < minX || nx > maxX || ny < minY || ny > maxY) continue;
      const nLocal = (ny - minY) * boxW + (nx - minX);
      const ni = ny * width + nx;
      if (isWsStream[nLocal] && !isMainStem[nLocal] && flowAcc[ni] > bestAcc) {
        bestAcc = flowAcc[ni];
        bestChild = ni;
      }
    }

    if (bestChild < 0) break;
    cur = bestChild;
  }

  const mainPts = mainPtsReversed.reverse();
  const mainStreamsGrid: Array<[number, number][]> =
    mainPts.length >= 2 ? [simplifyGridPolyline(mainPts, 0.35)] : [];

  // 2. Trace Tributaries (Yan Dereler) strictly inside watershed and connecting to Ana Dere
  const isTrib = new Uint8Array(boxTotal);
  const hasUpstreamTrib = new Uint8Array(boxTotal);

  for (let li = 0; li < boxTotal; li++) {
    if (isWsStream[li] === 1 && isMainStem[li] === 0) {
      isTrib[li] = 1;
    }
  }

  for (let y = minY; y <= maxY; y++) {
    const rowGlobal = y * width;
    const rowLocal = (y - minY) * boxW;
    for (let x = minX; x <= maxX; x++) {
      const li = rowLocal + (x - minX);
      if (!isTrib[li]) continue;
      const k = d8DirToNeighborOffset(flowDir[rowGlobal + x]);
      if (k >= 0) {
        const nx = x + DX[k];
        const ny = y + DY[k];
        if (nx >= minX && nx <= maxX && ny >= minY && ny <= maxY) {
          const nLi = (ny - minY) * boxW + (nx - minX);
          if (isTrib[nLi]) {
            hasUpstreamTrib[nLi] = 1;
          }
        }
      }
    }
  }

  const tracedTrib = new Uint8Array(boxTotal);
  const candidates: Array<{ line: Array<[number, number]>; peakAcc: number }> = [];

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const startLi = (y - minY) * boxW + (x - minX);
      if (!isTrib[startLi] || hasUpstreamTrib[startLi] || tracedTrib[startLi]) continue;

      const line: Array<[number, number]> = [];
      let tCur = y * width + x;
      let tGuard = 0;
      let peakAcc = flowAcc[tCur] || 0;
      while (tCur >= 0 && tGuard++ < boxTotal) {
        const cx = tCur % width;
        const cy = (tCur / width) | 0;
        if (cx < minX || cx > maxX || cy < minY || cy > maxY) break;
        const cLi = (cy - minY) * boxW + (cx - minX);
        line.push([cx + 0.5, cy + 0.5]);
        if (flowAcc[tCur] > peakAcc) peakAcc = flowAcc[tCur];

        if (isMainStem[cLi] || tracedTrib[cLi]) break;
        tracedTrib[cLi] = 1;

        const k = d8DirToNeighborOffset(flowDir[tCur]);
        if (k < 0) break;
        const nx = cx + DX[k];
        const ny = cy + DY[k];
        if (nx < minX || nx > maxX || ny < minY || ny > maxY) break;
        const ni = ny * width + nx;
        const nLi = (ny - minY) * boxW + (nx - minX);
        if (ownerGrid[ni] !== ownerVal || !isWsStream[nLi]) break;
        tCur = ni;
      }

      if (line.length >= 2) {
        candidates.push({ line, peakAcc });
      }
    }
  }

  const totalTributaries = candidates.length;
  const truncated = totalTributaries > maxTributaries;
  const selected = truncated
    ? [...candidates].sort((a, b) => b.peakAcc - a.peakAcc).slice(0, maxTributaries)
    : candidates;
  const tributaryStreamsGrid = selected.map((c) => simplifyGridPolyline(c.line, 0.35));

  return { mainStreamsGrid, tributaryStreamsGrid, totalTributaries, truncated };
}

function rasterizePolygonGrid(width: number, height: number, polygon: Array<[number, number]>): Uint8Array {
  const mask = new Uint8Array(width * height);
  if (polygon.length < 3) return mask;

  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < polygon.length; i++) {
    if (polygon[i][1] < minY) minY = polygon[i][1];
    if (polygon[i][1] > maxY) maxY = polygon[i][1];
  }

  const startY = Math.max(0, Math.floor(minY));
  const endY = Math.min(height - 1, Math.ceil(maxY));
  const numEdges = polygon.length;

  for (let y = startY; y <= endY; y++) {
    const py = y + 0.5;
    const intersections: number[] = [];
    for (let i = 0; i < numEdges; i++) {
      const [x1, y1] = polygon[i];
      const [x2, y2] = polygon[(i + 1) % numEdges];
      if ((y1 <= py && y2 > py) || (y2 <= py && y1 > py)) {
        intersections.push(x1 + ((py - y1) * (x2 - x1)) / (y2 - y1));
      }
    }
    intersections.sort((a, b) => a - b);
    for (let j = 0; j < intersections.length - 1; j += 2) {
      const xStart = Math.max(0, Math.floor(intersections[j]));
      const xEnd = Math.min(width - 1, Math.floor(intersections[j + 1]));
      for (let x = xStart; x <= xEnd; x++) {
        mask[y * width + x] = 1;
      }
    }
  }

  return mask;
}

function findOutletForCell(idx: number, flowDir: Uint8Array, width: number, height: number): number {
  let cur = idx;
  let guard = 0;
  const maxSteps = width * height;
  while (guard++ < maxSteps) {
    const k = d8DirToNeighborOffset(flowDir[cur]);
    if (k < 0) return cur;
    const cx = cur % width;
    const cy = (cur / width) | 0;
    const nx = cx + DX[k];
    const ny = cy + DY[k];
    if (nx < 0 || nx >= width || ny < 0 || ny >= height) return cur;
    cur = ny * width + nx;
  }
  return cur;
}

function analyzeSingleWatershedFromOutlet(
  outletIdx: number,
  childMask: Uint8Array,
  id: string,
  label: string,
  color: string,
  thresholdCells = 100,
  clickedX?: number,
  clickedY?: number,
  maxTributaries = MAX_STREAM_POLYLINES
) {
  if (!cachedState) return null;
  const { rawDem, filledDem, flowDir, slopePct, waterMask, width, height, effectiveCellSizeM } = cachedState;
  const total = width * height;

  const mask = new Uint8Array(total);
  const distToOutletM = new Float32Array(total);
  const queue = new Int32Array(total);
  let qHead = 0;
  let qTail = 0;

  mask[outletIdx] = 1;
  distToOutletM[outletIdx] = 0;
  queue[qTail++] = outletIdx;

  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  let cellCount = 0;
  let minElevM = Infinity;
  let maxElevM = -Infinity;
  let sumElev = 0;
  let sumSlope = 0;
  let slopeCount = 0;
  let touchesBoundary = false;

  let maxPathDistM = 0;
  let headCellIdx = outletIdx;

  while (qHead < qTail) {
    const idx = queue[qHead++];
    const x = idx % width;
    const y = (idx / width) | 0;

    cellCount++;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;

    const elev = rawDem[idx];
    if (isValidElev(elev)) {
      if (elev < minElevM) minElevM = elev;
      if (elev > maxElevM) maxElevM = elev;
      sumElev += elev;
    }
    if (slopePct[idx] > 0) {
      sumSlope += slopePct[idx];
      slopeCount++;
    }

    if (distToOutletM[idx] > maxPathDistM) {
      maxPathDistM = distToOutletM[idx];
      headCellIdx = idx;
    }

    // Check if watershed reaches DEM boundary or NoData void (excluding pour point itself)
    if (idx !== outletIdx) {
      if (x === 0 || x === width - 1 || y === 0 || y === height - 1) {
        touchesBoundary = true;
      } else {
        for (let k = 0; k < 8; k++) {
          const ni = (y + DY[k]) * width + (x + DX[k]);
          if (!isValidElev(rawDem[ni])) {
            touchesBoundary = true;
            break;
          }
        }
      }
    }

    const cm = childMask[idx];
    if (cm === 0) continue;

    for (let revK = 0; revK < 8; revK++) {
      if ((cm & (1 << revK)) === 0) continue;
      const nx = x + DX[revK];
      const ny = y + DY[revK];
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const ni = ny * width + nx;
      if (mask[ni] || waterMask[ni] === 1) continue;

      mask[ni] = 1;
      distToOutletM[ni] = distToOutletM[idx] + STEP_DIST[revK] * effectiveCellSizeM;
      queue[qTail++] = ni;
    }
  }

  // Trace longest flow path downstream from headCellIdx to outletIdx
  const longestPathGrid: Array<[number, number]> = [];
  let cur = headCellIdx;
  let guard = 0;
  while (cur >= 0 && guard++ < cellCount + 10) {
    const cx = cur % width;
    const cy = (cur / width) | 0;
    longestPathGrid.push([cx + 0.5, cy + 0.5]);
    if (cur === outletIdx) break;
    const k = d8DirToNeighborOffset(flowDir[cur]);
    if (k < 0) break;
    const nx = cx + DX[k];
    const ny = cy + DY[k];
    if (nx < 0 || nx >= width || ny < 0 || ny >= height) break;
    cur = ny * width + nx;
  }

  const polygonsGrid = traceMaskPolygons(
    (x, y) => x >= 0 && x < width && y >= 0 && y < height && mask[y * width + x] === 1,
    minX,
    minY,
    maxX,
    maxY
  );

  const areaM2 = cellCount * effectiveCellSizeM * effectiveCellSizeM;
  const pourElevM = isValidElev(rawDem[outletIdx]) ? rawDem[outletIdx] : filledDem[outletIdx];
  const headElevM = isValidElev(rawDem[headCellIdx]) ? rawDem[headCellIdx] : filledDem[headCellIdx];
  const longestPathM = Math.max(effectiveCellSizeM, maxPathDistM);
  const elevationDropM = Math.max(0, headElevM - pourElevM);

  const snapX = outletIdx % width;
  const snapY = (outletIdx / width) | 0;
  const snapDistanceM =
    clickedX !== undefined && clickedY !== undefined
      ? Math.hypot(snapX - clickedX, snapY - clickedY) * effectiveCellSizeM
      : undefined;

  const { mainStreamsGrid, tributaryStreamsGrid, totalTributaries, truncated } =
    classifyWatershedStreams(
      mask,
      1,
      outletIdx,
      childMask,
      thresholdCells,
      minX,
      minY,
      maxX,
      maxY,
      maxTributaries
    );

  return {
    mask,
    outletIdx,
    bounds: { minX, minY, maxX, maxY },
    streamTotalFound: mainStreamsGrid.length + totalTributaries,
    streamTruncated: truncated,
    watershed: {
      id,
      label,
      color,
      cellCount,
      areaM2,
      areaHa: areaM2 / 10000,
      areaKm2: areaM2 / 1e6,
      minElevM: minElevM === Infinity ? 0 : minElevM,
      maxElevM: maxElevM === -Infinity ? 0 : maxElevM,
      meanElevM: cellCount > 0 ? sumElev / cellCount : 0,
      meanSlopePct: slopeCount > 0 ? sumSlope / slopeCount : 0,
      pourElevM,
      longestPathM,
      elevationDropM,
      thalwegSlopeRatio: elevationDropM / longestPathM,
      thalwegSlopePct: (elevationDropM / longestPathM) * 100,
      touchesBoundary,
      polygonsGrid,
      longestPathGrid: simplifyGridPolyline(longestPathGrid, 0.4),
      mainStreamsGrid,
      tributaryStreamsGrid,
      pourGrid: [snapX + 0.5, snapY + 0.5] as [number, number],
      clickedGrid:
        clickedX !== undefined && clickedY !== undefined
          ? ([clickedX + 0.5, clickedY + 0.5] as [number, number])
          : undefined,
      snapDistanceM,
    },
  };
}

self.onmessage = function (e: MessageEvent) {
  const msg = e.data;
  try {
    if (msg.type === 'preprocess') {
      computePreprocess(
        msg.dem,
        msg.width,
        msg.height,
        msg.effectiveCellSizeM,
        msg.burnPolylinesGrid,
        msg.burnDepthM
      );
      return;
    }

    if (msg.type === 'extract_streams') {
      const thresh = Math.max(2, Number(msg.thresholdCells) || 100);
      const includeGlobalStreams = Boolean(msg.includeGlobalStreams);
      if (
        !includeGlobalStreams &&
        cachedState &&
        cachedState.basinOwner &&
        cachedState.activeChildMask &&
        cachedState.tracedBasins &&
        cachedState.tracedBasins.length > 0
      ) {
        const basinCount = cachedState.tracedBasins.length;
        const perBasinCap = Math.max(15, Math.floor(MAX_STREAM_POLYLINES / Math.max(1, basinCount)));
        const streamsById: Record<
          string,
          {
            mainStreamsGrid: Array<[number, number][]>;
            tributaryStreamsGrid: Array<[number, number][]>;
          }
        > = {};
        let totalFound = 0;
        let truncated = false;
        for (let bIdx = 0; bIdx < basinCount; bIdx++) {
          const tb = cachedState.tracedBasins[bIdx];
          const res = classifyWatershedStreams(
            cachedState.basinOwner,
            bIdx,
            tb.outletIdx,
            cachedState.activeChildMask,
            thresh,
            tb.minX,
            tb.minY,
            tb.maxX,
            tb.maxY,
            basinCount === 1 ? MAX_STREAM_POLYLINES : perBasinCap
          );
          totalFound += res.mainStreamsGrid.length + res.totalTributaries;
          if (res.truncated) truncated = true;
          streamsById[tb.id] = {
            mainStreamsGrid: res.mainStreamsGrid,
            tributaryStreamsGrid: res.tributaryStreamsGrid,
          };
        }
        self.postMessage({
          type: 'watershed_streams_extracted',
          streamsById,
          totalFound,
          truncated,
        });
        return;
      }

      const { polylines, segments, totalFound, truncated } = extractStreamPolylines(
        thresh,
        MAX_STREAM_POLYLINES
      );
      self.postMessage({
        type: 'streams_extracted',
        streamPolylinesGrid: polylines,
        streamSegmentsGrid: segments,
        totalFound,
        truncated,
      });
      return;
    }

    if (msg.type === 'trace_streams') {
      if (!cachedState) throw new Error('Ön işleme verisi bulunamadı.');
      const { rawDem, flowDir, width, height } = cachedState;
      const total = width * height;
      const thresh = Math.max(2, Number(msg.thresholdCells) || 100);
      const inputs: Array<{ id: string; label: string; outletIdx: number }> = Array.isArray(msg.streams)
        ? msg.streams
        : [];
      if (inputs.length === 0) {
        self.postMessage({
          type: 'streams_traced',
          basins: [],
          streamTotalFound: 0,
          streamTruncated: false,
        });
        return;
      }

      const { childMask } = buildReverseAdjacency(flowDir, width, height);
      const perBasinCap = Math.max(25, Math.floor(MAX_STREAM_POLYLINES / Math.max(1, inputs.length)));
      const tracedResults: NonNullable<ReturnType<typeof analyzeSingleWatershedFromOutlet>>[] = [];
      let streamTotalFound = 0;
      let streamTruncated = false;

      for (let idx = 0; idx < inputs.length; idx++) {
        const s = inputs[idx];
        const outIdx = Math.floor(Number(s.outletIdx));
        if (!Number.isFinite(outIdx) || outIdx < 0 || outIdx >= total) continue;
        if (!isValidElev(rawDem[outIdx])) continue;

        const res = analyzeSingleWatershedFromOutlet(
          outIdx,
          childMask,
          s.id || `ws_stream_${outIdx}`,
          s.label ? `${s.label} Havzası` : `Dere #${idx + 1} Havzası`,
          BASIN_PALETTE[idx % BASIN_PALETTE.length],
          thresh,
          undefined,
          undefined,
          inputs.length === 1 ? MAX_STREAM_POLYLINES : perBasinCap
        );
        if (res) {
          streamTotalFound += res.streamTotalFound;
          if (res.streamTruncated) streamTruncated = true;
          tracedResults.push(res);
        }
      }

      // Draw/own largest basins first so smaller nested sub-watersheds stay intact on top
      const ordered = [...tracedResults].sort((a, b) => b.watershed.cellCount - a.watershed.cellCount);
      const ownerGrid = new Int32Array(total);
      ownerGrid.fill(-1);
      const tracedBasins: Array<{
        id: string;
        outletIdx: number;
        minX: number;
        minY: number;
        maxX: number;
        maxY: number;
      }> = [];

      for (let bIdx = 0; bIdx < ordered.length; bIdx++) {
        const res = ordered[bIdx];
        for (let y = res.bounds.minY; y <= res.bounds.maxY; y++) {
          const row = y * width;
          for (let x = res.bounds.minX; x <= res.bounds.maxX; x++) {
            const gi = row + x;
            if (res.mask[gi] === 1) ownerGrid[gi] = bIdx;
          }
        }
        tracedBasins.push({
          id: res.watershed.id,
          outletIdx: res.outletIdx,
          ...res.bounds,
        });
      }

      cachedState.basinOwner = ownerGrid;
      cachedState.tracedBasins = tracedBasins;
      cachedState.activeChildMask = childMask;

      self.postMessage({
        type: 'streams_traced',
        basins: ordered.map((r) => r.watershed),
        streamTotalFound,
        streamTruncated,
      });
      return;
    }

    if (msg.type === 'trace_watershed') {
      if (!cachedState) throw new Error('Ön işleme verisi bulunamadı.');
      const { rawDem, flowDir, flowAcc, waterMask, width, height, effectiveCellSizeM } = cachedState;
      const cx = Math.max(0, Math.min(width - 1, Math.floor(msg.clickX)));
      const cy = Math.max(0, Math.min(height - 1, Math.floor(msg.clickY)));

      if (!isValidElev(rawDem[cy * width + cx])) {
        throw new Error('Seçilen nokta DEM geçerli veri alanı dışında (NoData).');
      }

      // Snap Pour Point within radius, avoiding open sea cells without river inflow
      const radiusCells = Math.max(0, Math.round(msg.snapRadiusM / effectiveCellSizeM));
      let bestIdx = cy * width + cx;
      let bestAcc = waterMask[bestIdx] === 1 && flowAcc[bestIdx] <= 1 ? -1 : flowAcc[bestIdx];

      for (let dy = -radiusCells; dy <= radiusCells; dy++) {
        for (let dx = -radiusCells; dx <= radiusCells; dx++) {
          if (dx * dx + dy * dy > radiusCells * radiusCells) continue;
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const ni = ny * width + nx;
          if (!isValidElev(rawDem[ni])) continue;
          if (waterMask[ni] === 1 && flowAcc[ni] <= 1) continue;
          if (flowAcc[ni] > bestAcc) {
            bestAcc = flowAcc[ni];
            bestIdx = ni;
          }
        }
      }

      if (bestAcc < 0 || (waterMask[bestIdx] === 1 && flowAcc[bestIdx] <= 1)) {
        throw new Error(
          'Seçilen nokta deniz yüzeyi üzerinde. Lütfen kara üzerindeki bir akarsuyu ya da kıyı çıkış noktasını seçin.'
        );
      }

      const { childMask } = buildReverseAdjacency(flowDir, width, height);
      const wsId = `ws_${Date.now()}`;
      const result = analyzeSingleWatershedFromOutlet(
        bestIdx,
        childMask,
        wsId,
        'Seçili Havza',
        '#059669',
        Number(msg.thresholdCells) || 100,
        cx,
        cy
      );

      if (result) {
        const owner = new Int32Array(width * height);
        owner.fill(-1);
        for (let y = result.bounds.minY; y <= result.bounds.maxY; y++) {
          const row = y * width;
          for (let x = result.bounds.minX; x <= result.bounds.maxX; x++) {
            const gi = row + x;
            if (result.mask[gi] === 1) owner[gi] = 0;
          }
        }
        cachedState.basinOwner = owner;
        cachedState.tracedBasins = [
          {
            id: wsId,
            outletIdx: result.outletIdx,
            ...result.bounds,
          },
        ];
        cachedState.activeChildMask = childMask;
      }

      self.postMessage({
        type: 'watershed_traced',
        watershed: result?.watershed ?? null,
        streamTotalFound: result?.streamTotalFound ?? 0,
        streamTruncated: result?.streamTruncated ?? false,
      });
      return;
    }

    if (msg.type === 'trace_basins') {
      if (!cachedState) throw new Error('Ön işleme verisi bulunamadı.');
      const { rawDem, flowDir, flowAcc, waterMask, width, height, effectiveCellSizeM } = cachedState;
      const total = width * height;
      const thresh = Number(msg.thresholdCells) || 100;
      const { childMask } = buildReverseAdjacency(flowDir, width, height);

      // Identify outlets intersecting the study area (if supplied) so they are prioritized & never dropped,
      // while still delineating ALL watersheds across the DEM.
      const studyPolygonGrid: Array<[number, number]> | undefined = msg.studyPolygonGrid;
      const studyLineGrid: Array<[number, number]> | undefined = msg.studyLineGrid;
      const studyPointGrid: [number, number] | undefined = msg.studyPointGrid;
      const studyOutletCounts = new Map<number, number>();

      if (studyPolygonGrid && studyPolygonGrid.length >= 3) {
        const polyMask = rasterizePolygonGrid(width, height, studyPolygonGrid);
        for (let i = 0; i < total; i++) {
          if (polyMask[i] !== 1 || !isValidElev(rawDem[i]) || waterMask[i] === 1) continue;
          const outIdx = findOutletForCell(i, flowDir, width, height);
          studyOutletCounts.set(outIdx, (studyOutletCounts.get(outIdx) || 0) + 1);
        }
      }
      if (studyLineGrid && studyLineGrid.length >= 2) {
        for (let sIdx = 0; sIdx < studyLineGrid.length - 1; sIdx++) {
          const [x0, y0] = studyLineGrid[sIdx];
          const [x1, y1] = studyLineGrid[sIdx + 1];
          const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
          for (let s = 0; s <= steps; s++) {
            const t = s / steps;
            const px = Math.max(0, Math.min(width - 1, Math.floor(x0 + (x1 - x0) * t)));
            const py = Math.max(0, Math.min(height - 1, Math.floor(y0 + (y1 - y0) * t)));
            const pIdx = py * width + px;
            if (!isValidElev(rawDem[pIdx]) || (waterMask[pIdx] === 1 && flowAcc[pIdx] <= 1)) continue;
            const outIdx = findOutletForCell(pIdx, flowDir, width, height);
            studyOutletCounts.set(outIdx, (studyOutletCounts.get(outIdx) || 0) + 1);
          }
        }
      }
      if (studyPointGrid) {
        const px = Math.max(0, Math.min(width - 1, Math.floor(studyPointGrid[0])));
        const py = Math.max(0, Math.min(height - 1, Math.floor(studyPointGrid[1])));
        const pIdx = py * width + px;
        if (isValidElev(rawDem[pIdx]) && (waterMask[pIdx] !== 1 || flowAcc[pIdx] > 1)) {
          const outIdx = findOutletForCell(pIdx, flowDir, width, height);
          studyOutletCounts.set(outIdx, (studyOutletCounts.get(outIdx) || 0) + 1);
        }
      }

      const minAreaKm2 = Math.max(0, Number(msg.minAreaKm2) || 0.05);
      const minCells = Math.max(4, Math.round((minAreaKm2 * 1e6) / (effectiveCellSizeM * effectiveCellSizeM)));

      const outlets: Array<{ idx: number; acc: number; studyOverlap: number }> = [];
      const seenOutlets = new Set<number>();

      for (let i = 0; i < total; i++) {
        if (isValidElev(rawDem[i]) && flowDir[i] === 0 && flowAcc[i] >= minCells) {
          seenOutlets.add(i);
          outlets.push({
            idx: i,
            acc: flowAcc[i],
            studyOverlap: studyOutletCounts.get(i) || 0,
          });
        }
      }

      // Guarantee any outlet touching the study area is included even if below minCells
      for (const [outIdx, overlap] of studyOutletCounts.entries()) {
        if (seenOutlets.has(outIdx)) continue;
        if (!isValidElev(rawDem[outIdx])) continue;
        if (waterMask[outIdx] === 1 && flowAcc[outIdx] <= 1) continue;
        if (flowAcc[outIdx] < 3) continue;
        seenOutlets.add(outIdx);
        outlets.push({
          idx: outIdx,
          acc: flowAcc[outIdx],
          studyOverlap: overlap,
        });
      }

      outlets.sort((a, b) => {
        const aIn = a.studyOverlap > 0 ? 1 : 0;
        const bIn = b.studyOverlap > 0 ? 1 : 0;
        if (aIn !== bIn) return bIn - aIn;
        if (aIn && bIn && a.studyOverlap !== b.studyOverlap) {
          return b.studyOverlap - a.studyOverlap;
        }
        return b.acc - a.acc;
      });

      const topOutlets = outlets.slice(0, 60);
      const basins: any[] = [];
      const ownerGrid = new Int32Array(total);
      ownerGrid.fill(-1);
      const tracedBasins: Array<{
        id: string;
        outletIdx: number;
        minX: number;
        minY: number;
        maxX: number;
        maxY: number;
      }> = [];

      const studyTotal = outlets.filter((o) => o.studyOverlap > 0).length;
      const perBasinCap = Math.max(15, Math.floor(MAX_STREAM_POLYLINES / Math.max(1, topOutlets.length)));
      let studyCounter = 0;
      let otherCounter = 0;
      let streamTotalFound = 0;
      let streamTruncated = false;

      for (let idx = 0; idx < topOutlets.length; idx++) {
        const item = topOutlets[idx];
        const isStudyBasin = item.studyOverlap > 0;
        const label = isStudyBasin
          ? studyTotal === 1
            ? 'Çalışma Alanı Havzası'
            : `Çalışma Havzası ${++studyCounter}`
          : `Alt Havza ${++otherCounter}`;
        const basinId = `basin_${idx + 1}`;
        const res = analyzeSingleWatershedFromOutlet(
          item.idx,
          childMask,
          basinId,
          label,
          BASIN_PALETTE[idx % BASIN_PALETTE.length],
          thresh,
          undefined,
          undefined,
          topOutlets.length === 1 ? MAX_STREAM_POLYLINES : perBasinCap
        );
        if (res && (res.watershed.cellCount >= minCells || isStudyBasin)) {
          const bOwnerIdx = basins.length;
          for (let y = res.bounds.minY; y <= res.bounds.maxY; y++) {
            const row = y * width;
            for (let x = res.bounds.minX; x <= res.bounds.maxX; x++) {
              const gi = row + x;
              if (res.mask[gi] === 1) ownerGrid[gi] = bOwnerIdx;
            }
          }
          tracedBasins.push({
            id: basinId,
            outletIdx: res.outletIdx,
            ...res.bounds,
          });
          streamTotalFound += res.streamTotalFound;
          if (res.streamTruncated) streamTruncated = true;
          basins.push(res.watershed);
        }
      }

      cachedState.basinOwner = ownerGrid;
      cachedState.tracedBasins = tracedBasins;
      cachedState.activeChildMask = childMask;

      self.postMessage({
        type: 'basins_traced',
        basins,
        totalOutletsFound: outlets.length,
        filteredByStudyArea: false,
        streamTotalFound,
        streamTruncated,
      });
      return;
    }

    if (msg.type === 'simulate_reservoir') {
      if (!cachedState) throw new Error('Ön işleme verisi bulunamadı.');
      const watershedId = String(msg.watershedId || '');
      const damHeightM = Math.max(0.5, Math.min(500, Number(msg.damHeightM) || 20));
      const tracedBasins = cachedState.tracedBasins;
      if (!tracedBasins || tracedBasins.length === 0) {
        throw new Error('Önce bir havza veya dere alt havzası belirleyin.');
      }

      const bIdx = tracedBasins.findIndex((tb) => tb.id === watershedId);
      const targetIdx = bIdx >= 0 ? bIdx : 0;
      const tb = tracedBasins[targetIdx];
      const { rawDem, filledDem, flowDir, flowAcc, waterMask, width, height, effectiveCellSizeM } =
        cachedState;
      const total = width * height;
      const outletIdx = tb.outletIdx;
      const outX = outletIdx % width;
      const outY = (outletIdx / width) | 0;

      const getElev = (idx: number): number => {
        const rv = rawDem[idx];
        if (isValidElev(rv)) return rv;
        const fv = filledDem[idx];
        return isValidElev(fv) ? fv : NaN;
      };

      const baseElevM = getElev(outletIdx);
      if (Number.isNaN(baseElevM)) {
        throw new Error('Çıkış noktasında geçerli kot verisi bulunamadı.');
      }
      const crestElevM = baseElevM + damHeightM;

      // Bilinear elevation sampler on rawDem/filledDem (continuous grid coords where cell center is ix+0.5, iy+0.5)
      const sampleElevBilinear = (gx: number, gy: number): number => {
        const fx = gx - 0.5;
        const fy = gy - 0.5;
        const x0 = Math.max(0, Math.min(width - 1, Math.floor(fx)));
        const y0 = Math.max(0, Math.min(height - 1, Math.floor(fy)));
        const x1 = Math.min(width - 1, x0 + 1);
        const y1 = Math.min(height - 1, y0 + 1);
        const tx = Math.max(0, Math.min(1, fx - x0));
        const ty = Math.max(0, Math.min(1, fy - y0));

        const e00 = getElev(y0 * width + x0);
        const e10 = getElev(y0 * width + x1);
        const e01 = getElev(y1 * width + x0);
        const e11 = getElev(y1 * width + x1);

        if (Number.isNaN(e00) || Number.isNaN(e10) || Number.isNaN(e01) || Number.isNaN(e11)) {
          const ix = Math.max(0, Math.min(width - 1, Math.round(fx)));
          const iy = Math.max(0, Math.min(height - 1, Math.round(fy)));
          return getElev(iy * width + ix);
        }
        const top = e00 + (e10 - e00) * tx;
        const bot = e01 + (e11 - e01) * tx;
        return top + (bot - top) * ty;
      };

      // 1. Rebuild exact upstream watershed mask directly from flowDir/childMask
      // (immune to nested/overlapping basinOwner overwrites in Dere Bazlı mode!)
      const activeChildMask =
        cachedState.activeChildMask || buildReverseAdjacency(flowDir, width, height).childMask;
      const wsMask = new Uint8Array(total);
      const wsQueue = new Int32Array(total);
      let wsHead = 0;
      let wsTail = 0;
      wsMask[outletIdx] = 1;
      wsQueue[wsTail++] = outletIdx;
      while (wsHead < wsTail) {
        const cur = wsQueue[wsHead++];
        const cx = cur % width;
        const cy = (cur / width) | 0;
        const cm = activeChildMask[cur];
        if (cm === 0) continue;
        for (let revK = 0; revK < 8; revK++) {
          if ((cm & (1 << revK)) === 0) continue;
          const nx = cx + DX[revK];
          const ny = cy + DY[revK];
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const ni = ny * width + nx;
          if (!wsMask[ni] && waterMask[ni] !== 1) {
            wsMask[ni] = 1;
            wsQueue[wsTail++] = ni;
          }
        }
      }

      // 2. Compute smooth valley flow direction (pointing DOWNSTREAM) using upstream stem + downstream trace
      let vx = 0;
      let vy = 0;
      let downCur = outletIdx;
      for (let s = 0; s < 4; s++) {
        const dk = d8DirToNeighborOffset(flowDir[downCur]);
        if (dk < 0) break;
        const nx = (downCur % width) + DX[dk];
        const ny = ((downCur / width) | 0) + DY[dk];
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) break;
        const len = Math.hypot(DX[dk], DY[dk]) || 1;
        const weight = s === 0 ? 1.6 : 0.9;
        vx += (DX[dk] / len) * weight;
        vy += (DY[dk] / len) * weight;
        downCur = ny * width + nx;
      }

      let stemCur = outletIdx;
      for (let s = 0; s < 8; s++) {
        const sx = stemCur % width;
        const sy = (stemCur / width) | 0;
        const cm = activeChildMask[stemCur];
        let bestChild = -1;
        let bestAcc = -1;
        let bestDx = 0;
        let bestDy = 0;
        for (let revK = 0; revK < 8; revK++) {
          if ((cm & (1 << revK)) === 0) continue;
          const nx = sx + DX[revK];
          const ny = sy + DY[revK];
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const ni = ny * width + nx;
          if (!wsMask[ni] || waterMask[ni] === 1) continue;
          if (flowAcc[ni] > bestAcc) {
            bestAcc = flowAcc[ni];
            bestChild = ni;
            // Flow moves FROM upstream child TO stemCur (downstream)
            bestDx = -DX[revK];
            bestDy = -DY[revK];
          }
        }
        if (bestChild < 0) break;
        const len = Math.hypot(bestDx, bestDy) || 1;
        const weight = s < 3 ? 1.3 : 0.85;
        vx += (bestDx / len) * weight;
        vy += (bestDy / len) * weight;
        stemCur = bestChild;
      }

      let vLen = Math.hypot(vx, vy);
      if (vLen < 1e-4) {
        vx = 1;
        vy = 0;
        vLen = 1;
      }
      const baseDownX = vx / vLen;
      const baseDownY = vy / vLen;
      const baseAngle = Math.atan2(baseDownY, baseDownX);

      // 3. Find optimal valley-perpendicular dam axis by sweeping +/-25 deg around normal (minimizes crest length if both abutments close)
      const ox = outX + 0.5;
      const oy = outY + 0.5;
      const maxAxisCells = Math.max(
        16,
        Math.min(Math.max(width, height), Math.round(4500 / effectiveCellSizeM))
      );

      const marchAbutment = (
        px: number,
        py: number,
        sign: 1 | -1
      ): { point: [number, number]; closed: boolean } => {
        let prevGx = ox;
        let prevGy = oy;
        let prevElev = baseElevM;
        const stepSize = 0.25;
        const maxSteps = Math.round(maxAxisCells / stepSize);
        let consecAbove = 0;
        let firstHitPoint: [number, number] | null = null;

        for (let s = 1; s <= maxSteps; s++) {
          const gx = ox + sign * px * (s * stepSize);
          const gy = oy + sign * py * (s * stepSize);
          if (gx < 0.5 || gx >= width - 0.5 || gy < 0.5 || gy >= height - 0.5) {
            return { point: firstHitPoint || [prevGx, prevGy], closed: false };
          }
          const e = sampleElevBilinear(gx, gy);
          if (Number.isNaN(e)) {
            return { point: firstHitPoint || [prevGx, prevGy], closed: false };
          }
          if (e >= crestElevM) {
            if (!firstHitPoint) {
              const denom = e - prevElev;
              const t =
                denom > 1e-4 ? Math.max(0, Math.min(1, (crestElevM - prevElev) / denom)) : 1;
              firstHitPoint = [prevGx + (gx - prevGx) * t, prevGy + (gy - prevGy) * t];
            }
            consecAbove++;
            // Require 3 sustained sub-steps (>=0.75 cell) above crest so a 1-pixel boulder doesn't stop the dam mid-valley
            if (consecAbove >= 3) {
              return { point: firstHitPoint, closed: true };
            }
          } else {
            consecAbove = 0;
            firstHitPoint = null;
          }
          prevGx = gx;
          prevGy = gy;
          prevElev = e;
        }
        return { point: [prevGx, prevGy], closed: false };
      };

      const candidateDegs = [0, -10, 10, -20, 20, -25, 25];
      let bestAxis = {
        left: { point: [ox, oy] as [number, number], closed: false },
        right: { point: [ox, oy] as [number, number], closed: false },
        downX: baseDownX,
        downY: baseDownY,
        perpX: -baseDownY,
        perpY: baseDownX,
        lengthM: Infinity,
        abutsClosed: false,
      };

      for (const deg of candidateDegs) {
        const ang = baseAngle + (deg * Math.PI) / 180;
        const dX = Math.cos(ang);
        const dY = Math.sin(ang);
        const pX = -dY;
        const pY = dX;
        const left = marchAbutment(pX, pY, -1);
        const right = marchAbutment(pX, pY, 1);
        const closed = left.closed && right.closed;
        const lenM =
          Math.hypot(right.point[0] - left.point[0], right.point[1] - left.point[1]) *
          effectiveCellSizeM;

        const better =
          (closed && !bestAxis.abutsClosed) ||
          (closed === bestAxis.abutsClosed && lenM < bestAxis.lengthM) ||
          bestAxis.lengthM === Infinity;
        if (better) {
          bestAxis = {
            left,
            right,
            downX: dX,
            downY: dY,
            perpX: pX,
            perpY: pY,
            lengthM: lenM,
            abutsClosed: closed,
          };
        }
      }

      const { left: leftAbut, right: rightAbut, downX, downY, perpX, perpY, abutsClosed } =
        bestAxis;
      const damLengthM = Number.isFinite(bestAxis.lengthM) ? bestAxis.lengthM : 0;

      // 4. Rasterize watertight dam wall barrier (thickness ~1.3 cells so 8-connected BFS can never leak diagonally through the dam)
      const isDamWall = new Uint8Array(total);
      const ax0 = leftAbut.point[0] - perpX * 1.25;
      const ay0 = leftAbut.point[1] - perpY * 1.25;
      const ax1 = rightAbut.point[0] + perpX * 1.25;
      const ay1 = rightAbut.point[1] + perpY * 1.25;
      const segCells = Math.max(2, Math.ceil(Math.hypot(ax1 - ax0, ay1 - ay0) * 4));
      const markDam = (gx: number, gy: number) => {
        const ix = Math.floor(gx);
        const iy = Math.floor(gy);
        if (ix >= 0 && ix < width && iy >= 0 && iy < height) {
          isDamWall[iy * width + ix] = 1;
        }
      };
      for (let s = 0; s <= segCells; s++) {
        const t = s / segCells;
        const gx = ax0 + (ax1 - ax0) * t;
        const gy = ay0 + (ay1 - ay0) * t;
        // Shift slightly downstream (0.4 cell) so outletIdx itself lies flush on the upstream wet face
        const cx = gx + downX * 0.45;
        const cy = gy + downY * 0.45;
        markDam(cx, cy);
        markDam(cx + downX * 0.65, cy + downY * 0.65);
      }
      // Always keep outletIdx itself free to seed the lake right behind the dam wall
      isDamWall[outletIdx] = 0;

      // Helper to run 8-connected flood fill behind the dam barrier
      const runBarrierFlood = (constrainToWatershedPocket: boolean) => {
        const mask = new Uint8Array(total);
        const queue = new Int32Array(total);
        let qHead = 0;
        let qTail = 0;
        let leaked = false;
        let leakElevM = Infinity;
        let leakCellIdx = -1;

        const halfDamCells = damLengthM / Math.max(0.5, effectiveCellSizeM) / 2 + 2.5;
        const pocketDepthCells = Math.max(6, Math.min(45, Math.round(halfDamCells * 0.85)));

        const seedCandidate = (idx: number) => {
          if (mask[idx] || isDamWall[idx] || waterMask[idx] === 1) return;
          const e = getElev(idx);
          if (Number.isNaN(e) || e >= crestElevM) return;
          mask[idx] = 1;
          queue[qTail++] = idx;
        };

        // Seed outletIdx and immediate upstream neighbors (along -down)
        seedCandidate(outletIdx);
        for (let step = 1; step <= 2; step++) {
          const ux = Math.round(outX - downX * step);
          const uy = Math.round(outY - downY * step);
          if (ux >= 0 && ux < width && uy >= 0 && uy < height) {
            seedCandidate(uy * width + ux);
          }
        }
        // Also seed immediate upstream watershed stem cells so narrow 1px bends right behind the dam never disconnect
        const cm0 = activeChildMask[outletIdx];
        for (let revK = 0; revK < 8; revK++) {
          if ((cm0 & (1 << revK)) === 0) continue;
          const nx = outX + DX[revK];
          const ny = outY + DY[revK];
          if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
            seedCandidate(ny * width + nx);
          }
        }

        while (qHead < qTail) {
          const idx = queue[qHead++];
          const x = idx % width;
          const y = (idx / width) | 0;
          const elev = getElev(idx);

          const relX = x + 0.5 - ox;
          const relY = y + 0.5 - oy;
          const downProj = relX * downX + relY * downY;

          // Detect if flood escaped to DEM edge or wrapped around downstream past the dam!
          if (!constrainToWatershedPocket) {
            if (x === 0 || x === width - 1 || y === 0 || y === height - 1) {
              leaked = true;
              if (elev < leakElevM) {
                leakElevM = elev;
                leakCellIdx = idx;
              }
            } else if (downProj > 3.5 && Math.hypot(relX, relY) > 3.5) {
              leaked = true;
              if (elev < leakElevM) {
                leakElevM = elev;
                leakCellIdx = idx;
              }
            }
          }

          // Stop exploring unbounded sprawl once we confirm a runaway leak (let Stage 2 compute clean contained lake)
          if (!constrainToWatershedPocket && leaked && qTail > Math.min(total * 0.45, 250000)) {
            return { mask, leaked: true, leakElevM, leakCellIdx };
          }

          for (let k = 0; k < 8; k++) {
            const nx = x + DX[k];
            const ny = y + DY[k];
            if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
            const ni = ny * width + nx;
            if (mask[ni] || isDamWall[ni] || waterMask[ni] === 1) continue;
            const nElev = getElev(ni);
            if (Number.isNaN(nElev) || nElev >= crestElevM) continue;

            if (constrainToWatershedPocket) {
              const nRelX = nx + 0.5 - ox;
              const nRelY = ny + 0.5 - oy;
              const nDownProj = nRelX * downX + nRelY * downY;
              const nPerpProj = nRelX * perpX + nRelY * perpY;
              const inPocket =
                nDownProj <= 0.6 &&
                nDownProj >= -pocketDepthCells &&
                Math.abs(nPerpProj) <= halfDamCells;
              if (!wsMask[ni] && !inPocket) {
                // Saddle crest elevation is the higher of inside & outside cells where water must rise to spill over
                const spillElev = Math.max(elev, nElev);
                if (spillElev < leakElevM) {
                  leakElevM = spillElev;
                  leakCellIdx = idx;
                }
                continue;
              }
            }

            mask[ni] = 1;
            queue[qTail++] = ni;
          }
        }

        return { mask, leaked, leakElevM, leakCellIdx };
      };

      // Stage 1: Exact physical barrier-dam flood fill (NO V-shaped pinch hole behind dam!)
      const stage1Flood = runBarrierFlood(false);
      let flood = stage1Flood;
      let usedContainedFallback = false;
      let hasRimSpillRisk = stage1Flood.leaked;
      let rimSpillElevM = stage1Flood.leakElevM;
      let spillCellIdx = stage1Flood.leakCellIdx;

      // Stage 2: If Stage 1 escaped past an unclosed abutment or low side saddle (gedik),
      // compute the cleanly contained reservoir inside watershed + immediate dam pocket and locate the exact lowest rim saddle!
      if (stage1Flood.leaked || !abutsClosed) {
        usedContainedFallback = stage1Flood.leaked;
        flood = runBarrierFlood(true);
        // Prefer Stage 2's rim saddle elevation (true overflow threshold) over Stage 1's downstream DEM edge elevation
        if (Number.isFinite(flood.leakElevM) && flood.leakElevM < crestElevM) {
          rimSpillElevM = flood.leakElevM;
          spillCellIdx = flood.leakCellIdx;
          hasRimSpillRisk = true;
        } else {
          hasRimSpillRisk =
            stage1Flood.leaked && Number.isFinite(stage1Flood.leakElevM) && stage1Flood.leakElevM < crestElevM;
        }
      }

      const finalMask = flood.mask;

      // Also scan finalMask rim against non-watershed/non-dam cells far from the dam to catch low side saddles accurately
      const damRimExclCells = Math.max(
        4,
        Math.min(25, Math.round((damLengthM / Math.max(0.5, effectiveCellSizeM)) * 0.55) + 2)
      );
      if (!hasRimSpillRisk) {
        for (let y = 0; y < height; y++) {
          const row = y * width;
          for (let x = 0; x < width; x++) {
            const idx = row + x;
            if (!finalMask[idx]) continue;
            const relX = x + 0.5 - ox;
            const relY = y + 0.5 - oy;
            if (Math.hypot(relX, relY) <= damRimExclCells) continue;
            const elev = getElev(idx);
            if (Number.isNaN(elev)) continue;
            for (let k = 0; k < 8; k++) {
              const nx = x + DX[k];
              const ny = y + DY[k];
              if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
              const ni = ny * width + nx;
              if (finalMask[ni] || isDamWall[ni] || waterMask[ni] === 1) continue;
              if (wsMask[ni]) continue;
              const nElev = getElev(ni);
              if (!Number.isNaN(nElev) && nElev < crestElevM) {
                const spillElev = Math.max(elev, nElev);
                if (spillElev < crestElevM && spillElev < rimSpillElevM) {
                  rimSpillElevM = spillElev;
                  spillCellIdx = idx;
                  hasRimSpillRisk = true;
                }
              }
            }
          }
        }
      }

      // 5. Compute exact surface area, volume, depth, fetch, and bounding box
      const cellAreaM2 = effectiveCellSizeM * effectiveCellSizeM;
      let cellCount = 0;
      let volumeM3 = 0;
      let maxDepthM = 0;
      let maxDistM = 0;
      let minX = width;
      let minY = height;
      let maxX = 0;
      let maxY = 0;
      const elevSamples: number[] = [];

      for (let y = 0; y < height; y++) {
        const row = y * width;
        for (let x = 0; x < width; x++) {
          const idx = row + x;
          if (!finalMask[idx]) continue;
          const e = getElev(idx);
          if (Number.isNaN(e)) continue;
          const depth = Math.max(0, crestElevM - e);
          cellCount++;
          volumeM3 += depth * cellAreaM2;
          if (depth > maxDepthM) maxDepthM = depth;
          elevSamples.push(e);

          const distM = Math.hypot(x - outX, y - outY) * effectiveCellSizeM;
          if (distM > maxDistM) maxDistM = distM;

          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }

      const polygonsGrid =
        cellCount > 0
          ? traceMaskPolygons(
              (x, y) => x >= 0 && x < width && y >= 0 && y < height && finalMask[y * width + x] === 1,
              minX,
              minY,
              maxX,
              maxY
            )
          : [];

      // 6. Compute exact Elevation–Area–Volume storage curve from baseElevM up to crestElevM
      const numSteps = 18;
      const storageCurve: Array<{
        heightM: number;
        elevM: number;
        areaHa: number;
        volumeMillionM3: number;
      }> = [];
      for (let s = 0; s <= numSteps; s++) {
        const frac = s / numSteps;
        const h = damHeightM * frac;
        const levelElev = baseElevM + h;
        let wetCount = 0;
        let volM3 = 0;
        for (let i = 0; i < elevSamples.length; i++) {
          const e = elevSamples[i];
          if (e < levelElev) {
            wetCount++;
            volM3 += (levelElev - e) * cellAreaM2;
          }
        }
        storageCurve.push({
          heightM: Number(h.toFixed(2)),
          elevM: Number(levelElev.toFixed(2)),
          areaHa: (wetCount * cellAreaM2) / 10000,
          volumeMillionM3: volM3 / 1e6,
        });
      }

      const surfaceAreaM2 = cellCount * cellAreaM2;
      const maxSafeHeightM =
        hasRimSpillRisk && Number.isFinite(rimSpillElevM) && rimSpillElevM > baseElevM
          ? Math.max(0, rimSpillElevM - baseElevM)
          : undefined;

      self.postMessage({
        type: 'reservoir_simulated',
        reservoir: {
          watershedId: tb.id,
          damHeightM,
          baseElevM,
          crestElevM,
          cellCount,
          surfaceAreaM2,
          surfaceAreaHa: surfaceAreaM2 / 10000,
          surfaceAreaKm2: surfaceAreaM2 / 1e6,
          volumeM3,
          volumeMillionM3: volumeM3 / 1e6,
          maxDepthM,
          meanDepthM: surfaceAreaM2 > 0 ? volumeM3 / surfaceAreaM2 : 0,
          reservoirLengthM: maxDistM,
          damLengthM,
          abutsClosed,
          hasRimSpillRisk,
          rimSpillElevM: hasRimSpillRisk ? rimSpillElevM : undefined,
          maxSafeHeightM,
          usedContainedFallback,
          spillGrid:
            hasRimSpillRisk && spillCellIdx >= 0
              ? ([(spillCellIdx % width) + 0.5, ((spillCellIdx / width) | 0) + 0.5] as [
                  number,
                  number,
                ])
              : undefined,
          damAxisGrid: [leftAbut.point, rightAbut.point],
          polygonsGrid,
          storageCurve,
        },
      });
      return;
    }
  } catch (err: any) {
    self.postMessage({ type: 'error', error: err?.message || 'Havza hesaplama hatası.' });
  }
};
