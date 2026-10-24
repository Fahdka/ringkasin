export interface ParsedPage {
  index: number;
  rawText: string;
  cleanText: string;
  needsVision: boolean;
  tokens: number;
  image?: ArrayBuffer;
}

export interface ParsedDocument {
  name: string;
  pageCount: number;
  pages: ParsedPage[];
  rawTokens: number;
}

/** Yield to event loop */
export function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
