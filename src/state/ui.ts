import { create } from 'zustand';

export type WorkspaceTab = 'sources' | 'prompt' | 'pipeline' | 'result' | 'export';

interface UIState {
  activeTab: WorkspaceTab;
  setActiveTab: (tab: WorkspaceTab) => void;
  selectedSourceId: string | null;
  setSelectedSourceId: (id: string | null) => void;
  isProcessing: boolean;
  setIsProcessing: (loading: boolean) => void;
  processingProgress: { current: number; total: number; message: string } | null;
  setProcessingProgress: (progress: { current: number; total: number; message: string } | null) => void;
}

export const useUIStore = create<UIState>((set) => ({
  activeTab: 'sources',
  setActiveTab: (tab) => set({ activeTab: tab }),
  selectedSourceId: null,
  setSelectedSourceId: (id) => set({ selectedSourceId: id }),
  isProcessing: false,
  setIsProcessing: (isProcessing) => set({ isProcessing }),
  processingProgress: null,
  setProcessingProgress: (processingProgress) => set({ processingProgress }),
}));

