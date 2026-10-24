import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { SourceList } from './SourceList';
import { DropZone } from './DropZone';
import { AccurateTokenButton } from './AccurateTokenButton';

describe('UI Source Components', () => {
  it('renders DropZone and accepts files or camera click', () => {
    const handleFiles = vi.fn();
    render(<DropZone onFilesSelected={handleFiles} />);

    expect(screen.getByRole('button', { name: /area unggah berkas/i })).toBeDefined();
    expect(screen.getByRole('button', { name: /ambil foto materi/i })).toBeDefined();
  });

  it('renders AccurateTokenButton and alerts when provider not yet configured', () => {
    let alertCalled = false;
    window.alert = () => {
      alertCalled = true;
    };

    render(<AccurateTokenButton totalEstimatedTokens={1500} />);

    const btn = screen.getByRole('button', { name: /hitung akurat/i });
    fireEvent.click(btn);

    expect(alertCalled).toBe(true);
  });

  it('renders empty state when no sources are present', () => {
    render(<SourceList projectId="proj-empty" />);
    expect(screen.getByText(/belum ada materi yang diunggah/i)).toBeDefined();
  });
});
