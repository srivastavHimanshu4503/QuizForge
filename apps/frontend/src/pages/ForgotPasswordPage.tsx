import { useState, FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Loader2, Sparkles } from 'lucide-react';
import { apiClient, ApiError } from '../api/client';
import { ThemeToggle } from '../components/common/ThemeToggle';

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [sentMessage, setSentMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      const data = await apiClient.post<{ message: string }>('/api/auth/forgot-password', {
        email: email.trim(),
      });
      setSentMessage(data.message);
    } catch (err: unknown) {
      setError(
        err instanceof ApiError ? err.message : 'Could not send the reset email. Please try again.'
      );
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
          Reset your password
        </h1>
        <p className="mt-2 mb-6 text-sm text-[#696F79] dark:text-slate-400 font-medium">
          Enter the email you sign in with. We'll email you a link to choose a new password.
        </p>

        {sentMessage ? (
          <div
            role="status"
            className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/40 flex items-start gap-2.5 text-emerald-800 dark:text-emerald-300 text-sm font-medium"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{sentMessage}</span>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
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
              <label htmlFor="reset-email" className="block text-xs font-bold mb-1.5">
                Email address
              </label>
              <input
                id="reset-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-4 py-3 rounded-xl bg-white dark:bg-[#1E293B] text-sm border border-slate-200/60 dark:border-slate-700 focus:ring-2 focus:ring-[#1935CA] outline-none font-medium"
              />
            </div>
            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full py-3.5 px-4 rounded-xl font-bold text-sm bg-[#1935CA] hover:bg-[#142BA3] text-white disabled:opacity-50 transition flex items-center justify-center gap-2"
            >
              {isSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>Send reset link</span>
            </button>
          </form>
        )}

        <p className="mt-6 text-center text-xs font-medium text-[#696F79] dark:text-slate-400">
          Remembered it?{' '}
          <Link to="/login" className="font-bold text-[#1935CA] dark:text-[#38BDF8] hover:underline">
            Back to sign in
          </Link>
        </p>
      </div>
    </div>
  );
}
