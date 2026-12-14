import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Mountain,
  RefreshCw,
  AlertTriangle,
  Check,
  Download,
  ArrowRight,
  Compass,
  Layers,
} from 'lucide-react';
import { CRSItem, CRS_LIST, ED50_TM3_CODES } from '../utils/crsList';
import {
  DemProviderId,
  DemVectorInputs,
  FetchedDemResult,
  computeDemExtentFromVectors,
  estimateMetricGridDimensions,
  fetchOpenDemToGeoTIFF,
  suggestMetricCrsForLocation,
} from '../utils/demFetcher';

interface DemSourceModalProps {
  isOpen: boolean;
  onClose: () => void;
  vectors: DemVectorInputs;
  currentCrs: CRSItem;
  moduleTitle?: string;
  onApplyDem: (file: File, crs: CRSItem, result: FetchedDemResult) => void;
}

const BUFFER_OPTIONS = [500, 1000, 2000, 5000, 10000, 15000, 25000] as const;

function formatBufferLabel(meters: number): string {
  return meters >= 1000 ? `${meters / 1000} km` : `${meters} m`;
}

export const DemSourceModal: React.FC<DemSourceModalProps> = ({
  isOpen,
  onClose,
  vectors,
  currentCrs,
  moduleTitle,
  onApplyDem,
}) => {
  const initialExtentNoBuffer = useMemo(
    () => computeDemExtentFromVectors(vectors, 500),
    [vectors]
  );

  const [bufferMeters, setBufferMeters] = useState<number>(500);
  const [provider, setProvider] = useState<DemProviderId>('fabdem-30m');
  const [cellSizeMeters, setCellSizeMeters] = useState<number>(15);
  const [selectedCrs, setSelectedCrs] = useState<CRSItem>(currentCrs);
  const [isCrsManuallyEdited, setIsCrsManuallyEdited] = useState<boolean>(false);

  const [isFetching, setIsFetching] = useState<boolean>(false);
  const [progressPct, setProgressPct] = useState<number>(0);
  const [progressStatus, setProgressStatus] = useState<string>('');
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [fetchedResult, setFetchedResult] = useState<FetchedDemResult | null>(null);

  // Compute buffered extent live
  const extent = useMemo(
    () => computeDemExtentFromVectors(vectors, bufferMeters),
    [vectors, bufferMeters]
  );

  // Suggest metric CRS automatically when modal opens or KML extent changes (unless user manually overrides)
  const suggestedCrs = useMemo(() => {
    if (!extent) return currentCrs;
    return suggestMetricCrsForLocation(extent.centerLat, extent.centerLon, CRS_LIST);
  }, [extent, currentCrs]);

  useEffect(() => {
    if (!isOpen) return;
    setFetchError(null);
    setFetchedResult(null);
    setProgressPct(0);
    setProgressStatus('');
    setIsCrsManuallyEdited(false);

    if (initialExtentNoBuffer) {
      setBufferMeters(initialExtentNoBuffer.hasOnlyPoint ? 1000 : 500);
      setSelectedCrs(
        suggestMetricCrsForLocation(
          initialExtentNoBuffer.centerLat,
          initialExtentNoBuffer.centerLon,
          CRS_LIST
        )
      );
    } else {
      setSelectedCrs(currentCrs);
    }
  }, [isOpen, initialExtentNoBuffer, currentCrs]);

  useEffect(() => {
    if (provider === 'fabdem-30m' && cellSizeMeters < 10) {
      setCellSizeMeters(15);
    }
  }, [provider, cellSizeMeters]);

  const activeCrs = isCrsManuallyEdited ? selectedCrs : suggestedCrs;

  const gridPlan = useMemo(() => {
    if (!extent) return null;
    try {
      return estimateMetricGridDimensions(extent, activeCrs, cellSizeMeters);
    } catch {
      return null;
    }
  }, [extent, activeCrs, cellSizeMeters]);

  const crsOptions = useMemo(() => {
    const exists = CRS_LIST.some((c) => c.code === suggestedCrs.code);
    const metricDefaults = CRS_LIST.filter(
      (c) =>
        c.code.startsWith('EPSG:525') ||
        (ED50_TM3_CODES as readonly string[]).includes(c.code) ||
        c.code.startsWith('EPSG:326') ||
        c.code.startsWith('EPSG:327') ||
        c.code === 'EPSG:3857'
    );
    return exists ? metricDefaults : [suggestedCrs, ...metricDefaults];
  }, [suggestedCrs]);

  const resolutionChoices = provider === 'fabdem-30m' ? [10, 15, 30, 50] : [5, 10, 15, 30, 50];

  const handleFetch = async (overrideProvider?: DemProviderId) => {
    if (!extent) return;
    const activeProv = overrideProvider ?? provider;
    if (overrideProvider) {
      setProvider(overrideProvider);
    }

    setIsFetching(true);
    setFetchError(null);
    setFetchedResult(null);
    setProgressPct(2);
    setProgressStatus('Bağlantı hazırlanıyor...');

    try {
      const result = await fetchOpenDemToGeoTIFF({
        provider: activeProv,
        extent,
        targetCrs: activeCrs,
        cellSizeMeters,
        onProgress: (pct, status) => {
          setProgressPct(pct);
          setProgressStatus(status);
        },
      });
      setFetchedResult(result);
    } catch (err: any) {
      setFetchError(
        err?.message ||
          'Açık erişimli DEM verisi indirilirken bir hata oluştu. Diğer sağlayıcıyı deneyebilirsiniz.'
      );
    } finally {
      setIsFetching(false);
    }
  };

  const handleDownloadGeoTIFF = () => {
    if (!fetchedResult) return;
    const url = URL.createObjectURL(fetchedResult.file);
    const link = document.createElement('a');
    link.href = url;
    link.download = fetchedResult.file.name;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleApplyToModel = () => {
    if (!fetchedResult) return;
    onApplyDem(fetchedResult.file, fetchedResult.crs, fetchedResult);
    onClose();
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[1150] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5">
      <div className="bg-white border border-slate-200 rounded-2xl shadow-2xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden text-slate-900">
        {/* Header */}
        <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-4 shrink-0">
          <div>
            <h3 className="text-base font-bold text-slate-900 tracking-tight flex items-center gap-2">
              <Mountain size={17} className="text-cyan-700 shrink-0" />
              <span>İnternetten Açık Erişimli DEM Aktarımı</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {moduleTitle ? `${moduleTitle} · ` : ''}
              Yüksek doğruluklu çıplak zemin DTM veya Terrarium raster verisini doğrudan tarayıcıda metrik GeoTIFF olarak üretin
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 rounded-lg transition-colors cursor-pointer"
            title="Kapat"
          >
            <X size={18} />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto custom-scrollbar p-5 space-y-5 bg-white">
          {!extent ? (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-xs text-amber-900">
              Çalışma kapsamı oluşturabilmek için önce 1. adımdan İnceleme Alanı, Dere Ekseni veya Kaynak Nokta yükleyiniz.
            </div>
          ) : (
            <>
              {/* 1. KML Coverage & Buffer Strip */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                      <Compass size={14} className="text-cyan-700 shrink-0" />
                      <span>KML Çalışma Kapsamı ({extent.sourceDescription})</span>
                    </div>
                    <div className="text-xs text-slate-600 font-mono tabular-nums">
                      {extent.bufferedMinLat.toFixed(5)}°–{extent.bufferedMaxLat.toFixed(5)}° K
                      <span className="mx-2 text-slate-300">·</span>
                      {extent.bufferedMinLon.toFixed(5)}°–{extent.bufferedMaxLon.toFixed(5)}° D
                      <span className="mx-2 text-slate-300">·</span>
                      {(extent.widthMeters / 1000).toFixed(2)} × {(extent.heightMeters / 1000).toFixed(2)} km ({extent.areaKm2.toFixed(2)} km²)
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-medium text-slate-600 mr-1 whitespace-nowrap">
                      Dış Tampon:
                    </span>
                    {BUFFER_OPTIONS.map((buf) => (
                      <button
                        key={buf}
                        type="button"
                        onClick={() => {
                          setBufferMeters(buf);
                          setFetchedResult(null);
                        }}
                        className={`px-2.5 py-1 rounded-lg text-xs font-mono tabular-nums font-semibold border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                          bufferMeters === buf
                            ? 'bg-cyan-700 text-white border-cyan-700'
                            : 'bg-white hover:bg-slate-100 text-slate-700 border-slate-300'
                        }`}
                      >
                        {formatBufferLabel(buf)}
                      </button>
                    ))}
                    <div className="flex items-center gap-1 ml-1">
                      <input
                        type="number"
                        min={100}
                        max={40000}
                        step={500}
                        value={bufferMeters}
                        onChange={(e) => {
                          const val = Math.min(40000, Math.max(100, Number(e.target.value) || 500));
                          setBufferMeters(val);
                          setFetchedResult(null);
                        }}
                        aria-label="Özel dış tampon mesafesi (metre)"
                        className="w-20 bg-white border border-slate-300 rounded-lg px-2 py-1 text-xs font-mono tabular-nums font-semibold text-slate-900 text-right focus:outline-none focus:ring-1 focus:ring-cyan-700"
                      />
                      <span className="text-[11px] font-mono text-slate-500">m</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* 2. Provider Selector */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                  <Layers size={14} className="text-cyan-700 shrink-0" />
                  <span>DEM Veri Sağlayıcısı Seçimi</span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {/* Option A: FABDEM V1.2 */}
                  <button
                    type="button"
                    onClick={() => {
                      setProvider('fabdem-30m');
                      setFetchedResult(null);
                      setFetchError(null);
                    }}
                    className={`text-left rounded-xl p-3.5 border transition-colors cursor-pointer space-y-1.5 ${
                      provider === 'fabdem-30m'
                        ? 'bg-cyan-50/70 border-cyan-700 ring-1 ring-cyan-700'
                        : 'bg-white border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-900">
                        FABDEM V1.2 — Çıplak Zemin DTM
                      </span>
                      <span className="text-[11px] font-mono tabular-nums font-semibold text-cyan-800 whitespace-nowrap">
                        ~30 m · Önerilen
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 leading-relaxed">
                      Copernicus GLO-30 verisinden orman ve bina yükseklikleri temizlenmiştir. Taşkın ve dere enkesiti için en doğru küresel açık arazi modelidir.
                    </p>
                    <div className="text-[10px] text-slate-500 font-mono">
                      COG HTTP Range pencere okuma · API anahtarsız
                    </div>
                  </button>

                  {/* Option B: AWS Terrain Tiles */}
                  <button
                    type="button"
                    onClick={() => {
                      setProvider('aws-terrarium');
                      setFetchedResult(null);
                      setFetchError(null);
                    }}
                    className={`text-left rounded-xl p-3.5 border transition-colors cursor-pointer space-y-1.5 ${
                      provider === 'aws-terrarium'
                        ? 'bg-cyan-50/70 border-cyan-700 ring-1 ring-cyan-700'
                        : 'bg-white border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-900">
                        AWS Terrain Tiles (Terrarium)
                      </span>
                      <span className="text-[11px] font-mono tabular-nums font-semibold text-slate-700 whitespace-nowrap">
                        z9–z15 Mozaik
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 leading-relaxed">
                      Desteklenen bölgelerde (ABD/AB) 1–10 m yerel LiDAR verilerini, Türkiye ve dünya genelinde ~30 m tabanlı yüksek hızlı mozaiği kullanır.
                    </p>
                    <div className="text-[10px] text-slate-500 font-mono">
                      AWS S3 Terrarium PNG · API anahtarsız
                    </div>
                  </button>
                </div>
              </div>

              {/* 3. Resolution & Automatic Metric CRS Row */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 bg-slate-50 border border-slate-200 rounded-xl p-4">
                {/* Target Metric Cell Size */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-semibold text-slate-800">
                      Hedef Çıktı Piksel Boyutu
                    </label>
                    {gridPlan && (
                      <span className="text-[11px] font-mono tabular-nums text-slate-600">
                        {gridPlan.cols} × {gridPlan.rows} px
                        {gridPlan.wasResolutionAutoAdjusted ? ` (${gridPlan.effectiveCellSize} m'ye uyarlandı)` : ''}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {resolutionChoices.map((resM) => (
                      <button
                        key={resM}
                        type="button"
                        onClick={() => {
                          setCellSizeMeters(resM);
                          setFetchedResult(null);
                        }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-mono tabular-nums font-semibold border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                          cellSizeMeters === resM
                            ? 'bg-cyan-700 text-white border-cyan-700'
                            : 'bg-white hover:bg-slate-100 text-slate-700 border-slate-300'
                        }`}
                      >
                        {resM} m
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Büyük alanlarda üst sınır (1024×1024 px) korunarak hücre boyutu otomatik dengelenir.
                  </p>
                </div>

                {/* Automatic Metric CRS Selection */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-semibold text-slate-800">
                      Hedef Metrik Koordinat Sistemi (CRS)
                    </label>
                    {isCrsManuallyEdited ? (
                      <button
                        type="button"
                        onClick={() => {
                          setIsCrsManuallyEdited(false);
                          setSelectedCrs(suggestedCrs);
                          setFetchedResult(null);
                        }}
                        className="text-[11px] text-cyan-700 hover:text-cyan-900 font-semibold cursor-pointer whitespace-nowrap"
                      >
                        Önerilene Dön ({suggestedCrs.code})
                      </button>
                    ) : (
                      <span className="text-[11px] font-mono text-cyan-800 font-semibold">
                        Otomatik Seçildi
                      </span>
                    )}
                  </div>
                  <select
                    value={activeCrs.code}
                    onChange={(e) => {
                      const found = crsOptions.find((c) => c.code === e.target.value);
                      if (found) {
                        setSelectedCrs(found);
                        setIsCrsManuallyEdited(found.code !== suggestedCrs.code);
                        setFetchedResult(null);
                      }
                    }}
                    className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-semibold text-slate-900 focus:outline-none focus:ring-1 focus:ring-cyan-700"
                  >
                    {crsOptions.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.code} — {c.name}
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-slate-500">
                    KML merkezine ({extent.centerLat.toFixed(3)}°, {extent.centerLon.toFixed(3)}°) göre otomatik önerilir; modele aktarılırken CRS de güncellenir.
                  </p>
                </div>
              </div>

              {/* Action & Progress Strip */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex-1 min-w-[220px]">
                  {isFetching && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs text-slate-700 font-medium">
                        <span className="truncate">{progressStatus}</span>
                        <span className="font-mono tabular-nums font-bold text-cyan-800 ml-2">
                          %{progressPct}
                        </span>
                      </div>
                      <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-cyan-700 transition-all duration-200"
                          style={{ width: `${Math.min(100, Math.max(0, progressPct))}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => handleFetch()}
                  disabled={isFetching}
                  className="px-5 py-2.5 bg-cyan-700 hover:bg-cyan-800 disabled:bg-slate-300 text-white rounded-xl text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  {isFetching ? (
                    <>
                      <RefreshCw size={15} className="animate-spin" />
                      <span>DEM Çekiliyor...</span>
                    </>
                  ) : (
                    <>
                      <span>DEM Verisini Çek ve Önizle</span>
                      <ArrowRight size={15} />
                    </>
                  )}
                </button>
              </div>

              {/* Error Alert with Fallback Switch */}
              {fetchError && (
                <div className="bg-rose-50 border border-rose-200 rounded-xl p-3.5 flex flex-wrap items-start justify-between gap-3 text-xs text-rose-900">
                  <div className="flex items-start gap-2.5 flex-1 min-w-[240px]">
                    <AlertTriangle size={16} className="text-rose-600 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="font-semibold">DEM Verisi Alınamadı</p>
                      <p>{fetchError}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      handleFetch(provider === 'fabdem-30m' ? 'aws-terrarium' : 'fabdem-30m')
                    }
                    disabled={isFetching}
                    className="px-3 py-1.5 bg-white hover:bg-rose-100 text-rose-800 border border-rose-300 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {provider === 'fabdem-30m'
                      ? 'AWS Terrain ile Dene'
                      : 'FABDEM V1.2 ile Dene'}
                  </button>
                </div>
              )}

              {/* Preview Card */}
              {fetchedResult && (
                <div className="border border-slate-200 rounded-xl bg-slate-50/70 p-4 space-y-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-2.5">
                    <div>
                      <h4 className="text-sm font-bold text-slate-900">
                        {fetchedResult.providerLabel}
                      </h4>
                      <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                        {fetchedResult.nativeResolutionLabel} · {fetchedResult.crs.code}
                      </p>
                    </div>
                    <div className="text-xs font-mono tabular-nums text-slate-700">
                      Min: <strong className="text-slate-900">{fetchedResult.minElev.toFixed(2)} m</strong>
                      <span className="mx-2 text-slate-300">·</span>
                      Ort: <strong className="text-slate-900">{fetchedResult.meanElev.toFixed(2)} m</strong>
                      <span className="mx-2 text-slate-300">·</span>
                      Maks: <strong className="text-slate-900">{fetchedResult.maxElev.toFixed(2)} m</strong>
                      <span className="mx-2 text-slate-300">·</span>
                      <span>
                        {fetchedResult.cols}×{fetchedResult.rows} px ({fetchedResult.cellSize} m)
                      </span>
                    </div>
                  </div>

                  {fetchedResult.warnings.length > 0 && (
                    <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-900 space-y-0.5">
                      {fetchedResult.warnings.map((w, idx) => (
                        <p key={idx}>{w}</p>
                      ))}
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
                    <div className="md:col-span-7 bg-white border border-slate-200 rounded-xl p-2 flex items-center justify-center overflow-hidden">
                      {fetchedResult.previewDataUrl ? (
                        <img
                          src={fetchedResult.previewDataUrl}
                          alt="Çekilen DEM hipsometrik kabartma önizlemesi"
                          className="max-h-56 w-auto rounded-lg object-contain"
                        />
                      ) : (
                        <span className="text-xs text-slate-400 py-10">Önizleme oluşturulamadı</span>
                      )}
                    </div>

                    <div className="md:col-span-5 space-y-2.5 text-xs">
                      <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-1.5 font-mono tabular-nums">
                        <div className="flex justify-between gap-2">
                          <span className="text-slate-500 font-sans">Dosya Adı</span>
                          <span className="font-semibold text-slate-900 truncate max-w-[180px]" title={fetchedResult.file.name}>
                            {fetchedResult.file.name}
                          </span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="text-slate-500 font-sans">Boyut (32-bit GeoTIFF)</span>
                          <span className="font-semibold text-slate-900">
                            {(fetchedResult.file.size / 1024).toFixed(0)} KB
                          </span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="text-slate-500 font-sans">Geçerli Piksel</span>
                          <span className="font-semibold text-slate-900">
                            {fetchedResult.validCount.toLocaleString('tr-TR')}
                          </span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="text-slate-500 font-sans">Rölyef Farkı (ΔZ)</span>
                          <span className="font-semibold text-slate-900">
                            {(fetchedResult.maxElev - fetchedResult.minElev).toFixed(2)} m
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={handleDownloadGeoTIFF}
                        className="w-full py-2 px-3 bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <Download size={14} className="text-cyan-700" />
                        <span>GeoTIFF İndir (.tif)</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <span className="text-xs text-slate-500">
            {fetchedResult
              ? 'Aktar düğmesi üretilen GeoTIFF dosyasını ve seçili metrik CRS bilgisini modele yükler.'
              : 'Ön izleme sonrasında DEM verisini tek tıkla modele aktarabilirsiniz.'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap"
            >
              Vazgeç
            </button>
            <button
              type="button"
              onClick={handleApplyToModel}
              disabled={!fetchedResult}
              className="px-4 py-2 bg-cyan-700 hover:bg-cyan-800 disabled:bg-slate-300 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
            >
              <Check size={14} />
              <span>DEM&apos;i Modele Aktar</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default DemSourceModal;
