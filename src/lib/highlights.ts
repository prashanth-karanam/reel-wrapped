import type {
  EmojiStat,
  ExportHighlights,
  FriendDossier,
  HighlightDayBucket,
  HighlightRangeSelection,
  HighlightTimeline,
  ReelReactionHighlight,
  ReelReplyHighlight,
  TimedReelReactionHighlight,
  TimedReelReplyHighlight,
  WatchHistoryRecord,
} from '../types/reel';
import { buildHighlightsFallback, formatDateKey, toLocalDateKey } from './telemetry';

export function createEmptyDayBucket(): HighlightDayBucket {
  return {
    reels: 0,
    sent: 0,
    reactions: 0,
    emojis: {},
    watched: 0,
    hours: new Array<number>(24).fill(0),
    sendHours: new Array<number>(24).fill(0),
    fastestReaction: null,
    fastestReply: null,
  };
}

function isFasterReaction(
  current: TimedReelReactionHighlight | null | undefined,
  candidate: TimedReelReactionHighlight
): boolean {
  if (!current) return true;
  if (candidate.seconds !== current.seconds) return candidate.seconds < current.seconds;
  return candidate.tsMs < current.tsMs;
}

function isFasterReply(
  current: TimedReelReplyHighlight | null | undefined,
  candidate: TimedReelReplyHighlight
): boolean {
  if (!current) return true;
  if (candidate.seconds !== current.seconds) return candidate.seconds < current.seconds;
  return candidate.tsMs < current.tsMs;
}

/** Adds one bucket into another, keeping the fastest reaction/reply. */
export function mergeDayBucket(target: HighlightDayBucket, source: HighlightDayBucket | undefined | null): void {
  if (!source) return;
  target.reels += Number.isFinite(source.reels) ? source.reels : 0;
  target.sent += Number.isFinite(source.sent) ? source.sent : 0;
  target.reactions += Number.isFinite(source.reactions) ? source.reactions : 0;
  target.watched += Number.isFinite(source.watched) ? source.watched : 0;
  for (let h = 0; h < 24; h++) {
    target.hours[h] = (target.hours[h] || 0) + (source.hours?.[h] || 0);
    target.sendHours[h] = (target.sendHours[h] || 0) + (source.sendHours?.[h] || 0);
  }
  for (const [emoji, count] of Object.entries(source.emojis || {})) {
    if (!emoji || !Number.isFinite(count) || count <= 0) continue;
    target.emojis[emoji] = (target.emojis[emoji] || 0) + count;
  }
  if (source.fastestReaction && isFasterReaction(target.fastestReaction, source.fastestReaction)) {
    target.fastestReaction = { ...source.fastestReaction };
  }
  if (source.fastestReply && isFasterReply(target.fastestReply, source.fastestReply)) {
    target.fastestReply = { ...source.fastestReply };
  }
}

/**
 * Builds per-day highlight buckets from friend rows. New imports and live
 * scans carry `highlightDays`; older vaults fall back to the saved per-day
 * reel counters so time ranges still work for reel counts.
 */
export function buildHighlightTimeline(
  friends: FriendDossier[],
  watchHistory?: WatchHistoryRecord | null
): HighlightTimeline {
  const days: Record<string, HighlightDayBucket> = {};
  let hasReactionDays = false;
  let hasFastestDays = false;

  const dayFor = (date: string): HighlightDayBucket => {
    if (!days[date]) days[date] = createEmptyDayBucket();
    return days[date];
  };

  for (const friend of friends || []) {
    if (!friend) continue;
    const friendDays = friend.highlightDays;
    if (friendDays && Object.keys(friendDays).length > 0) {
      for (const [date, bucket] of Object.entries(friendDays)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !bucket) continue;
        mergeDayBucket(dayFor(date), bucket);
        if ((bucket.reactions || 0) > 0 || Object.keys(bucket.emojis || {}).length > 0) {
          hasReactionDays = true;
        }
        if (bucket.fastestReaction || bucket.fastestReply) hasFastestDays = true;
      }
      continue;
    }

    // Older vaults: rebuild reel counts per day from the saved counters.
    for (const [date, count] of Object.entries(friend.reelDateCounts || {})) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !count) continue;
      dayFor(date).reels += count;
    }
    for (const [date, count] of Object.entries(friend.youDateCounts || {})) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !count) continue;
      dayFor(date).sent += count;
    }
    const hasDayCounts =
      Object.keys(friend.reelDateCounts || {}).length > 0 ||
      Object.keys(friend.youDateCounts || {}).length > 0;
    // Very old vaults only have one total with no dates: park it on the last
    // known day so "All time" still shows the correct totals.
    if (!hasDayCounts && (friend.totalReels || 0) > 0) {
      const fallbackDate = toLocalDateKey(Date.now());
      const bucket = dayFor(fallbackDate);
      bucket.reels += friend.totalReels || 0;
      bucket.sent += friend.youCount || 0;
    }
  }

  // Watch history days feed the "Reels watched" bucket.
  for (const [date, count] of Object.entries(watchHistory?.days || {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(count) || count <= 0) continue;
    dayFor(date).watched += count;
  }

  return { days, hasReactionDays, hasFastestDays };
}

export function getHighlightRangeBounds(timeline: HighlightTimeline): {
  minDate: string | null;
  maxDate: string | null;
} {
  const dates = Object.keys(timeline.days || {}).sort();
  return {
    minDate: dates[0] || null,
    maxDate: dates[dates.length - 1] || null,
  };
}

function isValidDateKey(value: string | undefined | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return (
    dt.getFullYear() === y &&
    dt.getMonth() === m - 1 &&
    dt.getDate() === d
  );
}

function shiftDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + deltaDays);
  return toLocalDateKey(dt.getTime());
}

export interface ResolvedHighlightRange {
  from: string | null;
  to: string | null;
  label: string;
  preset: HighlightRangeSelection['preset'];
}

export function resolveHighlightRange(
  selection: HighlightRangeSelection | undefined | null,
  nowMs: number = Date.now(),
  bounds?: { minDate: string | null; maxDate: string | null }
): ResolvedHighlightRange {
  const preset = selection?.preset || 'all';
  const today = toLocalDateKey(nowMs);

  if (preset === 'week') {
    return {
      preset,
      from: shiftDateKey(today, -6),
      to: today,
      label: 'Past week',
    };
  }
  if (preset === 'month') {
    return {
      preset,
      from: shiftDateKey(today, -29),
      to: today,
      label: 'Past month',
    };
  }
  if (preset === 'custom') {
    let from = isValidDateKey(selection?.from) ? selection!.from! : null;
    let to = isValidDateKey(selection?.to) ? selection!.to! : null;
    if (!from && !to) {
      return {
        preset,
        from: null,
        to: null,
        label: 'All time',
      };
    }
    if (from && !to) to = from;
    if (!from && to) from = to;
    if (from && to && from > to) {
      const tmp = from;
      from = to;
      to = tmp;
    }
    const fromLabel = formatDateKey(from);
    const toLabel = formatDateKey(to);
    return {
      preset,
      from,
      to,
      label: from === to ? fromLabel : `${fromLabel} – ${toLabel}`,
    };
  }

  return {
    preset: 'all',
    from: bounds?.minDate ?? null,
    to: bounds?.maxDate ?? null,
    label: 'All time',
  };
}

function foldEmojiStats(emojiMap: Record<string, number>): { emojiStats: EmojiStat[]; totalReactions: number } {
  const totalReactions = Object.values(emojiMap).reduce((sum, n) => sum + n, 0);
  const emojiStats = Object.entries(emojiMap)
    .filter(([emoji, count]) => Boolean(emoji) && Number.isFinite(count) && count > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 120)
    .map(([emoji, count]) => ({ emoji, count }));
  return { emojiStats, totalReactions };
}

function topHourEntry(hours: number[]): { hour: number; count: number } | null {
  let bestHour = -1;
  let bestCount = 0;
  for (let h = 0; h < 24; h++) {
    if ((hours[h] || 0) > bestCount) {
      bestHour = h;
      bestCount = hours[h];
    }
  }
  return bestHour >= 0 ? { hour: bestHour, count: bestCount } : null;
}

function topDateEntry(counter: Record<string, number>): { date: string; count: number } | null {
  let bestDate = '';
  let bestCount = 0;
  for (const [date, count] of Object.entries(counter)) {
    if (count > bestCount || (count === bestCount && bestDate !== '' && date < bestDate)) {
      bestDate = date;
      bestCount = count;
    }
  }
  return bestCount > 0 ? { date: bestDate, count: bestCount } : null;
}

function countWatchedInRange(
  watchHistory: WatchHistoryRecord | null | undefined,
  from: string | null,
  to: string | null,
  allTime: boolean
): number {
  if (!watchHistory) return 0;
  const days = watchHistory.days || {};
  const entries = Object.entries(days);
  if (entries.length === 0) {
    return allTime ? Math.max(0, watchHistory.reelsWatched || 0) : 0;
  }
  let sum = 0;
  for (const [date, count] of entries) {
    if (!Number.isFinite(count) || count <= 0) continue;
    if (from && date < from) continue;
    if (to && date > to) continue;
    sum += count;
  }
  return sum;
}

/**
 * Computes the Top highlights panel for the selected time range.
 * - All time with reaction-day data uses the day timeline (full emoji counts).
 * - All time on old vaults falls back to the saved friend rows.
 * - Week / month / custom ranges sum only the day buckets inside the range.
 */
export function computeHighlightsForRange(
  friends: FriendDossier[],
  timeline: HighlightTimeline,
  watchHistory: WatchHistoryRecord | null | undefined,
  selection: HighlightRangeSelection | undefined | null,
  likedReelsCount: number = 0,
  nowMs: number = Date.now()
): ExportHighlights {
  const bounds = getHighlightRangeBounds(timeline);
  const range = resolveHighlightRange(selection, nowMs, bounds);
  const allTime = range.preset === 'all' || (!range.from && !range.to);
  const inRange = (date: string): boolean =>
    (!range.from || date >= range.from) && (!range.to || date <= range.to);

  const dayEntries = Object.entries(timeline.days || {}).filter(([date]) => inRange(date));

  // Keep the saved friend-row aggregation for all-time vaults that have no
  // per-day reaction data (old live vaults, prebuilt demo vaults).
  if (allTime && !timeline.hasReactionDays) {
    const fb = buildHighlightsFallback(friends);
    return {
      ...fb,
      reelsReceived: Math.max(0, fb.totalReels - fb.reelsSent),
      reelsWatched: countWatchedInRange(watchHistory, range.from, range.to, true),
      reelsLiked: likedReelsCount > 0 ? likedReelsCount : undefined,
    };
  }

  let totalReels = 0;
  let reelsSent = 0;
  const emojiMap: Record<string, number> = {};
  const hours = new Array<number>(24).fill(0);
  const sendHours = new Array<number>(24).fill(0);
  const dateMap: Record<string, number> = {};
  const sendDateMap: Record<string, number> = {};
  let fastestReaction: ReelReactionHighlight | null = null;
  let fastestReply: ReelReplyHighlight | null = null;

  for (const [date, bucket] of dayEntries) {
    totalReels += bucket.reels || 0;
    reelsSent += bucket.sent || 0;
    if ((bucket.reels || 0) > 0) dateMap[date] = (dateMap[date] || 0) + bucket.reels;
    if ((bucket.sent || 0) > 0) sendDateMap[date] = (sendDateMap[date] || 0) + bucket.sent;
    for (let h = 0; h < 24; h++) {
      hours[h] += bucket.hours?.[h] || 0;
      sendHours[h] += bucket.sendHours?.[h] || 0;
    }
    for (const [emoji, count] of Object.entries(bucket.emojis || {})) {
      if (!emoji || !Number.isFinite(count) || count <= 0) continue;
      emojiMap[emoji] = (emojiMap[emoji] || 0) + count;
    }
    if (bucket.fastestReaction) {
      const fr = bucket.fastestReaction;
      const frDate = toLocalDateKey(fr.tsMs);
      if (
        inRange(frDate) &&
        (!fastestReaction || fr.seconds < fastestReaction.seconds)
      ) {
        const { tsMs: _ts, ...clean } = fr;
        fastestReaction = clean;
      }
    }
    if (bucket.fastestReply) {
      const fp = bucket.fastestReply;
      const fpDate = toLocalDateKey(fp.tsMs);
      if (inRange(fpDate) && (!fastestReply || fp.seconds < fastestReply.seconds)) {
        const { tsMs: _ts, ...clean } = fp;
        fastestReply = clean;
      }
    }
  }

  let { emojiStats, totalReactions } = foldEmojiStats(emojiMap);
  let busiestReelHour = topHourEntry(hours);
  let topSendHour = topHourEntry(sendHours);
  let busiestReelDate = topDateEntry(dateMap);
  let topSendDate = topDateEntry(sendDateMap);

  // If a range has no per-day buckets at all, keep the saved all-time base
  // only for "all time" (handled above); for a range with no matching data
  // return a clean zeroed panel so the UI can show "No data in this range".
  const rangeHasReelData = totalReels > 0 || totalReactions > 0;
  if (!rangeHasReelData && dayEntries.length === 0) {
    emojiStats = [];
    totalReactions = 0;
    busiestReelHour = null;
    topSendHour = null;
    busiestReelDate = null;
    topSendDate = null;
  }

  const reelsWatched = countWatchedInRange(watchHistory, range.from, range.to, allTime);

  return {
    emojiStats,
    totalReactions,
    fastestReelReaction: fastestReaction,
    fastestReelReply: fastestReply,
    busiestReelHour,
    busiestReelDate,
    topSendHour,
    topSendDate,
    totalReels,
    reelsSent,
    reelsReceived: Math.max(0, totalReels - reelsSent),
    reelsWatched,
    reelsLiked: allTime && likedReelsCount > 0 ? likedReelsCount : undefined,
  };
}
