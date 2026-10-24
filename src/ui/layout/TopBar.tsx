import React from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Settings } from 'lucide-react';
import { settingsRepo, sourcesRepo } from '../../db/repos';
import { useUIStore } from '../../state/ui';

interface TopBarProps {
  projectId: string;
  projectName: string;
}

export const TopBar: React.FC<TopBarProps> = ({ projectId, projectName }) => {
  const setSettingsOpen = useUIStore((s) => s.setSettingsOpen);
  const sources = useLiveQuery(() => sourcesRepo.listByProject(projectId), [projectId]) || [];
  const apiKey = useLiveQuery(() => settingsRepo.get('apiKey'), []) ?? '';
  const hasApiKey = apiKey.trim().length > 0;

  const totalRawTokens = sources.reduce((sum, s) => sum + (s.enabled ? s.rawTokens : 0), 0);
  const totalCleanTokens = sources.reduce((sum, s) => sum + (s.enabled ? s.cleanTokens : 0), 0);
  const savings = totalRawTokens > 0 ? (totalRawTokens - totalCleanTokens) / totalRawTokens : 0;

  return (
    <header className="flex h-11 items-center justify-between border-b border-line bg-surface px-4 shrink-0">
      <div className="flex items-center gap-3">
        <h1 className="text-[15px] font-semibold tracking-tight text-fg">Ringkasin</h1>
        <span className="text-muted text-[13px]">•</span>
        <span className="text-muted text-[13px] truncate max-w-xs">{projectName}</span>
      </div>

      <div className="flex items-center gap-3 text-[12px]">
        <div className="flex items-center gap-2 font-mono bg-app border border-line px-2.5 py-1 rounded tabular-nums">
          <span className="text-muted">Total Materi:</span>
          <span className="text-fg font-semibold">≈ {totalCleanTokens} tok</span>
          {savings > 0 && (
            <span className="text-status-done font-sans text-[11px]">
              (-{Math.round(savings * 100)}%)
            </span>
          )}
        </div>

        <div className="hidden sm:flex items-center gap-1.5 text-muted">
          <span
            className={`w-2 h-2 rounded-full ${
              hasApiKey ? 'bg-status-done' : 'bg-status-pending'
            }`}
          />
          <span>{hasApiKey ? 'API Key Siap' : 'Tanpa API Key'}</span>
        </div>

        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          aria-label="Pengaturan"
          className="h-8 px-2.5 border border-line rounded-md text-[12px] font-medium text-fg hover:bg-app inline-flex items-center gap-1.5 transition-colors"
        >
          <Settings size={14} strokeWidth={1.5} />
          <span>Pengaturan</span>
        </button>
      </div>
    </header>
  );
};
