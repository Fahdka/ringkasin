import type { z } from 'zod';
import type { ModelCapabilityProfile, TaskDiagnostics } from '../ai/provider';
import type { Density, PresetId } from '../config/presets';
import type { KnowledgeNode, StoredBlock } from '../ast/schema';

export type KnowledgeNodeData = z.infer<typeof KnowledgeNode>;

export type SourceKind = 'pdf' | 'docx' | 'pptx' | 'text' | 'image';
export type TaskPhase = 'vision' | 'map' | 'outline' | 'reduce';
export type TaskStatus = 'pending' | 'running' | 'done' | 'error' | 'skipped';
export type ThemeMode = 'system' | 'light' | 'dark';

export interface ProjectRecord {
  id: string;
  name: string;
  courseName: string;
  presetId: PresetId;
  outputLang: 'id' | 'source';
  density: Density;
  customInstructions: string;
  createdAt: number;
  updatedAt: number;
}

export interface CleaningReport {
  rawTokens: number;
  cleanTokens: number;
  removedPageNumbers: number;
  removedHeaderFooterLines: number;
  removedTocLines: number;
  removedBibliographyLines: number;
  droppedBoilerplatePages: number;
  droppedBuildUpPages: number;
  dedup: { keptRef: string; droppedRef: string }[];
}

export interface SourceRecord {
  id: string;
  projectId: string;
  name: string;
  kind: SourceKind;
  mime: string;
  sizeBytes: number;
  enabled: boolean;
  order: number;
  pageCount: number;
  rawTokens: number;
  cleanTokens: number;
  report?: CleaningReport;
  /** Raw PDF bytes kept only when the source has pages requiring Vision rendering. */
  fileBuffer?: ArrayBuffer;
  createdAt: number;
}

export interface PageRecord {
  id: string;
  sourceId: string;
  projectId: string;
  /** 1-based page (or slide) number inside the source. */
  index: number;
  rawText: string;
  cleanText: string;
  enabled: boolean;
  needsVision: boolean;
  /** True when the user explicitly routed this page to vision. */
  visionMarked: boolean;
  /** Transcription returned by the vision model. */
  visionText?: string;
  /** Rendered vision image or compressed photo as ArrayBuffer (avoids Dexie/fake-indexeddb Blob serialization issues) */
  image?: ArrayBuffer;
  tokens: number;
}

export interface ChunkRecord {
  id: string;
  projectId: string;
  sourceId: string;
  pageStart: number;
  pageEnd: number;
  tokens: number;
  /** SHA-256 of the cleaned text; Map cache key. */
  hash: string;
  text: string;
}

export interface NodeRecord {
  id: string;
  projectId: string;
  sourceId: string;
  chunkHash: string;
  promptVersion: string;
  model: string;
  node: KnowledgeNodeData;
  createdAt: number;
}

export interface OutlineSection {
  id: string;
  title: string;
  nodeIds: string[];
}

export interface OutlineRecord {
  projectId: string;
  sections: OutlineSection[];
  updatedAt: number;
}

export interface SectionRecord {
  id: string;
  projectId: string;
  order: number;
  title: string;
  blocks: StoredBlock[];
  updatedAt: number;
}

export interface TaskRecord {
  id: string;
  projectId: string;
  phase: TaskPhase;
  status: TaskStatus;
  /** Id of the page, chunk, or outline section this task works on. */
  refId: string;
  /** Human-readable task label shown in the Alur tab. */
  label?: string;
  attempts: number;
  error?: string;
  /** Transient retry diagnostics when attempts > 1. */
  lastErrorKind?: string;
  lastErrorStatus?: number;
  lastErrorMessage?: string;
  retryUntil?: number;
  /** Sanitized technical diagnostics for failed tasks. */
  diagnostics?: TaskDiagnostics;
  createdAt: number;
  updatedAt: number;
}

export interface UsageRecord {
  id: string;
  projectId: string;
  phase: TaskPhase;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  thoughtsTokens?: number;
  ms: number;
  at: number;
}

export interface CacheRecord {
  /** Provider cache handle. */
  name: string;
  projectId: string;
  model: string;
  /** Hash of the cached prefix, to detect when it is stale. */
  prefixHash: string;
  expiresAt: number;
}

/** Typed key/value settings. The API key lives here and nowhere else. */
export interface SettingsValues {
  apiKey: string;
  modelMode: 'free' | 'quality' | 'custom';
  mapModel: string;
  reduceModel: string;
  visionModel: string;
  theme: ThemeMode;
  /** Exponential moving average of actual/estimated input tokens. */
  tokenCalibration: number;
  dropBibliography: boolean;
  imageGrayscale: boolean;
  imageBoostContrast: boolean;
  /** Configurable token threshold before attempting explicit context caching. */
  explicitCacheMinTokens: number;
  /** Per-model record of failed explicit cache minimum token thresholds learned at runtime. */
  cacheMinTokensByModel: Record<string, number>;
  /** Per-model empirical capability profile learned from API diagnosis or runtime fallback ladder. */
  modelCapabilities: Record<string, ModelCapabilityProfile>;
}

export type SettingsKey = keyof SettingsValues;

export interface SettingRecord<K extends SettingsKey = SettingsKey> {
  key: K;
  value: SettingsValues[K];
}
