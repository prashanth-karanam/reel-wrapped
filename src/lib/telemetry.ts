import type { FriendDossier, GlobalStats } from '../types/reel';

export interface StreakStats {
  activeStreak: number;
  bestStreak: number;
  displayStreak: number;
  streakLabel: string;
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
