/**
 * Browser-native DXF CAD parser supporting AutoCAD ASCII .DXF files
 * with automatic UTF-8 / Windows-1254 / CP857 Turkish encoding detection.
 */
import { CADTextEncoding } from './cadGeometry';
import { parseDXFBuffer, ExtractedLayer } from './dxfUtils';
import {
  CADDiagnosticError,
  CADDiagnosticPayload,
  CADFileSignatureInfo,
  inspectCADFileSignature,
} from './dgnHelper';

export { CADDiagnosticError };
export type { CADDiagnosticPayload, CADFileSignatureInfo, CADTextEncoding };

export interface CADParseOptions {
  encoding?: CADTextEncoding;
}

export type CADFormat = 'DXF' | 'DWG' | 'DGN';

export interface CADParseResult {
  parsed: any;
  extractedLayers: ExtractedLayer[];
  format: CADFormat;
  warnings: string[];
  stats: {
    entityCount: number;
    blockCount: number;
    version?: string;
    canExportV7Dgn?: boolean;
    detectedSignatureLabel?: string;
    autoRecovered?: boolean;
  };
}

const DXF_CONVERT_STEPS = [
  'Çizimi AutoCAD, NetCAD veya kullandığınız CAD programında açın.',
  'Dosya → Farklı Kaydet (Save As) menüsünden "AutoCAD ASCII DXF (R2000 / R2010 *.dxf)" biçimini seçin.',
  'Oluşturduğunuz .dxf dosyasını tekrar yükleyin.',
];

/**
 * Unified entry point for parsing ASCII .dxf files (rejects DWG, DGN, binary DXF, and non-DXF inputs
 * with actionable Turkish diagnostics).
 */
export async function parseCADFile(
  file: File,
  options: CADParseOptions = {}
): Promise<CADParseResult> {
  const encoding = options.encoding || 'auto';
  const sig = await inspectCADFileSignature(file);
  const lowerName = file.name.toLowerCase();

  if (sig.kind === 'DWG' || lowerName.endsWith('.dwg')) {
    const summary =
      'DWG formatı devre dışı bırakılmıştır. Uygulama yalnızca AutoCAD ASCII DXF (.dxf) dosyalarını desteklemektedir.';
    throw new CADDiagnosticError(summary, {
      code: 'CAD_PARSE_FAILED',
      title: 'DWG Formatı Desteklenmiyor (Yalnızca DXF)',
      summary,
      fileName: file.name,
      signature: sig,
      steps: DXF_CONVERT_STEPS,
    });
  }

  if (sig.kind === 'DGN_V8' || sig.kind === 'DGN_V7' || lowerName.endsWith('.dgn')) {
    const summary =
      'DGN formatı devre dışı bırakılmıştır. Uygulama yalnızca AutoCAD ASCII DXF (.dxf) dosyalarını desteklemektedir.';
    throw new CADDiagnosticError(summary, {
      code: 'CAD_PARSE_FAILED',
      title: 'DGN Formatı Desteklenmiyor (Yalnızca DXF)',
      summary,
      fileName: file.name,
      signature: sig,
      steps: DXF_CONVERT_STEPS,
    });
  }

  if (sig.kind === 'DXF_BINARY') {
    const summary =
      'İkili (Binary) DXF dosyaları desteklenmemektedir. Lütfen dosyayı AutoCAD ASCII DXF (.dxf) olarak kaydedin.';
    throw new CADDiagnosticError(summary, {
      code: 'CAD_PARSE_FAILED',
      title: 'İkili (Binary) DXF Desteklenmiyor',
      summary,
      fileName: file.name,
      signature: sig,
      steps: DXF_CONVERT_STEPS,
    });
  }

  if (sig.kind !== 'DXF_ASCII' && !lowerName.endsWith('.dxf')) {
    const summary = `Desteklenmeyen dosya formatı (${sig.label}). Yalnızca AutoCAD ASCII DXF (.dxf) dosyaları içe aktarılabilir.`;
    throw new CADDiagnosticError(summary, {
      code: 'CAD_PARSE_FAILED',
      title: 'Yalnızca DXF (.dxf) Desteklenmektedir',
      summary,
      fileName: file.name,
      signature: sig,
      steps: DXF_CONVERT_STEPS,
    });
  }

  try {
    const buffer = await file.arrayBuffer();
    const { parsed, extractedLayers } = parseDXFBuffer(buffer, encoding);

    if (!parsed || (!Array.isArray(parsed.entities) && !parsed.tables)) {
      throw new Error('DXF yapısı okunamadı veya geçerli bir çizim bölümü bulunamadı.');
    }

    const warnings: string[] = [];
    const mismatched = sig.extension !== 'dxf';
    if (mismatched) {
      warnings.push(
        `Dosya uzantısı .${sig.extension} olmasına rağmen içeriği AutoCAD ASCII DXF olarak algılandı ve açıldı.`
      );
    }
    if (!parsed?.entities?.length) {
      warnings.push('DXF dosyasında çizim objesi bulunamadı.');
    }

    return {
      parsed: {
        ...parsed,
        metadata: {
          format: 'DXF',
          version: parsed?.header?.$ACADVER,
        },
      },
      extractedLayers,
      format: 'DXF',
      warnings,
      stats: {
        entityCount: Array.isArray(parsed?.entities) ? parsed.entities.length : 0,
        blockCount: parsed?.blocks ? Object.keys(parsed.blocks).length : 0,
        version: parsed?.header?.$ACADVER,
        canExportV7Dgn: false,
        detectedSignatureLabel: sig.label,
        autoRecovered: mismatched,
      },
    };
  } catch (err: any) {
    if (err instanceof CADDiagnosticError) {
      throw err;
    }
    const detail = err?.message ? ` Ayrıntı: ${err.message}` : '';
    const summary = `DXF dosyası ayrıştırılamadı.${detail}`;
    throw new CADDiagnosticError(summary, {
      code: 'CAD_PARSE_FAILED',
      title: 'DXF Dosyası Açılamadı',
      summary,
      fileName: file.name,
      signature: sig,
      steps: [
        'Dosyanın bozuk, şifreli veya ikili (Binary) DXF olmadığından emin olun.',
        ...DXF_CONVERT_STEPS,
      ],
    });
  }
}
