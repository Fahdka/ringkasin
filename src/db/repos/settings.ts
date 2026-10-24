import { db } from '../db';
import type { SettingRecord, SettingsKey, SettingsValues } from '../types';

export const settingsRepo = {
  async get<K extends SettingsKey>(key: K): Promise<SettingsValues[K] | undefined> {
    const row = await db.settings.get(key);
    return row?.value as SettingsValues[K] | undefined;
  },
  async getOr<K extends SettingsKey>(
    key: K,
    fallback: SettingsValues[K],
  ): Promise<SettingsValues[K]> {
    return (await settingsRepo.get(key)) ?? fallback;
  },
  async set<K extends SettingsKey>(key: K, value: SettingsValues[K]): Promise<void> {
    const row: SettingRecord<K> = { key, value };
    await db.settings.put(row as SettingRecord);
  },
  async remove(key: SettingsKey): Promise<void> {
    await db.settings.delete(key);
  },
  /** "Hapus key": removes the API key from the device. */
  async clearApiKey(): Promise<void> {
    await db.settings.delete('apiKey');
  },
  /** All settings except the API key, safe to include in a backup. */
  async allExceptApiKey(): Promise<SettingRecord[]> {
    return (await db.settings.toArray()).filter((row) => row.key !== 'apiKey');
  },
};
