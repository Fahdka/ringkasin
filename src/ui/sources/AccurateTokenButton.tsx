import React, { useState } from 'react';
import { Calculator, Loader2 } from 'lucide-react';
import { GeminiProvider } from '../../ai/gemini';
import { FALLBACK_MAP_MODEL } from '../../config/models';
import { chunksRepo, settingsRepo, sourcesRepo } from '../../db/repos';
import { useUIStore } from '../../state/ui';

interface AccurateTokenButtonProps {
  projectId?: string;
  onCountTokens?: () => Promise<number>;
  totalEstimatedTokens: number;
}

export const AccurateTokenButton: React.FC<AccurateTokenButtonProps> = ({
  projectId,
  onCountTokens,
}) => {
  const [accurateCount, setAccurateCount] = useState<number | null>(null);
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const setSettingsOpen = useUIStore((s) => s.setSettingsOpen);

  const handleClick = async () => {
    setInlineNotice(null);

    if (onCountTokens) {
      setIsLoading(true);
      try {
        const count = await onCountTokens();
        setAccurateCount(count);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'Gagal menghitung token.';
        setInlineNotice(`Gagal menghitung token: ${message}`);
      } finally {
        setIsLoading(false);
      }
      return;
    }

    const apiKey = (await settingsRepo.get('apiKey'))?.trim() ?? '';
    if (!apiKey) {
      setInlineNotice('API key belum diatur. Buka Pengaturan untuk mengisi Gemini API key.');
      return;
    }

    if (!projectId) {
      setInlineNotice('Proyek belum siap. Muat ulang halaman dan coba kembali.');
      return;
    }

    setIsLoading(true);
    try {
      const enabledSources = (await sourcesRepo.listByProject(projectId)).filter((s) => s.enabled);
      const enabledIds = new Set(enabledSources.map((s) => s.id));
      const chunks = (await chunksRepo.listByProject(projectId)).filter((c) =>
        enabledIds.has(c.sourceId),
      );

      if (chunks.length === 0) {
        setAccurateCount(0);
        return;
      }

      const mapModel = await settingsRepo.getOr('mapModel', FALLBACK_MAP_MODEL);
      const provider = new GeminiProvider(apiKey);
      const count = await provider.countTokens(
        mapModel,
        chunks.map((c) => ({ kind: 'text' as const, text: c.text })),
      );
      setAccurateCount(count);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Gagal menghitung token.';
      setInlineNotice(message);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={handleClick}
          disabled={isLoading}
          className="flex items-center gap-1.5 h-8 px-2.5 border border-line rounded-md text-[12px] font-medium text-muted hover:text-fg hover:bg-surface transition-colors disabled:opacity-50"
          title="Hitung jumlah token akurat via model provider"
        >
          {isLoading ? (
            <Loader2 size={13} className="animate-spin" />
          ) : (
            <Calculator size={13} />
          )}
          <span>Hitung akurat</span>
        </button>

        {accurateCount !== null && (
          <span className="text-[12px] font-mono text-status-done tabular-nums">
            Akurat: {accurateCount} tok
          </span>
        )}
      </div>

      {inlineNotice && (
        <div
          role="status"
          className="text-[11px] text-status-warning flex items-center gap-1.5 text-right"
        >
          <span>{inlineNotice}</span>
          {inlineNotice.includes('Pengaturan') && (
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="underline font-medium hover:text-fg"
            >
              Buka Pengaturan
            </button>
          )}
        </div>
      )}
    </div>
  );
};
