import { create } from 'zustand';
import type { ModelOption } from '../config/models';

export type WorkspaceTab = 'sources' | 'prompt' | 'pipeline' | 'result' | 'export';

interface UIState {
  activeTab: WorkspaceTab;
  setActiveTab: (tab: WorkspaceTab) => void;
  selectedSourceId: string | null;
  setSelectedSourceId: (id: string | null) => void;
  isProcessing: boolean;
  setIsProcessing: (loading: boolean) => void;
  processingProgress: { current: number; total: number; message: string } | null;
  setProcessingProgress: (
    progress: { current: number; total: number; message: string } | null,
  ) => void;
  isSettingsOpen: boolean;
  setSettingsOpen: (open: boolean) => void;
  loadedModels: ModelOption[];
  setLoadedModels: (models: ModelOption[]) => void;
  ingestNotice: string | null;
  setIngestNotice: (notice: string | null) => void;
}

export const useUIStore = create<UIState>((set) => ({
  activeTab: 'prompt',
  setActiveTab: (tab) => set({ activeTab: tab }),
  selectedSourceId: null,
  setSelectedSourceId: (id) => set({ selectedSourceId: id }),
  isProcessing: false,
  setIsProcessing: (isProcessing) => set({ isProcessing }),
  processingProgress: null,
  setProcessingProgress: (processingProgress) => set({ processingProgress }),
  isSettingsOpen: false,
  setSettingsOpen: (isSettingsOpen) => set({ isSettingsOpen }),
  loadedModels: [],
  setLoadedModels: (loadedModels) => set({ loadedModels }),
  ingestNotice: null,
  setIngestNotice: (ingestNotice) => set({ ingestNotice }),
}));
