import type { FilterType, FriendDossier, SortField } from '../types/reel';

export function filterAndSortFriends(
  friends: FriendDossier[],
  query: string,
  filter: FilterType,
  sortBy: SortField = 'totalReels'
): FriendDossier[] {
  const q = query.trim().toLowerCase();

  const filtered = friends.filter((f) => {
    const matchesQuery =
      !q ||
      f.name.toLowerCase().includes(q) ||
      f.handle.toLowerCase().includes(q) ||
      f.topGenre.toLowerCase().includes(q) ||
      f.hashtags.some((h) => h.tag.toLowerCase().includes(q)) ||
      f.creators.some((c) => c.handle.toLowerCase().includes(q));

    if (!matchesQuery) return false;

    switch (filter) {
      case 'peers':
        return !f.isGroup;
      case 'groups':
        return f.isGroup;
      case 'streak':
        return f.activeStreak > 0 || f.bestStreak >= 5;
      case 'night':
        return f.nightScore >= 35;
      case 'balanced':
        return f.friendRatio >= 40 && f.friendRatio <= 60;
      case 'all':
      default:
        return true;
    }
  });

  return [...filtered].sort((a, b) => {
    if (sortBy === 'streak') return b.streak - a.streak || b.totalReels - a.totalReels;
    if (sortBy === 'nightScore') return b.nightScore - a.nightScore || b.totalReels - a.totalReels;
    return b.totalReels - a.totalReels || b.messagesScanned - a.messagesScanned;
  });
}
