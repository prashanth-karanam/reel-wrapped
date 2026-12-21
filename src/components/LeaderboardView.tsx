import { useLayoutEffect, useRef, type ReactNode } from 'react';
import {
  Search,
  Sparkles,
  ArrowRight,
  RefreshCw,
  ChevronDown,
  Loader2,
  Pause,
  CalendarDays,
  Clock,
  Info,
  Send,
  Smile,
  Zap,
  Eye,
  Heart,
  BatteryCharging,
} from 'lucide-react';
import type {
  ExportHighlights,
  FilterType,
  FriendDossier,
  GlobalStats,
  HighlightRangeSelection,
  SortField,
} from '../types/reel';
import { formatDateKey, formatHourLabel, formatNum, formatReactionTime } from '../lib/telemetry';
import { resolveHighlightRange } from '../lib/highlights';
import { friendNeedsDeepScan } from '../lib/directInboxParser';
import { AnimatedNumber } from './AnimatedNumber';
import { Avatar } from './Avatar';

interface LeaderboardViewProps {
  allFriends: FriendDossier[];
  filteredFriends: FriendDossier[];
  globalStats: GlobalStats;
  highlights: ExportHighlights;
  highlightRange: HighlightRangeSelection;
  highlightRangeBounds?: { minDate: string | null; maxDate: string | null };
  onHighlightRangeChange: (range: HighlightRangeSelection) => void;
  canScanWatchHistory?: boolean;
  isScanningWatch?: boolean;
  watchError?: string | null;
  onScanWatchHistory?: () => void;
  showBackgroundPrompt?: boolean;
  onAllowBackgroundUse?: () => void;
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

interface HighlightTile {
  key: string;
  label: string;
  icon: ReactNode;
  value: ReactNode;
  sub: string;
}

/**
 * FLIP animation for rank changes: rows slide smoothly from their old spot to
 * the new one. It runs only when the row order changes, measures layout
 * positions (offsetTop, so page scroll and running transforms never corrupt
 * them) and retargets a row mid-flight from its current visual position.
 * This stops the flicker during fast live-scan updates. Reduced motion is respected.
 */
function useLeaderboardFlip(friends: FriendDossier[]) {
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const prevTops = useRef(new Map<string, number>());
  const animations = useRef(new Map<string, Animation>());
  const orderKey = friends.map((f) => f.id).join('|');

  useLayoutEffect(() => {
    if (typeof window === 'undefined') return;
    const reduce =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const nextTops = new Map<string, number>();
    const moves: Array<{ id: string; el: HTMLDivElement; start: number }> = [];

    // Read every row first so reads and writes do not force extra layouts.
    for (const f of friends) {
      const el = rowRefs.current.get(f.id);
      if (!el) continue;
      const top = el.offsetTop;
      nextTops.set(f.id, top);
      const prev = prevTops.current.get(f.id);
      const running = animations.current.get(f.id);
      if (reduce || prev === undefined) continue;
      let currentOffset = 0;
      if (running) {
        try {
          const matrix = getComputedStyle(el).transform;
          if (matrix && matrix !== 'none') currentOffset = new DOMMatrixReadOnly(matrix).m42;
        } catch {
          currentOffset = 0;
        }
      }
      const start = prev - top + currentOffset;
      if (Math.abs(start) >= 0.5) moves.push({ id: f.id, el, start });
    }

    // Stop old animations before starting the new ones, so rows never stack motion.
    for (const anim of animations.current.values()) anim.cancel();
    animations.current.clear();

    for (const { id, el, start } of moves) {
      if (typeof el.animate !== 'function') continue;
      const anim = el.animate(
        [
          { transform: `translate3d(0, ${start}px, 0)` },
          { transform: 'translate3d(0, 0, 0)' },
        ],
        { duration: 420, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
      );
      animations.current.set(id, anim);
      anim.onfinish = () => {
        if (animations.current.get(id) === anim) animations.current.delete(id);
      };
    }
    prevTops.current = nextTops;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderKey]);

  return (id: string) => (el: HTMLDivElement | null) => {
    if (el) rowRefs.current.set(id, el);
    else {
      rowRefs.current.delete(id);
      animations.current.get(id)?.cancel();
      animations.current.delete(id);
    }
  };
}

export function LeaderboardView({
  allFriends,
  filteredFriends,
  globalStats,
  highlights,
  highlightRange,
  highlightRangeBounds,
  onHighlightRangeChange,
  canScanWatchHistory = false,
  isScanningWatch = false,
  watchError = null,
  onScanWatchHistory,
  showBackgroundPrompt = false,
  onAllowBackgroundUse,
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

  const setRowRef = useLeaderboardFlip(filteredFriends);
  const tiles: HighlightTile[] = [];
  const reaction = highlights.fastestReelReaction;
  const reply = highlights.fastestReelReply;
  const resolvedRange = resolveHighlightRange(highlightRange, Date.now(), highlightRangeBounds);
  const reelsReceived =
    highlights.reelsReceived ?? Math.max(0, highlights.totalReels - highlights.reelsSent);
  const reelsWatched = highlights.reelsWatched ?? 0;
  const watchAvailable = highlights.reelsWatched !== undefined;
  const emojiTypeCount = highlights.emojiStats.length;
  const rangeEmpty = resolvedRange.preset !== 'all' && highlights.totalReels === 0 && highlights.totalReactions === 0 && reelsWatched === 0;

  // Count tiles first: every headline total is visible at a glance.
  tiles.push({
    key: 'count-total',
    label: 'Reels exchanged',
    icon: <Send className="w-3.5 h-3.5 text-slate-500" />,
    value: <AnimatedNumber value={highlights.totalReels} />,
    sub: 'Across all chats in this range',
  });
  tiles.push({
    key: 'count-sent',
    label: 'Reels you sent',
    icon: <Send className="w-3.5 h-3.5 text-indigo-500" />,
    value: <AnimatedNumber value={highlights.reelsSent} />,
    sub: `${formatNum(reelsReceived)} received from friends`,
  });
  tiles.push({
    key: 'count-received',
    label: 'Reels received',
    icon: <ArrowRight className="w-3.5 h-3.5 text-rose-500" />,
    value: <AnimatedNumber value={reelsReceived} />,
    sub: 'Shared with you in chats',
  });
  tiles.push({
    key: 'count-reactions',
    label: 'Emoji reactions',
    icon: <Smile className="w-3.5 h-3.5 text-amber-500" />,
    value: <AnimatedNumber value={highlights.totalReactions} />,
    sub: `${formatNum(emojiTypeCount)} emoji type${emojiTypeCount === 1 ? '' : 's'}`,
  });
  tiles.push({
    key: 'count-watched',
    label: 'Reels watched',
    icon: <Eye className="w-3.5 h-3.5 text-sky-600" />,
    value: watchAvailable ? <AnimatedNumber value={reelsWatched} /> : '—',
    sub: watchAvailable
      ? 'From watch history'
      : 'Import a full export ZIP (Videos watched)',
  });
  if (highlights.reelsLiked !== undefined) {
    tiles.push({
      key: 'count-liked',
      label: 'Reels you liked',
      icon: <Heart className="w-3.5 h-3.5 text-rose-500" />,
      value: <AnimatedNumber value={highlights.reelsLiked} />,
      sub: 'From your likes',
    });
  }

  if (reaction || reply) {
    if (reaction) {
      const place = reaction.friendName && reaction.friendName !== reaction.actor ? ` · ${reaction.friendName}` : '';
      tiles.push({
        key: 'reaction',
        label: 'Fastest reaction to a Reel',
        icon: <Zap className="w-3.5 h-3.5 text-rose-500" />,
        value: formatReactionTime(reaction.seconds, reaction.granularitySeconds),
        sub: `${reaction.actor} reacted ${reaction.emoji} to your Reel${place}`,
      });
    } else if (reply) {
      const place = reply.friendName && reply.friendName !== reply.actor ? ` in ${reply.friendName}` : '';
      tiles.push({
        key: 'reply',
        label: 'Fastest reply to a Reel',
        icon: <Zap className="w-3.5 h-3.5 text-rose-500" />,
        value: formatReactionTime(reply.seconds, reply.granularitySeconds),
        sub: `${reply.actor} replied${place}`,
      });
    }
    if (reaction && reply) {
      tiles.push({
        key: 'reel-reply',
        label: 'Fastest reply to a Reel',
        icon: <Zap className="w-3.5 h-3.5 text-amber-500" />,
        value: formatReactionTime(reply.seconds, reply.granularitySeconds),
        sub: `${reply.actor} replied to a Reel${reply.friendName && reply.friendName !== reply.actor ? ` · ${reply.friendName}` : ''}`,
      });
    }
  }
  if (highlights.busiestReelHour) {
    tiles.push({
      key: 'busiest-hour',
      label: 'Busiest reel hour',
      icon: <Clock className="w-3.5 h-3.5 text-indigo-500" />,
      value: formatHourLabel(highlights.busiestReelHour.hour),
      sub: `${formatNum(highlights.busiestReelHour.count)} reels shared at this hour`,
    });
  }
  if (highlights.busiestReelDate) {
    tiles.push({
      key: 'busiest-date',
      label: 'Busiest reel day',
      icon: <CalendarDays className="w-3.5 h-3.5 text-indigo-500" />,
      value: formatDateKey(highlights.busiestReelDate.date),
      sub: `${formatNum(highlights.busiestReelDate.count)} reels shared on this day`,
    });
  }
  const topEmoji = highlights.emojiStats[0];
  if (topEmoji) {
    tiles.push({
      key: 'top-emoji',
      label: 'Top reacted emoji',
      icon: <Smile className="w-3.5 h-3.5 text-amber-500" />,
      value: (
        <>
          <span className="text-xl leading-none align-middle mr-1">{topEmoji.emoji}</span>
          <AnimatedNumber value={topEmoji.count} />
        </>
      ),
      sub: `${formatNum(highlights.totalReactions)} reactions in all chats`,
    });
  }
  if (highlights.topSendHour) {
    tiles.push({
      key: 'send-hour',
      label: 'Your top reel hour',
      icon: <Send className="w-3.5 h-3.5 text-emerald-600" />,
      value: formatHourLabel(highlights.topSendHour.hour),
      sub: `${formatNum(highlights.topSendHour.count)} reels sent by you`,
    });
  }

  return (
    <div className="space-y-6">
      {/* Android background usage prompt so long scans do not pause in the background. */}
      {showBackgroundPrompt && onAllowBackgroundUse && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-indigo-200 bg-indigo-50/70 px-4 py-3 text-[11px] sm:text-xs text-indigo-900 leading-relaxed">
          <BatteryCharging className="w-4 h-4 shrink-0 mt-0.5 text-indigo-600" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <p>
              <strong className="font-semibold">Allow background usage</strong> so long reel scans keep running while
              InstaOne is in the background or the screen is off.
            </p>
            <button
              type="button"
              onClick={onAllowBackgroundUse}
              className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold cursor-pointer"
            >
              Allow background use
            </button>
          </div>
        </div>
      )}

      {/* Wait note: live scans and large export ZIPs take time. */}
      <div className="flex items-start gap-2.5 rounded-2xl border border-amber-200/80 bg-amber-50/70 px-4 py-3 text-[11px] sm:text-xs text-amber-900 leading-relaxed">
        <Info className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
        <p>
          <strong className="font-semibold">Wait at least 1–2 minutes</strong> for the import or live scan to
          finish. Big export ZIPs (some are over 200 MB) read slowly on phones, and scan totals keep rising
          until the last chat is read. Let it finish for the most accurate result.
        </p>
      </div>

      {/* Summary KPI strip */}
      <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 pb-5 border-b border-slate-200">
          <div className="space-y-1">
            <p className="text-xs font-medium text-slate-500">
              Inbox Leaderboard · {allFriends.length} {allFriends.length === 1 ? 'thread' : 'threads'}
            </p>
            <h2 className="text-xl sm:text-2xl font-display font-extrabold text-slate-900 tracking-tight tabular-nums">
              <AnimatedNumber value={globalStats.totalReels} /> Reels Exchanged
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
              <AnimatedNumber value={globalStats.totalMessages} />
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Peak Streak</div>
            <div className="text-lg sm:text-xl font-mono font-bold text-slate-900 mt-0.5 tabular-nums">
              <AnimatedNumber
                value={globalStats.maxStreak}
                format={(n) => (n > 0 ? `${n} days` : '—')}
              />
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

      {tiles.length > 0 && (
        <section
          aria-label="Top highlights"
          className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2 flex-wrap min-w-0">
              <h3 className="text-sm font-display font-bold text-slate-900">Top highlights</h3>
              <span className="text-[11px] font-mono text-slate-400">· {resolvedRange.label}</span>
            </div>
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-xl self-start sm:self-auto">
              {([
                { preset: 'all', label: 'All time' },
                { preset: 'week', label: 'Past week' },
                { preset: 'month', label: 'Past month' },
                { preset: 'custom', label: 'Date range' },
              ] as const).map((opt) => {
                const active = highlightRange.preset === opt.preset;
                return (
                  <button
                    key={opt.preset}
                    type="button"
                    onClick={() =>
                      onHighlightRangeChange(
                        opt.preset === 'custom'
                          ? {
                              preset: 'custom',
                              from: highlightRange.from || highlightRangeBounds?.minDate || undefined,
                              to: highlightRange.to || highlightRangeBounds?.maxDate || undefined,
                            }
                          : { preset: opt.preset }
                      )
                    }
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer ${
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
          </div>

          {highlightRange.preset === 'custom' && (
            <div className="flex flex-wrap items-end gap-2.5 text-[11px] text-slate-600">
              <label className="flex flex-col gap-1">
                <span className="font-medium">From</span>
                <input
                  type="date"
                  value={highlightRange.from || ''}
                  min={highlightRangeBounds?.minDate || undefined}
                  max={highlightRange.to || highlightRangeBounds?.maxDate || undefined}
                  onChange={(e) =>
                    onHighlightRangeChange({ ...highlightRange, preset: 'custom', from: e.target.value })
                  }
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-rose-500/25"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-medium">To</span>
                <input
                  type="date"
                  value={highlightRange.to || ''}
                  min={highlightRange.from || highlightRangeBounds?.minDate || undefined}
                  max={highlightRangeBounds?.maxDate || undefined}
                  onChange={(e) =>
                    onHighlightRangeChange({ ...highlightRange, preset: 'custom', to: e.target.value })
                  }
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-rose-500/25"
                />
              </label>
              <button
                type="button"
                onClick={() => onHighlightRangeChange({ preset: 'all' })}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 cursor-pointer"
              >
                Clear
              </button>
            </div>
          )}

          {canScanWatchHistory && onScanWatchHistory && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isScanningWatch}
                onClick={onScanWatchHistory}
                className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-[11px] font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isScanningWatch ? 'animate-spin' : ''}`} />
                <span>{isScanningWatch ? 'Checking watch history…' : 'Check watch history'}</span>
              </button>
              <span className="text-[10px] text-slate-400">
                InstaOne tries Instagram's private Watch history screen with your signed-in session. If Instagram blocks it, import your export ZIP (Videos watched).
              </span>
            </div>
          )}
          {watchError && (
            <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              {watchError}
            </p>
          )}

          {rangeEmpty && (
            <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5">
              No activity found in this range. Pick a wider range or clear the dates.
            </p>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-3">
            {tiles.map((tile) => (
              <div
                key={tile.key}
                className="rounded-xl border border-slate-100 bg-slate-50/60 px-3.5 py-3 min-w-0"
              >
                <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                  {tile.icon}
                  <span className="truncate">{tile.label}</span>
                </div>
                <div className="mt-1 text-base sm:text-lg font-mono font-bold text-slate-900 tabular-nums truncate">
                  {tile.value}
                </div>
                <div className="text-[10px] text-slate-500 leading-snug mt-0.5 line-clamp-2" title={tile.sub}>
                  {tile.sub}
                </div>
              </div>
            ))}
          </div>

          {highlights.emojiStats.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[11px] font-medium text-slate-500">All emoji reaction counts</p>
              <div className="flex flex-wrap gap-1.5">
                {highlights.emojiStats.map((stat, idx) => (
                  <span
                    key={stat.emoji}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs tabular-nums ${
                      idx === 0
                        ? 'border-rose-200 bg-rose-50 text-rose-700 font-semibold'
                        : 'border-slate-200 bg-slate-50 text-slate-700'
                    }`}
                  >
                    <span className="text-sm leading-none">{stat.emoji}</span>
                    <span className="font-mono">{formatNum(stat.count)}</span>
                  </span>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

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
              <p className="text-sm sm:text-base font-display font-bold text-slate-900 tabular-nums">
                <AnimatedNumber value={globalStats.totalReels} /> reels scanned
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
          className="bg-white border border-slate-200 rounded-2xl divide-y divide-slate-100"
        >
          {filteredFriends.map((f) => {
            const isScanning = scanningFriendId === f.id;
            return (
              <div
                key={f.id}
                ref={setRowRef(f.id)}
                className="anim-row-in first:rounded-t-2xl last:rounded-b-2xl p-4 sm:p-5 hover:bg-slate-50/70 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-4"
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
                      <AnimatedNumber value={f.totalReels} />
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
