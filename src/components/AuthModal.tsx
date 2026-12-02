import { useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Mail,
  MessageSquare,
  RefreshCw,
  ShieldCheck,
  User as UserIcon,
  X,
} from 'lucide-react';
import { apiRequest, setAuthToken } from '../utils/api';
import type { AuthMessagePreview, UserProfile } from '../types';

export type AuthModalMode =
  | 'driver_login'
  | 'driver_register'
  | 'admin_login'
  | 'verify_otp'
  | 'forgot_password'
  | 'forgot_email';

interface AuthModalProps {
  isOpen: boolean;
  initialMode?: 'driver_login' | 'driver_register' | 'admin_login';
  adminBootstrap: {
    hasClaimedAdmin: boolean;
  };
  onClose: () => void;
  onAuthenticated: (user: UserProfile, notice?: string) => void;
}

interface LoginOrRegisterResponse {
  token?: string;
  user?: UserProfile;
  requiresEmailVerification?: boolean;
  purpose?: 'register_verify' | 'login_verify';
  email?: string;
  name?: string;
  message?: string;
  thankYouMessage?: string;
  delivery?: AuthMessagePreview['deliveryMode'];
  messagePreview?: AuthMessagePreview;
}

export function AuthModal({
  isOpen,
  initialMode = 'driver_login',
  adminBootstrap,
  onClose,
  onAuthenticated,
}: AuthModalProps) {
  const [mode, setMode] = useState<AuthModalMode>(initialMode);
  const [recoveryPortal, setRecoveryPortal] = useState<'driver' | 'admin'>(
    initialMode === 'admin_login' ? 'admin' : 'driver'
  );

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [recoveryPin, setRecoveryPin] = useState('');
  const [preferredLang, setPreferredLang] = useState<'en' | 'kn'>('en');
  const [requireEmailOtpOnLogin, setRequireEmailOtpOnLogin] = useState(false);

  // OTP Verification state (registration or login)
  const [otpCode, setOtpCode] = useState('');
  const [otpPurpose, setOtpPurpose] = useState<'register_verify' | 'login_verify'>(
    'register_verify'
  );
  const [otpTargetEmail, setOtpTargetEmail] = useState('');
  const [otpTargetName, setOtpTargetName] = useState('');
  const [otpPortal, setOtpPortal] = useState<'driver' | 'admin'>('driver');
  const [thankYouBanner, setThankYouBanner] = useState<string | null>(null);
  const [messagePreview, setMessagePreview] = useState<AuthMessagePreview | null>(null);

  // Forgot password mode (Email OTP vs Recovery PIN)
  const [resetMethod, setResetMethod] = useState<'otp' | 'pin'>('otp');
  const [resetOtpSent, setResetOtpSent] = useState(false);

  // Forgot email state
  const [forgotEmailMethod, setForgotEmailMethod] = useState<'phone' | 'name_pin'>('phone');
  const [forgotLookupToken, setForgotLookupToken] = useState<string | null>(null);
  const [forgotMaskedEmail, setForgotMaskedEmail] = useState<string | null>(null);
  const [revealedEmail, setRevealedEmail] = useState<string | null>(null);

  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [showRecoveryPin, setShowRecoveryPin] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [sendingOtp, setSendingOtp] = useState(false);

  if (!isOpen) return null;

  const needsAdminSetup = mode === 'admin_login' && !adminBootstrap.hasClaimedAdmin;

  function clearTransientFeedback() {
    setError(null);
    setStatusMessage(null);
    setMessagePreview(null);
    setThankYouBanner(null);
  }

  function switchTab(nextMode: AuthModalMode) {
    setMode(nextMode);
    setPassword('');
    setConfirmPassword('');
    setRecoveryPin('');
    setOtpCode('');
    setResetOtpSent(false);
    setForgotLookupToken(null);
    setForgotMaskedEmail(null);
    setRevealedEmail(null);
    setShowPassword(false);
    setShowConfirmPassword(false);
    setShowRecoveryPin(false);
    clearTransientFeedback();
  }

  function openForgotPassword(portal: 'driver' | 'admin') {
    setRecoveryPortal(portal);
    setResetMethod('otp');
    setResetOtpSent(false);
    switchTab('forgot_password');
  }

  function openForgotEmail(portal: 'driver' | 'admin') {
    setRecoveryPortal(portal);
    setForgotEmailMethod('phone');
    switchTab('forgot_email');
  }

  async function handleSendOtp(purpose: 'register_verify' | 'login_verify' | 'forgot_password') {
    const targetEmail = (purpose === 'forgot_password' ? email : otpTargetEmail || email)
      .trim()
      .toLowerCase();
    if (!targetEmail) {
      setError('Enter your email address first so we can send the OTP.');
      return;
    }

    setError(null);
    setStatusMessage(null);
    setSendingOtp(true);
    try {
      const res = await apiRequest<{
        sent: boolean;
        maskedEmail: string;
        maskedPhone?: string | null;
        messagePreview?: AuthMessagePreview;
      }>('/api/auth/otp/send', {
        method: 'POST',
        body: JSON.stringify({
          email: targetEmail,
          purpose,
          portal:
            purpose === 'forgot_password'
              ? recoveryPortal
              : otpPortal,
        }),
      });
      if (purpose === 'forgot_password') {
        setResetOtpSent(true);
      }
      setMessagePreview(res.messagePreview ?? null);
      setStatusMessage(
        `6-digit OTP sent to ${res.maskedEmail}${res.maskedPhone ? ` and ${res.maskedPhone}` : ''}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send OTP.');
    } finally {
      setSendingOtp(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setStatusMessage(null);

    const trimmedEmail = email.trim().toLowerCase();
    const trimmedName = name.trim();
    const trimmedPin = recoveryPin.trim();

    if (mode === 'driver_register' || needsAdminSetup) {
      const minLen = needsAdminSetup ? 8 : 6;
      if (password.length < minLen) {
        setError(`Password must be at least ${minLen} characters.`);
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match. Check both fields using Show Password.');
        return;
      }
      if (trimmedPin.length < 6) {
        setError('Recovery PIN must be at least 6 characters so you can recover your account.');
        return;
      }
    }

    if (mode === 'forgot_password') {
      const minLen = recoveryPortal === 'admin' ? 8 : 6;
      if (password.length < minLen) {
        setError(`New password must be at least ${minLen} characters.`);
        return;
      }
      if (password !== confirmPassword) {
        setError('New passwords do not match.');
        return;
      }
      if (resetMethod === 'otp' && !/^\d{6}$/.test(otpCode.trim())) {
        setError('Enter the 6-digit OTP sent to your email.');
        return;
      }
      if (resetMethod === 'pin' && trimmedPin.length < 6) {
        setError('Enter your 6+ character Recovery PIN.');
        return;
      }
    }

    setSubmitting(true);
    try {
      if (mode === 'driver_register') {
        const res = await apiRequest<LoginOrRegisterResponse>('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({
            name: trimmedName,
            email: trimmedEmail,
            phone: phone.trim(),
            password,
            preferredLang,
            recoveryPin: trimmedPin,
          }),
        });

        if (res.requiresEmailVerification) {
          setOtpPurpose('register_verify');
          setOtpTargetEmail(res.email || trimmedEmail);
          setOtpTargetName(res.name || trimmedName);
          setOtpPortal('driver');
          setOtpCode('');
          setThankYouBanner(
            res.thankYouMessage ||
              `Thank you for registering with MargSuraksha, ${trimmedName}!`
          );
          setMessagePreview(res.messagePreview ?? null);
          setMode('verify_otp');
          return;
        }

        if (res.token && res.user) {
          setAuthToken(res.token);
          onAuthenticated(
            res.user,
            res.thankYouMessage || `Thank you for registering with MargSuraksha, ${res.user.name}!`
          );
          onClose();
        }
      } else if (mode === 'verify_otp') {
        const res = await apiRequest<{
          token: string;
          user: UserProfile;
          message?: string;
        }>('/api/auth/verify-email', {
          method: 'POST',
          body: JSON.stringify({
            email: otpTargetEmail,
            otp: otpCode.trim(),
            purpose: otpPurpose,
            portal: otpPortal,
          }),
        });
        setAuthToken(res.token);
        const welcomeText =
          otpPurpose === 'register_verify'
            ? `Thank you for registering with MargSuraksha, ${res.user.name}! Your email (${res.user.email}) is verified.`
            : `Email verified! Welcome back, ${res.user.name}.`;
        onAuthenticated(res.user, welcomeText);
        onClose();
      } else if (needsAdminSetup) {
        const res = await apiRequest<{
          token: string;
          user: UserProfile;
          thankYouMessage?: string;
        }>('/api/auth/claim-admin', {
          method: 'POST',
          body: JSON.stringify({
            name: trimmedName,
            email: trimmedEmail,
            password,
            recoveryPin: trimmedPin,
          }),
        });
        setAuthToken(res.token);
        onAuthenticated(
          res.user,
          res.thankYouMessage || `Thank you for setting up the Admin Portal, ${res.user.name}!`
        );
        onClose();
      } else if (mode === 'forgot_password') {
        const res = await apiRequest<{ token: string; user: UserProfile }>(
          '/api/auth/reset-password',
          {
            method: 'POST',
            body: JSON.stringify(
              resetMethod === 'otp'
                ? {
                    email: trimmedEmail,
                    otp: otpCode.trim(),
                    newPassword: password,
                    portal: recoveryPortal,
                  }
                : {
                    email: trimmedEmail,
                    recoveryPin: trimmedPin,
                    newPassword: password,
                    portal: recoveryPortal,
                  }
            ),
          }
        );
        setAuthToken(res.token);
        onAuthenticated(res.user, `Password updated for ${res.user.email}.`);
        onClose();
      } else if (mode === 'forgot_email') {
        if (!forgotLookupToken) {
          const res = await apiRequest<{
            otpRequired: boolean;
            lookupToken: string;
            maskedEmail: string;
            maskedPhone?: string | null;
            messagePreview?: AuthMessagePreview;
          }>('/api/auth/forgot-email/lookup', {
            method: 'POST',
            body: JSON.stringify({
              method: forgotEmailMethod,
              phone: phone.trim(),
              name: trimmedName,
              recoveryPin: trimmedPin,
              portal: recoveryPortal,
            }),
          });
          setForgotLookupToken(res.lookupToken);
          setForgotMaskedEmail(res.maskedEmail);
          setOtpCode('');
          setMessagePreview(res.messagePreview ?? null);
          setStatusMessage(
            `Account matched (${res.maskedEmail}). Enter the 6-digit OTP sent to verify ownership and reveal your email.`
          );
        } else {
          const res = await apiRequest<{
            verified: boolean;
            email: string;
            message?: string;
          }>('/api/auth/forgot-email/verify', {
            method: 'POST',
            body: JSON.stringify({
              lookupToken: forgotLookupToken,
              otp: otpCode.trim(),
            }),
          });
          setRevealedEmail(res.email);
          setStatusMessage(res.message || 'Your registered email address has been recovered.');
        }
      } else {
        const portal = mode === 'admin_login' ? 'admin' : 'driver';
        const res = await apiRequest<LoginOrRegisterResponse>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({
            email: trimmedEmail,
            password,
            portal,
            requireEmailOtp: requireEmailOtpOnLogin,
          }),
        });

        if (res.requiresEmailVerification) {
          setOtpPurpose('login_verify');
          setOtpTargetEmail(res.email || trimmedEmail);
          setOtpTargetName(res.name || 'Driver');
          setOtpPortal(portal);
          setOtpCode('');
          setThankYouBanner(
            res.message || `Verify your email (${trimmedEmail}) with the 6-digit OTP sent to you.`
          );
          setMessagePreview(res.messagePreview ?? null);
          setMode('verify_otp');
          return;
        }

        if (res.token && res.user) {
          setAuthToken(res.token);
          onAuthenticated(res.user);
          onClose();
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  }

  function fillDemoDriver() {
    switchTab('driver_login');
    setEmail('driver@margsuraksha.in');
    setPassword('Driver@123');
    setRequireEmailOtpOnLogin(false);
    setError(null);
  }

  const inputBaseClass =
    'w-full h-10 px-3 text-sm leading-normal border border-slate-300 rounded-lg bg-white text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600';

  const renderMessagePreviewCard = (preview: AuthMessagePreview | null) => {
    if (!preview) return null;
    return (
      <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-slate-900 flex items-center gap-1.5">
            <Mail className="w-3.5 h-3.5 text-blue-700 shrink-0" />
            {preview.deliveryMode === 'live'
              ? 'Email & Message Dispatched'
              : preview.deliveryMode === 'sandbox_preview'
              ? 'Sent Email & OTP Message Preview'
              : 'Mailer Not Configured in Secrets'}
          </span>
          {preview.otpPreview && (
            <span className="font-mono font-bold text-blue-800 bg-blue-100 px-2 py-0.5 rounded">
              OTP: {preview.otpPreview}
            </span>
          )}
        </div>
        <div className="text-[11px] text-slate-600">
          <div>
            <span className="font-medium text-slate-800">To:</span>{' '}
            {preview.recipientEmail}
            {preview.recipientPhone ? ` · SMS: ${preview.recipientPhone}` : ''}
          </div>
          <div>
            <span className="font-medium text-slate-800">Subject:</span> {preview.subject}
          </div>
        </div>
        <pre className="whitespace-pre-wrap font-sans text-[11px] leading-relaxed text-slate-700 bg-white border border-slate-200 rounded p-2.5 max-h-36 overflow-y-auto">
          {preview.text}
        </pre>
        {preview.smsText && (
          <div className="flex items-start gap-1.5 text-[11px] text-slate-600 bg-white border border-slate-200 rounded px-2.5 py-1.5">
            <MessageSquare className="w-3.5 h-3.5 text-emerald-700 shrink-0 mt-0.5" />
            <span>{preview.smsText}</span>
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-md max-h-[92vh] overflow-y-auto shadow-xl">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 sticky top-0 bg-white z-10">
          <h2 id="auth-modal-title" className="text-lg font-bold text-slate-900">
            {mode === 'driver_register'
              ? 'Driver Registration'
              : mode === 'verify_otp'
              ? otpPurpose === 'register_verify'
                ? 'Welcome! Verify Your Email'
                : 'Email Login Verification'
              : mode === 'forgot_email'
              ? 'Recover Registered Email'
              : mode === 'forgot_password'
              ? 'Reset Account Password'
              : needsAdminSetup
              ? 'Create New Admin Account'
              : mode === 'admin_login'
              ? 'Admin Portal Sign In'
              : 'Driver Sign In'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close authentication modal"
            className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 pt-4">
          <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => switchTab('driver_login')}
              className={`px-2 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                mode === 'driver_login'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Driver Login
            </button>
            <button
              type="button"
              onClick={() => switchTab('driver_register')}
              className={`px-2 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                mode === 'driver_register'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Register
            </button>
            <button
              type="button"
              onClick={() => switchTab('admin_login')}
              className={`px-2 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                mode === 'admin_login'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Admin Portal
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {needsAdminSetup && (
            <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-900 flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">Fresh Admin Setup</p>
                <p className="mt-0.5 text-blue-800">
                  No admin account is set up yet. Create your Admin Email, Password (8+ chars), and
                  Recovery PIN below to unlock and manage the Admin Portal.
                </p>
              </div>
            </div>
          )}

          {mode === 'verify_otp' && (
            <div className="space-y-3">
              <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-950 flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">
                    {otpPurpose === 'register_verify'
                      ? `Thank you for registering, ${otpTargetName || 'Driver'}!`
                      : 'Email Verification Required'}
                  </p>
                  <p className="mt-0.5 text-emerald-900">
                    {thankYouBanner ||
                      `Enter the 6-digit OTP sent to ${otpTargetEmail} to complete verification.`}
                  </p>
                </div>
              </div>

              {renderMessagePreviewCard(messagePreview)}

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor="auth-verify-otp" className="block text-xs font-medium text-slate-700">
                    6-Digit Verification OTP
                  </label>
                  <button
                    type="button"
                    disabled={sendingOtp}
                    onClick={() => void handleSendOtp(otpPurpose)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline disabled:opacity-60 cursor-pointer"
                  >
                    <RefreshCw className={`w-3 h-3 ${sendingOtp ? 'animate-spin' : ''}`} />
                    <span>{sendingOtp ? 'Sending...' : 'Resend OTP'}</span>
                  </button>
                </div>
                <input
                  id="auth-verify-otp"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  required
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="Enter 6-digit OTP (e.g., 482913)"
                  className={`${inputBaseClass} font-mono tracking-widest text-center text-base`}
                />
              </div>
            </div>
          )}

          {mode === 'forgot_email' && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => {
                    setRecoveryPortal('driver');
                    setForgotLookupToken(null);
                    setRevealedEmail(null);
                    clearTransientFeedback();
                  }}
                  className={`px-2 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                    recoveryPortal === 'driver'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Driver Account
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRecoveryPortal('admin');
                    setForgotLookupToken(null);
                    setRevealedEmail(null);
                    clearTransientFeedback();
                  }}
                  className={`px-2 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                    recoveryPortal === 'admin'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Admin Account
                </button>
              </div>

              {!forgotLookupToken && !revealedEmail && (
                <>
                  <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                    <button
                      type="button"
                      onClick={() => {
                        setForgotEmailMethod('phone');
                        setError(null);
                      }}
                      className={`px-2 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                        forgotEmailMethod === 'phone'
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Registered Phone
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setForgotEmailMethod('name_pin');
                        setError(null);
                      }}
                      className={`px-2 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                        forgotEmailMethod === 'name_pin'
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Name + Recovery PIN
                    </button>
                  </div>

                  {forgotEmailMethod === 'phone' ? (
                    <div>
                      <label htmlFor="forgot-phone" className="block text-xs font-medium text-slate-700 mb-1">
                        Registered Phone Number
                      </label>
                      <input
                        id="forgot-phone"
                        type="tel"
                        required
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        placeholder="+91 9876543210"
                        className={inputBaseClass}
                      />
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div>
                        <label htmlFor="forgot-name" className="block text-xs font-medium text-slate-700 mb-1">
                          Registered Full Name
                        </label>
                        <input
                          id="forgot-name"
                          type="text"
                          required
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                          placeholder="e.g., Arjun Rao"
                          className={inputBaseClass}
                        />
                      </div>
                      <div>
                        <label htmlFor="forgot-name-pin" className="block text-xs font-medium text-slate-700 mb-1">
                          Recovery PIN
                        </label>
                        <div className="relative">
                          <input
                            id="forgot-name-pin"
                            type={showRecoveryPin ? 'text' : 'password'}
                            required
                            value={recoveryPin}
                            onChange={(e) => setRecoveryPin(e.target.value)}
                            placeholder="Enter your 6+ character Recovery PIN"
                            className={`${inputBaseClass} pr-10`}
                          />
                          <button
                            type="button"
                            onClick={() => setShowRecoveryPin((prev) => !prev)}
                            aria-label={showRecoveryPin ? 'Hide recovery PIN' : 'Show recovery PIN'}
                            className="absolute inset-y-0 right-0 px-2.5 flex items-center text-slate-500 hover:text-slate-800 cursor-pointer"
                          >
                            {showRecoveryPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}

              {forgotLookupToken && !revealedEmail && (
                <div className="space-y-3">
                  <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-900">
                    Account matched: <span className="font-mono font-semibold">{forgotMaskedEmail}</span>. Enter
                    the 6-digit OTP to reveal your full email address.
                  </div>

                  {renderMessagePreviewCard(messagePreview)}

                  <div>
                    <label htmlFor="forgot-email-otp" className="block text-xs font-medium text-slate-700 mb-1">
                      6-Digit Email Recovery OTP
                    </label>
                    <input
                      id="forgot-email-otp"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      required
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="Enter 6-digit OTP"
                      className={`${inputBaseClass} font-mono tracking-widest text-center text-base`}
                    />
                  </div>
                </div>
              )}

              {revealedEmail && (
                <div
                  role="status"
                  className="p-4 bg-emerald-50 border border-emerald-200 rounded-lg space-y-3 text-xs text-emerald-950"
                >
                  <div className="flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-semibold">Registered Email Recovered</p>
                      <p className="mt-1 font-mono text-sm font-bold text-slate-900 select-all">
                        {revealedEmail}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const found = revealedEmail;
                      switchTab(recoveryPortal === 'admin' ? 'admin_login' : 'driver_login');
                      setEmail(found);
                    }}
                    className="w-full py-2 px-3 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg cursor-pointer"
                  >
                    Use This Email to Sign In
                  </button>
                </div>
              )}
            </div>
          )}

          {mode === 'forgot_password' && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => {
                    setRecoveryPortal('driver');
                    setError(null);
                  }}
                  className={`px-2 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                    recoveryPortal === 'driver'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Driver Account
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRecoveryPortal('admin');
                    setError(null);
                  }}
                  className={`px-2 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                    recoveryPortal === 'admin'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Admin Account
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => {
                    setResetMethod('otp');
                    setError(null);
                  }}
                  className={`px-2 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                    resetMethod === 'otp'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Verify via Email OTP
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setResetMethod('pin');
                    setError(null);
                  }}
                  className={`px-2 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                    resetMethod === 'pin'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Verify via Recovery PIN
                </button>
              </div>
            </div>
          )}

          {(mode === 'driver_register' || needsAdminSetup) && (
            <div>
              <label htmlFor="auth-name" className="block text-xs font-medium text-slate-700 mb-1">
                {needsAdminSetup ? 'Admin Full Name' : 'Full Name'}
              </label>
              <input
                id="auth-name"
                name="name"
                type="text"
                autoComplete="name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={needsAdminSetup ? 'e.g., Hemanth Admin' : 'e.g., Arjun Rao'}
                className={inputBaseClass}
              />
            </div>
          )}

          {(mode === 'driver_login' ||
            mode === 'driver_register' ||
            mode === 'admin_login' ||
            mode === 'forgot_password') && (
            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="auth-email" className="block text-xs font-medium text-slate-700">
                  {mode === 'admin_login' || (mode === 'forgot_password' && recoveryPortal === 'admin')
                    ? 'Admin Email Address'
                    : 'Email Address'}
                </label>
                {(mode === 'driver_login' || (mode === 'admin_login' && !needsAdminSetup)) && (
                  <button
                    type="button"
                    onClick={() => openForgotEmail(mode === 'admin_login' ? 'admin' : 'driver')}
                    className="text-xs font-medium text-blue-700 hover:underline cursor-pointer"
                  >
                    Forgot email?
                  </button>
                )}
              </div>
              <input
                id="auth-email"
                name="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={
                  mode === 'admin_login' || (mode === 'forgot_password' && recoveryPortal === 'admin')
                    ? 'admin@margsuraksha.in'
                    : 'you@example.com'
                }
                className={inputBaseClass}
              />
              {mode === 'driver_register' && (
                <p className="mt-1 text-[11px] text-slate-500">
                  We send a Welcome &amp; Thank-You email plus a 6-digit OTP here to verify your account.
                </p>
              )}
            </div>
          )}

          {mode === 'driver_register' && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="auth-phone"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Phone (SMS OTP / Alerts)
                </label>
                <input
                  id="auth-phone"
                  name="phone"
                  type="tel"
                  autoComplete="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+91 98..."
                  className={inputBaseClass}
                />
              </div>
              <div>
                <label htmlFor="auth-lang" className="block text-xs font-medium text-slate-700 mb-1">
                  Voice Language
                </label>
                <select
                  id="auth-lang"
                  value={preferredLang}
                  onChange={(e) => setPreferredLang(e.target.value as 'en' | 'kn')}
                  className="w-full h-10 px-3 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  <option value="en">English (en-IN)</option>
                  <option value="kn">Kannada (kn-IN)</option>
                </select>
              </div>
            </div>
          )}

          {mode === 'forgot_password' && resetMethod === 'otp' && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="reset-email-otp" className="block text-xs font-medium text-slate-700">
                  Email OTP Code
                </label>
                <button
                  type="button"
                  disabled={sendingOtp}
                  onClick={() => void handleSendOtp('forgot_password')}
                  className="text-xs font-semibold text-blue-700 hover:underline disabled:opacity-60 cursor-pointer"
                >
                  {sendingOtp ? 'Sending OTP...' : resetOtpSent ? 'Resend OTP' : 'Send Reset OTP'}
                </button>
              </div>
              <input
                id="reset-email-otp"
                type="text"
                inputMode="numeric"
                maxLength={6}
                required
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="Click 'Send Reset OTP' then enter 6 digits"
                className={`${inputBaseClass} font-mono tracking-widest`}
              />
              {renderMessagePreviewCard(messagePreview)}
            </div>
          )}

          {mode === 'forgot_password' && resetMethod === 'pin' && (
            <div>
              <label
                htmlFor="auth-recovery-pin"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Recovery PIN
              </label>
              <div className="relative">
                <input
                  id="auth-recovery-pin"
                  type={showRecoveryPin ? 'text' : 'password'}
                  autoComplete="off"
                  required
                  value={recoveryPin}
                  onChange={(e) => setRecoveryPin(e.target.value)}
                  placeholder="Enter your 6+ character Recovery PIN"
                  className={`${inputBaseClass} pr-10`}
                />
                <button
                  type="button"
                  onClick={() => setShowRecoveryPin((prev) => !prev)}
                  aria-label={showRecoveryPin ? 'Hide recovery PIN' : 'Show recovery PIN'}
                  aria-pressed={showRecoveryPin}
                  className="absolute inset-y-0 right-0 px-2.5 flex items-center text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  {showRecoveryPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
          )}

          {(mode === 'driver_login' ||
            mode === 'driver_register' ||
            mode === 'admin_login' ||
            mode === 'forgot_password') && (
            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="auth-password" className="block text-xs font-medium text-slate-700">
                  {mode === 'forgot_password'
                    ? 'New Password'
                    : needsAdminSetup
                    ? 'Admin Password'
                    : 'Password'}
                </label>
                {(mode === 'driver_login' || (mode === 'admin_login' && !needsAdminSetup)) && (
                  <button
                    type="button"
                    onClick={() => openForgotPassword(mode === 'admin_login' ? 'admin' : 'driver')}
                    className="text-xs font-medium text-blue-700 hover:underline cursor-pointer"
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <div className="relative">
                <input
                  id="auth-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={
                    mode === 'driver_register' || needsAdminSetup || mode === 'forgot_password'
                      ? 'new-password'
                      : 'current-password'
                  }
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    needsAdminSetup || (mode === 'forgot_password' && recoveryPortal === 'admin')
                      ? 'Minimum 8 characters'
                      : mode === 'driver_register' || mode === 'forgot_password'
                      ? 'Minimum 6 characters'
                      : 'Enter password'
                  }
                  className={`${inputBaseClass} pr-10`}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  title={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute inset-y-0 right-0 px-2.5 flex items-center text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
          )}

          {(mode === 'driver_login' || (mode === 'admin_login' && !needsAdminSetup)) && (
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={requireEmailOtpOnLogin}
                onChange={(e) => setRequireEmailOtpOnLogin(e.target.checked)}
                className="w-3.5 h-3.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
              />
              <span>Send 6-digit Email OTP verification during login</span>
            </label>
          )}

          {(mode === 'driver_register' || needsAdminSetup || mode === 'forgot_password') && (
            <div>
              <label
                htmlFor="auth-confirm-password"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Confirm Password
              </label>
              <div className="relative">
                <input
                  id="auth-confirm-password"
                  type={showConfirmPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password to confirm"
                  className={`${inputBaseClass} pr-10`}
                />
                <button
                  type="button"
                  onClick={() => setShowConfirmPassword((prev) => !prev)}
                  aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                  aria-pressed={showConfirmPassword}
                  className="absolute inset-y-0 right-0 px-2.5 flex items-center text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  {showConfirmPassword ? (
                    <EyeOff className="w-4 h-4" />
                  ) : (
                    <Eye className="w-4 h-4" />
                  )}
                </button>
              </div>
              {confirmPassword.length > 0 && password !== confirmPassword && (
                <p className="mt-1 text-[11px] text-red-700">Passwords do not match yet.</p>
              )}
            </div>
          )}

          {(mode === 'driver_register' || needsAdminSetup) && (
            <div>
              <label
                htmlFor="auth-setup-pin"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Recovery PIN (for email / password recovery)
              </label>
              <div className="relative">
                <input
                  id="auth-setup-pin"
                  type={showRecoveryPin ? 'text' : 'password'}
                  autoComplete="off"
                  required
                  value={recoveryPin}
                  onChange={(e) => setRecoveryPin(e.target.value)}
                  placeholder="6+ characters (e.g., 482910 or secret phrase)"
                  className={`${inputBaseClass} pr-10`}
                />
                <button
                  type="button"
                  onClick={() => setShowRecoveryPin((prev) => !prev)}
                  aria-label={showRecoveryPin ? 'Hide recovery PIN' : 'Show recovery PIN'}
                  aria-pressed={showRecoveryPin}
                  className="absolute inset-y-0 right-0 px-2.5 flex items-center text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  {showRecoveryPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                Keep this PIN safe. Use it anytime with &ldquo;Forgot email?&rdquo; or &ldquo;Forgot password?&rdquo;.
              </p>
            </div>
          )}

          {statusMessage && !(mode === 'forgot_email' && revealedEmail) && (
            <div
              role="status"
              className="p-2.5 text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg"
            >
              {statusMessage}
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="p-2.5 text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg"
            >
              {error}
            </div>
          )}

          {!(mode === 'forgot_email' && revealedEmail) && (
            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
            >
              {submitting
                ? 'Please wait...'
                : mode === 'driver_register'
                ? 'Create Account & Send Welcome OTP'
                : mode === 'verify_otp'
                ? 'Verify OTP & Sign In'
                : mode === 'forgot_email'
                ? forgotLookupToken
                  ? 'Verify OTP & Reveal Email'
                  : 'Send OTP & Find Email'
                : mode === 'forgot_password'
                ? 'Reset Password & Sign In'
                : needsAdminSetup
                ? 'Create Admin Account & Sign In'
                : mode === 'admin_login'
                ? 'Sign In to Admin Portal'
                : 'Sign In as Driver'}
            </button>
          )}

          {(mode === 'forgot_password' || mode === 'forgot_email' || mode === 'verify_otp') && (
            <button
              type="button"
              onClick={() =>
                switchTab(
                  (mode === 'verify_otp' ? otpPortal : recoveryPortal) === 'admin'
                    ? 'admin_login'
                    : 'driver_login'
                )
              }
              className="w-full text-center text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              Back to Sign In
            </button>
          )}

          {mode === 'driver_login' && (
            <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
              <span className="flex items-center gap-1.5">
                <UserIcon className="w-3.5 h-3.5 text-slate-400" />
                Demo driver account available
              </span>
              <button
                type="button"
                onClick={fillDemoDriver}
                className="font-semibold text-blue-700 hover:underline cursor-pointer"
              >
                Use Demo Driver
              </button>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
