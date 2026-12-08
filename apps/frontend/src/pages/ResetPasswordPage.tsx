import { useState, useEffect, FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Loader2, Sparkles } from 'lucide-react';
import { apiClient, ApiError } from '../api/client';
import { ThemeToggle } from '../components/common/ThemeToggle';

/** Reads the reset token once, then removes it from the address bar and history. */
function useResetTokenFromUrl(): string | null {
  const [token] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).get('token')
  );
  useEffect(() => {
    if (token) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [token]);
  return token;
}

export function ResetPasswordPage() {
  const token = useResetTokenFromUrl();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isDone, setIsDone] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setIsSubmitting(true);
    try {
      await apiClient.post('/api/auth/reset-password', { token, password });
      setIsDone(true);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Could not reset your password. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-[#F8F9FC] dark:bg-[#0B0F19] text-[#1E293B] dark:text-[#F8FAFC] relative">
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>

      <div className="w-full max-w-[420px] bg-white dark:bg-[#151C2C] rounded-[20px] p-8 sm:p-10 shadow-[0_10px_30px_rgba(25,53,202,0.05)] border border-slate-100/80 dark:border-slate-800">
        <div className="flex items-center gap-2 mb-6">
          <div className="w-8 h-8 rounded-full bg-[#1935CA] text-white flex items-center justify-center">
            <Sparkles className="w-4 h-4" />
          </div>
          <span className="font-extrabold text-xl text-[#1935CA] dark:text-[#38BDF8]">QuizForge</span>
        </div>

        <h1 className="text-2xl font-extrabold text-[#1935CA] dark:text-[#38BDF8] tracking-tight">
          Choose a new password
        </h1>

        {!token ? (
          <div role="alert" className="mt-6 space-y-4">
            <p className="text-sm text-[#475569] dark:text-slate-300">
              This reset link is incomplete. Open the link from your email again, or request a new one.
            </p>
            <Link to="/forgot-password" className="text-sm font-bold text-[#1935CA] dark:text-[#38BDF8] hover:underline">
              Request a new reset link
            </Link>
          </div>
        ) : isDone ? (
          <div className="mt-6 space-y-5">
            <div
              role="status"
              className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/40 flex items-start gap-2.5 text-emerald-800 dark:text-emerald-300 text-sm font-medium"
            >
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>Your password has been reset, and you've been signed out on other devices.</span>
            </div>
            <Link
              to="/login"
              className="block w-full py-3.5 px-4 rounded-xl font-bold text-sm text-center bg-[#1935CA] hover:bg-[#142BA3] text-white transition"
            >
              Sign in
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            {error && (
              <div
                role="alert"
                className="p-3.5 rounded-xl bg-[#FEF2F2] dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/40 flex items-start gap-2.5 text-rose-700 dark:text-rose-400 text-xs font-medium"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}
            <div>
              <label htmlFor="new-password" className="block text-xs font-bold mb-1.5">
                New password
              </label>
              <input
                id="new-password"
                type="password"
                required
                minLength={8}
                maxLength={100}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-4 py-3 rounded-xl bg-white dark:bg-[#1E293B] text-sm border border-slate-200/60 dark:border-slate-700 focus:ring-2 focus:ring-[#1935CA] outline-none font-medium"
              />
              <p className="mt-1 text-[11px] text-[#696F79] dark:text-slate-400">At least 8 characters.</p>
            </div>
            <div>
              <label htmlFor="confirm-new-password" className="block text-xs font-bold mb-1.5">
                Confirm new password
              </label>
              <input
                id="confirm-new-password"
                type="password"
                required
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full px-4 py-3 rounded-xl bg-white dark:bg-[#1E293B] text-sm border border-slate-200/60 dark:border-slate-700 focus:ring-2 focus:ring-[#1935CA] outline-none font-medium"
              />
            </div>
            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full py-3.5 px-4 rounded-xl font-bold text-sm bg-[#1935CA] hover:bg-[#142BA3] text-white disabled:opacity-50 transition flex items-center justify-center gap-2"
            >
              {isSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>Reset password</span>
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
