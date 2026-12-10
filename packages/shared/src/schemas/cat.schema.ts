import { z } from 'zod';
import { ClientQuestion } from './quiz.schema.js';

export type AdaptiveAbilityTier = 'Novice' | 'Developing' | 'Proficient' | 'Advanced' | 'Master';

export type QuestionDifficultyTier = 'easy' | 'medium' | 'hard' | 'expert';

export interface AdaptiveAbilityPointDto {
  step: number;
  questionId: string;
  questionText: string;
  isCorrect: boolean;
  theta: number;
  standardError: number;
  difficultyParam: number;
  difficultyTier: QuestionDifficultyTier;
}

export interface AdaptiveAttemptSummaryDto {
  attemptId: string;
  isAdaptive: boolean;
  finalTheta: number;
  standardError: number;
  percentile: number;
  abilityTier: AdaptiveAbilityTier;
  totalSteps: number;
  trajectory: AdaptiveAbilityPointDto[];
}

export interface AdaptiveNextQuestionDto {
  question: ClientQuestion | null;
  step: number;
  maxSteps: number;
  currentTheta: number;
  standardError: number;
  currentDifficultyTier: QuestionDifficultyTier;
  isComplete: boolean;
}

export const generateAdaptiveQuizSchema = z.object({
  topic: z.string().trim().min(2, 'Topic must be at least 2 characters').max(255),
  itemPoolSize: z.number().int().min(6).max(30).default(12),
  maxTestLength: z.number().int().min(4).max(15).default(8),
  provider: z.string().optional(),
});

export type GenerateAdaptiveQuizInput = z.infer<typeof generateAdaptiveQuizSchema>;

// The IRT helpers that used to live here are in ../utils/irt.ts, so the frontend
// can use them without bundling zod.
