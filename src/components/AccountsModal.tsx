import { useEffect, useState } from 'react';
import { ArrowLeft, Download, LogIn, Trash2, Upload, X } from 'lucide-react';
import type { AccountVault } from '../types/reel';
import { formatNum } from '../lib/telemetry';
import { InstagramLoginForm, type InstagramAuthSuccessPayload } from './InstagramLoginForm';

interface AccountsModalProps {
  isOpen: boolean;
  vaults: AccountVault[];
  activeAccountKey: string;
  onSwitchVault: (accountKey: string) => void;
  onDeleteVault: (accountKey: string) => Promise<void>;
  onPurgeAll: () => Promise<void>;
  onExportActiveJson: () => void;
  onTriggerImport: () => void;
  onInstagramLoginSuccess: (payload: InstagramAuthSuccessPayload) => Promise<void>;
  /** Open straight on the sign-in step (used by the session-expired prompt). */
  startInLogin?: boolean;
  onClose: () => void;
}

export function AccountsModal({
  isOpen,
  vaults,
  activeAccountKey,
  onSwitchVault,
  onDeleteVault,
  onPurgeAll,
  onExportActiveJson,
  onTriggerImport,
  onInstagramLoginSuccess,
  startInLogin = false,
  onClose,
}: AccountsModalProps) {
  const [showLogin, setShowLogin] = useState(false);

  useEffect(() => {
    if (isOpen) setShowLogin(startInLogin);
  }, [isOpen, startInLogin]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Local Vault & Accounts"
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-6 space-y-5 shadow-xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-3 border-b border-slate-200">
          <div>
            <h2 className="text-base font-display font-bold text-slate-900">
              {showLogin ? 'Sign in to Instagram' : 'Local IndexedDB Vaults'}
            </h2>
            <p className="text-xs text-slate-500">
              {showLogin
                ? 'Connect another Instagram account and scan its DM reels.'
                : 'Switch profiles, export JSON, or purge local storage.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setShowLogin(false);
              onClose();
            }}
            aria-label="Close accounts dialog"
            className="p-2 rounded-xl hover:bg-slate-100 text-slate-500 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {showLogin ? (
          <div className="space-y-4">
            <InstagramLoginForm
              compact
              onSuccess={async (payload) => {
                await onInstagramLoginSuccess(payload);
                setShowLogin(false);
                onClose();
              }}
              onUseCookieFallback={() => {
                setShowLogin(false);
                onClose();
                onTriggerImport();
              }}
            />
            <button
              type="button"
              onClick={() => setShowLogin(false)}
              className="w-full py-2 px-3 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Saved Vaults</span>
            </button>
          </div>
        ) : (
          <>
            {/* Saved Vaults List */}
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {vaults.length === 0 ? (
                <p className="text-xs text-slate-500 py-4 text-center">
                  No saved vaults in IndexedDB yet.
                </p>
              ) : (
                vaults.map((v) => {
                  const active = v.accountKey === activeAccountKey;
                  const totalReels = v.friends.reduce((sum, f) => sum + f.totalReels, 0);
                  return (
                    <div
                      key={v.accountKey}
                      className={`p-3 rounded-xl border flex items-center justify-between gap-3 ${
                        active ? 'border-slate-900 bg-slate-50' : 'border-slate-200 bg-white'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSwitchVault(v.accountKey);
                          onClose();
                        }}
                        className="text-left min-w-0 flex-1 cursor-pointer"
                      >
                        <div className="text-sm font-semibold text-slate-900 truncate">
                          {v.username}
                        </div>
                        <div className="text-xs text-slate-500 font-mono">
                          {v.friends.length} threads · {formatNum(totalReels)} reels · {v.source}
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => onDeleteVault(v.accountKey)}
                        aria-label={`Remove vault ${v.username}`}
                        className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {/* Actions */}
            <div className="space-y-2.5 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setShowLogin(true)}
                className="w-full py-2.5 px-3 rounded-xl brand-gradient text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer hover:opacity-95"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Sign in with Instagram</span>
              </button>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onTriggerImport();
                  }}
                  className="py-2.5 px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Import JSON / ZIP</span>
                </button>

                <button
                  type="button"
                  disabled={vaults.length === 0}
                  onClick={onExportActiveJson}
                  className="py-2.5 px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40 text-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export JSON</span>
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={async () => {
                await onPurgeAll();
                onClose();
              }}
              className="w-full py-2.5 px-4 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Purge All IndexedDB Vaults &amp; Reset</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
}
