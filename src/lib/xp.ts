import type { FriendDossier } from '../types/reel';

/** XP earned for each kind of activity. Kept simple so users can see why they gained XP. */
export const XP_RULES = {
  reel: 10,
  message: 1,
  reaction: 2,
  streakDay: 15,
  conversation: 50,
} as const;

export interface XpLevelInfo {
  xp: number;
  level: number;
  title: string;
  levelStartXp: number;
  nextLevelXp: number;
  xpIntoLevel: number;
  xpForNext: number;
  /** 0..1 progress inside the current level. */
  progress: number;
}

export interface FriendXpInfo extends XpLevelInfo {
  id: string;
  name: string;
  handle: string;
  avatar: string;
  totalReels: number;
  messages: number;
  reactions: number;
  bestStreak: number;
}

export interface AccountXpInfo extends XpLevelInfo {
  totalReels: number;
  totalMessages: number;
  totalReactions: number;
  bestStreak: number;
  friends: FriendXpInfo[];
}

const LEVEL_TITLES = [
  'Reel Rookie',
  'Chat Cadet',
  'Reel Scout',
  'Streak Keeper',
  'Night Owl',
  'Reel Hunter',
  'Vibe Curator',
  'Chat Champion',
  'Mythic Poster',
  'Reel Legend',
  'Ascended Icon',
];

function titleForLevel(level: number): string {
  const index = Math.max(0, Math.min(LEVEL_TITLES.length - 1, level - 1));
  return LEVEL_TITLES[index];
}

/**
 * Level 1 starts at 0 XP. Going from level L to L + 1 needs 500 * L XP.
 * So the first levels start at 0, 500, 1,500, 3,000, 5,000, 7,500 XP.
 */
export function levelInfoForXp(rawXp: number): XpLevelInfo {
  const xp = Math.max(0, Math.floor(Number.isFinite(rawXp) ? rawXp : 0));
  let level = 1;
  while (250 * (level + 1) * level <= xp) level += 1;
  const levelStartXp = 250 * level * (level - 1);
  const nextLevelXp = 250 * (level + 1) * level;
  const xpForNext = Math.max(1, nextLevelXp - levelStartXp);
  const xpIntoLevel = Math.max(0, xp - levelStartXp);
  return {
    xp,
    level,
    title: titleForLevel(level),
    levelStartXp,
    nextLevelXp,
    xpIntoLevel,
    xpForNext,
    progress: Math.max(0, Math.min(1, xpIntoLevel / xpForNext)),
  };
}

export function reactionCountOf(friend: FriendDossier): number {
  return (friend.reactions || []).reduce((sum, reaction) => {
    const count = Number(reaction?.count);
    return sum + (Number.isFinite(count) && count > 0 ? count : 0);
  }, 0);
}

/** Friendship XP for one chat. */
export function friendshipXpOf(friend: FriendDossier): number {
  const reels = Math.max(0, Number(friend.totalReels) || 0);
  const messages = Math.max(0, Number(friend.messagesScanned) || 0);
  const reactions = reactionCountOf(friend);
  const streak = Math.max(0, Number(friend.bestStreak) || 0, Number(friend.streak) || 0);
  return Math.floor(
    reels * XP_RULES.reel +
      messages * XP_RULES.message +
      reactions * XP_RULES.reaction +
      streak * XP_RULES.streakDay +
      XP_RULES.conversation
  );
}

export function buildFriendXpList(friends: FriendDossier[]): FriendXpInfo[] {
  return (friends || [])
    .map((friend) => {
      const xp = friendshipXpOf(friend);
      const info = levelInfoForXp(xp);
      return {
        ...info,
        id: friend.id,
        name: friend.name,
        handle: friend.handle,
        avatar: friend.avatar,
        totalReels: Math.max(0, Number(friend.totalReels) || 0),
        messages: Math.max(0, Number(friend.messagesScanned) || 0),
        reactions: reactionCountOf(friend),
        bestStreak: Math.max(0, Number(friend.bestStreak) || 0, Number(friend.streak) || 0),
      };
    })
    .sort((a, b) => b.xp - a.xp || b.totalReels - a.totalReels || a.name.localeCompare(b.name));
}

export function buildAccountXp(friends: FriendDossier[]): AccountXpInfo {
  const list = buildFriendXpList(friends);
  const totalXp = list.reduce((sum, friend) => sum + friend.xp, 0);
  const info = levelInfoForXp(totalXp);
  return {
    ...info,
    totalReels: list.reduce((sum, friend) => sum + friend.totalReels, 0),
    totalMessages: list.reduce((sum, friend) => sum + friend.messages, 0),
    totalReactions: list.reduce((sum, friend) => sum + friend.reactions, 0),
    bestStreak: list.reduce((best, friend) => Math.max(best, friend.bestStreak), 0),
    friends: list,
  };
}
