import { z } from 'zod';

export const audioTutorPreferencesSchema = z.object({
  voiceEnabled: z.boolean().default(false),
  autoReadQuestion: z.boolean().default(false),
  speechRate: z.number().min(0.5).max(2.0).default(1.0),
  speechPitch: z.number().min(0.5).max(1.5).default(1.0),
  preferredVoiceName: z.string().optional(),
  socraticPace: z.enum(['concise', 'pedagogical', 'deep']).default('pedagogical'),
});

export type AudioTutorPreferences = z.infer<typeof audioTutorPreferencesSchema>;
