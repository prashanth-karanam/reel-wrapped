import type { AccountVault, FollowUser } from '../types/reel';

export interface FollowCheckResult {
  notFollowingBack: FollowUser[];
  notFollowedBack: FollowUser[];
  mutuals: FollowUser[];
}

export interface FollowCheckStatus {
  incompleteFollowers: boolean;
  incompleteFollowing: boolean;
  isIncomplete: boolean;
  partialReasons: string[];
  canTrustDiff: boolean;
}

export function evaluateFollowCheckStatus(
  followersCount: number,
  followingCount: number,
  meta?: AccountVault['followCheckMeta'],
  isRefreshing = false
): FollowCheckStatus {
  const expF = meta?.expectedFollowers || 0;
  const expG = meta?.expectedFollowing || 0;
  const incompleteFollowers = Boolean(
    meta?.followersComplete === false || (expF > 0 && followersCount < Math.floor(expF * 0.9))
  );
  const incompleteFollowing = Boolean(
    meta?.followingComplete === false || (expG > 0 && followingCount < Math.floor(expG * 0.9))
  );
  const partialReasons: string[] = [];
  if (incompleteFollowers) {
    partialReasons.push(
      expF > 0
        ? `followers (${followersCount.toLocaleString()} of ${expF.toLocaleString()})`
        : `followers (${followersCount.toLocaleString()} loaded)`
    );
  }
  if (incompleteFollowing) {
    partialReasons.push(
      expG > 0
        ? `following (${followingCount.toLocaleString()} of ${expG.toLocaleString()})`
        : `following (${followingCount.toLocaleString()} loaded)`
    );
  }
  const isIncomplete = incompleteFollowers || incompleteFollowing;
  return {
    incompleteFollowers,
    incompleteFollowing,
    isIncomplete,
    partialReasons,
    canTrustDiff: !isRefreshing && !isIncomplete,
  };
}

function handleOf(u: FollowUser): string {
  return String(u.username || '').replace(/^@/, '').toLowerCase();
}

/** Merges follower/following lists by username, with newer entries winning. */
export function mergeFollowUsers(
  existing: FollowUser[] | null | undefined,
  incoming: FollowUser[] | null | undefined
): FollowUser[] {
  const map = new Map<string, FollowUser>();
  for (const u of existing || []) {
    const h = handleOf(u);
    if (h) map.set(h, { ...u, username: `@${h}` });
  }
  for (const u of incoming || []) {
    const h = handleOf(u);
    if (h) map.set(h, { ...u, username: `@${h}` });
  }
  return Array.from(map.values()).sort((a, b) => a.username.localeCompare(b.username));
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