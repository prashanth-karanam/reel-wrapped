import { useEffect, useState } from 'react';
import { Check, Copy, Download, ExternalLink, Loader2, Sparkles, X } from 'lucide-react';
import type { UpdateInfo } from '../lib/update';
import { APP_NAME, APP_VERSION_NAME } from '../version';

interface UpdateNoticeProps {
  info: UpdateInfo | null;
  /** Popup was closed for this launch; a small update bubble stays visible. */
  dismissed: boolean;
  onDismiss: () => void;
  onOpenBubble: () => void;
}

interface UpdateProgressState {
  status: 'idle' | 'downloading' | 'permission_required' | 'installing' | 'error';
  progress: number;
  message?: string;
}

function openDirectApkUrl(url: string): void {
  const bridge = (window as any)?.AndroidReelWrapped;
  if (bridge?.openExternalUrl) {
    try {
      bridge.openExternalUrl(url);
      return;
    } catch {
      // fall through
    }
  }
  const win = window.open(url, '_blank', 'noopener,noreferrer');
  if (!win) {
    window.location.href = url;
  }
}

/**
 * In-app update popup. Appears as soon as the GitHub update manifest reports
 * a higher version than this build and downloads + triggers install on Android.
 */
export function UpdateNotice({ info, dismissed, onDismiss, onOpenBubble }: UpdateNoticeProps) {
  const [copied, setCopied] = useState(false);
  const [installState, setInstallState] = useState<UpdateProgressState>({
    status: 'idle',
    progress: 0,
  });

  const canAutoInstall = Boolean((window as any)?.AndroidReelWrapped?.downloadAndInstallUpdate);

  useEffect(() => {
    setInstallState({ status: 'idle', progress: 0 });
  }, [info?.versionCode]);

  useEffect(() => {
    const w = window as any;
    w.__onAndroidUpdateProgress = (payloadJson: string) => {
      try {
        const parsed = JSON.parse(payloadJson || '{}');
        setInstallState({
          status: parsed.status || 'idle',
          progress: Number(parsed.progress || 0),
          message: parsed.message ? String(parsed.message) : undefined,
        });
      } catch {
        // ignore malformed progress
      }
    };
    return () => {
      delete w.__onAndroidUpdateProgress;
    };
  }, []);

  if (!info) return null;

  if (dismissed) {
    return (
      <button
        type="button"
        onClick={onOpenBubble}
        className="anim-toast fixed bottom-24 md:bottom-6 right-4 sm:right-6 z-[65] inline-flex items-center gap-2 px-3.5 py-2.5 rounded-full bg-slate-900 text-white text-xs font-semibold shadow-xl ring-1 ring-white/10 hover:bg-slate-800 active:scale-95 transition-all cursor-pointer"
      >
        <Sparkles className="w-3.5 h-3.5 text-rose-300" />
        <span>Update to v{info.versionName}</span>
      </button>
    );
  }

  const startInstall = () => {
    const bridge = (window as any)?.AndroidReelWrapped;
    if (bridge?.downloadAndInstallUpdate) {
      setInstallState({ status: 'downloading', progress: 0, message: 'Starting download...' });
      try {
        bridge.downloadAndInstallUpdate(info.url);
        return;
      } catch {
        // fall through to browser link
      }
    }
    openDirectApkUrl(info.url);
    onDismiss();
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(info.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const isBusy = installState.status === 'downloading';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="update-title"
      className="anim-fade fixed inset-0 z-[70] bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="anim-pop w-full max-w-sm bg-white border border-slate-200 rounded-2xl p-5 space-y-4 shadow-2xl">
        <div className="flex items-start gap-3">
          <span className="w-10 h-10 rounded-xl brand-gradient text-white flex items-center justify-center shrink-0">
            <Sparkles className="w-5 h-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 id="update-title" className="text-base font-display font-bold text-slate-900">
              Update available
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed mt-1">{info.message}</p>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Close update notice"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs text-slate-600 space-y-1">
          <div className="flex justify-between font-mono">
            <span className="text-slate-500">Installed</span>
            <span className="text-slate-800">v{APP_VERSION_NAME}</span>
          </div>
          <div className="flex justify-between font-mono">
            <span className="text-slate-500">Latest</span>
            <span className="text-rose-600 font-bold">v{info.versionName}</span>
          </div>
        </div>

        {info.notes.length > 0 && (
          <ul className="space-y-1 text-xs text-slate-600 leading-relaxed">
            {info.notes.slice(0, 5).map((note, i) => (
              <li key={i} className="flex gap-1.5">
                <span className="text-rose-500">•</span>
                <span>{note}</span>
              </li>
            ))}
          </ul>
        )}

        {installState.status !== 'idle' && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-800">
              <span>{installState.message || 'Preparing update...'}</span>
              {installState.status === 'downloading' && (
                <span className="font-mono text-rose-600">{installState.progress}%</span>
              )}
            </div>
            {installState.status === 'downloading' && (
              <div className="h-1.5 w-full rounded-full bg-slate-200 overflow-hidden">
                <div
                  className="h-full brand-gradient transition-all duration-150"
                  style={{ width: `${Math.max(4, installState.progress)}%` }}
                />
              </div>
            )}
          </div>
        )}

        <div className="rounded-xl bg-slate-50 border border-slate-200 p-2.5 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-600">Direct APK link</span>
            <button
              type="button"
              onClick={() => void copyLink()}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              {copied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
          <a
            href={info.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              if ((window as any)?.AndroidReelWrapped?.openExternalUrl) {
                e.preventDefault();
                openDirectApkUrl(info.url);
              }
            }}
            className="flex items-center gap-1.5 text-[11px] font-mono text-rose-600 hover:underline break-all"
          >
            <span className="truncate">{info.url}</span>
            <ExternalLink className="w-3 h-3 shrink-0" />
          </a>
        </div>

        <div className="space-y-2">
          <button
            type="button"
            disabled={isBusy}
            onClick={startInstall}
            className="w-full py-2.5 px-4 rounded-xl brand-gradient text-white text-sm font-semibold inline-flex items-center justify-center gap-2 hover:opacity-95 active:scale-[0.99] disabled:opacity-60 transition-all cursor-pointer"
          >
            {isBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            <span>
              {isBusy
                ? `Downloading (${installState.progress}%)...`
                : canAutoInstall
                ? `Update & install v${info.versionName}`
                : `Download ${APP_NAME} v${info.versionName} APK`}
            </span>
          </button>
          <button
            type="button"
            onClick={onDismiss}
            className="w-full py-2.5 px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
          >
            Later
          </button>
        </div>
      </div>
    </div>
  );
}
