import type { FollowUser } from '../types/reel';

export interface FollowCheckResult {
  notFollowingBack: FollowUser[];
  notFollowedBack: FollowUser[];
  mutuals: FollowUser[];
}

function handleOf(u: FollowUser): string {
  return String(u.username || '').replace(/^@/, '').toLowerCase();
}

export function buildFollowCheck(
  followers: FollowUser[] | null | undefined,
  following: FollowUser[] | null | undefined
): FollowCheckResult | null {
  if (!followers || !following || followers.length === 0 || following.length === 0) return null;

  const followerMap = new Map<string, FollowUser>();
  for (const u of followers) {
    const h = handleOf(u);
    if (h) followerMap.set(h, { ...u, username: `@${h}` });
  }
  const followingMap = new Map<string, FollowUser>();
  for (const u of following) {
    const h = handleOf(u);
    if (h) followingMap.set(h, { ...u, username: `@${h}` });
  }
  if (followerMap.size === 0 || followingMap.size === 0) return null;

  const notFollowingBack: FollowUser[] = [];
  const notFollowedBack: FollowUser[] = [];
  const mutuals: FollowUser[] = [];

  for (const [h, item] of followingMap) {
    if (followerMap.has(h)) mutuals.push(item);
    else notFollowingBack.push(item);
  }
  for (const [h, item] of followerMap) {
    if (!followingMap.has(h)) notFollowedBack.push(item);
  }

  const byName = (a: FollowUser, b: FollowUser) => a.username.localeCompare(b.username);
  notFollowingBack.sort(byName);
  notFollowedBack.sort(byName);
  mutuals.sort(byName);

  return { notFollowingBack, notFollowedBack, mutuals };
}