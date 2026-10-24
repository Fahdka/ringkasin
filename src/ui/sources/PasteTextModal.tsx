import React, { useState } from 'react';

interface PasteTextModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (title: string, content: string) => Promise<void>;
}

export const PasteTextModal: React.FC<PasteTextModalProps> = ({
  isOpen,
  onClose,
  onSubmit,
}) => {
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim()) return;

    setIsSubmitting(true);
    try {
      await onSubmit(title || 'Catatan Tempelan', content);
      setTitle('');
      setContent('');
      onClose();
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-lg bg-surface border border-line rounded-lg shadow-sm flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-line">
          <h2 className="text-[15px] font-semibold">Tempel Teks Materi</h2>
          <button
            type="button"
            onClick={onClose}
            className="text-muted hover:text-fg text-[14px]"
            disabled={isSubmitting}
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 flex flex-col gap-3">
          <div>
            <label htmlFor="paste-title" className="block text-[12px] font-medium text-muted mb-1">
              Judul / Sumber (opsional)
            </label>
            <input
              id="paste-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Contoh: Catatan Kuliah Bab 3"
              className="w-full h-8 px-2 border border-line rounded-md bg-app text-fg text-[13px] focus:outline-none focus:border-ring"
              disabled={isSubmitting}
            />
          </div>

          <div>
            <label htmlFor="paste-content" className="block text-[12px] font-medium text-muted mb-1">
              Isi Teks Materi
            </label>
            <textarea
              id="paste-content"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              rows={8}
              placeholder="Tempelkan teks di sini..."
              className="w-full p-2 border border-line rounded-md bg-app text-fg text-[13px] font-mono focus:outline-none focus:border-ring resize-y"
              required
              disabled={isSubmitting}
            />
          </div>

          <div className="flex justify-end gap-2 mt-2">
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3 border border-line rounded-md text-[13px] hover:bg-app"
              disabled={isSubmitting}
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={!content.trim() || isSubmitting}
              className="h-8 px-4 bg-primary text-primary-fg rounded-md text-[13px] font-medium hover:opacity-90 disabled:opacity-50"
            >
              {isSubmitting ? 'Memproses...' : 'Simpan Sumber'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

