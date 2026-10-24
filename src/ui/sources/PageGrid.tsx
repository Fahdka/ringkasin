import React from 'react';
import type { PageRecord } from '../../db/types';
import { Eye, EyeOff } from 'lucide-react';

interface PageGridProps {
  pages: PageRecord[];
  onTogglePage: (pageId: string, enabled: boolean) => void;
  onToggleVision: (pageId: string, visionMarked: boolean) => void;
}

export const PageGrid: React.FC<PageGridProps> = ({
  pages,
  onTogglePage,
  onToggleVision,
}) => {
  if (pages.length === 0) return null;

  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-2 p-3 bg-app/50 border-t border-line">
      {pages.map((page) => (
        <div
          key={page.id}
          className={`flex flex-col border rounded p-2 text-[11px] transition-colors ${
            page.enabled
              ? 'border-line bg-surface'
              : 'border-line/40 bg-surface/30 opacity-60'
          }`}
        >
          <div className="flex items-center justify-between mb-1">
            <span className="font-semibold text-fg">Hal {page.index}</span>
            <input
              type="checkbox"
              checked={page.enabled}
              onChange={(e) => onTogglePage(page.id, e.target.checked)}
              className="rounded border-line text-primary focus:ring-ring"
              title={page.enabled ? 'Nonaktifkan halaman' : 'Aktifkan halaman'}
              aria-label={`Toggle halaman ${page.index}`}
            />
          </div>

          <div className="text-muted font-mono mb-2">
            ≈ {page.tokens} tok
          </div>

          <div className="mt-auto flex items-center justify-between pt-1 border-t border-line/40">
            <button
              type="button"
              onClick={() => onToggleVision(page.id, !page.visionMarked)}
              className={`flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded border transition-colors ${
                page.visionMarked || page.needsVision
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400'
                  : 'border-line text-muted hover:text-fg'
              }`}
              title="Tandai butuh OCR / vision model"
            >
              {page.visionMarked || page.needsVision ? (
                <>
                  <Eye size={12} />
                  <span>Vision</span>
                </>
              ) : (
                <>
                  <EyeOff size={12} />
                  <span>Teks</span>
                </>
              )}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
};

