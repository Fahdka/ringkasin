import { DEDUP_LIMITS } from '../config/limits';
import { countTokenFeatures } from '../lib/tokens';

export interface DedupItem {
  ref: string;
  text: string;
  sourceId: string;
  pageIndex: number;
}

export interface DedupReportItem {
  keptRef: string;
  droppedRef: string;
}

export interface DedupResult {
  kept: DedupItem[];
  dropped: DedupItem[];
  report: DedupReportItem[];
}

// 64 deterministic hash seeds (hash coefficients a and b for (a * x + b) mod M)
// We precompute 64 pairs using a simple linear congruential generator to guarantee determinism.
const NUM_PERMUTATIONS = DEDUP_LIMITS.minHashPermutations; // 64
const PRIME = 4294967291; // 2^32 - 5

const HASH_SEEDS: { a: number; b: number }[] = (() => {
  const seeds: { a: number; b: number }[] = [];
  let s = 123456789;
  for (let i = 0; i < NUM_PERMUTATIONS; i++) {
    s = (1103515245 * s + 12345) >>> 0;
    const a = (s % (PRIME - 1)) + 1;
    s = (1103515245 * s + 12345) >>> 0;
    const b = s % PRIME;
    seeds.push({ a, b });
  }
  return seeds;
})();

/**
 * Murmur-inspired 32-bit hash for a string token
 */
function hashString(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Normalizes paragraph: lowercase, strip punctuation, collapse whitespace.
 */
export function normalizeParagraph(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Computes word 4-gram shingles hashed to 32-bit ints.
 */
export function get4GramHashes(text: string): number[] {
  const words = text.split(/\s+/).filter((w) => w.length > 0);
  if (words.length < DEDUP_LIMITS.shingleWords) {
    // If under 4 words, return single hash of whole phrase
    return [hashString(words.join(' '))];
  }

  const shingles: number[] = [];
  for (let i = 0; i <= words.length - DEDUP_LIMITS.shingleWords; i++) {
    const shingle = words.slice(i, i + DEDUP_LIMITS.shingleWords).join(' ');
    shingles.push(hashString(shingle));
  }
  return shingles;
}

/**
 * Computes MinHash signature (array of 64 uint32 values).
 */
export function computeMinHashSignature(shingleHashes: number[]): Uint32Array {
  const sig = new Uint32Array(NUM_PERMUTATIONS).fill(0xffffffff);
  if (shingleHashes.length === 0) return sig;

  for (const sh of shingleHashes) {
    for (let i = 0; i < NUM_PERMUTATIONS; i++) {
      const { a, b } = HASH_SEEDS[i]!;
      // (a * sh + b) mod PRIME
      const h = Number((BigInt(a) * BigInt(sh) + BigInt(b)) % BigInt(PRIME)) >>> 0;
      if (h < sig[i]!) {
        sig[i] = h;
      }
    }
  }

  return sig;
}

/**
 * Estimated Jaccard similarity from MinHash signatures.
 */
export function estimateJaccard(sigA: Uint32Array, sigB: Uint32Array): number {
  let matches = 0;
  for (let i = 0; i < NUM_PERMUTATIONS; i++) {
    if (sigA[i] === sigB[i]) matches += 1;
  }
  return matches / NUM_PERMUTATIONS;
}

/**
 * Deduplicates paragraphs across pages or sources.
 * Keeps the first occurrence. Short paragraphs under 8 words are never deduplicated.
 */
export function dedupParagraphs(items: DedupItem[]): DedupResult {
  const kept: DedupItem[] = [];
  const dropped: DedupItem[] = [];
  const report: DedupReportItem[] = [];

  const keptSignatures: { item: DedupItem; sig: Uint32Array }[] = [];

  for (const item of items) {
    const norm = normalizeParagraph(item.text);
    const wordCount = countTokenFeatures(norm).words;

    // Never dedup across short paragraphs under 8 words (headings, formulas)
    if (wordCount < DEDUP_LIMITS.minParagraphWords) {
      kept.push(item);
      continue;
    }

    const shingles = get4GramHashes(norm);
    const sig = computeMinHashSignature(shingles);

    let isDuplicate = false;
    let duplicateOf: DedupItem | null = null;

    for (const entry of keptSignatures) {
      const sim = estimateJaccard(sig, entry.sig);
      if (sim >= DEDUP_LIMITS.jaccardThreshold) {
        isDuplicate = true;
        duplicateOf = entry.item;
        break;
      }
    }

    if (isDuplicate && duplicateOf) {
      dropped.push(item);
      report.push({
        keptRef: duplicateOf.ref,
        droppedRef: item.ref,
      });
    } else {
      kept.push(item);
      keptSignatures.push({ item, sig });
    }
  }

  return { kept, dropped, report };
}

