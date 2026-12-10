// Reads voice-mode preferences saved in the browser without zod, so the
// frontend does not have to bundle it. Accepts and rejects exactly what
// audioTutorPreferencesSchema does; a test compares the two.
import type { AudioTutorPreferences } from '../schemas/audio-tutor.schema.js';

const PACES = ['concise', 'pedagogical', 'deep'] as const;

const isNumberIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

/**
 * Returns the preferences with defaults filled in for missing fields, or null
 * if any field that is present has the wrong type or is out of range.
 */
export function parseAudioTutorPreferences(value: unknown): AudioTutorPreferences | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;

  // Only a missing (undefined) field takes the default; null is rejected, as zod does.
  const field = (key: string, fallback: unknown) => (v[key] === undefined ? fallback : v[key]);
  const voiceEnabled = field('voiceEnabled', false);
  const autoReadQuestion = field('autoReadQuestion', false);
  const speechRate = field('speechRate', 1.0);
  const speechPitch = field('speechPitch', 1.0);
  const socraticPace = field('socraticPace', 'pedagogical');
  const preferredVoiceName = v.preferredVoiceName;

  if (typeof voiceEnabled !== 'boolean' || typeof autoReadQuestion !== 'boolean') return null;
  if (!isNumberIn(speechRate, 0.5, 2.0) || !isNumberIn(speechPitch, 0.5, 1.5)) return null;
  if (typeof socraticPace !== 'string' || !(PACES as readonly string[]).includes(socraticPace)) return null;
  if (preferredVoiceName !== undefined && typeof preferredVoiceName !== 'string') return null;

  return {
    voiceEnabled,
    autoReadQuestion,
    speechRate,
    speechPitch,
    socraticPace: socraticPace as AudioTutorPreferences['socraticPace'],
    ...(preferredVoiceName !== undefined ? { preferredVoiceName } : {}),
  };
}
