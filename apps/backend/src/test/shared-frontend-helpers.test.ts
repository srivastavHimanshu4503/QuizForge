import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { audioTutorPreferencesSchema, parseAudioTutorPreferences } from '@quiz-forge/shared';

const sharedSrc = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../packages/shared/src');

describe('Shared helpers used by the frontend', () => {
  it('parseAudioTutorPreferences accepts and rejects exactly what the zod schema does', () => {
    const inputs: unknown[] = [
      {},
      { voiceEnabled: true, autoReadQuestion: true, speechRate: 1.5, speechPitch: 0.9, socraticPace: 'deep', preferredVoiceName: 'Alex' },
      { speechRate: 0.5, speechPitch: 1.5 },
      { speechRate: 2.0 },
      { speechRate: 2.01 },
      { speechRate: 0.49 },
      { speechPitch: 1.6 },
      { speechRate: '1' },
      { speechRate: Number.NaN },
      { speechRate: Number.POSITIVE_INFINITY },
      { voiceEnabled: 'true' },
      { voiceEnabled: null },
      { socraticPace: 'fast' },
      { socraticPace: null },
      { preferredVoiceName: 42 },
      { preferredVoiceName: null },
      { preferredVoiceName: '' },
      { voiceEnabled: false, extraField: 'ignored' },
      null,
      [],
      'string',
      42,
    ];

    for (const input of inputs) {
      const viaZod = audioTutorPreferencesSchema.safeParse(input);
      const expected = viaZod.success ? viaZod.data : null;
      expect({ input, result: parseAudioTutorPreferences(input) }).toEqual({ input, result: expected });
    }
  });

  it('keeps the helpers the frontend imports free of zod', () => {
    // The frontend imports these at runtime. If one of them imported zod (or a
    // schema file that does), the whole validation library would be bundled again.
    for (const file of ['utils/irt.ts', 'utils/voice-commands.ts', 'utils/audio-preferences.ts', 'utils/privacy.ts']) {
      const source = readFileSync(path.join(sharedSrc, file), 'utf8');
      const valueImports = [...source.matchAll(/^import\s+(?!type\b)[^;]*from\s+'([^']+)'/gm)].map((m) => m[1]);
      expect({ file, valueImports }).toEqual({ file, valueImports: [] });
    }
  });
});
