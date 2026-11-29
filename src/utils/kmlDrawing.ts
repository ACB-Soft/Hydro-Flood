import * as turf from '@turf/turf';

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function computePolygonAreaM2(coords: [number, number][]): number {
  if (coords.length < 3) return 0;
  try {
    const lonLat = coords.map(([lat, lon]) => [lon, lat]);
    const first = lonLat[0];
    const last = lonLat[lonLat.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      lonLat.push([...first]);
    }
    if (lonLat.length < 4) return 0;
    return turf.area(turf.polygon([lonLat]));
  } catch {
    return 0;
  }
}

export function computePolylineLengthM(coords: [number, number][]): number {
  if (coords.length < 2) return 0;
  try {
    const line = turf.lineString(coords.map(([lat, lon]) => [lon, lat]));
    return turf.length(line, { units: 'meters' });
  } catch {
    return 0;
  }
}

export function formatDistanceMeters(meters: number): string {
  if (!Number.isFinite(meters) || meters <= 0) return '0 m';
  if (meters >= 1000) return `${(meters / 1000).toFixed(2)} km`;
  return `${Math.round(meters)} m`;
}

export function buildPolylineKmlFile(
  coords: [number, number][],
  placemarkName = 'Haritadan Çizilen Dere Ekseni'
): File {
  const coordText = coords.map(([lat, lon]) => `${lon.toFixed(6)},${lat.toFixed(6)},0`).join(' ');
  const kmlContent = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escapeXml(placemarkName)}</name>
    <Placemark>
      <name>${escapeXml(placemarkName)}</name>
      <LineString>
        <tessellate>1</tessellate>
        <coordinates>${coordText}</coordinates>
      </LineString>
    </Placemark>
  </Document>
</kml>`;

  return new File([kmlContent], 'cizilen_dere_ekseni.kml', {
    type: 'application/vnd.google-earth.kml+xml',
  });
}

export function buildPolygonKmlFile(
  coords: [number, number][],
  placemarkName = 'Haritadan Çizilen İnceleme Alanı'
): File {
  const ring = coords.length >= 3 ? [...coords] : [];
  if (ring.length >= 3) {
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      ring.push(first);
    }
  }
  const coordText = ring.map(([lat, lon]) => `${lon.toFixed(6)},${lat.toFixed(6)},0`).join(' ');
  const kmlContent = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escapeXml(placemarkName)}</name>
    <Placemark>
      <name>${escapeXml(placemarkName)}</name>
      <Polygon>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>${coordText}</coordinates>
          </LinearRing>
        </outerBoundaryIs>
      </Polygon>
    </Placemark>
  </Document>
</kml>`;

  return new File([kmlContent], 'cizilen_inceleme_alani.kml', {
    type: 'application/vnd.google-earth.kml+xml',
  });
}
