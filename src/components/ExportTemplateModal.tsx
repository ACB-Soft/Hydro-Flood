import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckSquare,
  Download,
  FileArchive,
  FileSpreadsheet,
  FolderOpen,
  Image as ImageIcon,
  Map as MapIcon,
  Mountain,
  RefreshCw,
  Square,
  X,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';
import {
  CrossSectionJpgScope,
  ExportItemId,
  ExportProgressState,
  ExportProjectSnapshot,
  ExportSelectionConfig,
  JpgQualityPreset,
  LargeDemPolicy,
  buildZipTimestampSuffix,
  sanitizeArchiveName,
} from '../utils/projectExportTypes';
import { exportProjectAsZip, getExportItemAvailability } from '../utils/projectZipExporter';

interface ExportTemplateModalProps {
  isOpen: boolean;
  onClose: () => void;
  snapshot: ExportProjectSnapshot | null;
}

interface FolderItemDef {
  id: ExportItemId;
  label: string;
  fileHint: string;
}

interface FolderGroupDef {
  folderName: string;
  title: string;
  icon: React.ReactNode;
  items: FolderItemDef[];
}

const FOLDER_GROUPS: FolderGroupDef[] = [
  {
    folderName: '01_Vektor_ve_KML',
    title: '01. Vektör ve KML Katmanları',
    icon: <MapIcon size={15} className="text-cyan-700" />,
    items: [
      { id: 'kml_centerline', label: 'Dere Ekseni ve Talveg KML', fileHint: 'dere_ekseni.kml' },
      { id: 'kml_banks', label: 'Şev Üstleri / Kıyı Hatları KML', fileHint: 'sev_ustleri_banklar.kml' },
      { id: 'kml_study_area', label: 'Çalışma Alanı Poligonu KML', fileHint: 'calisma_alani.kml' },
      { id: 'kml_source_point', label: 'Debi Kaynak Noktası KML ve Verisi', fileHint: 'kaynak_noktasi.kml' },
      { id: 'kml_cross_sections', label: 'Hidrolik Kesitler KML', fileHint: 'hidrolik_kesitler.kml' },
      {
        id: 'kml_flood_result',
        label: 'Birleştirilmiş Taşkın Sonucu KML ve GeoJSON',
        fileHint: 'taskin_sonucu.kml · ras_mapper_sonucu.kml · taskin_sinirlari.geojson',
      },
      { id: 'kml_structures', label: 'Sanat Yapıları Konum ve Detay KML', fileHint: 'sanat_yapilari.kml' },
    ],
  },
  {
    folderName: '02_DEM_Raster',
    title: '02. Sayısal Yükseklik Modeli (DEM)',
    icon: <Mountain size={15} className="text-emerald-700" />,
    items: [
      { id: 'dem_geotiff', label: 'GeoTIFF DEM Verisi (.tif)', fileHint: 'dem_arazi_modeli.tif' },
      { id: 'dem_asc', label: 'ESRI ASCII Raster (.asc)', fileHint: 'dem_grid_ozeti.asc' },
    ],
  },
  {
    folderName: '03_Enkesit_ve_Grafikler',
    title: '03. Enkesit ve Grafik Çıktıları (JPG)',
    icon: <ImageIcon size={15} className="text-blue-700" />,
    items: [
      { id: 'jpg_cross_sections', label: 'Enkesit Çıktıları (JPG)', fileHint: 'Enkesitler/Km_X+XXX_Enkesit.jpg' },
      {
        id: 'jpg_longitudinal_profile',
        label: 'Boyuna Su Yüzeyi Profili (JPG)',
        fileHint: 'boyuna_su_yuzeyi_profili.jpg',
      },
      { id: 'jpg_hydrograph', label: 'Akım Hidrografı Grafiği (JPG)', fileHint: 'akim_hidrografi.jpg' },
      { id: 'jpg_dem_preview', label: 'DEM Yükseklik Haritası Görseli', fileHint: 'dem_yukseklik_haritasi.jpg' },
    ],
  },
  {
    folderName: '04_Muhendislik_Raporlari',
    title: '04. Mühendislik Raporları ve Tablolar',
    icon: <FileSpreadsheet size={15} className="text-slate-700" />,
    items: [
      {
        id: 'report_excel',
        label: 'Çok Sekmeli Excel Çalışma Kitabı (.xlsx)',
        fileHint: 'Pürüzlülük · Mansap Eğimi · Hidrograf · Yapılar · Sonuçlar',
      },
      {
        id: 'report_pdf',
        label: 'Özet Mühendislik Raporu (.pdf)',
        fileHint: 'Türkçe teknik özet ve tablolar',
      },
      {
        id: 'report_csv_json',
        label: 'Ham CSV Tabloları ve JSON Veri Paketi',
        fileHint: 'puruzluluk_raporu.csv · mansap_egimi_raporu.csv · proje_veri_paketi.json',
      },
    ],
  },
];

export const ExportTemplateModal: React.FC<ExportTemplateModalProps> = ({
  isOpen,
  onClose,
  snapshot,
}) => {
  const [projectName, setProjectName] = useState<string>('HydroFlood_Proje');
  const [selectedItems, setSelectedItems] = useState<Record<ExportItemId, boolean>>({
    kml_centerline: true,
    kml_banks: true,
    kml_study_area: true,
    kml_source_point: true,
    kml_cross_sections: true,
    kml_flood_result: true,
    kml_structures: true,
    dem_geotiff: true,
    dem_asc: false,
    jpg_cross_sections: true,
    jpg_longitudinal_profile: true,
    jpg_hydrograph: true,
    jpg_dem_preview: true,
    report_excel: true,
    report_pdf: true,
    report_csv_json: true,
  });
  const [crossSectionScope, setCrossSectionScope] = useState<CrossSectionJpgScope>('all');
  const [selectedStations, setSelectedStations] = useState<number[]>([]);
  const [jpgQuality, setJpgQuality] = useState<JpgQualityPreset>('high');
  const [largeDemPolicy, setLargeDemPolicy] = useState<LargeDemPolicy>('original');
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [progress, setProgress] = useState<ExportProgressState | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [doneResult, setDoneResult] = useState<{ fileName: string; fileCount: number } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const availability = useMemo(
    () => (snapshot ? getExportItemAvailability(snapshot) : null),
    [snapshot]
  );

  // Initialize selections whenever modal opens or snapshot changes
  useEffect(() => {
    if (!isOpen || !snapshot || !availability) return;
    setProjectName(snapshot.defaultProjectName || 'HydroFlood_Proje');
    setErrorMsg(null);
    setDoneResult(null);
    setProgress(null);

    const nextSelected: Record<ExportItemId, boolean> = {
      kml_centerline: availability.kml_centerline.available,
      kml_banks: availability.kml_banks.available,
      kml_study_area: availability.kml_study_area.available,
      kml_source_point: availability.kml_source_point.available,
      kml_cross_sections: availability.kml_cross_sections.available,
      kml_flood_result: availability.kml_flood_result.available,
      kml_structures: availability.kml_structures.available,
      dem_geotiff: availability.dem_geotiff.available,
      dem_asc: snapshot.moduleType === 'dem-generator' && availability.dem_asc.available,
      jpg_cross_sections: availability.jpg_cross_sections.available,
      jpg_longitudinal_profile: availability.jpg_longitudinal_profile.available,
      jpg_hydrograph: availability.jpg_hydrograph.available,
      jpg_dem_preview: availability.jpg_dem_preview.available,
      report_excel: true,
      report_pdf: true,
      report_csv_json: true,
    };
    setSelectedItems(nextSelected);

    const fileBytes = snapshot.dem?.file?.size || 0;
    if (fileBytes > 150 * 1024 * 1024 && snapshot.dem?.gridInput) {
      setLargeDemPolicy('active-grid');
    } else {
      setLargeDemPolicy('original');
    }

    if (snapshot.hydrodynamic?.sections?.length) {
      setSelectedStations(snapshot.hydrodynamic.sections.map((s) => s.station));
    } else {
      setSelectedStations([]);
    }
    setCrossSectionScope('all');
  }, [isOpen, snapshot]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  if (!isOpen || !snapshot || !availability) return null;

  const sections = snapshot.hydrodynamic?.sections || [];
  const simResults = snapshot.hydrodynamic?.simResults || [];
  const structureResults = snapshot.hydrodynamic?.structureResults || [];

  const overbankStationsCount = sections.filter((sec, idx) => {
    const res = simResults[idx];
    const hasStructAlert = structureResults.some(
      (sr) => Math.abs(sr.station - sec.station) < 1 && (sr.isOvertopped || sr.freeboard < 0.5)
    );
    return Boolean(res?.isOverbank || hasStructAlert);
  }).length;

  const activeJpgCount = !selectedItems.jpg_cross_sections
    ? 0
    : crossSectionScope === 'all'
      ? sections.length
      : crossSectionScope === 'overbank'
        ? overbankStationsCount
        : selectedStations.length;

  const safeFolderPreview = sanitizeArchiveName(projectName || snapshot.defaultProjectName);
  const zipFilePreview = `${safeFolderPreview}_Cikti_Paketi_${buildZipTimestampSuffix()}.zip`;

  const selectedCount = (Object.keys(selectedItems) as ExportItemId[]).filter(
    (id) => selectedItems[id] && availability[id].applicable && availability[id].available
  ).length;

  const demFileMb = (snapshot.dem?.file?.size || 0) / (1024 * 1024);
  const showLargeDemToggle =
    selectedItems.dem_geotiff &&
    Boolean(snapshot.dem?.file) &&
    Boolean(snapshot.dem?.gridInput) &&
    demFileMb > 25;

  const applyPreset = (mode: 'all' | 'core' | 'none') => {
    const next = { ...selectedItems };
    (Object.keys(next) as ExportItemId[]).forEach((id) => {
      if (!availability[id].applicable || !availability[id].available) {
        next[id] = false;
        return;
      }
      if (mode === 'all') {
        next[id] = true;
      } else if (mode === 'none') {
        next[id] = false;
      } else {
        // Core package: vectors + reports + critical/all sections without heavy raw ASC
        next[id] = id !== 'dem_asc';
      }
    });
    setSelectedItems(next);
  };

  const toggleGroup = (group: FolderGroupDef) => {
    const eligible = group.items.filter(
      (it) => availability[it.id].applicable && availability[it.id].available
    );
    if (eligible.length === 0) return;
    const allChecked = eligible.every((it) => selectedItems[it.id]);
    const next = { ...selectedItems };
    eligible.forEach((it) => {
      next[it.id] = !allChecked;
    });
    setSelectedItems(next);
  };

  const toggleStation = (station: number) => {
    setSelectedStations((prev) =>
      prev.includes(station) ? prev.filter((s) => s !== station) : [...prev, station]
    );
  };

  const handleStartExport = async () => {
    if (isExporting || selectedCount === 0) return;
    setErrorMsg(null);
    setDoneResult(null);
    setIsExporting(true);
    const controller = new AbortController();
    abortRef.current = controller;

    const config: ExportSelectionConfig = {
      projectName: projectName.trim() || snapshot.defaultProjectName,
      selectedItems,
      crossSectionScope,
      selectedStations,
      jpgQuality,
      largeDemPolicy,
    };

    try {
      const res = await exportProjectAsZip(
        snapshot,
        config,
        (state) => setProgress(state),
        controller.signal
      );
      setDoneResult(res);
      setProgress({ percent: 100, stageLabel: 'ZIP arşivi indirildi', detailLabel: res.fileName });
    } catch (err: any) {
      setErrorMsg(err?.message || 'ZIP arşivi oluşturulurken beklenmeyen bir hata oluştu.');
    } finally {
      setIsExporting(false);
      abortRef.current = null;
    }
  };

  const handleCancelExport = () => {
    if (isExporting && abortRef.current) {
      abortRef.current.abort();
    } else {
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-[2000] flex items-center justify-center p-3 sm:p-6">
      <div
        onClick={() => !isExporting && onClose()}
        className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm"
      />

      <div className="relative w-full max-w-4xl max-h-[92vh] bg-white border border-slate-300 rounded-2xl shadow-xl flex flex-col overflow-hidden text-slate-800">
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4 shrink-0 bg-slate-50">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <FileArchive size={18} className="text-cyan-700 shrink-0" />
              <h2 className="text-base sm:text-lg font-display font-bold text-slate-900 truncate">
                Proje Çıktı Paketi (ZIP Şablonu)
              </h2>
            </div>
            <p className="text-xs text-slate-500 mt-0.5 truncate">
              {snapshot.moduleTitle}
              <span aria-hidden="true"> · </span>
              <span className="font-mono tabular-nums">{snapshot.crsCode}</span>
              <span aria-hidden="true"> · </span>
              <span>{selectedCount} çıktı grubu seçili</span>
            </p>
          </div>

          <button
            type="button"
            onClick={handleCancelExport}
            disabled={isExporting}
            className="p-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 disabled:opacity-40 transition-colors cursor-pointer shrink-0"
            title="Kapat"
          >
            <X size={18} />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Project Name & Archive Preview Row */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end pb-4 border-b border-slate-200">
            <div className="md:col-span-6 space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 block">
                Proje Adı (ZIP Kök Klasör ve Dosya Adı)
              </label>
              <input
                type="text"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                disabled={isExporting}
                placeholder="Örn: Meram_Deresi_Taskin_Analizi"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 focus:border-cyan-700 rounded-lg outline-none text-slate-900"
              />
              <p className="text-[11px] text-slate-500 font-mono truncate">
                Dosya: {zipFilePreview}
              </p>
            </div>

            <div className="md:col-span-6 flex items-center justify-start md:justify-end gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => applyPreset('all')}
                disabled={isExporting}
                className="px-3 py-1.5 text-xs font-semibold border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Tüm Hazır Çıktılar
              </button>
              <button
                type="button"
                onClick={() => applyPreset('core')}
                disabled={isExporting}
                className="px-3 py-1.5 text-xs font-semibold border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Temel Teslim Paketi
              </button>
              <button
                type="button"
                onClick={() => applyPreset('none')}
                disabled={isExporting}
                className="px-3 py-1.5 text-xs font-semibold border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Temizle
              </button>
            </div>
          </div>

          {/* 4 Standard Folders Checklist Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {FOLDER_GROUPS.map((group) => {
              const eligible = group.items.filter(
                (it) => availability[it.id].applicable && availability[it.id].available
              );
              const allChecked =
                eligible.length > 0 && eligible.every((it) => selectedItems[it.id]);

              return (
                <div
                  key={group.folderName}
                  className="border border-slate-200 rounded-xl bg-white flex flex-col overflow-hidden"
                >
                  <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {group.icon}
                      <div className="min-w-0">
                        <h3 className="text-xs font-bold text-slate-900 truncate">{group.title}</h3>
                        <p className="text-[11px] font-mono text-slate-500 truncate">
                          {safeFolderPreview}/{group.folderName}/
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => toggleGroup(group)}
                      disabled={isExporting || eligible.length === 0}
                      className="text-[11px] font-semibold text-cyan-700 hover:text-cyan-900 disabled:text-slate-400 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {allChecked ? 'Grubu Kaldır' : 'Grubu Seç'}
                    </button>
                  </div>

                  <div className="divide-y divide-slate-100">
                    {group.items.map((item) => {
                      const info = availability[item.id];
                      const disabled = !info.applicable || !info.available || isExporting;
                      const checked = selectedItems[item.id] && info.applicable && info.available;

                      return (
                        <div key={item.id} className="px-3.5 py-2.5 space-y-2">
                          <label
                            className={`flex items-start gap-2.5 ${
                              disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={disabled}
                              onChange={(e) =>
                                setSelectedItems((prev) => ({
                                  ...prev,
                                  [item.id]: e.target.checked,
                                }))
                              }
                              className="mt-0.5 h-4 w-4 accent-cyan-700 rounded cursor-pointer"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-semibold text-slate-900">
                                  {item.label}
                                </span>
                                <span
                                  className={`text-[11px] font-mono tabular-nums whitespace-nowrap shrink-0 ${
                                    info.available && info.applicable
                                      ? 'text-emerald-700'
                                      : 'text-slate-400'
                                  }`}
                                >
                                  {info.available && info.applicable ? 'Hazır' : 'Pasif'}
                                </span>
                              </div>
                              <p className="text-[11px] text-slate-500 mt-0.5">
                                {info.statusText}
                                <span aria-hidden="true"> · </span>
                                <span className="font-mono">{item.fileHint}</span>
                              </p>
                            </div>
                          </label>

                          {/* Large DEM GeoTIFF Policy Selector */}
                          {item.id === 'dem_geotiff' && showLargeDemToggle && (
                            <div className="ml-6 pt-1.5 border-t border-slate-100 flex flex-wrap items-center gap-2 text-[11px]">
                              <span className="text-slate-600 font-medium">DEM Kaynağı:</span>
                              <button
                                type="button"
                                onClick={() => setLargeDemPolicy('original')}
                                disabled={isExporting}
                                className={`px-2 py-1 rounded border font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                                  largeDemPolicy === 'original'
                                    ? 'bg-cyan-700 text-white border-cyan-700'
                                    : 'bg-slate-50 text-slate-700 border-slate-200'
                                }`}
                              >
                                Orijinal Dosya ({demFileMb.toFixed(0)} MB)
                              </button>
                              <button
                                type="button"
                                onClick={() => setLargeDemPolicy('active-grid')}
                                disabled={isExporting}
                                className={`px-2 py-1 rounded border font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                                  largeDemPolicy === 'active-grid'
                                    ? 'bg-cyan-700 text-white border-cyan-700'
                                    : 'bg-slate-50 text-slate-700 border-slate-200'
                                }`}
                              >
                                Aktif Örneklenmiş Grid (.tif)
                              </button>
                            </div>
                          )}

                          {/* 1D Cross-Section JPG Scope & Quality Controls */}
                          {item.id === 'jpg_cross_sections' && checked && sections.length > 0 && (
                            <div className="ml-6 pt-2 border-t border-slate-100 space-y-2">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg">
                                  <button
                                    type="button"
                                    onClick={() => setCrossSectionScope('all')}
                                    disabled={isExporting}
                                    className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                                      crossSectionScope === 'all'
                                        ? 'bg-white text-slate-900 shadow-sm'
                                        : 'text-slate-600 hover:text-slate-900'
                                    }`}
                                  >
                                    Tümü ({sections.length})
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setCrossSectionScope('overbank')}
                                    disabled={isExporting || overbankStationsCount === 0}
                                    className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-40 cursor-pointer ${
                                      crossSectionScope === 'overbank'
                                        ? 'bg-white text-slate-900 shadow-sm'
                                        : 'text-slate-600 hover:text-slate-900'
                                    }`}
                                  >
                                    Taşan / Kritik ({overbankStationsCount})
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setCrossSectionScope('selected')}
                                    disabled={isExporting}
                                    className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                                      crossSectionScope === 'selected'
                                        ? 'bg-white text-slate-900 shadow-sm'
                                        : 'text-slate-600 hover:text-slate-900'
                                    }`}
                                  >
                                    Seçili ({selectedStations.length})
                                  </button>
                                </div>

                                <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg">
                                  <button
                                    type="button"
                                    onClick={() => setJpgQuality('standard')}
                                    disabled={isExporting}
                                    className={`px-2 py-1 text-[11px] font-mono rounded-md whitespace-nowrap shrink-0 cursor-pointer ${
                                      jpgQuality === 'standard'
                                        ? 'bg-white text-slate-900 font-semibold shadow-sm'
                                        : 'text-slate-600'
                                    }`}
                                  >
                                    1280×720
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setJpgQuality('high')}
                                    disabled={isExporting}
                                    className={`px-2 py-1 text-[11px] font-mono rounded-md whitespace-nowrap shrink-0 cursor-pointer ${
                                      jpgQuality === 'high'
                                        ? 'bg-white text-slate-900 font-semibold shadow-sm'
                                        : 'text-slate-600'
                                    }`}
                                  >
                                    1920×1080
                                  </button>
                                </div>
                              </div>

                              {crossSectionScope === 'selected' && (
                                <div className="max-h-28 overflow-y-auto border border-slate-200 rounded-lg p-2 bg-slate-50 grid grid-cols-3 sm:grid-cols-4 gap-1.5">
                                  {sections.map((sec) => {
                                    const active = selectedStations.includes(sec.station);
                                    return (
                                      <button
                                        key={sec.station}
                                        type="button"
                                        onClick={() => toggleStation(sec.station)}
                                        disabled={isExporting}
                                        className={`px-2 py-1 text-[11px] font-mono tabular-nums rounded border text-left flex items-center gap-1 truncate cursor-pointer ${
                                          active
                                            ? 'bg-cyan-50 border-cyan-600 text-cyan-900 font-semibold'
                                            : 'bg-white border-slate-200 text-slate-600'
                                        }`}
                                      >
                                        {active ? (
                                          <CheckSquare size={11} className="shrink-0 text-cyan-700" />
                                        ) : (
                                          <Square size={11} className="shrink-0 text-slate-400" />
                                        )}
                                        <span className="truncate">
                                          Km {(sec.station / 1000).toFixed(3)}
                                        </span>
                                      </button>
                                    );
                                  })}
                                </div>
                              )}

                              <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                                Üretilecek enkesit görseli: {activeJpgCount} adet JPG
                              </p>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Live Progress / Result / Error Strip */}
          {progress && (
            <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-900 flex items-center gap-2">
                  {isExporting ? (
                    <RefreshCw size={14} className="animate-spin text-cyan-700" />
                  ) : (
                    <CheckCircle2 size={14} className="text-emerald-700" />
                  )}
                  <span>{progress.stageLabel}</span>
                </span>
                <span className="font-mono tabular-nums font-bold text-cyan-800">
                  %{progress.percent}
                </span>
              </div>
              <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                <div
                  className="h-full bg-cyan-700 transition-all duration-150"
                  style={{ width: `${progress.percent}%` }}
                />
              </div>
              {progress.detailLabel && (
                <p className="text-[11px] text-slate-600 font-mono truncate">
                  {progress.detailLabel}
                </p>
              )}
            </div>
          )}

          {doneResult && !isExporting && (
            <div className="p-3 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-900 text-xs flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <CheckCircle2 size={16} className="text-emerald-700 shrink-0" />
                <span className="truncate">
                  <strong>{doneResult.fileName}</strong> indirildi ({doneResult.fileCount} dosya
                  paketlendi).
                </span>
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="p-3 rounded-xl border border-rose-200 bg-rose-50 text-rose-900 text-xs flex items-center gap-2">
              <AlertCircle size={16} className="text-rose-700 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3 shrink-0">
          <div className="hidden sm:flex items-center gap-1.5 text-xs text-slate-500">
            <FolderOpen size={14} />
            <span>Standart klasör şablonu</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{selectedCount} grup aktif</span>
          </div>

          <div className="flex items-center gap-2.5 ml-auto">
            <button
              type="button"
              onClick={handleCancelExport}
              className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isExporting ? 'İptal Et' : 'Kapat'}
            </button>
            <button
              type="button"
              onClick={handleStartExport}
              disabled={isExporting || selectedCount === 0}
              className="px-4 py-2 text-xs font-bold text-white bg-cyan-700 hover:bg-cyan-800 disabled:bg-slate-300 disabled:text-slate-500 rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isExporting ? (
                <>
                  <RefreshCw size={14} className="animate-spin" />
                  <span>Paket Hazırlanıyor...</span>
                </>
              ) : (
                <>
                  <Download size={14} />
                  <span>ZIP Olarak İndir</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ExportTemplateModal;
