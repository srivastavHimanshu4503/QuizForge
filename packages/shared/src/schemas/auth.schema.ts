import { z } from 'zod';

export const userRoleEnum = z.enum(['student', 'teacher', 'admin']);
export type UserRole = z.infer<typeof userRoleEnum>;

export const registerSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email('Invalid email address')
    .max(255, 'Email cannot exceed 255 characters'),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(100, 'Password cannot exceed 100 characters'),
  displayName: z
    .string()
    .trim()
    .min(2, 'Display name must be at least 2 characters')
    .max(100, 'Display name cannot exceed 100 characters'),
  // Public self-registration is learner-only. Privileged roles must be
  // provisioned by a trusted server-side workflow, never accepted from clients.
  role: z.literal('student').optional(),
});

export const loginSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email('Invalid email address'),
  password: z.string().min(1, 'Password is required'),
  captchaId: z.string().optional(),
  captchaAnswer: z.string().optional(),
});

export const captchaChallengeSchema = z.object({
  captchaId: z.string(),
  question: z.string(),
});

/** Public, non-sensitive auth settings the login page needs before sign-in. */
export interface AuthConfig {
  /** True only when the server has seeded the demo teacher/student accounts. */
  demoAccountsEnabled: boolean;
  /** True when the server can send password reset emails. */
  passwordResetEnabled: boolean;
}

/** Same rules as registration, so a reset can never set a weaker password. */
const newPasswordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(100, 'Password cannot exceed 100 characters');

export const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email('Invalid email address').max(255),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(20, 'Invalid reset link').max(200, 'Invalid reset link'),
  password: newPasswordSchema,
});

export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

export const userProfileSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  displayName: z.string(),
  role: userRoleEnum.default('student'),
  createdAt: z.string(),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type UserProfile = z.infer<typeof userProfileSchema>;
export type CaptchaChallenge = z.infer<typeof captchaChallengeSchema>;
