import { jsPDF } from 'jspdf';
import {
  CrossSection,
  DynamicRoutingResult,
  HydraulicStructure,
  RoutingResult,
  StructureHydraulicResult,
} from './OneDEngine';
import { ExportProjectSnapshot, JpgQualityPreset } from './projectExportTypes';

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality = 0.92): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('JPG görseli oluşturulamadı.'));
      },
      'image/jpeg',
      quality
    );
  });
}

function getDimensions(preset: JpgQualityPreset): { w: number; h: number } {
  return preset === 'high' ? { w: 1920, h: 1080 } : { w: 1280, h: 720 };
}

function interpolateElevation(profile: Array<{ x: number; z: number }>, xVal: number, fallback: number): number {
  if (!profile || profile.length === 0) return fallback;
  if (xVal <= profile[0].x) return profile[0].z;
  if (xVal >= profile[profile.length - 1].x) return profile[profile.length - 1].z;
  for (let i = 0; i < profile.length - 1; i++) {
    const p1 = profile[i];
    const p2 = profile[i + 1];
    if (xVal >= p1.x && xVal <= p2.x) {
      const span = Math.max(1e-6, p2.x - p1.x);
      return p1.z + ((xVal - p1.x) / span) * (p2.z - p1.z);
    }
  }
  return fallback;
}

/**
 * Renders a single 1D cross-section engineering sheet as a high-resolution JPEG Blob.
 */
export async function renderCrossSectionJpg(
  section: CrossSection,
  result: RoutingResult | undefined,
  matchedStructResult: StructureHydraulicResult | undefined,
  matchedStructure: HydraulicStructure | undefined,
  globalManning: { nLOB: number; nMain: number; nROB: number },
  qualityPreset: JpgQualityPreset = 'high'
): Promise<Blob> {
  const { w, h } = getDimensions(qualityPreset);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D bağlamı oluşturulamadı.');

  const scale = w / 1280;
  const padL = 95 * scale;
  const padR = 55 * scale;
  const padT = 138 * scale;
  const padB = 82 * scale;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  // White background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);

  // Header band
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, w, 92 * scale);

  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${24 * scale}px Inter, system-ui, sans-serif`;
  const kmLabel = `Km ${(section.station / 1000).toFixed(3)} (${Math.round(section.station)} m)`;
  ctx.fillText(`Hidrolik Enkesit Çıktısı · ${kmLabel}`, 32 * scale, 38 * scale);

  const nLOB = section.nLOB ?? globalManning.nLOB;
  const nMain = section.nMain ?? globalManning.nMain;
  const nROB = section.nROB ?? globalManning.nROB;

  ctx.fillStyle = '#cbd5e1';
  ctx.font = `500 ${14 * scale}px Inter, system-ui, sans-serif`;
  const statusText = result
    ? result.isOverbank
      ? 'Durum: Taşkın Yatağına Taştı'
      : 'Durum: Ana Kanalda Emniyetli'
    : 'Durum: Ham Topografik Kesit';
  const metaLine = result
    ? `${statusText}  ·  Taban Kotu: ${result.bedElevation.toFixed(2)} m  ·  Su Kotu: ${result.waterElevation.toFixed(2)} m  ·  Derinlik: ${result.maxDepth.toFixed(2)} m  ·  Hız: ${result.velocity.toFixed(2)} m/s  ·  Fr: ${result.froudeNumber.toFixed(2)}`
    : statusText;
  ctx.fillText(metaLine, 32 * scale, 68 * scale);

  // Sub-header Manning strip
  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(0, 92 * scale, w, 32 * scale);
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, 124 * scale);
  ctx.lineTo(w, 124 * scale);
  ctx.stroke();

  ctx.fillStyle = '#334155';
  ctx.font = `600 ${13 * scale}px Inter, system-ui, sans-serif`;
  ctx.fillText(
    `Manning Pürüzlülüğü  |  Sol Taşkın (LOB): n = ${nLOB.toFixed(3)}   ·   Ana Kanal: n = ${nMain.toFixed(3)}   ·   Sağ Taşkın (ROB): n = ${nROB.toFixed(3)}`,
    32 * scale,
    113 * scale
  );

  const profile = section.profile || [];
  if (profile.length < 2) {
    ctx.fillStyle = '#64748b';
    ctx.font = `600 ${18 * scale}px Inter, system-ui, sans-serif`;
    ctx.fillText('Bu istasyon için profil noktası bulunamadı.', padL, padT + 40 * scale);
    return canvasToJpegBlob(canvas, qualityPreset === 'high' ? 0.94 : 0.88);
  }

  const minX = Math.min(...profile.map((p) => p.x));
  const maxX = Math.max(...profile.map((p) => p.x));
  const minZ = section.minElevation;
  const maxStructZ = matchedStructure ? matchedStructure.roadElevation + 0.6 : -Infinity;
  const maxWaterZ = result ? result.waterElevation + 0.8 : -Infinity;
  const rawMaxZ = Math.max(section.maxElevation, maxStructZ, maxWaterZ);
  const zSpan = Math.max(1.0, rawMaxZ - minZ);
  const plotMinZ = minZ - zSpan * 0.06;
  const plotMaxZ = rawMaxZ + zSpan * 0.08;

  const mapX = (x: number) => padL + ((x - minX) / Math.max(1e-6, maxX - minX)) * plotW;
  const mapZ = (z: number) => padT + plotH - ((z - plotMinZ) / Math.max(1e-6, plotMaxZ - plotMinZ)) * plotH;

  // Zone background shading (LOB / MAIN / ROB)
  const bLeftPx = Math.max(padL, Math.min(padL + plotW, mapX(section.bankLeftX)));
  const bRightPx = Math.max(padL, Math.min(padL + plotW, mapX(section.bankRightX)));

  ctx.fillStyle = 'rgba(240, 253, 244, 0.55)';
  ctx.fillRect(padL, padT, Math.max(0, bLeftPx - padL), plotH);
  ctx.fillStyle = 'rgba(236, 254, 255, 0.70)';
  ctx.fillRect(bLeftPx, padT, Math.max(0, bRightPx - bLeftPx), plotH);
  ctx.fillStyle = 'rgba(255, 251, 235, 0.55)';
  ctx.fillRect(bRightPx, padT, Math.max(0, padL + plotW - bRightPx), plotH);

  // Zone labels
  ctx.font = `700 ${12 * scale}px Inter, system-ui, sans-serif`;
  ctx.textAlign = 'center';
  if (bLeftPx - padL > 70 * scale) {
    ctx.fillStyle = '#047857';
    ctx.fillText('SOL TAŞKIN (LOB)', (padL + bLeftPx) / 2, padT + 18 * scale);
  }
  if (bRightPx - bLeftPx > 60 * scale) {
    ctx.fillStyle = '#0369a1';
    ctx.fillText('ANA KANAL', (bLeftPx + bRightPx) / 2, padT + 18 * scale);
  }
  if (padL + plotW - bRightPx > 70 * scale) {
    ctx.fillStyle = '#b45309';
    ctx.fillText('SAĞ TAŞKIN (ROB)', (bRightPx + padL + plotW) / 2, padT + 18 * scale);
  }

  // Gridlines (Y elevation & X distance)
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1;
  ctx.font = `500 ${12 * scale}px monospace`;
  ctx.fillStyle = '#475569';

  const yTicks = 6;
  ctx.textAlign = 'right';
  for (let i = 0; i <= yTicks; i++) {
    const zVal = plotMinZ + ((plotMaxZ - plotMinZ) * i) / yTicks;
    const py = mapZ(zVal);
    ctx.beginPath();
    ctx.moveTo(padL, py);
    ctx.lineTo(padL + plotW, py);
    ctx.stroke();
    ctx.fillText(`${zVal.toFixed(1)} m`, padL - 10 * scale, py + 4 * scale);
  }

  const xTicks = 8;
  ctx.textAlign = 'center';
  for (let i = 0; i <= xTicks; i++) {
    const xVal = minX + ((maxX - minX) * i) / xTicks;
    const px = mapX(xVal);
    ctx.beginPath();
    ctx.moveTo(px, padT);
    ctx.lineTo(px, padT + plotH);
    ctx.stroke();
    ctx.fillText(`${xVal.toFixed(0)} m`, px, padT + plotH + 22 * scale);
  }

  // Axis border
  ctx.strokeStyle = '#94a3b8';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(padL, padT, plotW, plotH);

  // Water polygon & water surface line
  if (result && result.maxDepth > 0.005) {
    const wl = result.waterElevation;
    const wLeftX =
      result.waterLeftX !== undefined && !isNaN(result.waterLeftX) ? result.waterLeftX : minX;
    const wRightX =
      result.waterRightX !== undefined && !isNaN(result.waterRightX) ? result.waterRightX : maxX;

    if (wRightX > wLeftX) {
      const wetPts = profile.filter((p) => p.x >= wLeftX - 0.1 && p.x <= wRightX + 0.1 && p.z <= wl);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(mapX(wLeftX), mapZ(wl));
      for (const wp of wetPts) {
        ctx.lineTo(mapX(wp.x), mapZ(wp.z));
      }
      ctx.lineTo(mapX(wRightX), mapZ(wl));
      ctx.closePath();
      ctx.fillStyle = result.isOverbank ? 'rgba(239, 68, 68, 0.36)' : 'rgba(2, 132, 199, 0.36)';
      ctx.fill();

      // Water surface line
      ctx.strokeStyle = result.isOverbank ? '#dc2626' : '#0284c7';
      ctx.lineWidth = 3 * scale;
      ctx.beginPath();
      ctx.moveTo(mapX(wLeftX), mapZ(wl));
      ctx.lineTo(mapX(wRightX), mapZ(wl));
      ctx.stroke();

      // Water elevation callout
      ctx.fillStyle = result.isOverbank ? '#b91c1c' : '#0369a1';
      ctx.font = `700 ${13 * scale}px Inter, system-ui, sans-serif`;
      ctx.textAlign = 'right';
      ctx.fillText(
        `Su Yüzeyi: ${wl.toFixed(2)} m (h = ${result.maxDepth.toFixed(2)} m)`,
        Math.min(padL + plotW - 10 * scale, mapX(wRightX)),
        mapZ(wl) - 8 * scale
      );

      // Critical WSE line if available
      if (result.criticalWSE !== undefined && result.criticalWSE > plotMinZ) {
        ctx.setLineDash([7 * scale, 5 * scale]);
        ctx.strokeStyle = '#9333ea';
        ctx.lineWidth = 1.8 * scale;
        ctx.beginPath();
        ctx.moveTo(mapX(wLeftX), mapZ(result.criticalWSE));
        ctx.lineTo(mapX(wRightX), mapZ(result.criticalWSE));
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#7e22ce';
        ctx.textAlign = 'left';
        ctx.font = `700 ${11 * scale}px Inter, system-ui, sans-serif`;
        ctx.fillText(
          `Kritik yc: ${result.criticalWSE.toFixed(2)} m`,
          Math.max(padL + 8 * scale, mapX(wLeftX) + 6 * scale),
          mapZ(result.criticalWSE) - 6 * scale
        );
      }
      ctx.restore();
    }
  }

  // Ground terrain fill & stroke
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(mapX(profile[0].x), padT + plotH);
  for (const pt of profile) {
    ctx.lineTo(mapX(pt.x), mapZ(pt.z));
  }
  ctx.lineTo(mapX(profile[profile.length - 1].x), padT + plotH);
  ctx.closePath();
  ctx.fillStyle = 'rgba(148, 163, 184, 0.22)';
  ctx.fill();

  ctx.beginPath();
  profile.forEach((pt, idx) => {
    const px = mapX(pt.x);
    const py = mapZ(pt.z);
    if (idx === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.strokeStyle = '#1e293b';
  ctx.lineWidth = 2.6 * scale;
  ctx.stroke();
  ctx.restore();

  // Bank markers (Left & Right)
  const bLeftZ = interpolateElevation(profile, section.bankLeftX, minZ);
  const bRightZ = interpolateElevation(profile, section.bankRightX, minZ);

  const drawMarker = (xPos: number, zPos: number, label: string, color: string) => {
    const px = mapX(xPos);
    const py = mapZ(zPos);
    ctx.save();
    ctx.setLineDash([4 * scale, 4 * scale]);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4 * scale;
    ctx.beginPath();
    ctx.moveTo(px, padT + 26 * scale);
    ctx.lineTo(px, py);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(px, py, 5 * scale, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = `700 ${11 * scale}px Inter, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(label, px, py - 10 * scale);
    ctx.restore();
  };

  drawMarker(section.bankLeftX, bLeftZ, `Sol Bank (${bLeftZ.toFixed(2)}m)`, '#047857');
  drawMarker(section.bankRightX, bRightZ, `Sağ Bank (${bRightZ.toFixed(2)}m)`, '#b45309');

  if (section.centerlineX !== undefined && !isNaN(section.centerlineX)) {
    const clZ = interpolateElevation(profile, section.centerlineX, minZ);
    drawMarker(section.centerlineX, clZ, `Eks. (${clZ.toFixed(2)}m)`, '#0369a1');
  }

  // Bridge / Culvert structure overlay if present
  if (matchedStructure) {
    const deckY = mapZ(matchedStructure.roadElevation);
    const lowY = mapZ(matchedStructure.lowChordElevation);
    const invY = mapZ(matchedStructure.invertElevation);
    const centerX = section.centerlineX ?? (section.bankLeftX + section.bankRightX) / 2;
    const halfSpan = Math.max(2, matchedStructure.openingWidth / 2);
    const leftEdgePx = mapX(centerX - halfSpan);
    const rightEdgePx = mapX(centerX + halfSpan);

    ctx.save();
    ctx.fillStyle = 'rgba(71, 85, 105, 0.35)';
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 2 * scale;
    const deckH = Math.max(6 * scale, lowY - deckY);
    ctx.fillRect(bLeftPx, deckY, Math.max(20 * scale, bRightPx - bLeftPx), deckH);
    ctx.strokeRect(bLeftPx, deckY, Math.max(20 * scale, bRightPx - bLeftPx), deckH);

    // Opening window
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.fillRect(leftEdgePx, lowY, Math.max(10 * scale, rightEdgePx - leftEdgePx), Math.max(6 * scale, invY - lowY));
    ctx.strokeRect(leftEdgePx, lowY, Math.max(10 * scale, rightEdgePx - leftEdgePx), Math.max(6 * scale, invY - lowY));

    ctx.fillStyle = '#0f172a';
    ctx.font = `700 ${12 * scale}px Inter, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    const structText = `${matchedStructure.name} · Yol: ${matchedStructure.roadElevation.toFixed(2)}m · Kiriş Altı: ${matchedStructure.lowChordElevation.toFixed(2)}m${
      matchedStructResult ? ` · Hava Payı: ${matchedStructResult.freeboard.toFixed(2)}m` : ''
    }`;
    ctx.fillText(structText, (bLeftPx + bRightPx) / 2, Math.max(padT + 38 * scale, deckY - 8 * scale));
    ctx.restore();
  }

  // Axis Labels & Footer
  ctx.fillStyle = '#334155';
  ctx.font = `600 ${13 * scale}px Inter, system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText('Enkesit Mesafesi (m)', padL + plotW / 2, h - 22 * scale);

  ctx.save();
  ctx.translate(26 * scale, padT + plotH / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText('Kot (m)', 0, 0);
  ctx.restore();

  return canvasToJpegBlob(canvas, qualityPreset === 'high' ? 0.94 : 0.88);
}

/**
 * Renders 1D Longitudinal Water Surface Profile as a high-DPI JPEG Blob.
 */
export async function renderLongitudinalProfileJpg(
  sections: CrossSection[],
  results: RoutingResult[],
  structures: HydraulicStructure[],
  qualityPreset: JpgQualityPreset = 'high'
): Promise<Blob> {
  const { w, h } = getDimensions(qualityPreset);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D bağlamı oluşturulamadı.');

  const scale = w / 1280;
  const padL = 95 * scale;
  const padR = 55 * scale;
  const padT = 110 * scale;
  const padB = 90 * scale;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = '#0f172a';
  ctx.font = `700 ${24 * scale}px Inter, system-ui, sans-serif`;
  ctx.fillText('Boyuna Su Yüzeyi Profili (Talveg, Şev Üstü ve Enerji Çizgisi)', 32 * scale, 44 * scale);

  ctx.fillStyle = '#475569';
  ctx.font = `500 ${13 * scale}px Inter, system-ui, sans-serif`;
  ctx.fillText(
    `Toplam Kesit: ${sections.length}  ·  Toplam Hat Uzunluğu: ${
      sections.length > 1
        ? ((sections[sections.length - 1].station - sections[0].station) / 1000).toFixed(3)
        : '0.000'
    } km  ·  Sanat Yapısı: ${structures.length}`,
    32 * scale,
    72 * scale
  );

  if (sections.length < 2 || results.length < 2) {
    return canvasToJpegBlob(canvas, 0.9);
  }

  const minSt = Math.min(...results.map((r) => r.station));
  const maxSt = Math.max(...results.map((r) => r.station));
  const allElevs: number[] = [];
  results.forEach((r) => {
    allElevs.push(r.bedElevation, r.waterElevation, r.energyElevation, r.bankLeftZ, r.bankRightZ);
  });
  const minZ = Math.min(...allElevs);
  const maxZ = Math.max(...allElevs);
  const zSpan = Math.max(1, maxZ - minZ);
  const plotMinZ = minZ - zSpan * 0.08;
  const plotMaxZ = maxZ + zSpan * 0.1;

  const mapX = (st: number) => padL + ((st - minSt) / Math.max(1e-6, maxSt - minSt)) * plotW;
  const mapZ = (z: number) => padT + plotH - ((z - plotMinZ) / Math.max(1e-6, plotMaxZ - plotMinZ)) * plotH;

  // Grid
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1;
  ctx.fillStyle = '#475569';
  ctx.font = `500 ${12 * scale}px monospace`;

  ctx.textAlign = 'right';
  for (let i = 0; i <= 6; i++) {
    const zVal = plotMinZ + ((plotMaxZ - plotMinZ) * i) / 6;
    const py = mapZ(zVal);
    ctx.beginPath();
    ctx.moveTo(padL, py);
    ctx.lineTo(padL + plotW, py);
    ctx.stroke();
    ctx.fillText(`${zVal.toFixed(1)} m`, padL - 10 * scale, py + 4 * scale);
  }

  ctx.textAlign = 'center';
  for (let i = 0; i <= 8; i++) {
    const stVal = minSt + ((maxSt - minSt) * i) / 8;
    const px = mapX(stVal);
    ctx.beginPath();
    ctx.moveTo(px, padT);
    ctx.lineTo(px, padT + plotH);
    ctx.stroke();
    ctx.fillText(`Km ${(stVal / 1000).toFixed(2)}`, px, padT + plotH + 22 * scale);
  }

  ctx.strokeStyle = '#94a3b8';
  ctx.strokeRect(padL, padT, plotW, plotH);

  // Water fill between bed & WSE
  ctx.beginPath();
  results.forEach((r, idx) => {
    const px = mapX(r.station);
    const py = mapZ(r.waterElevation);
    if (idx === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  for (let i = results.length - 1; i >= 0; i--) {
    ctx.lineTo(mapX(results[i].station), mapZ(results[i].bedElevation));
  }
  ctx.closePath();
  ctx.fillStyle = 'rgba(2, 132, 199, 0.22)';
  ctx.fill();

  const drawCurve = (getter: (r: RoutingResult) => number, color: string, width: number, dashed = false) => {
    ctx.save();
    if (dashed) ctx.setLineDash([6 * scale, 4 * scale]);
    ctx.strokeStyle = color;
    ctx.lineWidth = width * scale;
    ctx.beginPath();
    results.forEach((r, idx) => {
      const px = mapX(r.station);
      const py = mapZ(getter(r));
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.restore();
  };

  drawCurve((r) => r.bedElevation, '#1e293b', 2.8);
  drawCurve((r) => Math.min(r.bankLeftZ, r.bankRightZ), '#16a34a', 1.5, true);
  drawCurve((r) => r.waterElevation, '#0284c7', 3.0);
  drawCurve((r) => r.energyElevation, '#dc2626', 1.6, true);

  // Structure markers
  structures.forEach((s) => {
    const px = mapX(s.station);
    if (px >= padL && px <= padL + plotW) {
      ctx.save();
      ctx.strokeStyle = '#d97706';
      ctx.lineWidth = 2 * scale;
      ctx.setLineDash([3 * scale, 3 * scale]);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#b45309';
      ctx.font = `700 ${11 * scale}px Inter, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(s.name, px, padT + 18 * scale);
      ctx.restore();
    }
  });

  // Legend
  const legendItems = [
    { label: 'Dere Tabanı (Talveg)', color: '#1e293b' },
    { label: 'Su Yüzeyi Kotu (WSE)', color: '#0284c7' },
    { label: 'Enerji Çizgisi (EGL)', color: '#dc2626' },
    { label: 'Min. Şev Üstü Kotu', color: '#16a34a' },
  ];
  let lx = padL;
  const ly = h - 28 * scale;
  ctx.font = `600 ${12 * scale}px Inter, system-ui, sans-serif`;
  ctx.textAlign = 'left';
  legendItems.forEach((item) => {
    ctx.fillStyle = item.color;
    ctx.fillRect(lx, ly - 9 * scale, 18 * scale, 4 * scale);
    ctx.fillStyle = '#334155';
    ctx.fillText(item.label, lx + 24 * scale, ly - 3 * scale);
    lx += 210 * scale;
  });

  return canvasToJpegBlob(canvas, qualityPreset === 'high' ? 0.94 : 0.88);
}

/**
 * Renders Flow Hydrograph chart as a high-DPI JPEG Blob.
 */
export async function renderHydrographJpg(
  flowMode: 'steady' | 'hydrograph' | 'static-constant',
  peakFlow: number,
  durationHours: number,
  inflowSeries: Array<{ timeHours: number; flowM3s: number }>,
  dynamicResults: DynamicRoutingResult | null | undefined,
  qualityPreset: JpgQualityPreset = 'high'
): Promise<Blob> {
  const { w, h } = getDimensions(qualityPreset);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D bağlamı oluşturulamadı.');

  const scale = w / 1280;
  const padL = 95 * scale;
  const padR = 55 * scale;
  const padT = 110 * scale;
  const padB = 90 * scale;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = '#0f172a';
  ctx.font = `700 ${24 * scale}px Inter, system-ui, sans-serif`;
  ctx.fillText('Akım Hidrografı ve Debi Dağılımı', 32 * scale, 44 * scale);

  const upSeries =
    dynamicResults?.upstreamHydrograph?.map((p) => ({ timeHours: p.time, flowM3s: p.flow })) ||
    (inflowSeries.length >= 2
      ? inflowSeries
      : [
          { timeHours: 0, flowM3s: peakFlow },
          { timeHours: durationHours || 24, flowM3s: peakFlow },
        ]);
  const downSeries =
    dynamicResults?.downstreamHydrograph?.map((p) => ({ timeHours: p.time, flowM3s: p.flow })) || [];

  ctx.fillStyle = '#475569';
  ctx.font = `500 ${13 * scale}px Inter, system-ui, sans-serif`;
  ctx.fillText(
    `Akış Modu: ${flowMode === 'hydrograph' ? 'Zamana Bağlı Hidrograf' : 'Sabit Tasarım Debisi'}  ·  Pik Debi: ${peakFlow.toFixed(2)} m³/s  ·  Süre: ${durationHours} saat`,
    32 * scale,
    72 * scale
  );

  const allTimes = [...upSeries, ...downSeries].map((p) => p.timeHours);
  const allFlows = [...upSeries, ...downSeries].map((p) => p.flowM3s);
  const minT = Math.min(...allTimes);
  const maxT = Math.max(...allTimes, minT + 1);
  const maxQ = Math.max(10, ...allFlows) * 1.12;

  const mapX = (t: number) => padL + ((t - minT) / Math.max(1e-6, maxT - minT)) * plotW;
  const mapY = (q: number) => padT + plotH - (q / maxQ) * plotH;

  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1;
  ctx.fillStyle = '#475569';
  ctx.font = `500 ${12 * scale}px monospace`;

  ctx.textAlign = 'right';
  for (let i = 0; i <= 5; i++) {
    const qVal = (maxQ * i) / 5;
    const py = mapY(qVal);
    ctx.beginPath();
    ctx.moveTo(padL, py);
    ctx.lineTo(padL + plotW, py);
    ctx.stroke();
    ctx.fillText(`${qVal.toFixed(1)} m³/s`, padL - 10 * scale, py + 4 * scale);
  }

  ctx.textAlign = 'center';
  for (let i = 0; i <= 6; i++) {
    const tVal = minT + ((maxT - minT) * i) / 6;
    const px = mapX(tVal);
    ctx.beginPath();
    ctx.moveTo(px, padT);
    ctx.lineTo(px, padT + plotH);
    ctx.stroke();
    ctx.fillText(`${tVal.toFixed(1)} sa`, px, padT + plotH + 22 * scale);
  }

  ctx.strokeStyle = '#94a3b8';
  ctx.strokeRect(padL, padT, plotW, plotH);

  // Fill under inflow curve
  ctx.beginPath();
  ctx.moveTo(mapX(upSeries[0].timeHours), padT + plotH);
  upSeries.forEach((p) => ctx.lineTo(mapX(p.timeHours), mapY(p.flowM3s)));
  ctx.lineTo(mapX(upSeries[upSeries.length - 1].timeHours), padT + plotH);
  ctx.closePath();
  ctx.fillStyle = 'rgba(2, 132, 199, 0.16)';
  ctx.fill();

  // Inflow line
  ctx.strokeStyle = '#0284c7';
  ctx.lineWidth = 3 * scale;
  ctx.beginPath();
  upSeries.forEach((p, idx) => {
    const px = mapX(p.timeHours);
    const py = mapY(p.flowM3s);
    if (idx === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.stroke();

  // Downstream attenuated line
  if (downSeries.length >= 2) {
    ctx.save();
    ctx.setLineDash([7 * scale, 4 * scale]);
    ctx.strokeStyle = '#059669';
    ctx.lineWidth = 2.6 * scale;
    ctx.beginPath();
    downSeries.forEach((p, idx) => {
      const px = mapX(p.timeHours);
      const py = mapY(p.flowM3s);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.restore();
  }

  // Legend
  ctx.font = `600 ${12 * scale}px Inter, system-ui, sans-serif`;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#0284c7';
  ctx.fillRect(padL, h - 32 * scale, 20 * scale, 4 * scale);
  ctx.fillStyle = '#334155';
  ctx.fillText('Menba Giriş Hidrografı (m³/s)', padL + 26 * scale, h - 26 * scale);

  if (downSeries.length >= 2) {
    ctx.fillStyle = '#059669';
    ctx.fillRect(padL + 260 * scale, h - 32 * scale, 20 * scale, 4 * scale);
    ctx.fillStyle = '#334155';
    ctx.fillText('Mansap Ötelenmiş Hidrograf (m³/s)', padL + 286 * scale, h - 26 * scale);
  }

  return canvasToJpegBlob(canvas, qualityPreset === 'high' ? 0.94 : 0.88);
}

/**
 * Generates an A4 multi-page PDF summary report using high-DPI HTML5 Canvas pages
 * embedded into jsPDF so Turkish glyphs (ğ, ü, ş, ı, ö, ç) always render crisply offline.
 */
export async function buildTurkishPdfReportBlob(
  snapshot: ExportProjectSnapshot,
  projectName: string
): Promise<Blob> {
  const PAGE_W = 1654; // A4 @ 200 DPI
  const PAGE_H = 2339;
  const M = 84;
  const CONTENT_W = PAGE_W - M * 2;

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'px',
    format: [PAGE_W / 2, PAGE_H / 2],
    compress: true,
  });

  const pages: HTMLCanvasElement[] = [];

  const createPage = (pageIndex: number) => {
    const c = document.createElement('canvas');
    c.width = PAGE_W;
    c.height = PAGE_H;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, PAGE_W, PAGE_H);

    // Top bar
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, PAGE_W, 118);
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 32px Inter, system-ui, sans-serif';
    ctx.fillText(`${projectName} — Hidrolik & Taşkın Mühendislik Raporu`, M, 56);
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '500 20px Inter, system-ui, sans-serif';
    ctx.fillText(
      `Modül: ${snapshot.moduleTitle}  ·  CRS: ${snapshot.crsCode}  ·  Tarih: ${new Date(snapshot.exportedAtIso).toLocaleString('tr-TR')}`,
      M,
      92
    );

    // Footer
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(M, PAGE_H - 76);
    ctx.lineTo(PAGE_W - M, PAGE_H - 76);
    ctx.stroke();
    ctx.fillStyle = '#64748b';
    ctx.font = '500 18px Inter, system-ui, sans-serif';
    ctx.fillText('HydroFlood GIS · Otomatik Mühendislik Çıktı Paketi', M, PAGE_H - 42);
    ctx.textAlign = 'right';
    ctx.fillText(`Sayfa ${pageIndex + 1}`, PAGE_W - M, PAGE_H - 42);
    ctx.textAlign = 'left';

    pages.push(c);
    return { ctx, y: 158 };
  };

  let cur = createPage(0);
  const ensureSpace = (needed: number) => {
    if (cur.y + needed > PAGE_H - 110) {
      cur = createPage(pages.length);
    }
  };

  const drawSectionTitle = (title: string) => {
    ensureSpace(70);
    const { ctx } = cur;
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 26px Inter, system-ui, sans-serif';
    ctx.fillText(title, M, cur.y);
    cur.y += 14;
    ctx.strokeStyle = '#0284c7';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(M, cur.y);
    ctx.lineTo(M + CONTENT_W, cur.y);
    ctx.stroke();
    cur.y += 30;
  };

  const drawKeyValueGrid = (items: Array<{ label: string; value: string }>) => {
    const cols = 3;
    const gap = 18;
    const boxW = (CONTENT_W - gap * (cols - 1)) / cols;
    const boxH = 88;
    const rows = Math.ceil(items.length / cols);
    ensureSpace(rows * (boxH + gap) + 12);

    items.forEach((item, idx) => {
      const r = Math.floor(idx / cols);
      const col = idx % cols;
      const x = M + col * (boxW + gap);
      const y = cur.y + r * (boxH + gap);

      cur.ctx.fillStyle = '#f8fafc';
      cur.ctx.fillRect(x, y, boxW, boxH);
      cur.ctx.strokeStyle = '#cbd5e1';
      cur.ctx.lineWidth = 1.5;
      cur.ctx.strokeRect(x, y, boxW, boxH);

      cur.ctx.fillStyle = '#64748b';
      cur.ctx.font = '600 17px Inter, system-ui, sans-serif';
      cur.ctx.fillText(item.label, x + 16, y + 32);

      cur.ctx.fillStyle = '#0f172a';
      cur.ctx.font = '700 24px Inter, system-ui, sans-serif';
      cur.ctx.fillText(item.value, x + 16, y + 68);
    });

    cur.y += rows * (boxH + gap) + 18;
  };

  const drawTable = (headers: string[], colWidths: number[], rows: string[][]) => {
    const rowH = 38;
    const headH = 44;

    const drawHeader = () => {
      ensureSpace(headH + rowH);
      const { ctx } = cur;
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(M, cur.y, CONTENT_W, headH);
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 17px Inter, system-ui, sans-serif';
      let xOff = M;
      headers.forEach((h, i) => {
        ctx.fillText(h, xOff + 10, cur.y + 28);
        xOff += colWidths[i];
      });
      cur.y += headH;
    };

    drawHeader();

    rows.forEach((row, rIdx) => {
      if (cur.y + rowH > PAGE_H - 105) {
        cur = createPage(pages.length);
        drawHeader();
      }
      const { ctx } = cur;
      ctx.fillStyle = rIdx % 2 === 0 ? '#ffffff' : '#f8fafc';
      ctx.fillRect(M, cur.y, CONTENT_W, rowH);
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 1;
      ctx.strokeRect(M, cur.y, CONTENT_W, rowH);

      ctx.fillStyle = '#1e293b';
      ctx.font = '500 16px Inter, system-ui, sans-serif';
      let xOff = M;
      row.forEach((cell, i) => {
        const text = String(cell ?? '-');
        const maxChars = Math.max(4, Math.floor(colWidths[i] / 10));
        const clipped = text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
        ctx.fillText(clipped, xOff + 10, cur.y + 25);
        xOff += colWidths[i];
      });
      cur.y += rowH;
    });
    cur.y += 24;
  };

  // 1. Genel Proje ve Mekansal Özet
  drawSectionTitle('1. Proje Özeti ve Mekansal Girdiler');
  const kpis: Array<{ label: string; value: string }> = [
    { label: 'Aktif Modül', value: snapshot.moduleTitle },
    { label: 'Koordinat Sistemi', value: snapshot.crsCode },
    {
      label: 'Dere Ekseni Nokta / Uzunluk',
      value:
        snapshot.centerlineCoords.length > 0
          ? `${snapshot.centerlineCoords.length} nokta`
          : 'Tanımlı değil',
    },
    {
      label: 'Çalışma Alanı',
      value: snapshot.studyAreaHa ? `${snapshot.studyAreaHa.toFixed(2)} ha` : snapshot.studyAreaName || 'Tanımlı değil',
    },
    {
      label: 'Kaynak Noktası',
      value: snapshot.sourcePoint
        ? `${snapshot.sourcePoint.lat.toFixed(5)}, ${snapshot.sourcePoint.lon.toFixed(5)}`
        : 'Tanımlı değil',
    },
    {
      label: 'DEM Arazi Modeli',
      value: snapshot.dem?.fileName || (snapshot.dem?.gridInput ? `${snapshot.dem.gridInput.cols}×${snapshot.dem.gridInput.rows}` : 'Yok'),
    },
  ];
  drawKeyValueGrid(kpis);

  // 2. Pürüzlülük ve Mansap Eğimi
  drawSectionTitle('2. Pürüzlülük (Manning n) ve Mansap Eğimi Raporu');
  const slopeInfo = snapshot.downstreamSlope;
  const hydroInfo = snapshot.hydrograph;
  drawKeyValueGrid([
    {
      label: 'Manning Pürüzlülüğü',
      value:
        snapshot.roughness.mode === 'hydrodynamic-zoned'
          ? `LOB ${snapshot.roughness.manningLOB?.toFixed(3)} · Ana ${snapshot.roughness.manningMain?.toFixed(3)} · ROB ${snapshot.roughness.manningROB?.toFixed(3)}`
          : snapshot.roughness.globalManning != null
            ? `n = ${snapshot.roughness.globalManning.toFixed(3)}`
            : 'Tanımlı değil',
    },
    {
      label: 'Mansap Eğimi (S0)',
      value: slopeInfo ? `${slopeInfo.slope.toFixed(5)} m/m (%${slopeInfo.percent.toFixed(3)})` : 'Tanımlı değil',
    },
    {
      label: 'Akım / Pik Debi',
      value: hydroInfo ? `${hydroInfo.peakFlowM3s.toFixed(2)} m³/s (${hydroInfo.durationHours} sa)` : 'Tanımlı değil',
    },
  ]);

  if (slopeInfo) {
    drawTable(
      ['Eğim Yöntemi', 'Eğim (m/m)', 'Eğim (%)', 'Kot Farkı ΔZ (m)', 'Hat Boyu (m)'],
      [440, 260, 240, 270, CONTENT_W - 1210],
      [
        [
          slopeInfo.method || '-',
          slopeInfo.slope.toFixed(6),
          `%${slopeInfo.percent.toFixed(4)}`,
          slopeInfo.deltaZ != null ? slopeInfo.deltaZ.toFixed(2) : '-',
          slopeInfo.reachLengthM != null ? slopeInfo.reachLengthM.toFixed(1) : '-',
        ],
      ]
    );
  }

  // 3. Modüle özel sonuçlar
  if (snapshot.moduleType === 'hydrodynamic' && snapshot.hydrodynamic) {
    const hydro = snapshot.hydrodynamic;
    const overbankCount = hydro.simResults.filter((r) => r.isOverbank).length;
    const maxDepth = hydro.simResults.length ? Math.max(...hydro.simResults.map((r) => r.maxDepth)) : 0;
    const maxVel = hydro.simResults.length ? Math.max(...hydro.simResults.map((r) => r.velocity)) : 0;

    drawSectionTitle('3. Hidrodinamik Taşkın Analizi Sonuçları');
    drawKeyValueGrid([
      { label: 'Toplam Enkesit', value: `${hydro.sections.length} adet` },
      { label: 'Taşkın Yatağına Taşan', value: `${overbankCount} kesit` },
      { label: 'Maksimum Su Derinliği', value: `${maxDepth.toFixed(2)} m` },
      { label: 'Maksimum Akış Hızı', value: `${maxVel.toFixed(2)} m/s` },
      {
        label: hydro.rasMapperAreaM2 != null ? 'Taşkın Alanı (RAS Mapper)' : 'Taşkın Yayılım Alanı',
        value:
          hydro.rasMapperAreaM2 != null
            ? `${(hydro.rasMapperAreaM2 / 10000).toFixed(2)} ha (${Math.round(hydro.rasMapperAreaM2).toLocaleString('tr-TR')} m²)`
            : hydro.totalFloodAreaHa
              ? `${hydro.totalFloodAreaHa.toFixed(2)} ha`
              : '-',
      },
      {
        label: 'Sanat Yapısı Sayısı',
        value: `${hydro.structures.length} adet`,
      },
    ]);

    if (hydro.structureResults.length > 0) {
      drawSectionTitle('4. Sanat Yapıları (Köprü & Menfez) Güvenlik Raporu');
      drawTable(
        ['Yapı Adı', 'Tip', 'İstasyon', 'Durum', 'Menba Kotu', 'Hava Payı', 'Kabarma Δh'],
        [330, 170, 180, 250, 180, 180, CONTENT_W - 1290],
        hydro.structureResults.map((sr) => [
          sr.structure.name,
          sr.structure.type === 'bridge' ? 'Köprü' : sr.structure.type === 'box_culvert' ? 'Kutu Menfez' : 'Boru Menfez',
          `Km ${(sr.station / 1000).toFixed(3)}`,
          sr.isOvertopped ? 'Yol Üstü Taştı' : sr.flowState === 'pressure' ? 'Kiriş Boğuldu' : 'Serbest Emniyetli',
          `${sr.upstreamWSE.toFixed(2)} m`,
          `${sr.freeboard.toFixed(2)} m`,
          `+${sr.backwaterRise.toFixed(2)} m`,
        ])
      );
    }

    if (hydro.simResults.length > 0) {
      drawSectionTitle('5. Enkesit Bazlı Hidrolik Tablo ve Pürüzlülük Katsayıları');
      drawTable(
        ['İstasyon', 'Taban Kotu', 'Su Kotu', 'Derinlik', 'Hız (m/s)', 'Froude', 'n (LOB/Ana/ROB)', 'Durum'],
        [150, 150, 150, 140, 140, 120, 320, CONTENT_W - 1170],
        hydro.simResults.map((r, idx) => {
          const sec = hydro.sections[idx];
          const nText = `${(sec?.nLOB ?? snapshot.roughness.manningLOB ?? 0.06).toFixed(3)}/${(
            sec?.nMain ?? snapshot.roughness.manningMain ?? 0.035
          ).toFixed(3)}/${(sec?.nROB ?? snapshot.roughness.manningROB ?? 0.06).toFixed(3)}`;
          return [
            `Km ${(r.station / 1000).toFixed(3)}`,
            `${r.bedElevation.toFixed(2)} m`,
            `${r.waterElevation.toFixed(2)} m`,
            `${r.maxDepth.toFixed(2)} m`,
            `${r.velocity.toFixed(2)}`,
            `${r.froudeNumber.toFixed(2)}`,
            nText,
            r.isOverbank ? 'Taştı' : 'Kanal İçi',
          ];
        })
      );
    }
  } else if (snapshot.moduleType === 'static' && snapshot.staticFlood) {
    const st = snapshot.staticFlood;
    drawSectionTitle('3. Statik Taşkın Analizi Sonuç Özeti');
    drawKeyValueGrid([
      { label: 'Toplam Taşkın Alanı', value: `${Math.round(st.totalAreaM2).toLocaleString('tr-TR')} m²` },
      { label: 'Maksimum Derinlik', value: `${st.maxDepthM.toFixed(2)} m` },
      { label: 'Ortalama Derinlik', value: `${st.avgDepthM.toFixed(2)} m` },
      { label: 'Toplam Taşkın Hacmi', value: `${Math.round(st.totalVolumeM3).toLocaleString('tr-TR')} m³` },
      { label: 'Etkilenen Hücre', value: `${st.floodedCells.toLocaleString('tr-TR')}` },
      {
        label: 'Riskli İnceleme Alanı',
        value:
          st.areaFloodedM2 != null
            ? `${Math.round(st.areaFloodedM2).toLocaleString('tr-TR')} m² (%${(st.areaRiskPercent || 0).toFixed(1)})`
            : 'Alan tanımlı değil',
      },
    ]);
  } else if (snapshot.moduleType === 'dem-generator' && snapshot.dem) {
    drawSectionTitle('3. Üretilen Sayısal Yükseklik Modeli (DEM) İstatistikleri');
    drawKeyValueGrid([
      { label: 'Minimum Kot', value: snapshot.dem.minZ != null ? `${snapshot.dem.minZ.toFixed(2)} m` : '-' },
      { label: 'Maksimum Kot', value: snapshot.dem.maxZ != null ? `${snapshot.dem.maxZ.toFixed(2)} m` : '-' },
      { label: 'Ortalama Kot', value: snapshot.dem.meanZ != null ? `${snapshot.dem.meanZ.toFixed(2)} m` : '-' },
      { label: 'Nokta Sayısı', value: snapshot.dem.pointCount ? `${snapshot.dem.pointCount}` : '-' },
      { label: 'TIN Üçgen Sayısı', value: snapshot.dem.triangleCount ? `${snapshot.dem.triangleCount}` : '-' },
      {
        label: 'Grid Hücre Boyutu',
        value: snapshot.dem.gridInput ? `${snapshot.dem.gridInput.cellSize} m` : '-',
      },
    ]);
  }

  // Embed pages into jsPDF
  pages.forEach((canvasPage, idx) => {
    if (idx > 0) doc.addPage();
    const imgData = canvasPage.toDataURL('image/jpeg', 0.9);
    doc.addImage(imgData, 'JPEG', 0, 0, PAGE_W / 2, PAGE_H / 2);
  });

  return doc.output('blob');
}
