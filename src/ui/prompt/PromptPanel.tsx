import React from 'react';
import { ArrowRight, BookOpen, Check, Sliders } from 'lucide-react';
import { PRESETS, type Density, type PresetId } from '../../config/presets';
import { projectsRepo } from '../../db/repos';
import type { ProjectRecord } from '../../db/types';
import { useUIStore } from '../../state/ui';

interface PromptPanelProps {
  project: ProjectRecord;
}

const PRESET_DESCRIPTIONS: Record<PresetId, string> = {
  kisi_kisi:
    'Definisi istilah kunci berbintang, tabel perbandingan konsep, rumus dengan keterangan variabel, tips ujian, dan latihan soal.',
  cheat_sheet:
    'Sangat padat (2 kolom, 9pt, tanpa paragraf panjang): daftar poin ringkas, tabel, rumus, dan mnemonik.',
  active_recall:
    'Berfokus pada latihan tanya-jawab bertingkat (recall, konsep, aplikasi) dan studi kasus terapan.',
  deep_summary:
    'Ringkasan konseptual menyeluruh per topik disertai penjelasan langkah, contoh hitungan, dan studi kasus.',
};

async function saveProjectPatch(
  project: ProjectRecord,
  patch: Partial<ProjectRecord>,
): Promise<void> {
  await projectsRepo.put({
    ...project,
    ...patch,
    updatedAt: Date.now(),
  });
}

export const PromptPanel: React.FC<PromptPanelProps> = ({ project }) => {
  const setActiveTab = useUIStore((s) => s.setActiveTab);

  const updateProject = (patch: Partial<ProjectRecord>) => saveProjectPatch(project, patch);

  const handleSelectPreset = async (presetId: PresetId) => {
    const meta = PRESETS.find((p) => p.id === presetId);
    await updateProject({
      presetId,
      ...(meta ? { density: meta.defaultDensity } : {}),
    });
  };

  return (
    <div className="p-4 md:p-6 max-w-3xl mx-auto w-full space-y-6">
      <div className="flex items-center justify-between border-b border-line pb-3">
        <div>
          <h2 className="text-[15px] font-semibold text-fg">Konfigurasi Prompt & Preset</h2>
          <p className="text-[12px] text-muted">
            Atur identitas mata kuliah, mode sintesis (Preset), tingkat kepadatan, dan instruksi
            tambahan.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setActiveTab('pipeline')}
          className="h-8 px-3 bg-primary text-primary-fg rounded-md text-[12px] font-medium inline-flex items-center gap-1.5"
        >
          <span>Buka Alur & Pre-flight</span>
          <ArrowRight size={14} />
        </button>
      </div>

      {/* Nama Mata Kuliah & Bahasa */}
      <section className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <label
            htmlFor="prompt-course-name"
            className="flex items-center gap-1.5 text-[12px] font-medium text-fg"
          >
            <BookOpen size={13} className="text-muted" />
            <span>Nama Mata Kuliah</span>
          </label>
          <input
            id="prompt-course-name"
            type="text"
            value={project.courseName}
            onChange={(e) => void updateProject({ courseName: e.target.value })}
            placeholder="Contoh: Algoritma & Struktur Data"
            className="w-full h-8 px-2.5 bg-surface border border-line rounded-md text-[13px] text-fg"
          />
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="prompt-output-lang"
            className="flex items-center gap-1.5 text-[12px] font-medium text-fg"
          >
            <Sliders size={13} className="text-muted" />
            <span>Bahasa Keluaran</span>
          </label>
          <select
            id="prompt-output-lang"
            value={project.outputLang}
            onChange={(e) =>
              void updateProject({ outputLang: e.target.value as 'id' | 'source' })
            }
            className="w-full h-8 px-2.5 bg-surface border border-line rounded-md text-[12px] text-fg"
          >
            <option value="id">Bahasa Indonesia (istilah teknis Inggris dalam kurung)</option>
            <option value="source">Ikuti bahasa sumber</option>
          </select>
        </div>
      </section>

      {/* Pilih Preset */}
      <section className="space-y-2">
        <span className="block text-[12px] font-medium text-fg">Pilih Preset Dokumen</span>
        <div
          className="grid grid-cols-1 sm:grid-cols-2 gap-2.5"
          role="radiogroup"
          aria-label="Pilih Preset Dokumen"
        >
          {PRESETS.map((preset) => {
            const isSelected = project.presetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                role="radio"
                aria-checked={isSelected}
                onClick={() => void handleSelectPreset(preset.id)}
                className={`p-3 rounded-md border text-left transition-colors flex flex-col justify-between gap-2 ${
                  isSelected
                    ? 'border-fg bg-surface'
                    : 'border-line bg-app hover:bg-surface/60'
                }`}
              >
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold text-fg">{preset.label}</span>
                    {isSelected && <Check size={14} className="text-status-done shrink-0" />}
                  </div>
                  <p className="text-[12px] text-muted leading-snug">
                    {PRESET_DESCRIPTIONS[preset.id]}
                  </p>
                </div>
                <div className="flex items-center gap-2 text-[11px] font-mono text-muted pt-1 border-t border-line/60">
                  <span>{preset.defaultColumns} kolom</span>
                  <span>•</span>
                  <span>{preset.defaultFontPt}pt</span>
                  <span>•</span>
                  <span>maks {preset.defaultBlocksCap} blok/seksi</span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Kontrol Densitas */}
      <section className="space-y-2">
        <span className="block text-[12px] font-medium text-fg">Kontrol Densitas Materi</span>
        <div
          className="grid grid-cols-3 gap-2"
          role="radiogroup"
          aria-label="Kontrol Densitas Materi"
        >
          {(
            [
              {
                id: 'ringkas',
                label: 'Ringkas',
                desc: 'Poin inti ujian & kalimat pendek',
              },
              {
                id: 'seimbang',
                label: 'Seimbang',
                desc: 'Semua konsep penting + 1 kalimat jelas',
              },
              {
                id: 'lengkap',
                label: 'Lengkap',
                desc: 'Penjelasan utuh, penalaran & contoh',
              },
            ] as const
          ).map((opt) => {
            const active = project.density === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => void updateProject({ density: opt.id as Density })}
                className={`p-2.5 rounded-md border text-left transition-colors ${
                  active ? 'border-fg bg-surface' : 'border-line bg-app hover:bg-surface/60'
                }`}
              >
                <div className="text-[12px] font-semibold text-fg">{opt.label}</div>
                <div className="text-[11px] text-muted">{opt.desc}</div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Instruksi Kustom */}
      <section className="space-y-1.5">
        <label htmlFor="prompt-custom-instructions" className="block text-[12px] font-medium text-fg">
          Instruksi Kustom (Opsional)
        </label>
        <textarea
          id="prompt-custom-instructions"
          rows={4}
          value={project.customInstructions}
          onChange={(e) => void updateProject({ customInstructions: e.target.value })}
          placeholder="Contoh: Tekankan analisis kompleksitas waktu Big-O dan perbedaan implementasi rekursif vs iteratif..."
          className="w-full p-2.5 bg-surface border border-line rounded-md text-[13px] text-fg resize-y"
        />
        <p className="text-[11px] text-muted">
          Instruksi ini ditambahkan ke fase Reduce selama tidak bertentangan dengan aturan keras
          skema dokumen.
        </p>
      </section>
    </div>
  );
};
