import type {
  ExportHighlights,
  FriendDossier,
  GlobalStats,
  ReelReactionHighlight,
  ReelReplyHighlight,
} from '../types/reel';

export interface StreakStats {
  activeStreak: number;
  bestStreak: number;
  displayStreak: number;
  streakLabel: string;
}

export function toLocalDateKey(tsMs: number): string {
  const d = new Date(tsMs);
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

export function formatNum(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '0';
  return new Intl.NumberFormat('en-US').format(n);
}

export function computeRatio(friendCount: number, total: number): { friendRatio: number; youRatio: number } {
  if (!Number.isFinite(total) || total <= 0) {
    return { friendRatio: 50, youRatio: 50 };
  }
  const clampedFriend = Math.max(0, Math.min(total, friendCount));
  const friendRatio = Math.round((clampedFriend / total) * 100);
  return {
    friendRatio,
    youRatio: 100 - friendRatio,
  };
}

export function computeStreakStats(epochDaysInput: Iterable<number>, nowMs: number = Date.now()): StreakStats {
  const uniqueSorted = Array.from(new Set(Array.from(epochDaysInput).filter((d) => Number.isFinite(d)))).sort(
    (a, b) => a - b
  );

  if (uniqueSorted.length === 0) {
    return {
      activeStreak: 0,
      bestStreak: 0,
      displayStreak: 0,
      streakLabel: 'No streak yet',
    };
  }

  let bestStreak = 1;
  let curStreak = 1;
  for (let i = 1; i < uniqueSorted.length; i++) {
    if (uniqueSorted[i] - uniqueSorted[i - 1] === 1) {
      curStreak++;
      if (curStreak > bestStreak) bestStreak = curStreak;
    } else {
      curStreak = 1;
    }
  }

  const todayEpoch = Math.floor(nowMs / 86400000);
  const lastDay = uniqueSorted[uniqueSorted.length - 1];
  let activeStreak = 0;

  if (todayEpoch - lastDay <= 2) {
    activeStreak = 1;
    for (let i = uniqueSorted.length - 1; i > 0; i--) {
      if (uniqueSorted[i] - uniqueSorted[i - 1] === 1) {
        activeStreak++;
      } else {
        break;
      }
    }
  }

  const displayStreak = activeStreak > 0 ? activeStreak : bestStreak;
  const streakLabel =
    activeStreak > 0 ? `${activeStreak}d active streak` : `${bestStreak}d peak streak`;

  return {
    activeStreak,
    bestStreak,
    displayStreak,
    streakLabel,
  };
}

export function computeNightScore(hourlyHistogram: number[], totalReels: number): number {
  if (!totalReels || totalReels <= 0 || hourlyHistogram.length < 24) return 0;
  const nightReels =
    (hourlyHistogram[0] || 0) +
    (hourlyHistogram[1] || 0) +
    (hourlyHistogram[2] || 0) +
    (hourlyHistogram[3] || 0) +
    (hourlyHistogram[4] || 0) +
    (hourlyHistogram[23] || 0);
  return Math.min(100, Math.max(0, Math.round((nightReels / totalReels) * 100)));
}

export interface TurnTimestamp {
  isMe: boolean;
  timestampMs: number;
}

export function computeResponseReflex(
  turnsInput: TurnTimestamp[]
): { medianSeconds: number; label: string } | null {
  const sorted = turnsInput
    .filter((t) => Number.isFinite(t.timestampMs) && t.timestampMs > 0)
    .sort((a, b) => a.timestampMs - b.timestampMs);

  const deltasSec: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].isMe !== sorted[i - 1].isMe) {
      const dtSec = (sorted[i].timestampMs - sorted[i - 1].timestampMs) / 1000;
      if (dtSec >= 3 && dtSec <= 43200) {
        deltasSec.push(dtSec);
      }
    }
  }

  if (deltasSec.length === 0) return null;
  deltasSec.sort((a, b) => a - b);
  const medianSeconds = Math.round(deltasSec[Math.floor(deltasSec.length / 2)]);

  if (medianSeconds < 60) {
    return { medianSeconds, label: `${medianSeconds}s median reply` };
  }
  if (medianSeconds < 3600) {
    return { medianSeconds, label: `${Math.round(medianSeconds / 60)}m median reply` };
  }
  return { medianSeconds, label: `${(medianSeconds / 3600).toFixed(1)}h median reply` };
}

export function classifyArchetype(
  friendName: string,
  friendRatio: number,
  nightScore: number,
  streak: number,
  isGroup: boolean
): { statusTag: string; primaryRole: string } {
  const first = (friendName.split(/\s+/)[0] || 'Friend').toUpperCase();
  if (isGroup) {
    return { statusTag: 'GROUP', primaryRole: 'Group Reel Forum' };
  }
  if (nightScore >= 40 && streak >= 14) {
    return { statusTag: 'NIGHT OWL', primaryRole: '3 AM Doomscroll Duo' };
  }
  if (friendRatio >= 65) {
    return { statusTag: 'HIGH VOLUME', primaryRole: `${first} Carries the Feed` };
  }
  if (friendRatio <= 35) {
    return { statusTag: 'CURATOR', primaryRole: 'You Carry the Feed' };
  }
  if (friendRatio >= 44 && friendRatio <= 56) {
    return { statusTag: 'BALANCED', primaryRole: 'Balanced Reel Syndicate' };
  }
  if (streak >= 10) {
    return { statusTag: 'STREAK', primaryRole: 'Daily Reel Ritual' };
  }
  return { statusTag: 'ACTIVE', primaryRole: 'Active Reel Exchange' };
}

export function formatHourLabel(hour24: number): string {
  const h = ((hour24 % 24) + 24) % 24;
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${String(h12).padStart(2, '0')}:00 ${ampm}`;
}

/** Compact duration for reel reaction/reply times: "45s", "2m 10s", "1h 5m", "2d". */
export function formatReactionTime(
  seconds: number | null | undefined,
  granularitySeconds = 1
): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return '—';
  }
  if (seconds < 1) {
    return granularitySeconds >= 60 ? 'under 1 min' : 'under 1s';
  }
  if (seconds < 59.5) return `${Math.round(seconds)}s`;
  if (seconds < 3600) {
    const mins = Math.floor(seconds / 60);
    const secs = Math.round(seconds - mins * 60);
    if (secs >= 60) return `${mins + 1}m`;
    return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  }
  if (seconds < 86400) {
    const hours = Math.floor(seconds / 3600);
    const mins = Math.round((seconds - hours * 3600) / 60);
    if (mins >= 60) return `${hours + 1}h`;
    return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  }
  return `${Math.round(seconds / 86400)}d`;
}

/** "2026-12-08" -> "Dec 8, 2026" without timezone shifts. */
export function formatDateKey(dateKey: string | null | undefined): string {
  if (!dateKey) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!m) return dateKey;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(date.getTime())) return dateKey;
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/**
 * Builds the highlights panel from saved friend rows alone. Used for vaults
 * saved before highlights existed, and for the small prebuilt demo vaults.
 */
export function buildHighlightsFallback(friends: FriendDossier[]): ExportHighlights {
  const emojiMap: Record<string, number> = {};
  const hours = new Array<number>(24).fill(0);
  const sendHours = new Array<number>(24).fill(0);
  const dateMap: Record<string, number> = {};
  const sendDateMap: Record<string, number> = {};
  let totalReels = 0;
  let reelsSent = 0;
  let fastestReply: ReelReplyHighlight | null = null;
  let fastestReaction: ReelReactionHighlight | null = null;

  for (const f of friends) {
    totalReels += f.totalReels || 0;
    reelsSent += f.youCount || 0;
    for (let i = 0; i < 24; i++) {
      hours[i] += f.hourlyHistogram?.[i] || 0;
      sendHours[i] += f.youHourlyHistogram?.[i] || 0;
    }
    for (const [date, count] of Object.entries(f.reelDateCounts || {})) {
      dateMap[date] = (dateMap[date] || 0) + (count || 0);
    }
    for (const [date, count] of Object.entries(f.youDateCounts || {})) {
      sendDateMap[date] = (sendDateMap[date] || 0) + (count || 0);
    }
    for (const r of f.reactions || []) {
      if (!r?.emoji) continue;
      emojiMap[r.emoji] = (emojiMap[r.emoji] || 0) + (r.count || 0);
    }
    if (
      typeof f.fastestReelReplySeconds === 'number' &&
      (fastestReply === null || f.fastestReelReplySeconds < fastestReply.seconds)
    ) {
      fastestReply = {
        seconds: f.fastestReelReplySeconds,
        granularitySeconds: 1,
        actor: f.name,
        friendName: f.name,
      };
    }
    if (
      typeof f.fastestReelReactionSeconds === 'number' &&
      (fastestReaction === null || f.fastestReelReactionSeconds < fastestReaction.seconds)
    ) {
      fastestReaction = {
        seconds: f.fastestReelReactionSeconds,
        granularitySeconds: 1,
        emoji: f.reactions?.[0]?.emoji || '\u2764\uFE0F',
        actor: f.name,
        friendName: f.name,
      };
    }
  }

  const totalReactions = Object.values(emojiMap).reduce((sum, n) => sum + n, 0);
  const emojiStats = Object.entries(emojiMap)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 80)
    .map(([emoji, count]) => ({ emoji, count }));

  let busiestReelHour: { hour: number; count: number } | null = null;
  let topSendHour: { hour: number; count: number } | null = null;
  for (let h = 0; h < 24; h++) {
    if (hours[h] > (busiestReelHour?.count || 0)) busiestReelHour = { hour: h, count: hours[h] };
    if (sendHours[h] > (topSendHour?.count || 0)) topSendHour = { hour: h, count: sendHours[h] };
  }

  const topDate = (counter: Record<string, number>): { date: string; count: number } | null => {
    let bestDate = '';
    let bestCount = 0;
    for (const [date, count] of Object.entries(counter)) {
      if (count > bestCount || (count === bestCount && bestDate !== '' && date < bestDate)) {
        bestDate = date;
        bestCount = count;
      }
    }
    return bestCount > 0 ? { date: bestDate, count: bestCount } : null;
  };

  return {
    emojiStats,
    totalReactions,
    fastestReelReaction: fastestReaction,
    fastestReelReply: fastestReply,
    busiestReelHour,
    busiestReelDate: topDate(dateMap),
    topSendHour,
    topSendDate: topDate(sendDateMap),
    totalReels,
    reelsSent,
    reelsReceived: Math.max(0, totalReels - reelsSent),
  };
}

export function aggregateGlobalStats(friends: FriendDossier[]): GlobalStats {
  if (!friends || friends.length === 0) {
    return {
      totalReels: 0,
      totalMessages: 0,
      maxStreak: 0,
      peakHour24: 0,
      peakHourLabel: '--:--',
      topHashtag: null,
      totalThreads: 0,
    };
  }

  let totalReels = 0;
  let totalMessages = 0;
  let maxStreak = 0;
  const aggHours = new Array<number>(24).fill(0);
  const tagCounts: Record<string, number> = {};

  for (const f of friends) {
    totalReels += f.totalReels || 0;
    totalMessages += f.messagesScanned || 0;
    maxStreak = Math.max(maxStreak, f.bestStreak || f.streak || 0);
    for (let i = 0; i < 24; i++) {
      aggHours[i] += f.hourlyHistogram?.[i] || 0;
    }
    for (const h of f.hashtags || []) {
      tagCounts[h.tag] = (tagCounts[h.tag] || 0) + h.count;
    }
  }

  let peakHour24 = 0;
  let peakVal = -1;
  for (let i = 0; i < 24; i++) {
    if (aggHours[i] > peakVal) {
      peakVal = aggHours[i];
      peakHour24 = i;
    }
  }

  const topTagEntry = Object.entries(tagCounts).sort((a, b) => b[1] - a[1])[0];

  return {
    totalReels,
    totalMessages,
    maxStreak,
    peakHour24,
    peakHourLabel: peakVal > 0 ? formatHourLabel(peakHour24) : '--:--',
    topHashtag: topTagEntry ? topTagEntry[0] : null,
    totalThreads: friends.length,
  };
}
