import { useRef, useState } from 'react';
import { BarChart3, Eye, FileJson, Image as ImageIcon, KeyRound, Play, Upload } from 'lucide-react';
import { InstagramLoginForm, type InstagramAuthSuccessPayload } from './InstagramLoginForm';

interface WelcomeViewProps {
  onLoadDemo: () => void;
  onImportJsonFiles: (files: FileList, viewerName: string) => Promise<void>;
  onConnectSession: (sessionCookie: string) => Promise<void>;
  onInstagramLoginSuccess: (payload: InstagramAuthSuccessPayload) => Promise<void>;
  isBusy: boolean;
  errorMessage: string | null;
}

export function WelcomeView({
  onLoadDemo,
  onImportJsonFiles,
  onConnectSession,
  onInstagramLoginSuccess,
  isBusy,
  errorMessage,
}: WelcomeViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [viewerName, setViewerName] = useState('');
  const [sessionCookie, setSessionCookie] = useState('');
  const [connectTab, setConnectTab] = useState<'login' | 'cookie'>('login');
  const [isDragging, setIsDragging] = useState(false);

  const handleFilesChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      await onImportJsonFiles(files, viewerName);
      e.target.value = '';
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const files = e.dataTransfer.files;
    if (files && files.length > 0) {
      await onImportJsonFiles(files, viewerName);
    }
  };

  const handleSessionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionCookie.trim()) return;
    await onConnectSession(sessionCookie);
  };

  return (
    <div className="max-w-5xl mx-auto py-8 sm:py-12 space-y-10">
      {/* Hero section */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <div className="lg:col-span-7 space-y-5">
          <p className="text-xs font-medium text-rose-600 tracking-wide">
            Local-first Instagram DM analytics
          </p>
          <h1 className="text-3xl sm:text-5xl font-display font-extrabold tracking-tight text-slate-900 leading-[1.1] text-balance">
            See who actually runs your Instagram Reels inbox.
          </h1>
          <p className="text-base text-slate-600 leading-relaxed max-w-xl">
            Sign in with Instagram or import your official JSON export (<code className="font-mono text-sm text-slate-800">message_1.json</code>,{' '}
            <code className="font-mono text-sm text-slate-800">message_2.json</code>, and more). Multi-part threads merge automatically, UTF-8 mojibake emojis decode cleanly, and everything stays in local IndexedDB.
          </p>

          <div
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={`p-6 rounded-2xl border-2 border-dashed transition-all ${
              isDragging
                ? 'border-rose-500 bg-rose-50/70 scale-[1.01]'
                : 'border-slate-300 hover:border-slate-400 bg-slate-50/50'
            }`}
          >
            <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
              <div className="space-y-1 text-center sm:text-left">
                <div className="text-sm font-semibold text-slate-800">
                  {isDragging ? 'Drop Instagram export files here' : 'Drop your Instagram .ZIP or .JSON files here'}
                </div>
                <div className="text-xs text-slate-500">
                  Directly parses Meta export zip files or individual <code className="font-mono">message_*.json</code> files on-device.
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => fileInputRef.current?.click()}
                  className="px-4 py-2.5 rounded-xl brand-gradient text-white font-semibold text-xs shadow-xs hover:opacity-95 active:scale-[0.99] transition-all inline-flex items-center gap-2 cursor-pointer disabled:opacity-60 whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Choose ZIP or JSON</span>
                </button>

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={onLoadDemo}
                  className="px-4 py-2.5 rounded-xl bg-white border border-slate-300 text-slate-800 font-semibold text-xs hover:bg-slate-50 active:scale-[0.99] transition-all inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5 text-rose-600" />
                  <span>Explore Demo</span>
                </button>
              </div>
            </div>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json,.zip,application/zip"
            multiple
            onChange={handleFilesChange}
            className="hidden"
            aria-label="Select Instagram JSON or ZIP export files"
          />
        </div>

        {/* Right: Instagram Login & Session / Import Options */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl">
            <button
              type="button"
              onClick={() => setConnectTab('login')}
              className={`flex-1 py-2 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                connectTab === 'login' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Instagram Login
            </button>
            <button
              type="button"
              onClick={() => setConnectTab('cookie')}
              className={`flex-1 py-2 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                connectTab === 'cookie' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Cookie &amp; JSON Options
            </button>
          </div>

          {connectTab === 'login' ? (
            <InstagramLoginForm
              onSuccess={onInstagramLoginSuccess}
              onUseCookieFallback={() => setConnectTab('cookie')}
            />
          ) : (
            <div className="space-y-5">
              <div className="space-y-2">
                <label htmlFor="viewer-name-input" className="block text-xs font-semibold text-slate-700">
                  Your Instagram display name (optional)
                </label>
                <input
                  id="viewer-name-input"
                  type="text"
                  value={viewerName}
                  onChange={(e) => setViewerName(e.target.value)}
                  placeholder="Auto-detected across multi-file threads"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-500"
                />
                <p className="text-xs text-slate-500">
                  Only needed when importing a single 1-on-1 JSON file where your name isn&apos;t &ldquo;You&rdquo;.
                </p>
              </div>

              <form onSubmit={handleSessionSubmit} className="pt-4 border-t border-slate-200 space-y-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                  <KeyRound className="w-4 h-4 text-slate-500" />
                  <label htmlFor="sessionid-input">Connect via sessionid cookie</label>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 space-y-1.5">
                  <div className="font-semibold text-slate-800">How to get your sessionid in 10 seconds:</div>
                  <ol className="list-decimal list-inside text-[11px] space-y-1 leading-relaxed text-slate-600">
                    <li>Open <strong>instagram.com</strong> in your browser where you are already signed in.</li>
                    <li>Press <kbd className="font-mono bg-white px-1.5 py-0.5 border border-slate-300 rounded text-[10px]">F12</kbd> &rarr; open <strong>Application</strong> (or <strong>Storage</strong>) &rarr; <strong>Cookies</strong> &rarr; <code className="font-mono text-[10px]">instagram.com</code>.</li>
                    <li>Double-click the <strong>sessionid</strong> cookie value, copy it, and paste it below.</li>
                  </ol>
                  <p className="text-[11px] text-emerald-700 font-medium pt-0.5">
                    ✓ Bypasses passwords, SMS, 2FA, and checkpoint blocks completely.
                  </p>
                </div>

                <input
                  id="sessionid-input"
                  type="password"
                  value={sessionCookie}
                  onChange={(e) => setSessionCookie(e.target.value)}
                  placeholder="Paste sessionid cookie value (e.g. 123456789%3A...)"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-500"
                />
                <p className="text-xs text-slate-500 leading-relaxed">
                  Read-only <code className="font-mono">GET</code> requests through the local proxy. Kept in session memory only and never saved to disk.
                </p>
                <button
                  type="submit"
                  disabled={isBusy || !sessionCookie.trim()}
                  className="w-full py-2.5 px-4 rounded-xl bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 disabled:opacity-50 cursor-pointer transition-colors"
                >
                  {isBusy ? 'Scanning Inbox...' : 'Scan Live Inbox'}
                </button>
              </form>
            </div>
          )}

          {errorMessage && (
            <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs leading-relaxed">
              {errorMessage}
            </div>
          )}
        </div>
      </section>

      {/* Feature breakdown — flat clean hairline grid */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 pt-6 border-t border-slate-200">
        <div className="space-y-1.5">
          <h3 className="flex items-center gap-2 text-slate-900 font-display font-bold text-sm">
            <FileJson className="w-4 h-4 text-rose-600 shrink-0" />
            <span>Multi-File Thread Merge</span>
          </h3>
          <p className="text-sm text-slate-600 leading-relaxed">
            Combines <code className="font-mono text-xs">message_1.json</code> through <code className="font-mono text-xs">message_N.json</code> without duplicate counts.
          </p>
        </div>
        <div className="space-y-1.5">
          <h3 className="flex items-center gap-2 text-sm font-display font-bold text-slate-900">
            <BarChart3 className="w-4 h-4 text-rose-600 shrink-0" />
            <span>Honest Ratios &amp; Streaks</span>
          </h3>
          <p className="text-sm text-slate-600 leading-relaxed">
            Active and peak day streaks plus median reply speed calculated strictly from message timestamps.
          </p>
        </div>
        <div className="space-y-1.5">
          <h3 className="flex items-center gap-2 text-sm font-display font-bold text-slate-900">
            <Eye className="w-4 h-4 text-rose-600 shrink-0" />
            <span>Ghost Radar Viewer</span>
          </h3>
          <p className="text-sm text-slate-600 leading-relaxed">
            Browse shared reels and chat snippets per friend and inspect them inside the 9:16 spectator modal.
          </p>
        </div>
        <div className="space-y-1.5">
          <h3 className="flex items-center gap-2 text-sm font-display font-bold text-slate-900">
            <ImageIcon className="w-4 h-4 text-rose-600 shrink-0" />
            <span>1080×1920 PNG Export</span>
          </h3>
          <p className="text-sm text-slate-600 leading-relaxed">
            Render high-DPI Story cards across 6 themes directly on HTML5 Canvas for instant download.
          </p>
        </div>
      </section>
    </div>
  );
}
