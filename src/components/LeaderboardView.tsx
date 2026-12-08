import { Search, Sparkles, ArrowRight, RefreshCw, ChevronDown, Loader2, Pause } from 'lucide-react';
import type { FilterType, FriendDossier, GlobalStats, SortField } from '../types/reel';
import { formatNum } from '../lib/telemetry';
import { friendNeedsDeepScan } from '../lib/directInboxParser';
import { Avatar } from './Avatar';

interface LeaderboardViewProps {
  allFriends: FriendDossier[];
  filteredFriends: FriendDossier[];
  globalStats: GlobalStats;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  activeFilter: FilterType;
  onFilterChange: (f: FilterType) => void;
  sortBy: SortField;
  onSortChange: (s: SortField) => void;
  onSelectFriend: (id: string) => void;
  onOpenWrappedStory: () => void;
  onScanMore?: (friend: FriendDossier) => Promise<void>;
  onPauseFriendScan?: () => void;
  scanningFriendId: string | null;
  /** Conversations already merged into this vault. */
  conversationsLoaded?: number;
  /** Total conversations Instagram returned for the inbox, when known. */
  totalConversations?: number;
  hasMoreThreads?: boolean;
  /** Auto/deep reel scan currently running. */
  isScanningReels?: boolean;
  /** Live status line for the active scan swarm. */
  scanStatusText?: string | null;
  /** Kicks off (or resumes) the reel history scan. */
  onScanMoreReels?: () => void;
  /** Pauses the active full inbox scan cleanly. */
  onPauseReelsScan?: () => void;
}

const FILTER_OPTIONS: Array<{ id: FilterType; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'peers', label: '1-on-1' },
  { id: 'groups', label: 'Groups' },
  { id: 'streak', label: 'Streaks' },
  { id: 'night', label: 'Night Owls' },
  { id: 'balanced', label: 'Balanced' },
];

export function LeaderboardView({
  allFriends,
  filteredFriends,
  globalStats,
  searchQuery,
  onSearchChange,
  activeFilter,
  onFilterChange,
  sortBy,
  onSortChange,
  onSelectFriend,
  onOpenWrappedStory,
  onScanMore,
  onPauseFriendScan,
  scanningFriendId,
  conversationsLoaded = 0,
  totalConversations,
  hasMoreThreads,
  isScanningReels = false,
  scanStatusText = null,
  onScanMoreReels,
  onPauseReelsScan,
}: LeaderboardViewProps) {
  const knownTotal = Math.max(totalConversations ?? 0, conversationsLoaded);
  const loadedPct =
    knownTotal > 0 ? Math.min(100, Math.round((conversationsLoaded / knownTotal) * 100)) : 0;
  const hasAnyOlderFriend = allFriends.some(friendNeedsDeepScan);
  const allLoaded =
    !isScanningReels && !scanningFriendId && hasMoreThreads === false && !hasAnyOlderFriend;
  const barPct = isScanningReels
    ? Math.max(15, Math.min(92, totalConversations ? loadedPct : 45))
    : allLoaded
      ? 100
      : Math.max(12, Math.min(92, totalConversations ? loadedPct : 45));

  return (
    <div className="space-y-6">
      {/* Summary KPI strip */}
      <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 pb-5 border-b border-slate-200">
          <div className="space-y-1">
            <p className="text-xs font-medium text-slate-500">
              Inbox Leaderboard · {allFriends.length} {allFriends.length === 1 ? 'thread' : 'threads'}
            </p>
            <h2 className="text-xl sm:text-2xl font-display font-extrabold text-slate-900 tracking-tight">
              {formatNum(globalStats.totalReels)} Reels Exchanged
            </h2>
          </div>

          <button
            type="button"
            onClick={onOpenWrappedStory}
            className="px-4 py-2.5 rounded-xl brand-gradient text-white text-sm font-semibold inline-flex items-center gap-2 hover:opacity-95 active:scale-[0.99] transition-all cursor-pointer whitespace-nowrap shrink-0 self-start md:self-auto"
          >
            <Sparkles className="w-4 h-4" />
            <span>Play 5-Slide Wrapped</span>
          </button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 pt-5">
          <div>
            <div className="text-xs text-slate-500">Messages Parsed</div>
            <div className="text-lg sm:text-xl font-mono font-bold text-slate-900 mt-0.5 tabular-nums">
              {formatNum(globalStats.totalMessages)}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Peak Streak</div>
            <div className="text-lg sm:text-xl font-mono font-bold text-slate-900 mt-0.5 tabular-nums">
              {globalStats.maxStreak > 0 ? `${globalStats.maxStreak} days` : '—'}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Peak Hour</div>
            <div className="text-lg sm:text-xl font-mono font-bold text-slate-900 mt-0.5 tabular-nums">
              {globalStats.peakHourLabel}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Top Hashtag</div>
            <div className="text-sm sm:text-lg lg:text-xl font-mono font-bold text-rose-600 mt-0.5 truncate">
              {globalStats.topHashtag || '—'}
            </div>
          </div>
        </div>
      </section>

      {/* Reel archive: keeps filling in automatically, with a manual nudge */}
      {onScanMoreReels && (
        <section
          data-tour="scan"
          aria-label="Reel scan status"
          className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3"
        >
          <div className="flex items-start justify-between gap-3 sm:gap-4">
            <div className="min-w-0 space-y-1">
              <p className="text-xs font-medium text-slate-500 flex items-center gap-2">
                <span>Reel archive</span>
                {(isScanningReels || Boolean(scanningFriendId)) && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-semibold">
                    <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-ping" />
                    Live
                  </span>
                )}
              </p>
              <p className="text-sm sm:text-base font-display font-bold text-slate-900">
                {formatNum(globalStats.totalReels)} reels scanned
              </p>
              <p className="text-[11px] sm:text-xs text-slate-500 leading-relaxed">
                {isScanningReels || Boolean(scanningFriendId)
                  ? scanStatusText ||
                    `Scanning your history now — ${conversationsLoaded}${knownTotal ? ` of ${knownTotal}` : ''} conversations in. Totals update live as each batch finishes.`
                  : allLoaded
                    ? 'Every reel across every scanned conversation is counted. Tap “Scan again” whenever you want a fresh check for new reels.'
                    : hasAnyOlderFriend
                    ? 'Conversations still have older history. Tap “Scan more reels” — updates stream live until the end of every chat.'
                    : 'Auto-scan paused. Tap “Scan more reels” to continue scanning — totals update live until every conversation reaches the end.'}
              </p>
            </div>

            {/* Always tappable after a run: a scan can stop early or grow stale,
                so the user can always ask for another pass. */}
            <button
              type="button"
              disabled={isScanningReels && !onPauseReelsScan}
              onClick={() => (isScanningReels ? onPauseReelsScan?.() : onScanMoreReels())}
              className="shrink-0 px-3.5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap transition-colors"
            >
              {isScanningReels ? (
                onPauseReelsScan ? (
                  <Pause className="w-3.5 h-3.5 text-rose-300" />
                ) : (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                )
              ) : allLoaded ? (
                <RefreshCw className="w-3.5 h-3.5 text-emerald-300" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
              <span>
                {isScanningReels ? (onPauseReelsScan ? 'Pause' : 'Scanning') : allLoaded ? 'Scan again' : 'Scan more reels'}
              </span>
            </button>
          </div>

          <div
            className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={knownTotal || 0}
            aria-valuenow={Math.min(conversationsLoaded, knownTotal)}
            aria-label="Conversations scanned"
          >
            <div
              className={`h-full brand-gradient ${isScanningReels ? 'animate-pulse transition-all duration-300' : 'transition-all duration-500'}`}
              style={{ width: `${barPct}%` }}
            />
          </div>
        </section>
      )}

      {/* Search, Segmented Filter & Sort Controls */}
      <section className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search friends, @creators, or #hashtags..."
            aria-label="Search friends, creators, or hashtags"
            className="w-full pl-10 pr-4 py-2 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500/25 focus:border-rose-500"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-xl overflow-x-auto">
            {FILTER_OPTIONS.map((opt) => {
              const active = activeFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onFilterChange(opt.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <label htmlFor="leaderboard-sort" className="sr-only">
            Sort leaderboard by
          </label>
          <select
            id="leaderboard-sort"
            value={sortBy}
            onChange={(e) => onSortChange(e.target.value as SortField)}
            className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-rose-500/25 cursor-pointer"
          >
            <option value="totalReels">Sort: Total Reels</option>
            <option value="streak">Sort: Longest Streak</option>
            <option value="nightScore">Sort: Night Owl %</option>
          </select>
        </div>
      </section>

      {/* Ranked Leaderboard List */}
      {filteredFriends.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-3">
          <p className="text-sm font-semibold text-slate-900">
            No conversations match your current filter.
          </p>
          <button
            type="button"
            onClick={() => {
              onSearchChange('');
              onFilterChange('all');
            }}
            className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 cursor-pointer"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <div
          data-tour="board"
          className="bg-white border border-slate-200 rounded-2xl divide-y divide-slate-100 overflow-hidden"
        >
          {filteredFriends.map((f) => {
            const isScanning = scanningFriendId === f.id;
            return (
              <div
                key={f.id}
                className="p-4 sm:p-5 hover:bg-slate-50/70 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-4"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <span className="w-7 text-center font-mono text-sm font-bold text-slate-400 shrink-0 tabular-nums">
                    #{f.rank}
                  </span>
                  <Avatar src={f.avatar} name={f.name} size="md" />
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <button
                        type="button"
                        onClick={() => onSelectFriend(f.id)}
                        className="text-sm sm:text-base font-display font-bold text-slate-900 hover:text-rose-600 transition-colors truncate text-left cursor-pointer"
                      >
                        {f.name}
                      </button>
                    </div>
                    <p className="text-xs text-slate-500 truncate">
                      {f.handle} · {f.primaryRole} · {f.streakLabel}
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-5 pl-10 sm:pl-0">
                  {/* Split Ratio Mini Bar */}
                  <div className="w-36 sm:w-44 space-y-1">
                    <div className="flex justify-between text-[11px] font-mono text-slate-600 tabular-nums">
                      <span>Them {f.friendRatio}%</span>
                      <span>You {f.youRatio}%</span>
                    </div>
                    <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden flex">
                      <div
                        className="h-full bg-rose-500"
                        style={{ width: `${f.friendRatio}%` }}
                      />
                      <div
                        className="h-full bg-indigo-600"
                        style={{ width: `${f.youRatio}%` }}
                      />
                    </div>
                  </div>

                  {/* Total Reels */}
                  <div className="text-right min-w-[76px]">
                    <div className="text-base font-mono font-bold text-slate-900 tabular-nums">
                      {formatNum(f.totalReels)}
                    </div>
                    <div className="text-[11px] text-slate-500">reels</div>
                  </div>

                  {/* Actions */}
                  <div className="flex items-center gap-2 shrink-0">
                    {(isScanning || friendNeedsDeepScan(f)) && onScanMore && (
                      <button
                        type="button"
                        disabled={isScanning && !onPauseFriendScan}
                        onClick={() => (isScanning ? onPauseFriendScan?.() : onScanMore(f))}
                        className={`px-3 py-2 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap ${
                          isScanning
                            ? 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100'
                            : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                        }`}
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
                        <span>{isScanning ? 'Pause' : 'Scan More'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onSelectFriend(f.id)}
                      className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
                    >
                      <span>Dossier</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
