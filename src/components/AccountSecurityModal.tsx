import { useState, type FormEvent } from 'react';
import { CheckCircle2, Eye, EyeOff, Shield, X } from 'lucide-react';
import { apiRequest, setAuthToken } from '../utils/api';
import type { UserProfile } from '../types';

interface AccountSecurityModalProps {
  isOpen: boolean;
  user: UserProfile | null;
  onClose: () => void;
  onUpdated: (user: UserProfile) => void;
}

export function AccountSecurityModal({
  isOpen,
  user,
  onClose,
  onUpdated,
}: AccountSecurityModalProps) {
  const [name, setName] = useState(user?.name ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [recoveryPin, setRecoveryPin] = useState('');

  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [showPin, setShowPin] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (!isOpen || !user) return null;

  const minPasswordLength = user.role === 'admin' ? 8 : 6;
  const inputBaseClass =
    'w-full h-10 px-3 text-sm leading-normal border border-slate-300 rounded-lg bg-white text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600';

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSavedMessage(null);

    if (!currentPassword) {
      setError('Enter your current password to confirm changes.');
      return;
    }

    if (newPassword.length > 0) {
      if (newPassword.length < minPasswordLength) {
        setError(`New password must be at least ${minPasswordLength} characters.`);
        return;
      }
      if (newPassword !== confirmNewPassword) {
        setError('New passwords do not match.');
        return;
      }
    }

    if (recoveryPin.trim().length > 0 && recoveryPin.trim().length < 6) {
      setError('Recovery PIN must be at least 6 characters.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{ token: string; user: UserProfile }>(
        '/api/auth/change-password',
        {
          method: 'POST',
          body: JSON.stringify({
            name: name.trim(),
            email: email.trim().toLowerCase(),
            currentPassword,
            newPassword: newPassword || undefined,
            recoveryPin: recoveryPin.trim() || undefined,
          }),
        }
      );
      setAuthToken(res.token);
      onUpdated(res.user);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setRecoveryPin('');
      setSavedMessage('Account profile, password, and recovery details saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update security settings.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="account-security-title"
    >
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-md max-h-[92vh] overflow-y-auto shadow-xl">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 sticky top-0 bg-white z-10">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-blue-700" />
            <h2 id="account-security-title" className="text-lg font-bold text-slate-900">
              Account &amp; Password Security
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close account security modal"
            className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-900">
                Role: {user.role === 'admin' ? 'Administrator / Provider' : 'Driver'}
              </span>
              <span
                className={`font-medium ${
                  user.emailVerified ? 'text-emerald-700' : 'text-amber-700'
                }`}
              >
                {user.emailVerified ? 'Email Verified' : 'Email Pending Verification'}
              </span>
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-600">
              <span>Account Recovery</span>
              <span
                className={`font-medium ${
                  user.hasRecoveryPin ? 'text-emerald-700' : 'text-amber-700'
                }`}
              >
                {user.hasRecoveryPin ? 'Recovery PIN Active' : 'Recovery PIN Not Set'}
              </span>
            </div>
            {user.role === 'admin' && user.email === 'admin@margsuraksha.local' && (
              <p className="text-slate-600">
                Update your email and password below to sign in with personal Admin credentials
                anytime.
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="sec-name" className="block text-xs font-medium text-slate-700 mb-1">
                Full Name
              </label>
              <input
                id="sec-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={inputBaseClass}
              />
            </div>
            <div>
              <label htmlFor="sec-email" className="block text-xs font-medium text-slate-700 mb-1">
                Email Address
              </label>
              <input
                id="sec-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={inputBaseClass}
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="sec-current-password"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Current Password
            </label>
            <div className="relative">
              <input
                id="sec-current-password"
                type={showCurrent ? 'text' : 'password'}
                autoComplete="current-password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Required to confirm changes"
                className={`${inputBaseClass} pr-10`}
              />
              <button
                type="button"
                onClick={() => setShowCurrent((prev) => !prev)}
                aria-label={showCurrent ? 'Hide current password' : 'Show current password'}
                className="absolute inset-y-0 right-0 px-2.5 flex items-center text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                {showCurrent ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <label
              htmlFor="sec-new-password"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              New Password (Optional, {minPasswordLength}+ chars)
            </label>
            <div className="relative">
              <input
                id="sec-new-password"
                type={showNew ? 'text' : 'password'}
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Leave blank to keep current password"
                className={`${inputBaseClass} pr-10`}
              />
              <button
                type="button"
                onClick={() => setShowNew((prev) => !prev)}
                aria-label={showNew ? 'Hide new password' : 'Show new password'}
                className="absolute inset-y-0 right-0 px-2.5 flex items-center text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                {showNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {newPassword.length > 0 && (
            <div>
              <label
                htmlFor="sec-confirm-password"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Confirm New Password
              </label>
              <div className="relative">
                <input
                  id="sec-confirm-password"
                  type={showConfirm ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  value={confirmNewPassword}
                  onChange={(e) => setConfirmNewPassword(e.target.value)}
                  placeholder="Re-enter new password"
                  className={`${inputBaseClass} pr-10`}
                />
                <button
                  type="button"
                  onClick={() => setShowConfirm((prev) => !prev)}
                  aria-label={showConfirm ? 'Hide confirm password' : 'Show confirm password'}
                  className="absolute inset-y-0 right-0 px-2.5 flex items-center text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  {showConfirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
          )}

          <div>
            <label htmlFor="sec-pin" className="block text-xs font-medium text-slate-700 mb-1">
              {user.hasRecoveryPin
                ? 'Update Recovery PIN (Optional, 6+ chars)'
                : 'Set Recovery PIN (Recommended, 6+ chars)'}
            </label>
            <div className="relative">
              <input
                id="sec-pin"
                type={showPin ? 'text' : 'password'}
                autoComplete="off"
                value={recoveryPin}
                onChange={(e) => setRecoveryPin(e.target.value)}
                placeholder="6+ characters for password recovery"
                className={`${inputBaseClass} pr-10`}
              />
              <button
                type="button"
                onClick={() => setShowPin((prev) => !prev)}
                aria-label={showPin ? 'Hide recovery PIN' : 'Show recovery PIN'}
                className="absolute inset-y-0 right-0 px-2.5 flex items-center text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                {showPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="p-2.5 text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg"
            >
              {error}
            </div>
          )}

          {savedMessage && (
            <div
              role="status"
              className="p-2.5 text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg flex items-center gap-2"
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>{savedMessage}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg cursor-pointer"
            >
              {submitting ? 'Saving...' : 'Save Security Settings'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
