import { useMemo, useState } from 'react';
import { AlertTriangle, ExternalLink, Globe, RefreshCw, Search, Users } from 'lucide-react';
import type { AccountVault, FollowUser } from '../types/reel';
import { buildFollowCheck, evaluateFollowCheckStatus } from '../lib/followCheck';

interface FollowCheckViewProps {
  followers: FollowUser[];
  following: FollowUser[];
  meta?: AccountVault['followCheckMeta'];
  onRefresh?: () => void;
  onOpenPage?: () => void;
  isRefreshing?: boolean;
  error?: string | null;
}

type TabKey = 'notFollowingBack' | 'notFollowedBack' | 'mutuals';

export function FollowCheckView({
  followers,
  following,
  meta,
  onRefresh,
  onOpenPage,
  isRefreshing,
  error,
}: FollowCheckViewProps) {
  const [tab, setTab] = useState<TabKey>('notFollowingBack');
  const [query, setQuery] = useState('');

  const result = useMemo(() => buildFollowCheck(followers, following), [followers, following]);

  const list = useMemo(() => {
    if (!result) return [];
    const base = result[tab];
    const q = query.trim().toLowerCase();
    if (!q) return base;
    return base.filter((u) => u.username.toLowerCase().includes(q) || (u.fullName || '').toLowerCase().includes(q));
  }, [result, tab, query]);

  if (!result) {
    const partialLoaded = followers.length > 0 || following.length > 0;
    return (
      <section className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-10 text-center space-y-4">
        <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-rose-500 to-fuchsia-500 text-white flex items-center justify-center mx-auto">
          <Users className="w-5 h-5" />
        </div>
        <div className="space-y-1.5 max-w-md mx-auto">
          <h3 className="font-display font-extrabold text-slate-900 text-base">Follow check</h3>
          <p className="text-sm text-slate-600">
            {isRefreshing
              ? 'Loading your followers and following from Instagram...'
              : partialLoaded
              ? `Loaded ${followers.length.toLocaleString()} followers and ${following.length.toLocaleString()} following. Both lists are needed to compare.`
              : 'Need both followers and following lists. Sign in and run the check.'}
          </p>
        </div>
        {error && (
          <p className="max-w-md mx-auto text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3.5 py-2.5">
            {error}
          </p>
        )}
        {(onRefresh || onOpenPage) && (
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                disabled={isRefreshing}
                className="px-4 py-2.5 rounded-xl brand-gradient text-white text-xs font-semibold inline-flex items-center gap-2 hover:opacity-95 disabled:opacity-60 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                <span>{isRefreshing ? 'Checking...' : partialLoaded || error ? 'Retry follow check' : 'Run follow check'}</span>
              </button>
            )}
            {onOpenPage && (
              <button
                type="button"
                onClick={onOpenPage}
                disabled={isRefreshing}
                className="px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-60 cursor-pointer"
              >
                <Globe className="w-3.5 h-3.5 text-rose-500" />
                <span>Open Instagram page</span>
              </button>
            )}
          </div>
        )}
      </section>
    );
  }

  const tabs: Array<{ key: TabKey; label: string; count: number }> = [
    { key: 'notFollowingBack', label: 'Not following you back', count: result.notFollowingBack.length },
    { key: 'notFollowedBack', label: 'You do not follow back', count: result.notFollowedBack.length },
    { key: 'mutuals', label: 'Mutuals', count: result.mutuals.length },
  ];

  const status = evaluateFollowCheckStatus(
    followers.length,
    following.length,
    meta,
    Boolean(isRefreshing)
  );
  const showPreliminaryNote = Boolean(isRefreshing) || status.isIncomplete;

  return (
    <div className="space-y-4">
      <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-2xl bg-gradient-to-br from-rose-500 to-fuchsia-500 text-white flex items-center justify-center">
              <Users className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-display font-extrabold text-slate-900 text-base">Follow check</h3>
              <p className="text-[11px] text-slate-500">
                {followers.length.toLocaleString()}
                {meta?.expectedFollowers ? ` / ${meta.expectedFollowers.toLocaleString()}` : ''} followers ·{' '}
                {following.length.toLocaleString()}
                {meta?.expectedFollowing ? ` / ${meta.expectedFollowing.toLocaleString()}` : ''} following
              </p>
            </div>
          </div>
          {(onRefresh || onOpenPage) && (
            <div className="flex items-center gap-2">
              {onOpenPage && (
                <button
                  type="button"
                  onClick={onOpenPage}
                  disabled={isRefreshing}
                  className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Globe className="w-3.5 h-3.5 text-rose-500" />
                  <span>Open IG page</span>
                </button>
              )}
              {onRefresh && (
                <button
                  type="button"
                  onClick={onRefresh}
                  disabled={isRefreshing}
                  className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                >
                  {isRefreshing ? 'Checking...' : 'Refresh'}
                </button>
              )}
            </div>
          )}
        </div>

        {error && (
          <p className="mt-3 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3.5 py-2">
            {error}
          </p>
        )}

        {isRefreshing && (
          <div className="mt-3 flex items-start gap-2 text-xs text-sky-900 bg-sky-50 border border-sky-200 rounded-xl px-3.5 py-2.5">
            <RefreshCw className="w-4 h-4 shrink-0 mt-0.5 text-sky-600 animate-spin" />
            <span>
              Still loading your full followers &amp; following lists. Accounts may temporarily appear one-sided until both lists finish scanning.
            </span>
          </div>
        )}

        {!isRefreshing && status.partialReasons.length > 0 && (
          <div className="mt-3 flex items-start gap-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3.5 py-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
            <span>
              Partial list for {status.partialReasons.join(' and ')}. Some accounts may look like you do not follow them back until the full list finishes — tap Refresh or Open IG page to finish loading.
            </span>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {tabs.map((t) => {
            const active = tab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setTab(t.key)}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer transition-colors ${
                  active ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:text-slate-900'
                }`}
              >
                {t.label} ({t.count.toLocaleString()})
              </button>
            );
          })}
          {showPreliminaryNote && tab !== 'mutuals' && (
            <span className="text-[11px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded-full px-2.5 py-0.5">
              {isRefreshing ? 'Updating…' : 'Incomplete'}
            </span>
          )}
        </div>

        <div className="mt-3 relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search username"
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-rose-500/30"
          />
        </div>
      </section>

      <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        <ul className="divide-y divide-slate-50">
          {list.length === 0 && (
            <li className="px-4 py-6 text-center text-xs text-slate-500">No accounts in this list.</li>
          )}
          {list.map((u, idx) => (
            <li key={`${u.username}-${idx}`} className="flex items-center gap-3 px-4 py-3">
              {u.avatar ? (
                <img src={u.avatar} alt="" className="w-9 h-9 rounded-full object-cover shrink-0" />
              ) : (
                <div className="w-9 h-9 rounded-full bg-slate-100 text-slate-500 flex items-center justify-center text-xs font-bold shrink-0">
                  {u.username.replace(/^@/, '').slice(0, 1).toUpperCase()}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold text-slate-900 truncate">{u.username}</div>
                {u.fullName && <div className="text-[11px] text-slate-500 truncate">{u.fullName}</div>}
              </div>
              <a
                href={`https://www.instagram.com/${u.username.replace(/^@/, '')}/`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-slate-400 hover:text-rose-600 shrink-0"
                aria-label="Open profile"
              >
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
