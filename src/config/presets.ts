export type PresetId = 'kisi_kisi' | 'cheat_sheet' | 'active_recall' | 'deep_summary';
export type Density = 'ringkas' | 'seimbang' | 'lengkap';

export interface PresetMeta {
  id: PresetId;
  label: string;
  defaultColumns: 1 | 2;
  defaultFontPt: 9 | 10.5 | 11;
  defaultMargin: 'normal' | 'compact';
  defaultDensity: Density;
  defaultBlocksCap: number;
}

export const PRESETS: readonly PresetMeta[] = [
  {
    id: 'kisi_kisi',
    label: 'Kisi-Kisi Ujian',
    defaultColumns: 1,
    defaultFontPt: 10.5,
    defaultMargin: 'normal',
    defaultDensity: 'seimbang',
    defaultBlocksCap: 40,
  },
  {
    id: 'cheat_sheet',
    label: 'Cheat Sheet Padat',
    defaultColumns: 2,
    defaultFontPt: 9,
    defaultMargin: 'compact',
    defaultDensity: 'ringkas',
    defaultBlocksCap: 14,
  },
  {
    id: 'active_recall',
    label: 'Active Recall (Q&A + Kasus)',
    defaultColumns: 1,
    defaultFontPt: 10.5,
    defaultMargin: 'normal',
    defaultDensity: 'seimbang',
    defaultBlocksCap: 30,
  },
  {
    id: 'deep_summary',
    label: 'Ringkasan Mendalam & Studi Kasus',
    defaultColumns: 1,
    defaultFontPt: 11,
    defaultMargin: 'normal',
    defaultDensity: 'lengkap',
    defaultBlocksCap: 60,
  },
];

export function getPreset(id: PresetId): PresetMeta {
  const preset = PRESETS.find((p) => p.id === id);
  if (!preset) throw new Error(`Preset tidak dikenal: ${id}`);
  return preset;
}
