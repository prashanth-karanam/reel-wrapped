import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import type { FriendDossier } from '../types/reel';
import { androidAwaitOfficialLogin, androidScanSession, isAndroidApp } from '../lib/androidBridge';

export interface InstagramAuthSuccessPayload {
  username: string;
  friends: FriendDossier[];
  sessionCookie: string;
  /** Signed-in user's avatar, so the header can show a real profile picture. */
  viewerAvatar?: string;
  totalThreads?: number;
  nextOffset?: number;
  hasMoreThreads?: boolean;
}

interface InstagramLoginFormProps {
  onSuccess: (payload: InstagramAuthSuccessPayload) => Promise<void> | void;
  onUseCookieFallback?: () => void;
  compact?: boolean;
}

type BrowserSessionState = {
  sessionId: string;
  browserName: string;
  phase: 'launching' | 'waiting' | '2fa' | 'challenge' | 'scanning';
  message: string;
};

type LoginStep =
  | { stage: 'official' }
  | { stage: 'credentials' }
  | {
      stage: '2fa';
      loginToken: string;
      username: string;
      methodLabel: string;
      totpOn: boolean;
      smsOn: boolean;
      whatsappOn: boolean;
      trustedNotificationOn: boolean;
      obfuscatedPhone: string;
      smsNotAllowedReason: string;
    }
  | {
      stage: 'challenge';
      loginToken: string;
      message: string;
      isLoginReview: boolean;
      hasEmailOption: boolean;
      hasSmsOption: boolean;
    };

export function InstagramLoginForm({
  onSuccess,
  onUseCookieFallback,
  compact = false,
}: InstagramLoginFormProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [code, setCode] = useState('');
  const [step, setStep] = useState<LoginStep>({ stage: 'official' });
  const [browserSession, setBrowserSession] = useState<BrowserSessionState | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [androidScanning, setAndroidScanning] = useState(false);
  const [androidScanCount, setAndroidScanCount] = useState(0);

  const activeSessionIdRef = useRef<string | null>(null);
  const onSuccessRef = useRef(onSuccess);
  onSuccessRef.current = onSuccess;

  const cancelBrowserSessionById = async (sessionId: string) => {
    try {
      await fetch('/api/ig/browser-login/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
        body: JSON.stringify({ sessionId }),
      });
    } catch {
      // ignore network cleanup errors
    }
  };

  useEffect(() => {
    const sid = browserSession?.sessionId;
    activeSessionIdRef.current = sid || null;
    if (!sid) return;

    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const pollStatus = async () => {
      if (cancelled) return;
      try {
        const res = await fetch(`/api/ig/browser-login/status?sessionId=${encodeURIComponent(sid)}`);
        const data = await res.json();
        if (cancelled) return;

        if (data.status === 'ok') {
          activeSessionIdRef.current = null;
          setBrowserSession(null);
          await onSuccessRef.current({
            username: String(data.username || 'instagram_user'),
            friends: Array.isArray(data.friends) ? data.friends : [],
            sessionCookie: String(data.sessionCookie || ''),
          });
          return;
        }

        if (data.status === 'cancelled' || data.status === 'error') {
          activeSessionIdRef.current = null;
          setBrowserSession(null);
          setErrorMsg(data.message || 'Official Instagram sign-in did not complete.');
          return;
        }

        if (data.status === 'pending') {
          setBrowserSession((prev) =>
            prev && prev.sessionId === sid
              ? {
                  ...prev,
                  phase: data.phase || prev.phase,
                  browserName: data.browserName || prev.browserName,
                  message: data.message || prev.message,
                }
              : prev
          );
        }
      } catch {
        // transient local poll error; keep polling briefly
      }

      if (!cancelled) {
        timerId = setTimeout(pollStatus, 1100);
      }
    };

    timerId = setTimeout(pollStatus, 900);

    return () => {
      cancelled = true;
      if (timerId) clearTimeout(timerId);
    };
  }, [browserSession?.sessionId]);

  // Ensure any open login browser window is closed if component unmounts mid-login
  useEffect(() => {
    return () => {
      const sid = activeSessionIdRef.current;
      if (sid) {
        activeSessionIdRef.current = null;
        void cancelBrowserSessionById(sid);
      }
    };
  }, []);

  const handleStartBrowserLogin = async () => {
    setErrorMsg(null);
    setInfoMsg(null);
    setIsSubmitting(true);
    try {
      if (isAndroidApp()) {
        // Resolve as soon as the native dialog closes so the app is visible again
        // immediately; the inbox scan runs here with its own visible state.
        const result = await androidAwaitOfficialLogin();
        if (result.status !== 'ok' || !result.sessionCookie) {
          if (result.status !== 'cancelled') {
            setErrorMsg(result.message || 'Could not complete Instagram sign-in.');
          }
          return;
        }
        setIsSubmitting(false);
        setAndroidScanning(true);
        setAndroidScanCount(0);
        try {
          // First inbox page only (no per-thread history paging) so the dashboard
          // appears in about a second. Deeper history is merged in the background.
          const scan = await androidScanSession(result.sessionCookie, 0, (count) =>
            setAndroidScanCount(count)
          );
          if (!scan.ok) {
            setErrorMsg(scan.message);
            return;
          }
          await onSuccessRef.current({
            username: scan.username,
            friends: scan.friends,
            sessionCookie: scan.sessionCookie,
            viewerAvatar: scan.viewerAvatar,
            totalThreads: scan.totalThreads,
            nextOffset: scan.nextOffset,
            hasMoreThreads: scan.hasMoreThreads,
          });
        } finally {
          setAndroidScanning(false);
        }
        return;
      }

      const res = await fetch('/api/ig/browser-login/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json();
      if (!res.ok || data.status !== 'started' || !data.sessionId) {
        setErrorMsg(data.message || 'Could not open an official Instagram browser window.');
        return;
      }
      setBrowserSession({
        sessionId: String(data.sessionId),
        browserName: String(data.browserName || 'Browser'),
        phase: 'launching',
        message: String(data.message || 'Opening Instagram login page...'),
      });
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not reach the local server to launch your browser.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCancelBrowserLogin = async () => {
    const sid = browserSession?.sessionId;
    activeSessionIdRef.current = null;
    setBrowserSession(null);
    setErrorMsg(null);
    if (sid) {
      await cancelBrowserSessionById(sid);
    }
  };

  const resetToCredentials = () => {
    setStep({ stage: 'credentials' });
    setCode('');
    setErrorMsg(null);
    setInfoMsg(null);
  };

  const handleCredentialsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) return;
    setIsSubmitting(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      const res = await fetch('/api/ig/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const data = await res.json();

      if (res.ok && data.status === 'ok') {
        setPassword('');
        await onSuccess({
          username: String(data.username || username.trim()),
          friends: Array.isArray(data.friends) ? data.friends : [],
          sessionCookie: String(data.sessionCookie || ''),
        });
        return;
      }

      if (data.status === 'two_factor_required' && data.loginToken) {
        setPassword('');
        setCode('');
        setStep({
          stage: '2fa',
          loginToken: String(data.loginToken),
          username: String(data.username || username.trim()),
          methodLabel: String(data.methodLabel || '2FA verification code'),
          totpOn: Boolean(data.totpOn),
          smsOn: Boolean(data.smsOn),
          whatsappOn: Boolean(data.whatsappOn),
          trustedNotificationOn: Boolean(data.trustedNotificationOn),
          obfuscatedPhone: String(data.obfuscatedPhone || ''),
          smsNotAllowedReason: String(data.smsNotAllowedReason || ''),
        });
        return;
      }

      if (data.status === 'challenge_required' && data.loginToken) {
        setPassword('');
        setCode('');
        setStep({
          stage: 'challenge',
          loginToken: String(data.loginToken),
          message: String(data.message || 'Instagram requested a security checkpoint confirmation.'),
          isLoginReview: Boolean(data.isLoginReview),
          hasEmailOption: data.hasEmailOption !== false,
          hasSmsOption: data.hasSmsOption !== false,
        });
        return;
      }

      setErrorMsg(data.message || 'Instagram rejected the login attempt.');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not reach the local login proxy.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleTwoFactorSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (step.stage !== '2fa' || !code.trim()) return;
    setIsSubmitting(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      const res = await fetch('/api/ig/login/2fa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          loginToken: step.loginToken,
          verificationCode: code.trim(),
        }),
      });
      const data = await res.json();
      if (res.ok && data.status === 'ok') {
        await onSuccess({
          username: String(data.username || step.username),
          friends: Array.isArray(data.friends) ? data.friends : [],
          sessionCookie: String(data.sessionCookie || ''),
        });
        return;
      }
      setErrorMsg(data.message || 'Verification code was rejected.');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Two-factor request failed.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResend2faSms = async () => {
    if (step.stage !== '2fa') return;
    setIsSubmitting(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      const res = await fetch('/api/ig/login/2fa/resend-sms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ loginToken: step.loginToken }),
      });
      const data = await res.json();
      if (res.ok && data.status === 'sms_sent') {
        setInfoMsg(data.message || 'Instagram accepted the SMS request.');
        return;
      }
      setErrorMsg(data.message || 'Instagram could not send an SMS code for this session.');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to request SMS verification code.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePollTrustedNotification = async () => {
    if (step.stage !== '2fa') return;
    setIsSubmitting(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      const res = await fetch('/api/ig/login/2fa/poll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ loginToken: step.loginToken }),
      });
      const data = await res.json();
      if (res.ok && data.status === 'ok') {
        await onSuccess({
          username: String(data.username || step.username),
          friends: Array.isArray(data.friends) ? data.friends : [],
          sessionCookie: String(data.sessionCookie || ''),
        });
        return;
      }
      if (res.ok && data.status === 'pending') {
        setInfoMsg(data.message || 'Still waiting for approval in the Instagram app.');
        return;
      }
      setErrorMsg(data.message || 'Could not check trusted device approval.');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Trusted device check failed.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleChallengeRequestCode = async (choice: '0' | '1') => {
    if (step.stage !== 'challenge') return;
    setIsSubmitting(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      const res = await fetch('/api/ig/login/challenge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          loginToken: step.loginToken,
          choice,
        }),
      });
      const data = await res.json();
      if (res.ok && data.status === 'ok') {
        await onSuccess({
          username: String(data.username || username.trim()),
          friends: Array.isArray(data.friends) ? data.friends : [],
          sessionCookie: String(data.sessionCookie || ''),
        });
        return;
      }
      if (res.ok && data.status === 'challenge_code_sent') {
        setInfoMsg(data.message || 'Security code requested.');
        return;
      }
      setErrorMsg(data.message || 'Could not request a checkpoint code.');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Checkpoint request failed.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleChallengeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (step.stage !== 'challenge' || !code.trim()) return;
    setIsSubmitting(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      const res = await fetch('/api/ig/login/challenge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          loginToken: step.loginToken,
          securityCode: code.trim(),
        }),
      });
      const data = await res.json();
      if (res.ok && data.status === 'ok') {
        await onSuccess({
          username: String(data.username || username.trim()),
          friends: Array.isArray(data.friends) ? data.friends : [],
          sessionCookie: String(data.sessionCookie || ''),
        });
        return;
      }
      setErrorMsg(data.message || 'Security code was rejected.');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Checkpoint verification failed.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className={compact ? 'space-y-3' : 'space-y-4'}>
      {step.stage === 'official' && (
        <div className="space-y-3.5">
          {androidScanning ? (
            <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-2">
              <div className="flex items-center gap-2.5 text-sm font-semibold text-emerald-900">
                <Loader2 className="w-4 h-4 animate-spin text-emerald-600 shrink-0" />
                <span>
                  {androidScanCount > 0
                    ? `Signed in! Counting threads... ${androidScanCount} found`
                    : 'Signed in! Opening your Inbox...'}
                </span>
              </div>
              <p className="text-xs text-emerald-800 leading-relaxed">
                Your Instagram session is saved. Taking you into the app now &mdash; thread history keeps filling in while you browse.
              </p>
            </div>
          ) : browserSession ? (
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
              <div className="flex items-center gap-2.5 text-sm font-semibold text-slate-900">
                <Loader2 className="w-4 h-4 animate-spin text-rose-600 shrink-0" />
                <span>
                  {browserSession.phase === 'scanning'
                    ? 'Signed in! Scanning Inbox...'
                    : browserSession.phase === '2fa'
                    ? 'Complete 2FA in Browser'
                    : browserSession.phase === 'challenge'
                    ? 'Security Check in Browser'
                    : 'Waiting for Instagram Sign-In'}
                </span>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">{browserSession.message}</p>
              <p className="text-[11px] text-slate-500 leading-relaxed">
                Finish logging in on Instagram&apos;s official page in the {browserSession.browserName} window. It closes automatically once your DM reels are loaded.
              </p>
              <button
                type="button"
                onClick={handleCancelBrowserLogin}
                className="w-full py-2 px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer transition-colors"
              >
                Cancel
              </button>
            </div>
          ) : (
            <>
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                  <ShieldCheck className="w-4 h-4 text-rose-600 shrink-0" />
                  <span>Log in directly on Instagram&apos;s official page</span>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Opens <code className="font-mono text-[11px] text-slate-800">instagram.com/accounts/login/</code> in a clean browser window. Log in normally with your Instagram username and password (SMS codes, email codes and Authenticator 2FA all work on this page). Google sign-in does not work inside apps, so use your Instagram password instead. The app scans your inbox once you&apos;re in.
                </p>
              </div>

              <button
                type="button"
                disabled={isSubmitting}
                onClick={handleStartBrowserLogin}
                className="w-full py-2.5 px-4 rounded-xl brand-gradient text-white text-sm font-semibold hover:opacity-95 disabled:opacity-50 cursor-pointer transition-all inline-flex items-center justify-center gap-2"
              >
                <ExternalLink className="w-4 h-4" />
                <span>{isSubmitting ? 'Opening Instagram...' : 'Open Official Instagram Login'}</span>
              </button>

              <div className="pt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                {!isAndroidApp() && (
                  <button
                    type="button"
                    onClick={() => {
                      setErrorMsg(null);
                      setInfoMsg(null);
                      setStep({ stage: 'credentials' });
                    }}
                    className="hover:text-slate-800 underline cursor-pointer"
                  >
                    Use username &amp; password form
                  </button>
                )}
                {onUseCookieFallback && (
                  <button
                    type="button"
                    onClick={onUseCookieFallback}
                    className="hover:text-slate-800 underline cursor-pointer"
                  >
                    Or paste sessionid cookie
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {step.stage === 'credentials' && (
        <form onSubmit={handleCredentialsSubmit} className="space-y-3">
          <div className="space-y-1.5">
            <label htmlFor="ig-login-username" className="block text-xs font-semibold text-slate-700">
              Instagram username, phone, or email
            </label>
            <input
              id="ig-login-username"
              type="text"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="@username"
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-500"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="ig-login-password" className="block text-xs font-semibold text-slate-700">
              Password
            </label>
            <div className="relative">
              <input
                id="ig-login-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter Instagram password"
                className="w-full pl-3.5 pr-10 py-2.5 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-500"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <p className="text-xs text-slate-500 leading-relaxed flex items-start gap-1.5">
            <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
            <span>
              Encrypted locally with Instagram&apos;s X25519 + AES-GCM key and sent only to Instagram. Your password is never stored.
            </span>
          </p>

          <button
            type="submit"
            disabled={isSubmitting || !username.trim() || !password}
            className="w-full py-2.5 px-4 rounded-xl brand-gradient text-white text-sm font-semibold hover:opacity-95 disabled:opacity-50 cursor-pointer transition-all"
          >
            {isSubmitting ? 'Signing in & Scanning Inbox...' : 'Sign in to Instagram'}
          </button>

          <div className="pt-0.5 text-center">
            <button
              type="button"
              onClick={() => {
                setErrorMsg(null);
                setInfoMsg(null);
                setStep({ stage: 'official' });
              }}
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              <ArrowLeft className="w-3 h-3" />
              <span>Back to Official Instagram Browser Login</span>
            </button>
          </div>
        </form>
      )}

      {step.stage === '2fa' && (
        <form onSubmit={handleTwoFactorSubmit} className="space-y-3">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
              <ShieldCheck className="w-4 h-4 text-rose-600" />
              <span>Two-Factor Authentication Required</span>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Signing in as <span className="font-mono font-semibold">{step.username}</span> · {step.methodLabel}
            </p>

            {step.totpOn && (
              <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs space-y-1">
                <div className="font-semibold flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                  <span>Enter code from your Authenticator App</span>
                </div>
                <p className="text-[11px] text-amber-800 leading-relaxed">
                  Your Instagram account uses an Authenticator App (Google Authenticator, Duo, Apple Keychain). Meta does not send an SMS when an Authenticator App is set up &mdash; open your authenticator app to get the current 6-digit code.
                </p>
              </div>
            )}

            {step.whatsappOn && (
              <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs space-y-1">
                <div className="font-semibold flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                  <span>Check your WhatsApp</span>
                </div>
                <p className="text-[11px] text-emerald-800 leading-relaxed">
                  Meta often routes 2FA security codes to your WhatsApp chats from the official &ldquo;Instagram&rdquo; account instead of standard SMS.
                </p>
              </div>
            )}

            {step.smsNotAllowedReason && (
              <p className="text-[11px] text-amber-700 leading-relaxed">
                SMS note: {step.smsNotAllowedReason}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={handleResend2faSms}
                className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-semibold text-slate-800 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
              >
                {step.smsOn ? 'Resend SMS Code' : 'Request SMS Fallback'}
              </button>
              {step.trustedNotificationOn && (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handlePollTrustedNotification}
                  className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-semibold text-slate-800 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
                >
                  Check App Approval
                </button>
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="ig-2fa-code" className="block text-xs font-semibold text-slate-700">
              {step.totpOn ? '6-digit Authenticator App code' : '6-to-8 digit verification or backup code'}
            </label>
            <input
              id="ig-2fa-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder={step.totpOn ? 'Enter 6-digit Authenticator code (e.g. 123456)' : '123456'}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white font-mono text-sm tracking-widest text-slate-900 focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-500"
            />
          </div>

          <div className="p-2.5 rounded-xl bg-slate-100/80 border border-slate-200/80 text-xs text-slate-700 space-y-1.5">
            <div className="font-semibold text-slate-800">Didn&apos;t receive any code?</div>
            <ul className="text-[11px] text-slate-600 list-disc list-inside space-y-1 leading-relaxed">
              <li><strong>Authenticator App:</strong> If you use Google Authenticator or Apple Keychain, open that app to view the 6-digit code. Meta does not send an SMS when Authenticator 2FA is active.</li>
              <li><strong>Instagram Mobile App:</strong> Open Instagram on your phone &mdash; you may see a popup asking &ldquo;Was this you?&rdquo; Tap <em>&ldquo;This Was Me&rdquo;</em>.</li>
              <li><strong>WhatsApp:</strong> Check your WhatsApp messages from &ldquo;Instagram&rdquo;.</li>
            </ul>
            {onUseCookieFallback && (
              <div className="pt-1.5 border-t border-slate-200">
                <button
                  type="button"
                  onClick={onUseCookieFallback}
                  className="font-semibold text-rose-600 hover:text-rose-700 underline cursor-pointer inline-flex items-center gap-1"
                >
                  <KeyRound className="w-3 h-3" />
                  <span>Bypass 2FA: Connect with sessionid cookie in 10s</span>
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={resetToCredentials}
              className="px-3 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back</span>
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !code.trim()}
              className="flex-1 py-2.5 px-4 rounded-xl brand-gradient text-white text-sm font-semibold hover:opacity-95 disabled:opacity-50 cursor-pointer"
            >
              {isSubmitting ? 'Verifying...' : 'Verify & Scan Inbox'}
            </button>
          </div>
        </form>
      )}

      {step.stage === 'challenge' && (
        <form onSubmit={handleChallengeSubmit} className="space-y-3">
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-900">
              <ShieldCheck className="w-4 h-4 text-amber-700" />
              <span>Instagram Security Checkpoint</span>
            </div>
            <p className="text-xs text-amber-800 leading-relaxed">{step.message}</p>
            <div className="flex flex-wrap items-center gap-2">
              {step.isLoginReview && (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => handleChallengeRequestCode('0')}
                  className="px-2.5 py-1.5 rounded-lg bg-white border border-amber-300 text-xs font-semibold text-amber-900 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
                >
                  Confirm &ldquo;This Was Me&rdquo;
                </button>
              )}
              {!step.isLoginReview && step.hasEmailOption && (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => handleChallengeRequestCode('1')}
                  className="px-2.5 py-1.5 rounded-lg bg-white border border-amber-300 text-xs font-semibold text-amber-900 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
                >
                  Send Email Code
                </button>
              )}
              {!step.isLoginReview && step.hasSmsOption && (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => handleChallengeRequestCode('0')}
                  className="px-2.5 py-1.5 rounded-lg bg-white border border-amber-300 text-xs font-semibold text-amber-900 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
                >
                  Send SMS Code
                </button>
              )}
            </div>
            <p className="text-[11px] text-amber-700 leading-relaxed">
              Note: If Meta restricts sending SMS/Email codes to this connection, open the Instagram mobile app on your phone and tap &ldquo;This Was Me&rdquo;, or use the sessionid cookie login below.
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="ig-challenge-code" className="block text-xs font-semibold text-slate-700">
              Security code
            </label>
            <input
              id="ig-challenge-code"
              type="text"
              inputMode="numeric"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="Enter 6-digit security code"
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white font-mono text-sm tracking-widest text-slate-900 focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-500"
            />
          </div>

          <div className="p-2.5 rounded-xl bg-slate-100/80 border border-slate-200/80 text-xs text-slate-700 space-y-1.5">
            <div className="font-semibold text-slate-800">Didn&apos;t receive any code via SMS or Email?</div>
            <ul className="text-[11px] text-slate-600 list-disc list-inside space-y-1 leading-relaxed">
              <li><strong>Open Instagram App:</strong> Open Instagram on your phone &mdash; you will likely see a prompt asking &ldquo;Did you just log in?&rdquo; Tap <em>&ldquo;This Was Me&rdquo;</em>.</li>
              <li><strong>Check Spam / Junk Folder:</strong> If Email was selected, check your email spam/junk folder for Instagram security emails.</li>
              <li><strong>Meta Anti-Bot Block:</strong> Meta frequently blocks SMS delivery to desktop web scripts. Use the sessionid cookie below to bypass this.</li>
            </ul>
            {onUseCookieFallback && (
              <div className="pt-1.5 border-t border-slate-200">
                <button
                  type="button"
                  onClick={onUseCookieFallback}
                  className="font-semibold text-rose-600 hover:text-rose-700 underline cursor-pointer inline-flex items-center gap-1"
                >
                  <KeyRound className="w-3 h-3" />
                  <span>Bypass Checkpoint: Connect with sessionid cookie in 10s</span>
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={resetToCredentials}
              className="px-3 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back</span>
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !code.trim()}
              className="flex-1 py-2.5 px-4 rounded-xl brand-gradient text-white text-sm font-semibold hover:opacity-95 disabled:opacity-50 cursor-pointer"
            >
              {isSubmitting ? 'Confirming...' : 'Submit Security Code'}
            </button>
          </div>
        </form>
      )}

      {infoMsg && (
        <div role="status" className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs leading-relaxed">
          {infoMsg}
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs leading-relaxed space-y-2">
          <p>{errorMsg}</p>
          {onUseCookieFallback && (
            <div className="pt-2 border-t border-rose-200/60">
              <button
                type="button"
                onClick={onUseCookieFallback}
                className="inline-flex items-center gap-1.5 font-semibold text-rose-900 hover:text-rose-950 underline cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>Switch to sessionid cookie login (Bypasses 2FA &amp; SMS)</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
