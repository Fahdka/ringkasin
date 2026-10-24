import { settingsRepo } from '../db/repos';
import {
  CALIBRATION_ALPHA,
  DEFAULT_CALIBRATION,
  estimateTokens,
  rawTokenEstimate,
  updateCalibration,
} from '../lib/tokens';

export async function getCalibrationMultiplier(): Promise<number> {
  return settingsRepo.getOr('tokenCalibration', DEFAULT_CALIBRATION);
}

/**
 * Records one API call observation (actualInput / estimatedInput) using EMA (alpha = 0.2)
 * and persists the updated multiplier in Dexie settings.
 */
export async function recordCalibrationObservation(
  actualInputTokens: number,
  estimatedInputTokens: number,
  alpha: number = CALIBRATION_ALPHA,
): Promise<number> {
  const previous = await getCalibrationMultiplier();
  if (!(actualInputTokens > 0) || !(estimatedInputTokens > 0)) {
    return previous;
  }
  const updated = updateCalibration(previous, actualInputTokens, estimatedInputTokens, alpha);
  await settingsRepo.set('tokenCalibration', updated);
  return updated;
}

export async function estimateCalibratedTokens(text: string): Promise<number> {
  const multiplier = await getCalibrationMultiplier();
  return estimateTokens(text, multiplier);
}

export { rawTokenEstimate };

