import React, { useState } from 'react';
import { Calculator, Loader2 } from 'lucide-react';

interface AccurateTokenButtonProps {
  onCountTokens?: () => Promise<number>;
  totalEstimatedTokens: number;
}

export const AccurateTokenButton: React.FC<AccurateTokenButtonProps> = ({
  onCountTokens,
}) => {
  const [accurateCount, setAccurateCount] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const handleClick = async () => {
    if (!onCountTokens) {
      alert('Penghitungan akurat memerlukan koneksi Gemini API key (tersedia di tahap berikutnya).');
      return;
    }

    setIsLoading(true);
    try {
      const count = await onCountTokens();
      setAccurateCount(count);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Gagal menghitung token.';
      alert(`Gagal: ${message}`);
    } finally {
      setIsLoading(false);
    }
  };

  return (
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
        <span className="text-[12px] font-mono text-emerald-600 dark:text-emerald-400">
          Akurat: {accurateCount} tok
        </span>
      )}
    </div>
  );
};
