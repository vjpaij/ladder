import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { useThemeAuth } from '../context/ThemeAuthContext';
import { extractErrorMessage } from '../utils/extractErrorMessage';
import logoImg from '../assets/logo.png';

export default function LoginView() {
  const { login } = useThemeAuth();
  const [mode, setMode] = useState('login'); // 'login' | 'change_password' | 'register'
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const isRegistering = mode === 'register';
  const isChangingPassword = mode === 'change_password';

  const switchMode = (newMode) => {
    setMode(newMode);
    setError('');
    setSuccess('');
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError('');
    setSuccess('');

    if (isRegistering && password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    if (isChangingPassword) {
      if (password !== confirmPassword) {
        setError('New passwords do not match.');
        return;
      }
      if (password.length < 8) {
        setError('New password must be at least 8 characters.');
        return;
      }
    }

    setIsSubmitting(true);
    const postWithTransientRetry = async (endpoint, payload) => {
      try {
        return await axios.post(endpoint, payload, { timeout: 25000 });
      } catch (firstErr) {
        const status = firstErr?.response?.status;
        const code = firstErr?.response?.data?.code;
        const isTransient = status === 502 || status === 503 || status === 504 || code === 'BACKEND_UNAVAILABLE';
        if (!isTransient) throw firstErr;
        await new Promise((resolve) => setTimeout(resolve, 1500));
        return await axios.post(endpoint, payload, { timeout: 25000 });
      }
    };

    try {
      if (isChangingPassword) {
        const payload = {
          email: email.trim(),
          currentPassword,
          newPassword: password
        };
        const response = await postWithTransientRetry('/api/auth/change-password', payload);
        setSuccess('Password updated successfully! Logging you in...');
        setTimeout(() => {
          login(response.data.token, response.data.user);
        }, 600);
      } else {
        const endpoint = `/api/auth/${isRegistering ? 'register' : 'login'}`;
        const payload = isRegistering 
          ? { name: name.trim(), email: email.trim(), password } 
          : { email: email.trim(), password };
        const response = await postWithTransientRetry(endpoint, payload);
        login(response.data.token, response.data.user);
      }
    } catch (err) {
      const status = err?.response?.status;
      if (!err.response) {
        setError(
          err.code === 'ECONNABORTED'
            ? 'Login request timed out. Please verify the backend is responsive and try again.'
            : 'Unable to connect to server. Please verify the backend is running.'
        );
      } else if (status === 502 || status === 503 || status === 504 || err.response?.data?.code === 'BACKEND_UNAVAILABLE') {
        setError('Server is starting up or temporarily unavailable. Please wait a few seconds and try again.');
      } else if (status >= 500) {
        setError(extractErrorMessage(err, `Server error while signing in (HTTP ${status}). Please try again in a moment.`));
      } else if (status === 401 || status === 403) {
        setError(extractErrorMessage(err, 'Invalid email or password.'));
      } else {
        setError(extractErrorMessage(err, `Unable to complete request (HTTP ${status || 'error'}). Please try again.`));
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#07080d] text-slate-100 flex items-center justify-center p-4 sm:p-6 overflow-hidden relative">
      <div className="absolute -top-48 -right-32 w-[32rem] h-[32rem] rounded-full bg-fuchsia-600/10 blur-3xl" />
      <div className="absolute -bottom-56 -left-32 w-[32rem] h-[32rem] rounded-full bg-amber-500/10 blur-3xl" />
      <div className="relative w-full max-w-5xl min-h-[580px] grid lg:grid-cols-[1.08fr_0.92fr] overflow-hidden rounded-[2rem] border border-white/10 bg-white/[0.045] shadow-2xl shadow-black/50 backdrop-blur-xl">
        <section className="hidden lg:flex relative flex-col justify-between p-10 xl:p-14 overflow-hidden bg-gradient-to-br from-[#171329] via-[#21132a] to-[#5a1f2c]">
          <div className="absolute inset-0 opacity-25 bg-[radial-gradient(circle_at_20%_20%,rgba(168,85,247,0.8),transparent_35%),radial-gradient(circle_at_85%_75%,rgba(251,146,60,0.55),transparent_32%)]" />
          <div className="relative z-10 flex items-center gap-3">
            <span className="text-2xl font-black tracking-[0.3em]">LADDER</span>
          </div>
          <div className="relative z-10 flex flex-col items-center justify-center flex-1 my-auto">
            <img
              src={logoImg}
              alt="Ladder Dashboard"
              className="w-[min(24rem,80%)] aspect-[628/500] object-cover rounded-[2rem] drop-shadow-[0_28px_45px_rgba(0,0,0,0.42)]"
            />
          </div>
        </section>

        <section className="flex flex-col justify-center p-7 sm:p-10 xl:p-14 bg-[#0c0e15]/90">
          <div className="lg:hidden flex items-center gap-3 mb-8">
            <img src={logoImg} alt="Ladder" className="w-12 h-12 rounded-2xl object-cover" />
            <div className="font-black tracking-[0.28em] text-lg">LADDER</div>
          </div>
          <div className="max-w-md w-full mx-auto">
            <div className="mb-6">
              <h2 className="text-2xl sm:text-3xl font-black tracking-tight">
                {isRegistering ? 'Register' : isChangingPassword ? 'Change Password' : 'Sign in'}
              </h2>
            </div>

            <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-white/[0.06] border border-white/[0.06] mb-6">
              {[
                { id: 'login', label: 'Sign in' },
                { id: 'change_password', label: 'Change Password' },
                { id: 'register', label: 'Register' }
              ].map(option => (
                <button
                  key={option.id}
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => switchMode(option.id)}
                  className={`py-2 rounded-lg text-[11px] sm:text-xs font-bold transition-colors ${
                    mode === option.id ? 'bg-white/10 text-white shadow-sm' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              {error && (
                <div className="rounded-xl border border-rose-500/25 bg-rose-500/10 px-3.5 py-3 text-sm text-rose-200">
                  {error}
                </div>
              )}

              {success && (
                <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-3 text-sm text-emerald-200">
                  {success}
                </div>
              )}

              {isRegistering && (
                <input
                  required
                  disabled={isSubmitting}
                  minLength={2}
                  maxLength={80}
                  type="text"
                  autoComplete="name"
                  value={name}
                  onChange={e => setName(e.target.value)}
                  placeholder="Full name"
                  className="w-full rounded-xl bg-white/[0.045] border border-white/10 px-4 py-3 text-sm outline-none transition-colors focus:border-emerald-400/70 focus:bg-white/[0.07] disabled:opacity-50"
                />
              )}

              <input
                required
                disabled={isSubmitting}
                type="email"
                autoComplete="username"
                value={email}
                onChange={e => setEmail(e.target.value)}
                placeholder="Email address"
                className="w-full rounded-xl bg-white/[0.045] border border-white/10 px-4 py-3 text-sm outline-none transition-colors focus:border-emerald-400/70 focus:bg-white/[0.07] disabled:opacity-50"
              />

              {isChangingPassword && (
                <div className="relative">
                  <input
                    required
                    disabled={isSubmitting}
                    minLength={1}
                    type={showCurrentPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={e => setCurrentPassword(e.target.value)}
                    placeholder="Current password"
                    className="w-full rounded-xl bg-white/[0.045] border border-white/10 px-4 py-3 pr-11 text-sm outline-none transition-colors focus:border-emerald-400/70 focus:bg-white/[0.07] disabled:opacity-50"
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowCurrentPassword(!showCurrentPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white transition-colors cursor-pointer p-1"
                    aria-label={showCurrentPassword ? 'Hide current password' : 'Show current password'}
                  >
                    {showCurrentPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              )}

              <div className="relative">
                <input
                  required
                  disabled={isSubmitting}
                  minLength={8}
                  maxLength={128}
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={isRegistering || isChangingPassword ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  placeholder={isChangingPassword ? 'New password (min 8 chars)' : 'Password'}
                  className="w-full rounded-xl bg-white/[0.045] border border-white/10 px-4 py-3 pr-11 text-sm outline-none transition-colors focus:border-emerald-400/70 focus:bg-white/[0.07] disabled:opacity-50"
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white transition-colors cursor-pointer p-1"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>

              {(isRegistering || isChangingPassword) && (
                <div className="relative">
                  <input
                    required
                    disabled={isSubmitting}
                    minLength={8}
                    maxLength={128}
                    type={showConfirmPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={e => setConfirmPassword(e.target.value)}
                    placeholder={isChangingPassword ? 'Confirm new password' : 'Confirm password'}
                    className="w-full rounded-xl bg-white/[0.045] border border-white/10 px-4 py-3 pr-11 text-sm outline-none transition-colors focus:border-emerald-400/70 focus:bg-white/[0.07] disabled:opacity-50"
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white transition-colors cursor-pointer p-1"
                    aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                  >
                    {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              )}

              <button
                disabled={isSubmitting}
                type="submit"
                className="w-full flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-400 to-teal-500 hover:from-emerald-300 hover:to-teal-400 text-slate-950 font-black py-3 text-sm shadow-lg shadow-emerald-500/15 transition-all disabled:opacity-60 cursor-pointer active:scale-[0.99]"
              >
                {isSubmitting && <Loader2 className="w-4 h-4 animate-spin text-slate-950" />}
                <span>
                  {isSubmitting 
                    ? (isRegistering ? 'Creating workspace...' : isChangingPassword ? 'Updating password...' : 'Entering Ladder...') 
                    : (isRegistering ? 'Create account' : isChangingPassword ? 'Update Password & Sign In' : 'Enter Ladder')}
                </span>
              </button>
            </form>
          </div>
        </section>
      </div>
    </div>
  );
}
