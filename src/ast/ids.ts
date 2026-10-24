import { nanoid } from 'nanoid';
import type { SectionOutput, StoredBlock, StoredSection } from './schema';

export const newId = (): string => nanoid();

/** Adds a unique id to the section and to each of its blocks after validation. */
export function addIds(section: SectionOutput): StoredSection {
  return {
    id: newId(),
    title: section.title,
    blocks: section.blocks.map((block): StoredBlock => ({ ...block, id: newId() })),
  };
}
