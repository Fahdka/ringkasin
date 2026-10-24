import React, { useRef, useState } from 'react';
import { Camera, FileUp } from 'lucide-react';

interface DropZoneProps {
  onFilesSelected: (files: File[]) => void;
  disabled?: boolean;
}

export const DropZone: React.FC<DropZoneProps> = ({ onFilesSelected, disabled }) => {
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    if (!disabled) setIsDragOver(true);
  };

  const handleDragLeave = () => {
    setIsDragOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    if (disabled) return;

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onFilesSelected(Array.from(e.dataTransfer.files));
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      onFilesSelected(Array.from(e.target.files));
      e.target.value = '';
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onClick={() => !disabled && fileInputRef.current?.click()}
        className={`flex flex-col items-center justify-center p-6 border border-dashed rounded-md cursor-pointer transition-colors text-center ${
          isDragOver
            ? 'border-ring bg-surface/80'
            : 'border-line hover:border-muted hover:bg-surface/50'
        } ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
        role="button"
        tabIndex={0}
        aria-label="Area unggah berkas"
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".pdf,.docx,.pptx,.txt,.md,.png,.jpg,.jpeg,.webp"
          className="hidden"
          onChange={handleFileInputChange}
          disabled={disabled}
        />
        <FileUp size={24} strokeWidth={1.5} className="text-muted mb-2" />
        <p className="text-[13px] font-medium text-fg">
          Tarik & lepas berkas ke sini, atau klik untuk memilih
        </p>
        <p className="text-[12px] text-muted mt-1">
          Mendukung PDF, DOCX, PPTX, TXT, MD, gambar (PNG, JPG, WEBP)
        </p>
      </div>

      <div className="flex items-center gap-2">
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={handleFileInputChange}
          disabled={disabled}
        />
        <button
          type="button"
          onClick={() => !disabled && cameraInputRef.current?.click()}
          disabled={disabled}
          className="flex-1 flex items-center justify-center gap-2 h-9 px-3 border border-line rounded-md text-[13px] font-medium hover:bg-surface transition-colors disabled:opacity-50"
        >
          <Camera size={16} strokeWidth={1.5} />
          <span>Ambil Foto Materi</span>
        </button>
      </div>
    </div>
  );
};
