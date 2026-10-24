import React from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { sourcesRepo } from '../../db/repos';

interface TopBarProps {
  projectId: string;
  projectName: string;
}

export const TopBar: React.FC<TopBarProps> = ({ projectId, projectName }) => {
  const sources = useLiveQuery(() => sourcesRepo.listByProject(projectId), [projectId]) || [];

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

      <div className="flex items-center gap-4 text-[12px]">
        <div className="flex items-center gap-2 font-mono bg-app border border-line px-2.5 py-1 rounded">
          <span className="text-muted">Total Materi:</span>
          <span className="text-fg font-semibold">≈ {totalCleanTokens} tok</span>
          {savings > 0 && (
            <span className="text-emerald-600 dark:text-emerald-400 font-sans text-[11px]">
              (-{Math.round(savings * 100)}%)
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 text-muted">
          <span className="w-2 h-2 rounded-full bg-emerald-500" />
          <span>Lokal / Siap</span>
        </div>
      </div>
    </header>
  );
};
