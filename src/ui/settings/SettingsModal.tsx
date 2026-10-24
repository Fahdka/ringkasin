import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  HardDrive,
  Info,
  KeyRound,
  Loader2,
  RefreshCw,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import { GeminiProvider } from '../../ai/gemini';
import type { AIProvider } from '../../ai/provider';
import {
  DEFAULT_EXPLICIT_CACHE_MIN_TOKENS,
  DEFAULT_MODEL_MODE,
  FALLBACK_FREE_MAP_MODEL,
  FALLBACK_MAP_MODEL,
  FALLBACK_MODELS,
  MODE_META,
  detectModelMode,
  isModelInList,
  pickModelsForMode,
  type ModelMode,
  type ModelOption,
} from '../../config/models';
import { projectsRepo, settingsRepo, sourcesRepo } from '../../db/repos';
import type { ThemeMode } from '../../db/types';
import { formatBytes } from '../../lib/format';
import { useUIStore } from '../../state/ui';
import { recomputeSourcePipelines } from '../sources/ingestPipeline';
import { ApiDiagnosticsPanel } from './ApiDiagnosticsPanel';

export function syncDocumentTheme(theme: ThemeMode): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.remove('light', 'dark');
  if (theme === 'light') {
    root.classList.add('light');
  } else if (theme === 'dark') {
    root.classList.add('dark');
  }
}

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  projectId: string;
  providerOverride?: AIProvider;
  diagnosisDelayMs?: number;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  projectId,
  providerOverride,
  diagnosisDelayMs,
}) => {
  const loadedModels = useUIStore((s) => s.loadedModels);
  const setLoadedModels = useUIStore((s) => s.setLoadedModels);

  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [modelMode, setModelMode] = useState<ModelMode>(DEFAULT_MODEL_MODE);
  const [mapModel, setMapModel] = useState(FALLBACK_FREE_MAP_MODEL);
  const [reduceModel, setReduceModel] = useState(FALLBACK_MAP_MODEL);
  const [visionModel, setVisionModel] = useState(FALLBACK_FREE_MAP_MODEL);
  const [theme, setTheme] = useState<ThemeMode>('system');
  const [outputLang, setOutputLang] = useState<'id' | 'source'>('id');
  const [dropBibliography, setDropBibliography] = useState(true);
  const [imageGrayscale, setImageGrayscale] = useState(false);
  const [imageBoostContrast, setImageBoostContrast] = useState(false);
  const [explicitCacheMinTokens, setExplicitCacheMinTokens] = useState(
    DEFAULT_EXPLICIT_CACHE_MIN_TOKENS,
  );
  const [storageEstimate, setStorageEstimate] = useState<{
    usage?: number;
    quota?: number;
  } | null>(null);
  const [isClearingBuffers, setIsClearingBuffers] = useState(false);

  const [isLoadingModels, setIsLoadingModels] = useState(false);
  const [isTestingConnection, setIsTestingConnection] = useState(false);
  const [statusNotice, setStatusNotice] = useState<{
    kind: 'success' | 'error' | 'warning';
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    let mounted = true;
    (async () => {
      const [
        storedKey,
        storedMode,
        storedMap,
        storedReduce,
        storedVision,
        storedTheme,
        storedDropBib,
        storedGray,
        storedContrast,
        storedCacheMin,
        project,
      ] = await Promise.all([
        settingsRepo.getOr('apiKey', ''),
        settingsRepo.getOr('modelMode', DEFAULT_MODEL_MODE),
        settingsRepo.getOr('mapModel', FALLBACK_FREE_MAP_MODEL),
        settingsRepo.getOr('reduceModel', FALLBACK_MAP_MODEL),
        settingsRepo.getOr('visionModel', FALLBACK_FREE_MAP_MODEL),
        settingsRepo.getOr('theme', 'system'),
        settingsRepo.getOr('dropBibliography', true),
        settingsRepo.getOr('imageGrayscale', false),
        settingsRepo.getOr('imageBoostContrast', false),
        settingsRepo.getOr('explicitCacheMinTokens', DEFAULT_EXPLICIT_CACHE_MIN_TOKENS),
        projectsRepo.get(projectId),
      ]);

      let est: { usage?: number; quota?: number } | null = null;
      if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
        try {
          est = await navigator.storage.estimate();
        } catch {
          est = null;
        }
      }

      if (!mounted) return;
      setApiKey(storedKey);
      setModelMode(storedMode);
      setMapModel(storedMap);
      setReduceModel(storedReduce);
      setVisionModel(storedVision);
      setTheme(storedTheme);
      setDropBibliography(storedDropBib);
      setImageGrayscale(storedGray);
      setImageBoostContrast(storedContrast);
      setExplicitCacheMinTokens(storedCacheMin);
      setStorageEstimate(est);
      if (project) {
        setOutputLang(project.outputLang);
      }
      setStatusNotice(null);
    })();
    return () => {
      mounted = false;
    };
  }, [isOpen, projectId]);

  if (!isOpen) return null;

  const modelChoices: readonly ModelOption[] =
    loadedModels.length > 0 ? loadedModels : FALLBACK_MODELS;

  const resolveProvider = (): AIProvider | null => {
    if (providerOverride) return providerOverride;
    const trimmed = apiKey.trim();
    if (!trimmed) return null;
    return new GeminiProvider(trimmed);
  };

  const handleSaveApiKey = async (nextKey: string) => {
    setApiKey(nextKey);
    await settingsRepo.set('apiKey', nextKey.trim());
  };

  const handleClearKey = async () => {
    await settingsRepo.clearApiKey();
    setApiKey('');
    setStatusNotice({
      kind: 'success',
      text: 'API key berhasil dihapus dari penyimpanan lokal perangkat.',
    });
  };

  const handleSelectMode = async (mode: 'free' | 'quality') => {
    setModelMode(mode);
    const picked = pickModelsForMode(modelChoices, mode);
    setMapModel(picked.mapModel);
    setReduceModel(picked.reduceModel);
    setVisionModel(picked.visionModel);
    await Promise.all([
      settingsRepo.set('modelMode', mode),
      settingsRepo.set('mapModel', picked.mapModel),
      settingsRepo.set('reduceModel', picked.reduceModel),
      settingsRepo.set('visionModel', picked.visionModel),
    ]);
  };

  const handleLoadModels = async () => {
    const provider = resolveProvider();
    if (!provider) {
      setStatusNotice({
        kind: 'error',
        text: 'Masukkan Gemini API key terlebih dahulu sebelum memuat daftar model.',
      });
      return;
    }

    setIsLoadingModels(true);
    setStatusNotice(null);
    try {
      await settingsRepo.set('apiKey', apiKey.trim());
      const list = await provider.listModels();
      setLoadedModels(list);

      if (list.length > 0) {
        const targetMode: 'free' | 'quality' = modelMode === 'quality' ? 'quality' : 'free';
        const picked = pickModelsForMode(list, targetMode);
        setModelMode(targetMode);
        setMapModel(picked.mapModel);
        setReduceModel(picked.reduceModel);
        setVisionModel(picked.visionModel);
        await Promise.all([
          settingsRepo.set('modelMode', targetMode),
          settingsRepo.set('mapModel', picked.mapModel),
          settingsRepo.set('reduceModel', picked.reduceModel),
          settingsRepo.set('visionModel', picked.visionModel),
        ]);
        setStatusNotice({
          kind: 'success',
          text: `Berhasil memuat ${list.length} model (${MODE_META[targetMode].label}). Dipilih: Map/Vision (${picked.mapModel}), Reduce (${picked.reduceModel}).`,
        });
      } else {
        setStatusNotice({
          kind: 'warning',
          text: 'Daftar model kosong dari API. Anda tetap dapat mengetik ID model secara manual.',
        });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gagal memuat daftar model.';
      setStatusNotice({ kind: 'error', text: msg });
    } finally {
      setIsLoadingModels(false);
    }
  };

  const handleTestConnection = async () => {
    const provider = resolveProvider();
    if (!provider) {
      setStatusNotice({
        kind: 'error',
        text: 'API key belum diisi. Masukkan API key terlebih dahulu.',
      });
      return;
    }

    setIsTestingConnection(true);
    setStatusNotice(null);
    try {
      await settingsRepo.set('apiKey', apiKey.trim());
      const tokens = await provider.countTokens(mapModel.trim() || FALLBACK_MAP_MODEL, [
        { kind: 'text', text: 'Tes koneksi Ringkasin ke Gemini API.' },
      ]);
      setStatusNotice({
        kind: 'success',
        text: `Koneksi berhasil ke model "${mapModel}" (uji hitung token: ${tokens} tok).`,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Koneksi gagal.';
      setStatusNotice({ kind: 'error', text: msg });
    } finally {
      setIsTestingConnection(false);
    }
  };

  const handleModelChange = async (
    key: 'mapModel' | 'reduceModel' | 'visionModel',
    value: string,
  ) => {
    const nextMap = key === 'mapModel' ? value : mapModel;
    const nextReduce = key === 'reduceModel' ? value : reduceModel;
    const nextVision = key === 'visionModel' ? value : visionModel;

    if (key === 'mapModel') setMapModel(value);
    if (key === 'reduceModel') setReduceModel(value);
    if (key === 'visionModel') setVisionModel(value);

    const detected = detectModelMode(
      { mapModel: nextMap, reduceModel: nextReduce, visionModel: nextVision },
      modelChoices,
    );
    setModelMode(detected);

    await Promise.all([
      settingsRepo.set(key, value.trim()),
      settingsRepo.set('modelMode', detected),
    ]);
  };

  const handleClearFileBuffers = async () => {
    setIsClearingBuffers(true);
    try {
      const clearedCount = await sourcesRepo.clearAllFileBuffers();
      if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
        try {
          const est = await navigator.storage.estimate();
          setStorageEstimate(est);
        } catch {
          // ignore
        }
      }
      setStatusNotice({
        kind: 'success',
        text:
          clearedCount > 0
            ? `Data berkas PDF asli dari ${clearedCount} sumber berhasil dihapus untuk menghemat penyimpanan.`
            : 'Tidak ada data berkas PDF asli yang tersimpan saat ini.',
      });
    } finally {
      setIsClearingBuffers(false);
    }
  };

  const handleThemeChange = async (next: ThemeMode) => {
    setTheme(next);
    await settingsRepo.set('theme', next);
    syncDocumentTheme(next);
  };

  const handleOutputLangChange = async (next: 'id' | 'source') => {
    setOutputLang(next);
    const project = await projectsRepo.get(projectId);
    if (project) {
      await projectsRepo.put({
        ...project,
        outputLang: next,
        updatedAt: Date.now(),
      });
    }
  };

  const handleDropBibliographyChange = async (checked: boolean) => {
    setDropBibliography(checked);
    await settingsRepo.set('dropBibliography', checked);
    const sources = await sourcesRepo.listByProject(projectId);
    for (const s of sources) {
      await recomputeSourcePipelines(s.id, projectId);
    }
  };

  const handleGrayscaleChange = async (checked: boolean) => {
    setImageGrayscale(checked);
    await settingsRepo.set('imageGrayscale', checked);
  };

  const handleBoostContrastChange = async (checked: boolean) => {
    setImageBoostContrast(checked);
    await settingsRepo.set('imageBoostContrast', checked);
  };

  const handleCacheMinTokensChange = async (raw: string) => {
    const parsed = parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      setExplicitCacheMinTokens(parsed);
      await settingsRepo.set('explicitCacheMinTokens', parsed);
    }
  };

  const renderModelField = (
    label: string,
    description: string,
    key: 'mapModel' | 'reduceModel' | 'visionModel',
    value: string,
  ) => {
    const notInLoadedList = loadedModels.length > 0 && !isModelInList(value, loadedModels);
    return (
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <label htmlFor={`setting-${key}`} className="text-[12px] font-medium text-fg">
            {label}
          </label>
          <span className="text-[11px] text-muted">{description}</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <select
            aria-label={`Pilih ${label} dari daftar`}
            value={modelChoices.some((m) => m.id === value) ? value : ''}
            onChange={(e) => {
              if (e.target.value) {
                void handleModelChange(key, e.target.value);
              }
            }}
            className="h-8 px-2.5 bg-app border border-line rounded-md text-[12px] text-fg"
          >
            <option value="" disabled>
              -- Pilih dari daftar --
            </option>
            {modelChoices.map((m) => (
              <option key={m.id} value={m.id}>
                {m.displayName}
              </option>
            ))}
          </select>
          <input
            id={`setting-${key}`}
            type="text"
            value={value}
            onChange={(e) => void handleModelChange(key, e.target.value)}
            placeholder="Ketik ID model manual..."
            className="h-8 px-2.5 bg-app border border-line rounded-md text-[12px] font-mono text-fg"
          />
        </div>
        {notInLoadedList && (
          <div
            role="alert"
            className="flex items-center gap-1.5 text-[11px] text-status-warning mt-1"
          >
            <AlertTriangle size={13} className="shrink-0" />
            <span>
              Peringatan: Model <code>{value}</code> tidak ditemukan dalam daftar model yang dimuat
              dari akun Anda.
            </span>
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
    >
      <div className="w-full max-w-2xl max-h-[90dvh] overflow-y-auto bg-surface border border-line rounded-lg shadow-sm flex flex-col">
        <div className="flex items-center justify-between px-4 py-3 border-b border-line">
          <div className="flex items-center gap-2">
            <KeyRound size={16} className="text-muted" />
            <h2 id="settings-modal-title" className="text-[15px] font-semibold text-fg">
              Pengaturan
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup Pengaturan"
            className="h-8 w-8 inline-flex items-center justify-center rounded-md text-muted hover:text-fg hover:bg-app"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-4 space-y-5 text-[13px]">
          {/* Bagian 1: API Key */}
          <section className="space-y-2">
            <label htmlFor="gemini-api-key-input" className="block font-semibold text-fg">
              Gemini API Key
            </label>
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <input
                  id="gemini-api-key-input"
                  type={showKey ? 'text' : 'password'}
                  value={apiKey}
                  onChange={(e) => void handleSaveApiKey(e.target.value)}
                  placeholder="AIzaSy..."
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full h-8 pl-2.5 pr-9 bg-app border border-line rounded-md font-mono text-[12px] text-fg"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((prev) => !prev)}
                  aria-label={showKey ? 'Sembunyikan API key' : 'Tampilkan API key'}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 text-muted hover:text-fg"
                >
                  {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>

              <button
                type="button"
                onClick={() => void handleTestConnection()}
                disabled={isTestingConnection}
                className="h-8 px-3 border border-line rounded-md text-[12px] font-medium hover:bg-app inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {isTestingConnection ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <Wifi size={13} />
                )}
                <span>Tes koneksi</span>
              </button>

              <button
                type="button"
                onClick={() => void handleClearKey()}
                className="h-8 px-3 border border-status-error/40 text-status-error rounded-md text-[12px] font-medium hover:bg-status-error/10 inline-flex items-center gap-1.5"
              >
                <Trash2 size={13} />
                <span>Hapus key</span>
              </button>
            </div>
            <p className="text-[12px] text-muted">
              Catatan keamanan: API key hanya disimpan secara lokal di IndexedDB perangkat ini,
              tidak pernah dicatat ke log, tidak disertakan dalam cadangan proyek, dan tidak pernah
              dikirim ke URL mana pun selain endpoint resmi Google Gemini API.
            </p>
          </section>

          {statusNotice && (
            <div
              role="status"
              className={`p-2.5 rounded-md border text-[12px] flex items-center gap-2 ${
                statusNotice.kind === 'success'
                  ? 'border-status-done/40 bg-status-done/10 text-status-done'
                  : statusNotice.kind === 'warning'
                    ? 'border-status-warning/40 bg-status-warning/10 text-status-warning'
                    : 'border-status-error/40 bg-status-error/10 text-status-error'
              }`}
            >
              {statusNotice.kind === 'success' ? (
                <CheckCircle2 size={14} className="shrink-0" />
              ) : (
                <AlertTriangle size={14} className="shrink-0" />
              )}
              <span>{statusNotice.text}</span>
            </div>
          )}

          {/* Bagian 2: Model & Routing */}
          <section className="space-y-3 pt-3 border-t border-line">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="font-semibold text-fg">Pemilihan Model (Tiered Map-Reduce)</h3>
                <p className="text-[12px] text-muted">
                  Pilih mode tier API key Anda atau muat daftar model dari akun.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleLoadModels()}
                disabled={isLoadingModels}
                className="h-8 px-3 bg-primary text-primary-fg rounded-md text-[12px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50 shrink-0"
              >
                {isLoadingModels ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <RefreshCw size={13} />
                )}
                <span>Muat daftar model</span>
              </button>
            </div>

            {/* Segmented Mode Control */}
            <div className="space-y-2">
              <div
                role="radiogroup"
                aria-label="Mode Pemilihan Model"
                className="inline-flex items-center p-1 bg-app border border-line rounded-md gap-1"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={modelMode === 'free'}
                  onClick={() => void handleSelectMode('free')}
                  className={`h-7 px-3 rounded text-[12px] font-medium transition-colors ${
                    modelMode === 'free'
                      ? 'bg-primary text-primary-fg'
                      : 'text-muted hover:text-fg'
                  }`}
                >
                  Mode Gratis
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={modelMode === 'quality'}
                  onClick={() => void handleSelectMode('quality')}
                  className={`h-7 px-3 rounded text-[12px] font-medium transition-colors ${
                    modelMode === 'quality'
                      ? 'bg-primary text-primary-fg'
                      : 'text-muted hover:text-fg'
                  }`}
                >
                  Mode Kualitas
                </button>
                {modelMode === 'custom' && (
                  <span
                    role="radio"
                    aria-checked={true}
                    className="h-7 px-3 rounded text-[12px] font-medium inline-flex items-center bg-surface border border-line text-fg"
                  >
                    Kustom
                  </span>
                )}
              </div>

              <div className="p-2.5 rounded-md border border-line bg-app/60 text-[12px] text-muted flex items-start gap-2">
                <Info size={14} className="shrink-0 mt-0.5 text-fg" />
                <span>{MODE_META[modelMode].info}</span>
              </div>
            </div>

            {renderModelField(
              'Model Map (Fast Tier)',
              'Ekstraksi chunk -> KnowledgeNode',
              'mapModel',
              mapModel,
            )}
            {renderModelField(
              'Model Reduce & Outline (Reasoning Tier)',
              'Penyusunan Outline & sintesis seksi dokumen',
              'reduceModel',
              reduceModel,
            )}
            {renderModelField(
              'Model Vision / OCR',
              'Transkripsi halaman scan & foto catatan',
              'visionModel',
              visionModel,
            )}

            <ApiDiagnosticsPanel
              apiKey={apiKey}
              mapModel={mapModel}
              reduceModel={reduceModel}
              visionModel={visionModel}
              modelChoices={modelChoices}
              providerOverride={providerOverride}
              diagnosisDelayMs={diagnosisDelayMs}
            />
          </section>

          {/* Bagian 3: Bahasa, Pembersih & Gambar */}
          <section className="space-y-3 pt-3 border-t border-line">
            <h3 className="font-semibold text-fg">Preferensi Pemrosesan & Tampilan</h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="setting-output-lang" className="block text-[12px] font-medium">
                  Bahasa Keluaran Dokumen
                </label>
                <select
                  id="setting-output-lang"
                  value={outputLang}
                  onChange={(e) => void handleOutputLangChange(e.target.value as 'id' | 'source')}
                  className="w-full h-8 px-2.5 bg-app border border-line rounded-md text-[12px]"
                >
                  <option value="id">Bahasa Indonesia (istilah teknis Inggris dalam kurung)</option>
                  <option value="source">Ikuti bahasa sumber</option>
                </select>
              </div>

              <div className="space-y-1">
                <label htmlFor="setting-theme" className="block text-[12px] font-medium">
                  Tema Antarmuka
                </label>
                <select
                  id="setting-theme"
                  value={theme}
                  onChange={(e) => void handleThemeChange(e.target.value as ThemeMode)}
                  className="w-full h-8 px-2.5 bg-app border border-line rounded-md text-[12px]"
                >
                  <option value="system">Ikuti Sistem</option>
                  <option value="light">Terang</option>
                  <option value="dark">Gelap</option>
                </select>
              </div>
            </div>

            <div className="space-y-2 pt-1">
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span className="text-[12px]">
                  Hapus Daftar Pustaka / Referensi otomatis saat pembersihan (`dropBibliography`)
                </span>
                <input
                  type="checkbox"
                  checked={dropBibliography}
                  onChange={(e) => void handleDropBibliographyChange(e.target.checked)}
                  className="h-4 w-4 rounded border-line"
                />
              </label>

              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span className="text-[12px]">
                  Konversi foto catatan ke hitam-putih (`grayscale`) saat unggah baru
                </span>
                <input
                  type="checkbox"
                  checked={imageGrayscale}
                  onChange={(e) => void handleGrayscaleChange(e.target.checked)}
                  className="h-4 w-4 rounded border-line"
                />
              </label>

              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span className="text-[12px]">
                  Tingkatkan kontras foto catatan (`boostContrast`) saat unggah baru
                </span>
                <input
                  type="checkbox"
                  checked={imageBoostContrast}
                  onChange={(e) => void handleBoostContrastChange(e.target.checked)}
                  className="h-4 w-4 rounded border-line"
                />
              </label>
            </div>

            <div className="flex items-center justify-between gap-3 pt-1">
              <div>
                <label
                  htmlFor="setting-cache-min-tokens"
                  className="block text-[12px] font-medium text-fg"
                >
                  Batas Minimum Token Cache Eksplisit
                </label>
                <span className="text-[11px] text-muted">
                  Mencoba <code>caches.create</code> bila prefiks stabil melampaui angka ini;
                  otomatis fallback ke implicit caching bila ditolak server.
                </span>
              </div>
              <input
                id="setting-cache-min-tokens"
                type="number"
                min={512}
                step={512}
                value={explicitCacheMinTokens}
                onChange={(e) => void handleCacheMinTokensChange(e.target.value)}
                className="w-28 h-8 px-2.5 bg-app border border-line rounded-md font-mono text-[12px] text-right tabular-nums"
              />
            </div>

            {/* Penyimpanan Lokal & Berkas PDF Asli */}
            <div className="pt-3 border-t border-line flex items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="flex items-center gap-1.5 text-[12px] font-medium text-fg">
                  <HardDrive size={13} className="text-muted" />
                  <span>Penyimpanan Perangkat (IndexedDB)</span>
                </div>
                <p className="text-[11px] text-muted">
                  {storageEstimate?.usage !== undefined ? (
                    <>
                      Terpakai:{' '}
                      <span className="font-mono font-medium text-fg">
                        {formatBytes(storageEstimate.usage)}
                      </span>
                      {storageEstimate.quota ? (
                        <> dari kuota {formatBytes(storageEstimate.quota)}</>
                      ) : null}
                      .{' '}
                    </>
                  ) : null}
                  Berkas PDF asli (hingga 25 MB) disimpan agar halaman Vision dapat dirender ulang.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleClearFileBuffers()}
                disabled={isClearingBuffers}
                className="h-8 px-3 border border-line rounded-md text-[12px] font-medium hover:bg-app inline-flex items-center gap-1.5 shrink-0 disabled:opacity-50"
              >
                <Trash2 size={13} />
                <span>Hapus data berkas asli</span>
              </button>
            </div>
          </section>
        </div>

        <div className="px-4 py-3 border-t border-line flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-4 bg-primary text-primary-fg rounded-md text-[12px] font-medium"
          >
            Selesai
          </button>
        </div>
      </div>
    </div>
  );
};

