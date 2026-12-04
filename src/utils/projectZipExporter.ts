import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { buildGeoTIFFBuffer } from './demGenerator';
import {
  buildTurkishPdfReportBlob,
  renderCrossSectionJpg,
  renderHydrographJpg,
  renderLongitudinalProfileJpg,
} from './exportChartRenderer';
import {
  ExportItemId,
  ExportProgressState,
  ExportProjectSnapshot,
  ExportSelectionConfig,
  buildZipTimestampSuffix,
  sanitizeArchiveName,
} from './projectExportTypes';

function escapeXml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function yieldFrame(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function formatStationKmSlug(station: number): string {
  const m = Math.max(0, Math.round(station));
  const km = Math.floor(m / 1000);
  const rem = String(m % 1000).padStart(3, '0');
  return `Km_${km}+${rem}`;
}

function csvCell(val: string | number | boolean | null | undefined): string {
  if (val === null || val === undefined) return '';
  const s = String(val);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function toCsvText(headers: string[], rows: Array<Array<string | number | boolean | null | undefined>>): string {
  const headLine = headers.map(csvCell).join(',');
  const bodyLines = rows.map((row) => row.map(csvCell).join(','));
  return '\uFEFF' + [headLine, ...bodyLines].join('\n');
}

export interface ExportItemAvailability {
  available: boolean;
  applicable: boolean;
  statusText: string;
}

export function getExportItemAvailability(
  snapshot: ExportProjectSnapshot
): Record<ExportItemId, ExportItemAvailability> {
  const isHydrodynamic = snapshot.moduleType === 'hydrodynamic';
  const isStatic = snapshot.moduleType === 'static';
  const isDemGen = snapshot.moduleType === 'dem-generator';

  const sectionsCount = snapshot.hydrodynamic?.sections?.length ?? 0;
  const resultsCount = snapshot.hydrodynamic?.simResults?.length ?? 0;
  const structuresCount = snapshot.hydrodynamic?.structures?.length ?? 0;
  const hasBanks =
    (snapshot.leftBankCoords?.length ?? 0) >= 2 || (snapshot.rightBankCoords?.length ?? 0) >= 2;
  const hasDemFile = Boolean(snapshot.dem?.file);
  const hasDemGrid = Boolean(snapshot.dem?.gridInput);
  const hasFloodResult = isHydrodynamic
    ? Boolean(snapshot.hydrodynamic?.floodResultKml || snapshot.hydrodynamic?.rasMapperKml || resultsCount > 0)
    : isStatic
      ? Boolean(snapshot.staticFlood?.floodResultKml || (snapshot.staticFlood && snapshot.staticFlood.floodedCells > 0))
      : false;

  const hasDemPreview = Boolean(snapshot.dem?.previewCanvas || snapshot.dem?.previewImageUrl);

  return {
    kml_centerline: {
      applicable: !isDemGen,
      available: snapshot.centerlineCoords.length >= 2,
      statusText:
        snapshot.centerlineCoords.length >= 2
          ? `Hazır · ${snapshot.centerlineCoords.length} nokta${
              snapshot.thalwegCoords && snapshot.thalwegCoords.length >= 2 ? ' + Talveg KML' : ''
            }`
          : isDemGen
            ? 'Bu modülde uygulanmaz'
            : 'Dere ekseni yüklenmedi',
    },
    kml_banks: {
      applicable: isHydrodynamic,
      available: isHydrodynamic && hasBanks,
      statusText: !isHydrodynamic
        ? 'Yalnızca Hidrodinamik Analizde'
        : hasBanks
          ? 'Hazır · Sol ve Sağ şev hattı'
          : 'Kıyı / şev hattı tanımlı değil',
    },
    kml_study_area: {
      applicable: !isDemGen,
      available: snapshot.studyAreaPolygons.length > 0,
      statusText:
        snapshot.studyAreaPolygons.length > 0
          ? `Hazır · ${snapshot.studyAreaPolygons.length} poligon${
              snapshot.studyAreaHa ? ` (${snapshot.studyAreaHa.toFixed(2)} ha)` : ''
            }`
          : isDemGen
            ? 'Bu modülde uygulanmaz'
            : 'Çalışma alanı KML yüklenmedi',
    },
    kml_source_point: {
      applicable: !isDemGen,
      available: Boolean(snapshot.sourcePoint),
      statusText: snapshot.sourcePoint
        ? `Hazır · ${snapshot.sourcePoint.lat.toFixed(4)}, ${snapshot.sourcePoint.lon.toFixed(4)}`
        : isDemGen
          ? 'Bu modülde uygulanmaz'
          : 'Kaynak noktası seçilmedi',
    },
    kml_cross_sections: {
      applicable: isHydrodynamic,
      available: isHydrodynamic && sectionsCount > 0,
      statusText: !isHydrodynamic
        ? 'Yalnızca Hidrodinamik Analizde'
        : sectionsCount > 0
          ? `Hazır · ${sectionsCount} hidrolik kesit`
          : 'Enkesit çıkarılmadı',
    },
    kml_flood_result: {
      applicable: !isDemGen,
      available: hasFloodResult,
      statusText: isDemGen
        ? 'Bu modülde uygulanmaz'
        : hasFloodResult
          ? isHydrodynamic
            ? 'Hazır · RAS Mapper + Birleşik KML & GeoJSON'
            : 'Hazır · Taşkın KML + GeoJSON'
          : 'Henüz taşkın simülasyonu çalıştırılmadı',
    },
    kml_structures: {
      applicable: isHydrodynamic,
      available: isHydrodynamic && structuresCount > 0,
      statusText: !isHydrodynamic
        ? 'Yalnızca Hidrodinamik Analizde'
        : structuresCount > 0
          ? `Hazır · ${structuresCount} köprü/menfez`
          : 'Sanat yapısı tanımlı değil',
    },
    dem_geotiff: {
      applicable: true,
      available: hasDemFile || hasDemGrid,
      statusText: hasDemFile
        ? `Hazır · ${snapshot.dem?.fileName || 'GeoTIFF'} (${(
            (snapshot.dem?.file?.size || 0) /
            (1024 * 1024)
          ).toFixed(1)} MB)`
        : hasDemGrid
          ? `Hazır · ${snapshot.dem!.gridInput!.cols}×${snapshot.dem!.gridInput!.rows} GeoTIFF`
          : 'DEM dosyası yüklenmedi',
    },
    dem_asc: {
      applicable: isDemGen || hasDemGrid,
      available: Boolean(snapshot.dem?.ascText || hasDemGrid),
      statusText:
        snapshot.dem?.ascText || hasDemGrid
          ? 'Hazır · ESRI ASCII (.asc)'
          : 'ASCII grid yalnızca DEM Üretici / aktif grid için üretilir',
    },
    jpg_cross_sections: {
      applicable: isHydrodynamic,
      available: isHydrodynamic && sectionsCount > 0,
      statusText: !isHydrodynamic
        ? 'Yalnızca Hidrodinamik Analizde'
        : sectionsCount > 0
          ? `Hazır · ${sectionsCount} enkesit (${resultsCount > 0 ? 'su kotlu' : 'ham profil'})`
          : 'Enkesit çıkarılmadı',
    },
    jpg_longitudinal_profile: {
      applicable: isHydrodynamic,
      available: isHydrodynamic && sectionsCount >= 2 && resultsCount >= 2,
      statusText: !isHydrodynamic
        ? 'Yalnızca Hidrodinamik Analizde'
        : sectionsCount >= 2 && resultsCount >= 2
          ? 'Hazır · Boyuna profil JPG'
          : 'Hidrodinamik analiz çalıştırılmadı',
    },
    jpg_hydrograph: {
      applicable: isHydrodynamic,
      available: isHydrodynamic && Boolean(snapshot.hydrograph),
      statusText: !isHydrodynamic
        ? 'Yalnızca Hidrodinamik Analizde'
        : snapshot.hydrograph
          ? `Hazır · Qp = ${snapshot.hydrograph.peakFlowM3s.toFixed(1)} m³/s`
          : 'Hidrograf verisi yok',
    },
    jpg_dem_preview: {
      applicable: isDemGen || isStatic,
      available: hasDemPreview,
      statusText: hasDemPreview
        ? 'Hazır · Topoğrafik DEM harita görseli'
        : isHydrodynamic
          ? 'Hidrodinamik modülde enkesit ve profil JPG üretilir'
          : 'Önizleme görseli hazır değil',
    },
    report_excel: {
      applicable: true,
      available: true,
      statusText: 'Hazır · Çok sekmeli Excel (.xlsx)',
    },
    report_pdf: {
      applicable: true,
      available: true,
      statusText: 'Hazır · Özet Mühendislik Raporu (.pdf)',
    },
    report_csv_json: {
      applicable: true,
      available: true,
      statusText: 'Hazır · CSV tabloları + JSON paketi',
    },
  };
}

function buildPolylineKml(name: string, coords: [number, number][], colorHex = 'ffffaa00'): string {
  const coordText = coords.map(([lat, lon]) => `${lon.toFixed(7)},${lat.toFixed(7)},0`).join(' ');
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escapeXml(name)}</name>
    <Style id="lineStyle">
      <LineStyle><color>${colorHex}</color><width>3.5</width></LineStyle>
    </Style>
    <Placemark>
      <name>${escapeXml(name)}</name>
      <styleUrl>#lineStyle</styleUrl>
      <LineString>
        <tessellate>1</tessellate>
        <coordinates>${coordText}</coordinates>
      </LineString>
    </Placemark>
  </Document>
</kml>`;
}

function buildBanksKml(leftCoords: [number, number][], rightCoords: [number, number][]): string {
  let placemarks = '';
  if (leftCoords.length >= 2) {
    placemarks += `
    <Placemark>
      <name>Sol Şev Üstü (LOB)</name>
      <styleUrl>#leftBank</styleUrl>
      <LineString>
        <tessellate>1</tessellate>
        <coordinates>${leftCoords.map(([lat, lon]) => `${lon.toFixed(7)},${lat.toFixed(7)},0`).join(' ')}</coordinates>
      </LineString>
    </Placemark>`;
  }
  if (rightCoords.length >= 2) {
    placemarks += `
    <Placemark>
      <name>Sağ Şev Üstü (ROB)</name>
      <styleUrl>#rightBank</styleUrl>
      <LineString>
        <tessellate>1</tessellate>
        <coordinates>${rightCoords.map(([lat, lon]) => `${lon.toFixed(7)},${lat.toFixed(7)},0`).join(' ')}</coordinates>
      </LineString>
    </Placemark>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Şev Üstleri / Kıyı Çizgileri</name>
    <Style id="leftBank"><LineStyle><color>ff10b981</color><width>2.5</width></LineStyle></Style>
    <Style id="rightBank"><LineStyle><color>ff0099ff</color><width>2.5</width></LineStyle></Style>${placemarks}
  </Document>
</kml>`;
}

function buildStudyAreaKml(name: string, polygons: [number, number][][], areaHa?: number): string {
  const polyMarks = polygons
    .map((ring, idx) => {
      if (ring.length < 3) return '';
      const closed =
        ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]
          ? ring
          : [...ring, ring[0]];
      return `
    <Placemark>
      <name>${escapeXml(polygons.length > 1 ? `${name} #${idx + 1}` : name)}${
        areaHa ? ` (${areaHa.toFixed(2)} ha)` : ''
      }</name>
      <styleUrl>#studyArea</styleUrl>
      <Polygon>
        <tessellate>1</tessellate>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>${closed.map(([lat, lon]) => `${lon.toFixed(7)},${lat.toFixed(7)},0`).join(' ')}</coordinates>
          </LinearRing>
        </outerBoundaryIs>
      </Polygon>
    </Placemark>`;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Çalışma Alanı (${escapeXml(name)})</name>
    <Style id="studyArea">
      <LineStyle><color>ff00ff00</color><width>2.5</width></LineStyle>
      <PolyStyle><color>2600ff00</color><fill>1</fill><outline>1</outline></PolyStyle>
    </Style>${polyMarks}
  </Document>
</kml>`;
}

function buildSourcePointKml(sp: NonNullable<ExportProjectSnapshot['sourcePoint']>): string {
  const descParts = [
    `Koordinat (WGS84): ${sp.lat.toFixed(6)}, ${sp.lon.toFixed(6)}`,
    sp.elevationM != null ? `Zemin Kotu: ${sp.elevationM.toFixed(2)} m` : null,
    sp.waterSurfaceElevationM != null ? `Su Kotu (WSE): ${sp.waterSurfaceElevationM.toFixed(2)} m` : null,
    sp.flowRateM3s != null ? `Debi: ${sp.flowRateM3s.toFixed(2)} m³/s` : null,
    sp.stationM != null ? `İstasyon: Km ${(sp.stationM / 1000).toFixed(3)}` : null,
    sp.sourceMethod ? `Kaynak Yöntemi: ${sp.sourceMethod}` : null,
  ].filter(Boolean);

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Kaynak Noktası Verisi</name>
    <Style id="sourcePin">
      <IconStyle>
        <color>ff0000ff</color>
        <scale>1.2</scale>
        <Icon><href>http://maps.google.com/mapfiles/kml/shapes/placemark_circle.png</href></Icon>
      </IconStyle>
    </Style>
    <Placemark>
      <name>${escapeXml(sp.label)}</name>
      <description><![CDATA[${descParts.join(' | ')}]]></description>
      <styleUrl>#sourcePin</styleUrl>
      <Point>
        <coordinates>${sp.lon.toFixed(7)},${sp.lat.toFixed(7)},${(sp.elevationM ?? 0).toFixed(2)}</coordinates>
      </Point>
    </Placemark>
  </Document>
</kml>`;
}

function buildStructuresKml(snapshot: ExportProjectSnapshot): string | null {
  const structures = snapshot.hydrodynamic?.structures || [];
  if (structures.length === 0) return null;
  const resMap = new Map(
    (snapshot.hydrodynamic?.structureResults || []).map((sr) => [sr.structure.id, sr])
  );

  const placemarks = structures
    .map((s) => {
      let coord = s.coordinates;
      if (!coord && snapshot.hydrodynamic?.sections?.length) {
        const nearest = snapshot.hydrodynamic.sections.reduce((prev, curr) =>
          Math.abs(curr.station - s.station) < Math.abs(prev.station - s.station) ? curr : prev
        );
        coord = nearest.centerCoord;
      }
      if (!coord) return '';
      const sr = resMap.get(s.id);
      const typeLabel =
        s.type === 'bridge' ? 'Köprü' : s.type === 'box_culvert' ? 'Kutu Menfez' : 'Boru Menfez';
      const desc = [
        `Tip: ${typeLabel}`,
        `İstasyon: Km ${(s.station / 1000).toFixed(3)}`,
        `Yol Kotu: ${s.roadElevation.toFixed(2)} m`,
        `Kiriş Altı Kotu: ${s.lowChordElevation.toFixed(2)} m`,
        `Taban Kotu: ${s.invertElevation.toFixed(2)} m`,
        `Net Açıklık: ${s.openingWidth.toFixed(2)} m × ${s.barrelCount} göz`,
        sr
          ? `Durum: ${
              sr.isOvertopped ? 'Yol Üstü Taştı' : sr.flowState === 'pressure' ? 'Kiriş Boğuldu' : 'Serbest Emniyetli'
            } | Hava Payı: ${sr.freeboard.toFixed(2)} m | Kabarma: +${sr.backwaterRise.toFixed(2)} m`
          : null,
      ]
        .filter(Boolean)
        .join(' | ');

      return `
    <Placemark>
      <name>${escapeXml(s.name)} (Km ${(s.station / 1000).toFixed(3)})</name>
      <description><![CDATA[${desc}]]></description>
      <styleUrl>${sr?.isOvertopped ? '#structDanger' : '#structSafe'}</styleUrl>
      <Point>
        <coordinates>${coord[1].toFixed(7)},${coord[0].toFixed(7)},${s.roadElevation.toFixed(2)}</coordinates>
      </Point>
    </Placemark>`;
    })
    .filter(Boolean)
    .join('');

  if (!placemarks) return null;

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Sanat Yapıları (Köprü ve Menfezler)</name>
    <Style id="structSafe"><IconStyle><color>ff10b981</color><scale>1.1</scale></IconStyle></Style>
    <Style id="structDanger"><IconStyle><color>ff0000ff</color><scale>1.2</scale></IconStyle></Style>${placemarks}
  </Document>
</kml>`;
}

function buildCrossSectionsKml(snapshot: ExportProjectSnapshot): string | null {
  const sections = snapshot.hydrodynamic?.sections || [];
  const simResults = snapshot.hydrodynamic?.simResults || [];
  if (sections.length === 0) return null;

  const placemarks = sections
    .map((sec, idx) => {
      if (!sec.cutLine) return '';
      const res = simResults[idx];
      const isOver = res ? res.isOverbank : false;
      const desc = res
        ? `İstasyon: ${sec.station} m | Su Kotu: ${res.waterElevation.toFixed(2)} m | Derinlik: ${res.maxDepth.toFixed(2)} m | Hız: ${res.velocity.toFixed(2)} m/s | Froude: ${res.froudeNumber.toFixed(2)}`
        : `İstasyon: ${sec.station} m`;
      return `
    <Placemark>
      <name>Enkesit Km ${(sec.station / 1000).toFixed(3)}</name>
      <description><![CDATA[${desc}]]></description>
      <styleUrl>${isOver ? '#transectFlood' : '#transectNorm'}</styleUrl>
      <LineString>
        <tessellate>1</tessellate>
        <coordinates>${sec.cutLine[0][1].toFixed(7)},${sec.cutLine[0][0].toFixed(7)},0 ${sec.cutLine[1][1].toFixed(7)},${sec.cutLine[1][0].toFixed(7)},0</coordinates>
      </LineString>
    </Placemark>`;
    })
    .filter(Boolean)
    .join('');

  if (!placemarks) return null;

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Hidrolik Kesitler</name>
    <Style id="transectNorm"><LineStyle><color>ff00ff00</color><width>2</width></LineStyle></Style>
    <Style id="transectFlood"><LineStyle><color>ff0055ff</color><width>3</width></LineStyle></Style>${placemarks}
  </Document>
</kml>`;
}

function buildExcelWorkbookBuffer(snapshot: ExportProjectSnapshot, projectName: string): ArrayBuffer {
  const wb = XLSX.utils.book_new();

  // 1. Proje Özeti
  const summaryRows = [
    { Parametre: 'Proje Adı', Deger: projectName },
    { Parametre: 'Aktif Modül', Deger: snapshot.moduleTitle },
    { Parametre: 'Koordinat Sistemi (CRS)', Deger: `${snapshot.crsCode} - ${snapshot.crsName}` },
    { Parametre: 'Dışa Aktarım Tarihi', Deger: new Date(snapshot.exportedAtIso).toLocaleString('tr-TR') },
    {
      Parametre: 'Dere Ekseni',
      Deger: snapshot.centerlineCoords.length > 0 ? `${snapshot.centerlineCoords.length} nokta` : 'Yok',
    },
    {
      Parametre: 'Çalışma Alanı',
      Deger: snapshot.studyAreaHa
        ? `${snapshot.studyAreaName || 'Çalışma Alanı'} (${snapshot.studyAreaHa.toFixed(2)} ha)`
        : snapshot.studyAreaName || 'Yok',
    },
    {
      Parametre: 'Kaynak Noktası (Lat, Lon)',
      Deger: snapshot.sourcePoint
        ? `${snapshot.sourcePoint.lat.toFixed(6)}, ${snapshot.sourcePoint.lon.toFixed(6)}`
        : 'Yok',
    },
    {
      Parametre: 'Kaynak Zemin Kotu (m)',
      Deger: snapshot.sourcePoint?.elevationM != null ? snapshot.sourcePoint.elevationM.toFixed(2) : '-',
    },
    {
      Parametre: 'DEM Dosyası / Grid',
      Deger:
        snapshot.dem?.fileName ||
        (snapshot.dem?.gridInput ? `${snapshot.dem.gridInput.cols}x${snapshot.dem.gridInput.rows}` : 'Yok'),
    },
    ...(snapshot.moduleType === 'hydrodynamic' && snapshot.hydrodynamic
      ? [
          {
            Parametre:
              snapshot.hydrodynamic.rasMapperAreaM2 != null
                ? 'Taşkın Yayılım Alanı (RAS Mapper)'
                : 'Taşkın Yayılım Alanı',
            Deger:
              snapshot.hydrodynamic.rasMapperAreaM2 != null
                ? `${Math.round(snapshot.hydrodynamic.rasMapperAreaM2).toLocaleString('tr-TR')} m² (${(
                    snapshot.hydrodynamic.rasMapperAreaM2 / 10000
                  ).toFixed(2)} ha)`
                : snapshot.hydrodynamic.totalFloodAreaM2 != null
                  ? `${Math.round(snapshot.hydrodynamic.totalFloodAreaM2).toLocaleString('tr-TR')} m² (${(
                      snapshot.hydrodynamic.totalFloodAreaM2 / 10000
                    ).toFixed(2)} ha)`
                  : '-',
          },
          ...(snapshot.hydrodynamic.maxPixelDepthM != null
            ? [
                {
                  Parametre: 'Maksimum Piksel Su Derinliği (RAS Mapper)',
                  Deger: `${snapshot.hydrodynamic.maxPixelDepthM.toFixed(2)} m`,
                },
              ]
            : []),
        ]
      : []),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), 'Proje_Ozeti');

  // 2. Pürüzlülük (Manning n) Raporu
  const roughnessRows: any[] = [
    {
      Kapsam: 'Global / Varsayılan',
      Istasyon_m: '-',
      Sol_Taskin_nLOB:
        snapshot.roughness.manningLOB ?? snapshot.roughness.globalManning ?? '-',
      Ana_Kanal_nMain:
        snapshot.roughness.manningMain ?? snapshot.roughness.globalManning ?? '-',
      Sag_Taskin_nROB:
        snapshot.roughness.manningROB ?? snapshot.roughness.globalManning ?? '-',
      Tasma_Durumu: '-',
    },
    ...snapshot.roughness.sectionRows.map((r) => ({
      Kapsam: 'Enkesit',
      Istasyon_m: r.station,
      Sol_Taskin_nLOB: Number(r.nLOB.toFixed(4)),
      Ana_Kanal_nMain: Number(r.nMain.toFixed(4)),
      Sag_Taskin_nROB: Number(r.nROB.toFixed(4)),
      Tasma_Durumu: r.isOverbank === undefined ? '-' : r.isOverbank ? 'Taşkın Yatağına Taştı' : 'Ana Kanalda',
    })),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(roughnessRows), 'Puruzluluk_Manning');

  // 3. Mansap Eğimi Raporu
  const slopeRows = snapshot.downstreamSlope
    ? [
        {
          Hesaplama_Yontemi: snapshot.downstreamSlope.method,
          Mansap_Egimi_m_m: Number(snapshot.downstreamSlope.slope.toFixed(6)),
          Mansap_Egimi_Yuzde: Number(snapshot.downstreamSlope.percent.toFixed(4)),
          Kot_Farki_DeltaZ_m: snapshot.downstreamSlope.deltaZ ?? '-',
          Hat_Uzunlugu_m: snapshot.downstreamSlope.reachLengthM ?? '-',
          Menba_Kotu_m: snapshot.downstreamSlope.upstreamZ ?? '-',
          Mansap_Kotu_m: snapshot.downstreamSlope.downstreamZ ?? '-',
        },
      ]
    : [{ Bilgi: 'Mansap eğimi verisi tanımlı değil' }];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(slopeRows), 'Mansap_Egimi');

  // 4. Akım Hidrograf Verisi
  const hydroRows: any[] = [];
  if (snapshot.hydrograph) {
    const up = snapshot.hydrograph.upstreamSeries || snapshot.hydrograph.inputSeries;
    const down = snapshot.hydrograph.downstreamSeries || [];
    if (up.length > 0) {
      up.forEach((pt, idx) => {
        hydroRows.push({
          Akis_Modu: snapshot.hydrograph!.flowMode,
          Zaman_Saat: Number(pt.timeHours.toFixed(3)),
          Menba_Debi_m3s: Number(pt.flowM3s.toFixed(3)),
          Mansap_Debi_m3s: down[idx] ? Number(down[idx].flowM3s.toFixed(3)) : '-',
          Pik_Debi_m3s: snapshot.hydrograph!.peakFlowM3s,
        });
      });
    } else {
      hydroRows.push({
        Akis_Modu: snapshot.hydrograph.flowMode,
        Zaman_Saat: 0,
        Menba_Debi_m3s: snapshot.hydrograph.peakFlowM3s,
        Mansap_Debi_m3s: snapshot.hydrograph.peakFlowM3s,
        Sure_Saat: snapshot.hydrograph.durationHours,
      });
    }
  } else {
    hydroRows.push({ Bilgi: 'Hidrograf verisi tanımlı değil' });
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(hydroRows), 'Akim_Hidrografi');

  // 5. Sanat Yapıları Detayı
  const structRows =
    snapshot.hydrodynamic && snapshot.hydrodynamic.structures.length > 0
      ? snapshot.hydrodynamic.structures.map((s) => {
          const sr = snapshot.hydrodynamic!.structureResults.find((r) => r.structure.id === s.id);
          return {
            Yapi_Adi: s.name,
            Tip: s.type,
            Istasyon_m: s.station,
            Enlem: s.coordinates?.[0] ?? '-',
            Boylam: s.coordinates?.[1] ?? '-',
            Yol_Kotu_m: s.roadElevation,
            Kiris_Alti_Kotu_m: s.lowChordElevation,
            Taban_Kotu_m: s.invertElevation,
            Aciklik_Genisligi_m: s.openingWidth,
            Goz_Sayisi: s.barrelCount,
            Ayak_Sayisi: s.pierCount,
            Akis_Durumu: sr
              ? sr.isOvertopped
                ? 'Yol Üstü Taştı'
                : sr.flowState === 'pressure'
                  ? 'Kiriş Boğuldu'
                  : 'Serbest Emniyetli'
              : 'Hesaplanmadı',
            Menba_Su_Kotu_m: sr ? Number(sr.upstreamWSE.toFixed(3)) : '-',
            Mansap_Su_Kotu_m: sr ? Number(sr.downstreamWSE.toFixed(3)) : '-',
            Hava_Payi_m: sr ? Number(sr.freeboard.toFixed(3)) : '-',
            Kabarma_DeltaH_m: sr ? Number(sr.backwaterRise.toFixed(3)) : '-',
          };
        })
      : [{ Bilgi: 'Sanat yapısı tanımlı değil' }];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(structRows), 'Sanat_Yapilari');

  // 6. Modül Sonuç Sayfası
  if (snapshot.moduleType === 'hydrodynamic' && snapshot.hydrodynamic?.simResults.length) {
    const resRows = snapshot.hydrodynamic.simResults.map((r, i) => ({
      Kesit_No: i + 1,
      Istasyon_m: r.station,
      Taban_Kotu_m: Number(r.bedElevation.toFixed(2)),
      Su_Kotu_m: Number(r.waterElevation.toFixed(2)),
      Enerji_Kotu_m: Number(r.energyElevation.toFixed(2)),
      Su_Derinligi_m: Number(r.maxDepth.toFixed(2)),
      Akis_Hizi_ms: Number(r.velocity.toFixed(2)),
      Islak_Alan_m2: Number(r.area.toFixed(2)),
      Ust_Genislik_m: Number(r.topWidth.toFixed(2)),
      Froude_Sayisi: Number(r.froudeNumber.toFixed(3)),
      Rejim: r.flowRegime || '-',
      Kanal_Durumu: r.isOverbank ? 'Taşkın Yatağında' : 'Ana Kanalda',
      Sanat_Yapisi: r.structureEffect?.structureName || '-',
      Kabarma_m: r.structureEffect ? Number(r.structureEffect.backwaterRise.toFixed(2)) : 0,
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resRows), 'Hidrodinamik_Sonuclar');
  } else if (snapshot.moduleType === 'static' && snapshot.staticFlood) {
    const st = snapshot.staticFlood;
    const staticRows = [
      { Metrik: 'Simülasyon Yöntemi', Deger: st.method === 'bathtub' ? 'Statik Taşkın Analizi (Çanak)' : st.method || 'bathtub' },
      { Metrik: 'Su Seviyesi Modu', Deger: st.waterLevelMode },
      { Metrik: 'Su Seviyesi Artışı (m)', Deger: st.bathtubLevelM },
      { Metrik: 'Hedef Su Kotu (m)', Deger: st.targetWaterElevationM ?? '-' },
      { Metrik: 'Toplam Taşkın Alanı (m²)', Deger: Math.round(st.totalAreaM2) },
      { Metrik: 'Maksimum Derinlik (m)', Deger: Number(st.maxDepthM.toFixed(3)) },
      { Metrik: 'Ortalama Derinlik (m)', Deger: Number(st.avgDepthM.toFixed(3)) },
      { Metrik: 'Toplam Hacim (m³)', Deger: Math.round(st.totalVolumeM3) },
      { Metrik: 'Etkilenen Hücre Sayısı', Deger: st.floodedCells },
      { Metrik: 'İnceleme Alanı Riskli Alan (m²)', Deger: st.areaFloodedM2 ?? '-' },
      { Metrik: 'İnceleme Alanı Risk Oranı (%)', Deger: st.areaRiskPercent ?? '-' },
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(staticRows), 'Statik_Taskin_Ozeti');
  }

  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

export async function exportProjectAsZip(
  snapshot: ExportProjectSnapshot,
  config: ExportSelectionConfig,
  onProgress?: (state: ExportProgressState) => void,
  signal?: AbortSignal
): Promise<{ fileName: string; fileCount: number }> {
  const checkAbort = () => {
    if (signal?.aborted) {
      throw new Error('Dışarı aktarma işlemi kullanıcı tarafından iptal edildi.');
    }
  };

  const zip = new JSZip();
  const safeProject = sanitizeArchiveName(config.projectName || snapshot.defaultProjectName);
  const timestamp = buildZipTimestampSuffix();
  const zipFileName = `${safeProject}_Cikti_Paketi_${timestamp}.zip`;
  const root = zip.folder(safeProject)!;
  const fVector = root.folder('01_Vektor_ve_KML')!;
  const fRaster = root.folder('02_DEM_Raster')!;
  const fCharts = root.folder('03_Enkesit_ve_Grafikler')!;
  const fReports = root.folder('04_Muhendislik_Raporlari')!;

  let addedCount = 0;
  const reportProgress = (percent: number, stageLabel: string, detailLabel?: string) => {
    onProgress?.({ percent: Math.min(99, Math.max(0, Math.round(percent))), stageLabel, detailLabel });
  };

  reportProgress(5, 'Vektör ve KML katmanları hazırlanıyor...');
  checkAbort();

  // 1. KML & Vector Layers
  if (config.selectedItems.kml_centerline && snapshot.centerlineCoords.length >= 2) {
    fVector.file(
      'dere_ekseni.kml',
      buildPolylineKml(snapshot.centerlineName || 'Dere Ekseni', snapshot.centerlineCoords, 'ffffaa00')
    );
    addedCount++;
    if (snapshot.thalwegCoords && snapshot.thalwegCoords.length >= 2) {
      fVector.file(
        'talveg_ekseni.kml',
        buildPolylineKml('DEM Tespit Edilen Talveg Ekseni', snapshot.thalwegCoords, 'ff00ffff')
      );
      addedCount++;
    }
  }

  if (
    config.selectedItems.kml_banks &&
    ((snapshot.leftBankCoords?.length ?? 0) >= 2 || (snapshot.rightBankCoords?.length ?? 0) >= 2)
  ) {
    fVector.file(
      'sev_ustleri_banklar.kml',
      buildBanksKml(snapshot.leftBankCoords || [], snapshot.rightBankCoords || [])
    );
    addedCount++;
  }

  if (config.selectedItems.kml_study_area && snapshot.studyAreaPolygons.length > 0) {
    fVector.file(
      'calisma_alani.kml',
      buildStudyAreaKml(
        snapshot.studyAreaName || 'Çalışma Alanı',
        snapshot.studyAreaPolygons,
        snapshot.studyAreaHa
      )
    );
    addedCount++;
  }

  if (config.selectedItems.kml_source_point && snapshot.sourcePoint) {
    fVector.file('kaynak_noktasi.kml', buildSourcePointKml(snapshot.sourcePoint));
    addedCount++;
  }

  if (config.selectedItems.kml_cross_sections && snapshot.moduleType === 'hydrodynamic') {
    const sectionsKml = buildCrossSectionsKml(snapshot);
    if (sectionsKml) {
      fVector.file('hidrolik_kesitler.kml', sectionsKml);
      addedCount++;
    }
  }

  if (config.selectedItems.kml_structures && snapshot.moduleType === 'hydrodynamic') {
    const structKml = buildStructuresKml(snapshot);
    if (structKml) {
      fVector.file('sanat_yapilari.kml', structKml);
      addedCount++;
    }
  }

  if (config.selectedItems.kml_flood_result) {
    const floodKml = snapshot.hydrodynamic?.floodResultKml || snapshot.staticFlood?.floodResultKml;
    if (floodKml) {
      fVector.file('taskin_sonucu.kml', floodKml);
      addedCount++;
    }
    if (snapshot.hydrodynamic?.rasMapperKml) {
      fVector.file('ras_mapper_sonucu.kml', snapshot.hydrodynamic.rasMapperKml);
      addedCount++;
    }
    const geojson = snapshot.hydrodynamic?.floodGeoJson || snapshot.staticFlood?.floodGeoJson;
    if (geojson) {
      fVector.file('taskin_sinirlari.geojson', JSON.stringify(geojson, null, 2));
      addedCount++;
    }
  }

  await yieldFrame();
  checkAbort();

  // 2. Raster DEM
  if (config.selectedItems.dem_geotiff && snapshot.dem) {
    reportProgress(14, 'DEM GeoTIFF verisi pakete ekleniyor...');
    const preferActiveGrid =
      config.largeDemPolicy === 'active-grid' && Boolean(snapshot.dem.gridInput);

    if (!preferActiveGrid && snapshot.dem.file) {
      const buf = await snapshot.dem.file.arrayBuffer();
      const origName = snapshot.dem.fileName || snapshot.dem.file.name;
      const tifName = origName.toLowerCase().endsWith('.tif') || origName.toLowerCase().endsWith('.tiff')
        ? sanitizeArchiveName(origName.replace(/\.(tiff?|asc)$/i, '')) + '.tif'
        : 'dem_arazi_modeli.tif';
      fRaster.file(tifName, buf);
      addedCount++;
    } else if (snapshot.dem.gridInput) {
      const tifBuf = buildGeoTIFFBuffer(snapshot.dem.gridInput);
      fRaster.file('dem_arazi_modeli.tif', tifBuf);
      addedCount++;
    }
  }

  if (config.selectedItems.dem_asc && snapshot.dem) {
    if (snapshot.dem.ascText) {
      fRaster.file('dem_grid_ozeti.asc', snapshot.dem.ascText);
      addedCount++;
    } else if (snapshot.dem.gridInput) {
      const g = snapshot.dem.gridInput;
      const lines = [
        `ncols         ${g.cols}`,
        `nrows         ${g.rows}`,
        `xllcorner     ${g.minX.toFixed(3)}`,
        `yllcorner     ${g.minY.toFixed(3)}`,
        `cellsize      ${g.cellSize}`,
        `NODATA_value  -9999`,
      ];
      for (let r = g.rows - 1; r >= 0; r--) {
        const rowVals: string[] = [];
        for (let c = 0; c < g.cols; c++) {
          const val = g.grid[r * g.cols + c];
          rowVals.push(isNaN(val) ? '-9999' : val.toFixed(2));
        }
        lines.push(rowVals.join(' '));
      }
      fRaster.file('dem_grid_ozeti.asc', lines.join('\n'));
      addedCount++;
    }
  }

  await yieldFrame();
  checkAbort();

  // 3. JPG Cross-Sections & Charts
  if (snapshot.moduleType === 'hydrodynamic' && snapshot.hydrodynamic) {
    const { sections, simResults, structures, structureResults, dynamicResults } = snapshot.hydrodynamic;

    if (config.selectedItems.jpg_cross_sections && sections.length > 0) {
      const selectedSet = new Set(config.selectedStations);
      const targetIndices: number[] = [];

      sections.forEach((sec, idx) => {
        const res = simResults[idx];
        if (config.crossSectionScope === 'all') {
          targetIndices.push(idx);
        } else if (config.crossSectionScope === 'overbank') {
          const hasStructAlert = structureResults.some(
            (sr) => Math.abs(sr.station - sec.station) < 1 && (sr.isOvertopped || sr.freeboard < 0.5)
          );
          if (res?.isOverbank || hasStructAlert) targetIndices.push(idx);
        } else if (config.crossSectionScope === 'selected') {
          if (selectedSet.has(sec.station)) targetIndices.push(idx);
        }
      });

      const fSections = fCharts.folder('Enkesitler')!;
      const totalImgs = targetIndices.length;
      const globalManning = {
        nLOB: snapshot.roughness.manningLOB ?? 0.06,
        nMain: snapshot.roughness.manningMain ?? 0.035,
        nROB: snapshot.roughness.manningROB ?? 0.06,
      };

      for (let i = 0; i < totalImgs; i++) {
        checkAbort();
        const idx = targetIndices[i];
        const sec = sections[idx];
        const res = simResults[idx];
        const matchedSr = structureResults.find((sr) => Math.abs(sr.station - sec.station) < 1);
        const matchedStruct =
          matchedSr?.structure || structures.find((s) => Math.abs(s.station - sec.station) < 1);

        const pct = 20 + (i / Math.max(1, totalImgs)) * 45;
        reportProgress(
          pct,
          'Enkesit JPG görselleri oluşturuluyor...',
          `${i + 1} / ${totalImgs} (${formatStationKmSlug(sec.station)})`
        );

        const jpgBlob = await renderCrossSectionJpg(
          sec,
          res,
          matchedSr,
          matchedStruct,
          globalManning,
          config.jpgQuality
        );
        fSections.file(`${formatStationKmSlug(sec.station)}_Enkesit.jpg`, jpgBlob);
        addedCount++;

        if (i % 3 === 2) await yieldFrame();
      }
    }

    if (
      config.selectedItems.jpg_longitudinal_profile &&
      sections.length >= 2 &&
      simResults.length >= 2
    ) {
      checkAbort();
      reportProgress(68, 'Boyuna su yüzeyi profili JPG üretiliyor...');
      const profBlob = await renderLongitudinalProfileJpg(
        sections,
        simResults,
        structures,
        config.jpgQuality
      );
      fCharts.file('boyuna_su_yuzeyi_profili.jpg', profBlob);
      addedCount++;
    }

    if (config.selectedItems.jpg_hydrograph && snapshot.hydrograph) {
      checkAbort();
      reportProgress(72, 'Akım hidrografı JPG üretiliyor...');
      const hydroBlob = await renderHydrographJpg(
        snapshot.hydrograph.flowMode,
        snapshot.hydrograph.peakFlowM3s,
        snapshot.hydrograph.durationHours,
        snapshot.hydrograph.inputSeries,
        dynamicResults,
        config.jpgQuality
      );
      fCharts.file('akim_hidrografi.jpg', hydroBlob);
      addedCount++;
    }
  } else if (config.selectedItems.jpg_dem_preview && snapshot.dem) {
    reportProgress(68, 'DEM harita önizleme görseli hazırlanıyor...');
    if (snapshot.dem.previewCanvas) {
      const blob = await new Promise<Blob | null>((resolve) =>
        snapshot.dem!.previewCanvas!.toBlob((b) => resolve(b), 'image/jpeg', 0.92)
      );
      if (blob) {
        fCharts.file('dem_yukseklik_haritasi.jpg', blob);
        addedCount++;
      }
    } else if (snapshot.dem.previewImageUrl) {
      try {
        const res = await fetch(snapshot.dem.previewImageUrl);
        const blob = await res.blob();
        fCharts.file('dem_yukseklik_haritasi.png', blob);
        addedCount++;
      } catch {
        // ignore preview fetch error
      }
    }
  }

  await yieldFrame();
  checkAbort();

  // 4. Engineering Reports (Excel, PDF, CSV + JSON)
  if (config.selectedItems.report_excel) {
    reportProgress(76, 'Excel mühendislik tabloları oluşturuluyor...');
    const xlsxBuf = buildExcelWorkbookBuffer(snapshot, config.projectName || snapshot.defaultProjectName);
    fReports.file(`${safeProject}_Muhendislik_Tablolari.xlsx`, xlsxBuf);
    addedCount++;
  }

  if (config.selectedItems.report_pdf) {
    reportProgress(81, 'PDF özet mühendislik raporu oluşturuluyor...');
    const pdfBlob = await buildTurkishPdfReportBlob(
      snapshot,
      config.projectName || snapshot.defaultProjectName
    );
    fReports.file(`${safeProject}_Ozet_Rapor.pdf`, pdfBlob);
    addedCount++;
  }

  if (config.selectedItems.report_csv_json) {
    reportProgress(86, 'CSV tabloları ve JSON veri paketi oluşturuluyor...');
    // Pürüzlülük raporu CSV
    const roughCsv = toCsvText(
      ['Kapsam', 'Istasyon_m', 'n_LOB', 'n_AnaKanal', 'n_ROB', 'Tasma_Durumu'],
      [
        [
          'Global',
          '-',
          snapshot.roughness.manningLOB ?? snapshot.roughness.globalManning ?? '',
          snapshot.roughness.manningMain ?? snapshot.roughness.globalManning ?? '',
          snapshot.roughness.manningROB ?? snapshot.roughness.globalManning ?? '',
          '-',
        ],
        ...snapshot.roughness.sectionRows.map((r) => [
          'Enkesit',
          r.station,
          r.nLOB.toFixed(4),
          r.nMain.toFixed(4),
          r.nROB.toFixed(4),
          r.isOverbank === undefined ? '-' : r.isOverbank ? 'Taştı' : 'Ana Kanal',
        ]),
      ]
    );
    fReports.file('puruzluluk_raporu.csv', roughCsv);
    addedCount++;

    // Mansap eğimi CSV
    if (snapshot.downstreamSlope) {
      const slopeCsv = toCsvText(
        ['Yontem', 'Egim_m_m', 'Egim_Yuzde', 'DeltaZ_m', 'Hat_Uzunlugu_m', 'Menba_Kotu_m', 'Mansap_Kotu_m'],
        [
          [
            snapshot.downstreamSlope.method,
            snapshot.downstreamSlope.slope.toFixed(6),
            snapshot.downstreamSlope.percent.toFixed(4),
            snapshot.downstreamSlope.deltaZ ?? '',
            snapshot.downstreamSlope.reachLengthM ?? '',
            snapshot.downstreamSlope.upstreamZ ?? '',
            snapshot.downstreamSlope.downstreamZ ?? '',
          ],
        ]
      );
      fReports.file('mansap_egimi_raporu.csv', slopeCsv);
      addedCount++;
    }

    // Akım hidrografı CSV
    if (snapshot.hydrograph) {
      const up = snapshot.hydrograph.upstreamSeries || snapshot.hydrograph.inputSeries;
      const down = snapshot.hydrograph.downstreamSeries || [];
      const hydroRows =
        up.length > 0
          ? up.map((p, i) => [
              snapshot.hydrograph!.flowMode,
              p.timeHours.toFixed(3),
              p.flowM3s.toFixed(3),
              down[i] ? down[i].flowM3s.toFixed(3) : '',
            ])
          : [[snapshot.hydrograph.flowMode, 0, snapshot.hydrograph.peakFlowM3s, snapshot.hydrograph.peakFlowM3s]];
      fReports.file(
        'akim_hidrografi.csv',
        toCsvText(['Akis_Modu', 'Zaman_Saat', 'Menba_Debi_m3s', 'Mansap_Debi_m3s'], hydroRows)
      );
      addedCount++;
    }

    // Kaynak noktası verisi CSV
    if (snapshot.sourcePoint) {
      fReports.file(
        'kaynak_noktasi_verisi.csv',
        toCsvText(
          ['Etiket', 'Enlem_Lat', 'Boylam_Lon', 'Zemin_Kotu_m', 'Su_Kotu_m', 'Debi_m3s', 'Istasyon_m', 'Yontem'],
          [
            [
              snapshot.sourcePoint.label,
              snapshot.sourcePoint.lat.toFixed(6),
              snapshot.sourcePoint.lon.toFixed(6),
              snapshot.sourcePoint.elevationM ?? '',
              snapshot.sourcePoint.waterSurfaceElevationM ?? '',
              snapshot.sourcePoint.flowRateM3s ?? '',
              snapshot.sourcePoint.stationM ?? '',
              snapshot.sourcePoint.sourceMethod ?? '',
            ],
          ]
        )
      );
      addedCount++;
    }

    // Sanat yapıları CSV
    if (snapshot.hydrodynamic && snapshot.hydrodynamic.structures.length > 0) {
      const sRows = snapshot.hydrodynamic.structures.map((s) => {
        const sr = snapshot.hydrodynamic!.structureResults.find((r) => r.structure.id === s.id);
        return [
          s.name,
          s.type,
          s.station,
          s.roadElevation,
          s.lowChordElevation,
          s.invertElevation,
          s.openingWidth,
          s.barrelCount,
          sr ? (sr.isOvertopped ? 'Yol Üstü Taştı' : sr.flowState === 'pressure' ? 'Kiriş Boğuldu' : 'Serbest Emniyetli') : 'Hesaplanmadı',
          sr ? sr.freeboard.toFixed(3) : '',
          sr ? sr.backwaterRise.toFixed(3) : '',
        ];
      });
      fReports.file(
        'sanat_yapilari_detay.csv',
        toCsvText(
          [
            'Yapi_Adi',
            'Tip',
            'Istasyon_m',
            'Yol_Kotu_m',
            'Kiris_Alti_m',
            'Taban_Kotu_m',
            'Aciklik_m',
            'Goz_Sayisi',
            'Durum',
            'Hava_Payi_m',
            'Kabarma_m',
          ],
          sRows
        )
      );
      addedCount++;
    }

    // Hidrodinamik kesit hidrolik sonuçları veya Statik taşkın özet CSV
    if (snapshot.moduleType === 'hydrodynamic' && snapshot.hydrodynamic?.simResults.length) {
      const secRows = snapshot.hydrodynamic.simResults.map((r, idx) => [
        idx + 1,
        r.station,
        r.bedElevation.toFixed(2),
        r.waterElevation.toFixed(2),
        r.maxDepth.toFixed(2),
        r.velocity.toFixed(2),
        r.area.toFixed(2),
        r.topWidth.toFixed(2),
        r.froudeNumber.toFixed(3),
        r.isOverbank ? 'Taşkın Yatağında' : 'Ana Kanalda',
      ]);
      fReports.file(
        'enkesit_hidrolik_sonuclari.csv',
        toCsvText(
          [
            'No',
            'Istasyon_m',
            'Taban_Kotu_m',
            'Su_Kotu_m',
            'Derinlik_m',
            'Hiz_ms',
            'Islak_Alan_m2',
            'Ust_Genislik_m',
            'Froude',
            'Durum',
          ],
          secRows
        )
      );
      addedCount++;
    } else if (snapshot.moduleType === 'static' && snapshot.staticFlood) {
      fReports.file(
        'statik_taskin_ozeti.csv',
        toCsvText(
          ['Metrik', 'Deger'],
          [
            ['Toplam_Taskin_Alani_m2', Math.round(snapshot.staticFlood.totalAreaM2)],
            ['Maksimum_Derinlik_m', snapshot.staticFlood.maxDepthM.toFixed(3)],
            ['Ortalama_Derinlik_m', snapshot.staticFlood.avgDepthM.toFixed(3)],
            ['Toplam_Hacim_m3', Math.round(snapshot.staticFlood.totalVolumeM3)],
            ['Etkilenen_Hucre', snapshot.staticFlood.floodedCells],
            ['Riskli_Alan_m2', snapshot.staticFlood.areaFloodedM2 ?? ''],
            ['Risk_Orani_Yuzde', snapshot.staticFlood.areaRiskPercent ?? ''],
          ]
        )
      );
      addedCount++;
    }

    // JSON komple veri manifesti (büyük Float32Array olmadan)
    const jsonPayload = {
      projeAdi: config.projectName || snapshot.defaultProjectName,
      modul: snapshot.moduleType,
      modulBasligi: snapshot.moduleTitle,
      koordinatSistemi: { code: snapshot.crsCode, name: snapshot.crsName },
      disariAktarimZamani: snapshot.exportedAtIso,
      kaynakNoktasi: snapshot.sourcePoint || null,
      calismaAlani: {
        ad: snapshot.studyAreaName || null,
        alanHa: snapshot.studyAreaHa ?? null,
        poligonSayisi: snapshot.studyAreaPolygons.length,
      },
      dereEkseniNoktaSayisi: snapshot.centerlineCoords.length,
      puruzlulukRaporu: snapshot.roughness,
      mansapEgimi: snapshot.downstreamSlope || null,
      akimHidrografi: snapshot.hydrograph || null,
      sanatYapilari: snapshot.hydrodynamic
        ? snapshot.hydrodynamic.structures.map((s) => ({
            ...s,
            sonuc: snapshot.hydrodynamic!.structureResults.find((r) => r.structure.id === s.id) || null,
          }))
        : [],
      enkesitSonuclari: snapshot.hydrodynamic?.simResults || [],
      rasMapperTaskinOzeti: snapshot.hydrodynamic
        ? {
            rasMapperAlanM2: snapshot.hydrodynamic.rasMapperAreaM2 ?? null,
            rasMapperAlanHa:
              snapshot.hydrodynamic.rasMapperAreaM2 != null
                ? Number((snapshot.hydrodynamic.rasMapperAreaM2 / 10000).toFixed(4))
                : null,
            maksPikselDerinlikM: snapshot.hydrodynamic.maxPixelDepthM ?? null,
            birincilTaskinAlaniM2:
              snapshot.hydrodynamic.rasMapperAreaM2 ?? snapshot.hydrodynamic.totalFloodAreaM2 ?? null,
            calismaAlaniEtkilenenM2: snapshot.hydrodynamic.studyAreaOverlapAreaM2 ?? null,
            calismaAlaniEtkilenenYuzde: snapshot.hydrodynamic.studyAreaOverlapPercent ?? null,
          }
        : null,
      statikTaskinOzeti: snapshot.staticFlood
        ? {
            method: snapshot.staticFlood.method,
            waterLevelMode: snapshot.staticFlood.waterLevelMode,
            bathtubLevelM: snapshot.staticFlood.bathtubLevelM,
            targetWaterElevationM: snapshot.staticFlood.targetWaterElevationM,
            totalAreaM2: snapshot.staticFlood.totalAreaM2,
            maxDepthM: snapshot.staticFlood.maxDepthM,
            avgDepthM: snapshot.staticFlood.avgDepthM,
            totalVolumeM3: snapshot.staticFlood.totalVolumeM3,
            floodedCells: snapshot.staticFlood.floodedCells,
            areaFloodedM2: snapshot.staticFlood.areaFloodedM2,
            areaRiskPercent: snapshot.staticFlood.areaRiskPercent,
          }
        : null,
    };
    fReports.file('proje_veri_paketi.json', JSON.stringify(jsonPayload, null, 2));
    addedCount++;
  }

  checkAbort();

  if (addedCount === 0) {
    throw new Error('Seçilen kalemler için dışarı aktarılacak hazır veri bulunamadı.');
  }

  reportProgress(90, 'ZIP arşivi sıkıştırılıyor...');
  const zipBlob = await zip.generateAsync(
    {
      type: 'blob',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    },
    (meta) => {
      checkAbort();
      reportProgress(90 + meta.percent * 0.1, 'ZIP arşivi sıkıştırılıyor...', `%${Math.round(meta.percent)}`);
    }
  );

  checkAbort();

  // Trigger download
  const url = URL.createObjectURL(zipBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = zipFileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);

  return { fileName: zipFileName, fileCount: addedCount };
}
