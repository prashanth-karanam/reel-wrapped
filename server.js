// server.ts
import express from "express";
import dotenv from "dotenv";
import fs2 from "node:fs";
import os from "node:os";
import path2 from "path";
import https from "https";
import crypto2 from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "url";
import { GoogleGenAI } from "@google/genai";

// src/lib/telemetry.ts
function formatNum(n) {
  if (n === null || n === void 0 || !Number.isFinite(n)) return "0";
  return new Intl.NumberFormat("en-US").format(n);
}
function computeRatio(friendCount, total) {
  if (!Number.isFinite(total) || total <= 0) {
    return { friendRatio: 50, youRatio: 50 };
  }
  const clampedFriend = Math.max(0, Math.min(total, friendCount));
  const friendRatio = Math.round(clampedFriend / total * 100);
  return {
    friendRatio,
    youRatio: 100 - friendRatio
  };
}
function computeStreakStats(epochDaysInput, nowMs = Date.now()) {
  const uniqueSorted = Array.from(new Set(Array.from(epochDaysInput).filter((d) => Number.isFinite(d)))).sort(
    (a, b) => a - b
  );
  if (uniqueSorted.length === 0) {
    return {
      activeStreak: 0,
      bestStreak: 0,
      displayStreak: 0,
      streakLabel: "No streak yet"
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
  const todayEpoch = Math.floor(nowMs / 864e5);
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
  const streakLabel = activeStreak > 0 ? `${activeStreak}d active streak` : `${bestStreak}d peak streak`;
  return {
    activeStreak,
    bestStreak,
    displayStreak,
    streakLabel
  };
}
function computeNightScore(hourlyHistogram, totalReels) {
  if (!totalReels || totalReels <= 0 || hourlyHistogram.length < 24) return 0;
  const nightReels = (hourlyHistogram[0] || 0) + (hourlyHistogram[1] || 0) + (hourlyHistogram[2] || 0) + (hourlyHistogram[3] || 0) + (hourlyHistogram[4] || 0) + (hourlyHistogram[23] || 0);
  return Math.min(100, Math.max(0, Math.round(nightReels / totalReels * 100)));
}
function computeResponseReflex(turnsInput) {
  const sorted = turnsInput.filter((t) => Number.isFinite(t.timestampMs) && t.timestampMs > 0).sort((a, b) => a.timestampMs - b.timestampMs);
  const deltasSec = [];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].isMe !== sorted[i - 1].isMe) {
      const dtSec = (sorted[i].timestampMs - sorted[i - 1].timestampMs) / 1e3;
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
function classifyArchetype(friendName, friendRatio, nightScore, streak, isGroup) {
  const first = (friendName.split(/\s+/)[0] || "Friend").toUpperCase();
  if (isGroup) {
    return { statusTag: "GROUP", primaryRole: "Group Reel Forum" };
  }
  if (nightScore >= 40 && streak >= 14) {
    return { statusTag: "NIGHT OWL", primaryRole: "3 AM Doomscroll Duo" };
  }
  if (friendRatio >= 65) {
    return { statusTag: "HIGH VOLUME", primaryRole: `${first} Carries the Feed` };
  }
  if (friendRatio <= 35) {
    return { statusTag: "CURATOR", primaryRole: "You Carry the Feed" };
  }
  if (friendRatio >= 44 && friendRatio <= 56) {
    return { statusTag: "BALANCED", primaryRole: "Balanced Reel Syndicate" };
  }
  if (streak >= 10) {
    return { statusTag: "STREAK", primaryRole: "Daily Reel Ritual" };
  }
  return { statusTag: "ACTIVE", primaryRole: "Active Reel Exchange" };
}

// src/lib/mojibake.ts
var utf8Decoder = new TextDecoder("utf-8", { fatal: true });
function decodeIgMojibake(input) {
  if (typeof input !== "string" || !input) return "";
  let hasHighByte = false;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code > 255) return input;
    if (code >= 128) hasHighByte = true;
  }
  if (!hasHighByte) return input;
  try {
    const bytes = new Uint8Array(input.length);
    for (let i = 0; i < input.length; i++) {
      bytes[i] = input.charCodeAt(i);
    }
    return utf8Decoder.decode(bytes);
  } catch {
    return input;
  }
}
function extractReelShortcode(urlOrText) {
  if (!urlOrText) return "";
  const match = urlOrText.match(/\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/);
  return match ? match[1] : "";
}

// src/lib/htmlExportParser.ts
function normalizeEmoji(input) {
  const e = String(input || "").trim();
  if (!e) return "";
  return e === "\u2764" ? "\u2764\uFE0F" : e;
}

// src/lib/highlights.ts
function createEmptyDayBucket() {
  return {
    reels: 0,
    sent: 0,
    reactions: 0,
    emojis: {},
    watched: 0,
    hours: new Array(24).fill(0),
    sendHours: new Array(24).fill(0),
    fastestReaction: null,
    fastestReply: null
  };
}

// src/lib/directInboxParser.ts
var MAX_REACTION_WINDOW_SECONDS = 7 * 24 * 60 * 60;
function extractItemReactions(item) {
  const out = [];
  const raw = item?.reactions;
  if (!raw) return out;
  const emojiEntries = Array.isArray(raw) ? raw : Array.isArray(raw.emojis) ? raw.emojis : [];
  for (const e of emojiEntries) {
    const rawEmoji = e?.emoji ?? e?.reaction ?? e?.reaction_unicode ?? e?.emoji_char ?? "";
    const emoji = normalizeEmoji(decodeIgMojibake(String(rawEmoji || "").trim()));
    if (!emoji) continue;
    const tsMs = parseTimestampMs(e?.timestamp ?? e?.reaction_timestamp ?? e?.timestamp_ms ?? 0);
    out.push({ emoji, tsMs });
  }
  const likes = !Array.isArray(raw) && Array.isArray(raw.likes) ? raw.likes : [];
  for (const like of likes) {
    const tsMs = parseTimestampMs(like?.timestamp ?? like?.reaction_timestamp ?? like?.timestamp_ms ?? 0);
    out.push({ emoji: "\u2764\uFE0F", tsMs });
  }
  return out;
}
function toLocalDateKey2(tsMs) {
  const d = new Date(tsMs);
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${month}-${day}`;
}
function bumpCounter(counter, key) {
  counter[key] = (counter[key] || 0) + 1;
}
function parseTimestampMs(rawTs) {
  const n = Number(rawTs || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n > 1e14) return Math.floor(n / 1e3);
  if (n > 1e11) return Math.floor(n);
  return Math.floor(n * 1e3);
}
function extractDirectItemData(item) {
  const xmaRaw = Array.isArray(item.xma_media_share) ? item.xma_media_share[0] : item.xma_media_share;
  const clipMedia = item.clip?.clip || item.clip || item.media_share || item.felix_share?.video || xmaRaw || null;
  const itemType = String(item.item_type || "");
  const isReel = itemType === "clip" || itemType === "media_share" || itemType === "felix_share" || itemType === "xma_reel_share" || itemType === "xma_media_share" || itemType === "xma_clip" || Boolean(clipMedia);
  if (!isReel) {
    return { isReel: false };
  }
  const userObj = clipMedia?.user || clipMedia?.owner || {};
  const ownerHandle = String(userObj.username || xmaRaw?.header_title_text || "").replace(/^@/, "");
  const captionText = String(
    clipMedia?.caption?.text || xmaRaw?.caption_body_text || xmaRaw?.subtitle_text || item.text || ""
  ).trim();
  const shortcode = String(
    clipMedia?.code || clipMedia?.shortcode || extractReelShortcode(String(xmaRaw?.target_url || "")) || ""
  );
  const reelUrl = shortcode ? `https://www.instagram.com/reel/${shortcode}/` : String(xmaRaw?.target_url || "");
  const rawVideoUrl = String(
    clipMedia?.video_versions?.[0]?.url || clipMedia?.video_url || xmaRaw?.video_url || xmaRaw?.playable_url || item.visual_media?.media?.video_versions?.[0]?.url || ""
  );
  const videoUrl = rawVideoUrl ? `/api/ig/media-proxy?url=${encodeURIComponent(rawVideoUrl)}` : void 0;
  const likeCount = Number(clipMedia?.like_count ?? xmaRaw?.preview_media?.like_count ?? 0);
  const commentCount = Number(clipMedia?.comment_count ?? xmaRaw?.preview_media?.comment_count ?? 0);
  return {
    isReel: true,
    ownerHandle,
    captionText,
    shortcode,
    reelUrl,
    videoUrl,
    likeCount: Number.isFinite(likeCount) && likeCount > 0 ? likeCount : 0,
    commentCount: Number.isFinite(commentCount) && commentCount > 0 ? commentCount : 0
  };
}
async function buildFriendsFromDirectInbox(inboxJson, dsUserIdFallback, maxPages, fetchJson, onProgress) {
  const viewerPk = String(inboxJson.viewer?.pk || dsUserIdFallback || "");
  const viewerUsername = String(inboxJson.viewer?.username || "instagram_user");
  const threads = Array.isArray(inboxJson.inbox?.threads) ? inboxJson.inbox.threads : [];
  const friends = [];
  const threadLimit = Math.min(threads.length, 15);
  for (let idx = 0; idx < threadLimit; idx++) {
    const t = threads[idx];
    const threadId = String(t.thread_id || "");
    const users = Array.isArray(t.users) ? t.users : [];
    const isGroup = users.length > 1 || Boolean(t.is_group);
    const primaryUser = users[0] || {};
    const friendName = String(
      t.thread_title || primaryUser.full_name || primaryUser.username || `Thread ${idx + 1}`
    );
    const friendHandle = isGroup ? `${users.length + 1} members` : `@${primaryUser.username || friendName.toLowerCase().replace(/[^a-z0-9_]/g, "")}`;
    const avatar = primaryUser.profile_pic_url ? `/api/ig/media-proxy?url=${encodeURIComponent(primaryUser.profile_pic_url)}` : "";
    const seenItemIds = /* @__PURE__ */ new Set();
    const allItems = [];
    for (const item of t.items || []) {
      const iid = String(item.item_id || "");
      if (iid && seenItemIds.has(iid)) continue;
      if (iid) seenItemIds.add(iid);
      allItems.push(item);
    }
    let cursor = t.oldest_cursor || null;
    let hasOlder = Boolean(t.has_older && cursor);
    let page = 0;
    while (hasOlder && cursor && page < maxPages) {
      page++;
      try {
        const tRes = await fetchJson(
          `direct_v2/threads/${encodeURIComponent(threadId)}/?cursor=${encodeURIComponent(cursor)}&limit=40`
        );
        if (tRes.status !== 200 || !tRes.json) break;
        const pageThread = tRes.json?.thread;
        const pageItems = pageThread?.items || [];
        for (const item of pageItems) {
          const iid = String(item.item_id || "");
          if (iid && seenItemIds.has(iid)) continue;
          if (iid) seenItemIds.add(iid);
          allItems.push(item);
        }
        cursor = pageThread?.oldest_cursor || null;
        hasOlder = Boolean(pageThread?.has_older && cursor && pageItems.length > 0);
      } catch {
        break;
      }
    }
    let friendCount = 0;
    let youCount = 0;
    let totalLikes = 0;
    let totalComments = 0;
    const hourly = new Array(24).fill(0);
    const youHourly = new Array(24).fill(0);
    const reelDates = {};
    const youDates = {};
    const daySet = /* @__PURE__ */ new Set();
    const reactionMap = {};
    const creatorMap = {};
    const hashtagMap = {};
    const turns = [];
    const ghostMessages = [];
    const highlightDays = {};
    const dayBucket = (dateKey) => {
      if (!highlightDays[dateKey]) highlightDays[dateKey] = createEmptyDayBucket();
      return highlightDays[dateKey];
    };
    const sortedItems = [...allItems].sort(
      (a, b) => parseTimestampMs(b.timestamp) - parseTimestampMs(a.timestamp)
    );
    for (let i = 0; i < sortedItems.length; i++) {
      const item = sortedItems[i];
      const senderId = String(item.user_id || "");
      const isMe = Boolean(viewerPk && senderId === viewerPk);
      const tsMs = parseTimestampMs(item.timestamp);
      const dt = tsMs > 0 ? new Date(tsMs) : /* @__PURE__ */ new Date();
      const timeStr = dt.toTimeString().slice(0, 5);
      if (tsMs > 0) turns.push({ isMe, timestampMs: tsMs });
      const itemReactions = extractItemReactions(item);
      for (const r of itemReactions) {
        reactionMap[r.emoji] = (reactionMap[r.emoji] || 0) + 1;
        const rTs = r.tsMs || tsMs;
        if (rTs > 0) {
          const rb = dayBucket(toLocalDateKey2(rTs));
          rb.emojis[r.emoji] = (rb.emojis[r.emoji] || 0) + 1;
          rb.reactions += 1;
        }
      }
      const extracted = extractDirectItemData(item);
      if (extracted.isReel) {
        if (isMe) youCount++;
        else friendCount++;
        totalLikes += extracted.likeCount;
        totalComments += extracted.commentCount;
        if (tsMs > 0) {
          const hour = dt.getHours();
          hourly[hour]++;
          daySet.add(Math.floor(tsMs / 864e5));
          const dateKey = toLocalDateKey2(tsMs);
          const reelDay = dayBucket(dateKey);
          reelDay.reels += 1;
          reelDay.hours[hour] += 1;
          bumpCounter(reelDates, dateKey);
          if (isMe) {
            reelDay.sent += 1;
            reelDay.sendHours[hour] += 1;
            youHourly[hour]++;
            bumpCounter(youDates, dateKey);
          }
        }
        if (extracted.ownerHandle) {
          creatorMap[extracted.ownerHandle] = (creatorMap[extracted.ownerHandle] || 0) + 1;
        }
        const tags = extracted.captionText.match(/#[a-zA-Z0-9_\u00c0-\u024e]+/g) || [];
        for (const tag of tags) {
          const low = tag.toLowerCase();
          hashtagMap[low] = (hashtagMap[low] || 0) + 1;
        }
        if (ghostMessages.length < 150) {
          ghostMessages.push({
            id: String(item.item_id || `live_${idx}_${i}`),
            time: timeStr,
            timestampMs: tsMs,
            sender: isMe ? "You" : friendName,
            isMe,
            isReel: true,
            textOrUrl: extracted.reelUrl || extracted.captionText || "Shared Reel",
            shortcode: extracted.shortcode || void 0,
            reelUrl: extracted.reelUrl || void 0,
            videoUrl: extracted.videoUrl,
            creator: extracted.ownerHandle ? `@${extracted.ownerHandle}` : void 0,
            caption: extracted.captionText || void 0
          });
        }
      } else if (item.item_type === "text" && item.text && ghostMessages.length < 150) {
        ghostMessages.push({
          id: String(item.item_id || `live_${idx}_${i}`),
          time: timeStr,
          timestampMs: tsMs,
          sender: isMe ? "You" : friendName,
          isMe,
          isReel: false,
          textOrUrl: String(item.text)
        });
      }
    }
    const totalReels = friendCount + youCount;
    const chrono = [...sortedItems].map((item) => ({
      item,
      tsMs: parseTimestampMs(item.timestamp),
      isMe: Boolean(viewerPk && String(item.user_id || "") === viewerPk),
      isReel: extractDirectItemData(item).isReel
    })).filter((entry) => entry.tsMs > 0).sort((a, b) => a.tsMs - b.tsMs);
    let fastestThreadReply = null;
    let fastestThreadReplyToMine = null;
    let fastestThreadReaction = null;
    for (let i = 0; i < chrono.length; i++) {
      const cur = chrono[i];
      if (cur.isReel) {
        for (let j = i + 1; j < chrono.length; j++) {
          const next = chrono[j];
          if (next.isMe === cur.isMe) continue;
          const seconds = (next.tsMs - cur.tsMs) / 1e3;
          if (seconds >= 0 && seconds <= MAX_REACTION_WINDOW_SECONDS) {
            const candidate = {
              seconds,
              granularitySeconds: 1,
              actor: next.isMe ? "You" : friendName,
              friendName
            };
            if (!fastestThreadReply || seconds < fastestThreadReply.seconds) {
              fastestThreadReply = candidate;
            }
            if (cur.isMe && (!fastestThreadReplyToMine || seconds < fastestThreadReplyToMine.seconds)) {
              fastestThreadReplyToMine = candidate;
            }
            const replyDay = dayBucket(toLocalDateKey2(cur.tsMs));
            if (!replyDay.fastestReply || seconds < replyDay.fastestReply.seconds) {
              replyDay.fastestReply = { ...candidate, tsMs: next.tsMs };
            }
          }
          break;
        }
        if (cur.isMe) {
          const reactions = extractItemReactions(cur.item).map((r) => ({
            emoji: r.emoji,
            ts: r.tsMs
          }));
          for (const r of reactions) {
            if (!r.ts) continue;
            const seconds = (r.ts - cur.tsMs) / 1e3;
            if (seconds >= 0 && seconds <= MAX_REACTION_WINDOW_SECONDS) {
              const reactionCandidate = {
                seconds,
                granularitySeconds: 1,
                emoji: r.emoji || "\u2764\uFE0F",
                actor: friendName,
                friendName
              };
              if (!fastestThreadReaction || seconds < fastestThreadReaction.seconds) {
                fastestThreadReaction = reactionCandidate;
              }
              const reactionDay = dayBucket(toLocalDateKey2(r.ts));
              if (!reactionDay.fastestReaction || seconds < reactionDay.fastestReaction.seconds) {
                reactionDay.fastestReaction = { ...reactionCandidate, tsMs: r.ts };
              }
            }
          }
        }
      }
    }
    const fastestReply = fastestThreadReplyToMine ?? fastestThreadReply;
    const { friendRatio, youRatio } = computeRatio(friendCount, totalReels);
    const streakStats = computeStreakStats(daySet);
    const nightScore = computeNightScore(hourly, totalReels);
    const reflex = computeResponseReflex(turns);
    const { statusTag, primaryRole } = classifyArchetype(
      friendName,
      friendRatio,
      nightScore,
      streakStats.displayStreak,
      isGroup
    );
    const topCreators = Object.entries(creatorMap).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([handle, count], cIdx) => ({
      rank: cIdx + 1,
      handle: `@${handle}`,
      count,
      tag: `${count} shared reel${count === 1 ? "" : "s"}`
    }));
    const topHashtags = Object.entries(hashtagMap).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([tag, count]) => ({
      tag,
      count,
      pct: `${Math.min(100, Math.max(1, Math.round(count / Math.max(1, totalReels) * 100)))}%`
    }));
    const topReactions = Object.entries(reactionMap).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([emoji, count]) => ({ emoji, count }));
    const seenTs = Number(t.last_seen_at?.[String(primaryUser.pk || "")]?.timestamp || 0);
    const latestTs = Number(sortedItems[0]?.timestamp || 0);
    let seenStatus = "Seen (Active)";
    let unseenCount = 0;
    if (seenTs && latestTs && seenTs < latestTs && String(sortedItems[0]?.user_id || "") === viewerPk) {
      seenStatus = "Delivered (Unseen)";
      unseenCount = 1;
    }
    friends.push({
      id: `live_${threadId || idx}`,
      threadId,
      rank: 0,
      name: friendName,
      handle: friendHandle,
      avatar,
      isGroup,
      participants: users.map((u) => String(u.full_name || u.username || "")).filter(Boolean),
      totalReels,
      messagesScanned: sortedItems.length,
      friendCount,
      youCount,
      friendRatio,
      youRatio,
      streak: streakStats.displayStreak,
      activeStreak: streakStats.activeStreak,
      bestStreak: streakStats.bestStreak,
      streakLabel: streakStats.streakLabel,
      nightScore,
      nightTitle: nightScore >= 40 ? "Late-Night Reel Curators" : "Daytime Reel Exchange",
      nightDesc: `${nightScore}% of shared reels were exchanged between 11 PM and 4 AM across ${formatNum(sortedItems.length)} messages.`,
      primaryRole,
      statusTag,
      statusSubtitle: `${friendName.split(" ")[0]} sent ${formatNum(friendCount)} \xB7 You sent ${formatNum(youCount)}`,
      topGenre: topCreators[0] ? `Top creator ${topCreators[0].handle}` : `${formatNum(sortedItems.length)} messages scanned`,
      responseReflex: reflex ? reflex.label : null,
      responseMedianSeconds: reflex ? reflex.medianSeconds : null,
      fastestReelReplySeconds: fastestReply ? fastestReply.seconds : null,
      fastestReelReactionSeconds: fastestThreadReaction ? fastestThreadReaction.seconds : null,
      highlightDays,
      youHourlyHistogram: youHourly,
      reelDateCounts: reelDates,
      youDateCounts: youDates,
      seenStatus,
      unseenCount,
      hourlyHistogram: hourly,
      reactions: topReactions,
      hashtags: topHashtags,
      audioTracks: [],
      creators: topCreators,
      ghostMessages,
      totalReelLikes: totalLikes > 0 ? totalLikes : null,
      totalReelComments: totalComments > 0 ? totalComments : null,
      oldestCursor: cursor,
      hasOlder,
      scanComplete: !hasOlder
    });
    onProgress?.(friends.length, friendName);
  }
  friends.sort((a, b) => b.totalReels - a.totalReels || b.messagesScanned - a.messagesScanned);
  friends.forEach((f, idx) => {
    f.rank = idx + 1;
  });
  return { username: viewerUsername, friends };
}

// src/lib/aiRoast.ts
function buildGeminiPrompt(friend, viewerName = "You", style = "roast") {
  const topCreator = friend.creators[0]?.handle || "random creators";
  const topReaction = friend.reactions[0]?.emoji || "\u{1F525}";
  const topTag = friend.hashtags[0]?.tag || "#reels";
  const friendFirstName = friend.name.split(" ")[0];
  const context = `
TELEMETRY DATA FOR INSTAGRAM DM REEL EXCHANGE:
- Friend Name: ${friend.name} (${friend.handle})
- Viewer/User: ${viewerName}
- Total Reels Exchanged: ${formatNum(friend.totalReels)}
- ${friendFirstName}'s Share: ${friend.friendRatio}% (${formatNum(friend.friendCount)} reels)
- ${viewerName}'s Share: ${friend.youRatio}% (${formatNum(friend.youCount)} reels)
- Active Streak: ${friend.activeStreak} days (Best: ${friend.bestStreak} days)
- Late-Night Score (11 PM - 4 AM): ${friend.nightScore}%
- Median Reply Reflex: ${friend.responseReflex || "Variable"}
- Primary Archetype Tag: "${friend.primaryRole}"
- Top Shared Creator: ${topCreator}
- Top Hashtag: ${topTag}
- Top Reaction Emoji: ${topReaction}
`;
  if (style === "diagnosis") {
    return `You are a satirical clinical psychologist specializing in internet culture and social media addictions.
${context}
Task: Write a hilarious, clinical "Brainrot & Dopamine Diagnosis" in 2 to 3 sentences.
Include:
1. An official-sounding psychiatric disorder name (e.g. "Stage 4 Asymmetrical Dopamine Dependency", "Chronic Nocturnal Doomscroll Syndrome").
2. A description of their specific symptoms referencing their night score (${friend.nightScore}%) or send ratio (${friend.friendRatio}% vs ${friend.youRatio}%).
3. A comedic prescription or recommended lifestyle change.
Rules: Maximum 3 sentences. Punchy, witty, no markdown bullet points or headers. Plain text only.`;
  }
  if (style === "wholesome") {
    return `You are a warm, witty friend who loves celebrating close bonds.
${context}
Task: Write a sweet, affectionate, and lightly humorous 2-to-3 sentence tribute celebrating this friendship.
Reference their shared humor, loyalty, streaks (${friend.bestStreak} days), or late-night connection.
Rules: Maximum 3 sentences. Warm and memorable. No bullet points or headers. Plain text only.`;
  }
  return `You are a sharp, hilarious, culturally tapped-in pop-culture commentator and meme connoisseur.
${context}
Task: Write a savage, hilarious, playful 2-to-3 sentence roast of their Instagram Reel dynamic.
Call out whoever sends way more reels (${friend.friendRatio > friend.youRatio ? friendFirstName : viewerName}), their late-night insomnia loop (${friend.nightScore}% night owl), their reliance on ${topCreator}, or their ${topReaction} spam.
Rules: Maximum 3 sentences. Highly witty, culturally literate, playful and affectionate (not mean-spirited). No bullet points, no markdown headers. Plain text only.`;
}
function generateLocalAiRoast(friend, viewerName = "You", style = "roast") {
  const friendFirstName = friend.name.split(" ")[0];
  const topCreator = friend.creators[0]?.handle || "@creators";
  const topEmoji = friend.reactions[0]?.emoji || "\u{1F480}";
  const topTag = friend.hashtags[0]?.tag || "#reels";
  if (style === "diagnosis") {
    if (friend.nightScore >= 40) {
      return `Diagnosis: Acute Circadian Desynchronization with Vampire-Tier Reel Fixation. Symptoms include exchanging ${formatNum(friend.totalReels)} clips primarily under moonlight while blue-light destroys melatonin production. Prescription: 200mg of sunlight and a screen curfew before the algorithm claims their soul.`;
    }
    if (friend.friendRatio >= 65) {
      return `Diagnosis: Severe Asymmetric Content Pipeline Syndrome (${friend.friendRatio}% emitter volume). Subject ${friendFirstName} displays uncontrollable reel forwarding reflexes while ${viewerName} provides passive visual consumption. Prescription: Mandate immediate 1:1 send parity or formalize a curator employment contract.`;
    }
    return `Diagnosis: Chronic Shared Brainrot Disorder (Grade III). Both subjects demonstrate near-identical dopamine resonance, sustained over a ${friend.bestStreak}-day peak streak with compulsive ${topEmoji} reactions. Prescription: Continue daily dosage; patient prognosis is irreversibly online.`;
  }
  if (style === "wholesome") {
    if (friend.bestStreak >= 14) {
      return `A ${friend.bestStreak}-day peak reel streak isn't just an algorithm metric \u2014 it's a daily rhythm of thinking of each other across ${formatNum(friend.totalReels)} shared moments. Whether it's 2 AM laughs or quick midday checks, you two have built a genuinely unbreakable digital wavelength.`;
    }
    return `Across ${formatNum(friend.totalReels)} reels and countless shared laughs, your inbox with ${friendFirstName} is proof that the best friendships speak their own dialect of ${topTag} and ${topEmoji}. That kind of effortless banter is rare \u2014 keep forwarding the good stuff.`;
  }
  if (friend.friendRatio >= 68) {
    return `${friendFirstName} isn't your friend; they're your unpaid full-time social media algorithm broadcasting ${friend.friendRatio}% of every reel in this chat. At this point, you should send them a 1099 tax form for curating your entire cultural worldview while you just tap ${topEmoji}.`;
  }
  if (friend.youRatio >= 65) {
    return `You're bombarding ${friendFirstName} with ${formatNum(friend.youCount)} reels (${friend.youRatio}% of the chat) while they casually leave you on delivered for 48 hours. Please respect yourself, put the phone face down, and let the poor person breathe.`;
  }
  if (friend.nightScore >= 45) {
    return `With a ${friend.nightScore}% night-owl rating between 11 PM and 4 AM, this chat is less of a friendship and more of an insomnia support group sponsored by ${topCreator}. Normal people sleep at 3 AM; you two trade brainrot and convince yourselves you'll wake up early tomorrow.`;
  }
  if (friend.streak >= 25) {
    return `A ${friend.streak}-day active reel streak represents more commitment than most modern marriages. If Instagram servers ever go down, the withdrawal symptoms from not forwarding ${topTag} memes might trigger a medical emergency.`;
  }
  return `A remarkably balanced ${friend.friendRatio}/${friend.youRatio} send ratio across ${formatNum(friend.totalReels)} reels proves you two share a single collective braincell. You're both trapped in the exact same dopamine spiral, and neither of you has any intention of escaping.`;
}

// src/lib/igCrypto.ts
import crypto from "node:crypto";
import sealedbox from "tweetnacl-sealedbox-js";
function encryptInstagramPassword(password, publicKeyHex, keyId, version = "10", timestampSec = Math.floor(Date.now() / 1e3)) {
  const cleanHex = String(publicKeyHex || "").trim();
  if (!/^[0-9a-fA-F]{64}$/.test(cleanHex)) {
    throw new Error("Invalid Instagram encryption public key.");
  }
  const parsedKeyId = Number(keyId);
  if (!Number.isInteger(parsedKeyId) || parsedKeyId < 0 || parsedKeyId > 255) {
    throw new Error("Invalid Instagram encryption key ID.");
  }
  const timeStr = String(Math.floor(timestampSec));
  const aesKey = crypto.randomBytes(32);
  const iv = Buffer.alloc(12, 0);
  const cipher = crypto.createCipheriv("aes-256-gcm", aesKey, iv);
  cipher.setAAD(Buffer.from(timeStr, "utf8"));
  const encryptedPassword = Buffer.concat([cipher.update(password, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const publicKeyBytes = Uint8Array.from(Buffer.from(cleanHex, "hex"));
  const sealedKey = Buffer.from(sealedbox.seal(Uint8Array.from(aesKey), publicKeyBytes));
  const keyLenBuf = Buffer.alloc(2);
  keyLenBuf.writeUInt16LE(sealedKey.length, 0);
  const payload = Buffer.concat([
    Buffer.from([1, parsedKeyId & 255]),
    keyLenBuf,
    sealedKey,
    authTag,
    encryptedPassword
  ]);
  return `#PWD_INSTAGRAM_BROWSER:${version}:${timeStr}:${payload.toString("base64")}`;
}
function extractSetCookies(setCookieHeader) {
  const result = {};
  if (!setCookieHeader) return result;
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const raw of list) {
    const firstPart = String(raw || "").split(";")[0];
    const eqIdx = firstPart.indexOf("=");
    if (eqIdx <= 0) continue;
    const name = firstPart.slice(0, eqIdx).trim();
    const val = firstPart.slice(eqIdx + 1).trim();
    if (!name || val === '""' || val === "") continue;
    result[name] = val;
  }
  return result;
}
function mergeCookieJar(existing, setCookieHeader) {
  return {
    ...existing,
    ...extractSetCookies(setCookieHeader)
  };
}
function formatCookieHeader(jar) {
  return Object.entries(jar).filter(([, val]) => val !== void 0 && val !== "").map(([k, v]) => `${k}=${v}`).join("; ");
}
function parseInstagramLoginMeta(headers, bodyText = "") {
  const getHeader = (name) => {
    const val = headers[name] ?? headers[name.toLowerCase()];
    if (Array.isArray(val)) return String(val[0] || "");
    return String(val || "");
  };
  let keyIdStr = getHeader("ig-set-password-encryption-web-key-id");
  let pubKeyHex = getHeader("ig-set-password-encryption-web-pub-key");
  let version = getHeader("ig-set-password-encryption-web-key-version") || "";
  if (!keyIdStr || !pubKeyHex) {
    const encBlockMatch = bodyText.match(
      /"InstagramPasswordEncryption"[^{]*(\{[^}]*"public_key"\s*:\s*"[0-9a-fA-F]{64}"[^}]*\})/
    );
    const localBlockMatch = encBlockMatch || bodyText.match(/(\{[^{}]*"key_id"\s*:\s*"?\d+"?[^{}]*"public_key"\s*:\s*"[0-9a-fA-F]{64}"[^{}]*\})/) || bodyText.match(/(\{[^{}]*"public_key"\s*:\s*"[0-9a-fA-F]{64}"[^{}]*"key_id"\s*:\s*"?\d+"?[^{}]*\})/);
    const scope = localBlockMatch ? localBlockMatch[1] : bodyText;
    const keyIdMatch = scope.match(/"key_id"\s*:\s*"?(\d+)"?/);
    const pubKeyMatch = scope.match(/"public_key"\s*:\s*"([0-9a-fA-F]{64})"/);
    const verMatch = localBlockMatch ? scope.match(/"version"\s*:\s*"?(\d+)"?/) : null;
    if (keyIdMatch && pubKeyMatch) {
      keyIdStr = keyIdMatch[1];
      pubKeyHex = pubKeyMatch[1];
      if (verMatch) version = verMatch[1];
    }
  }
  if (!version) version = "10";
  const csrfToken = bodyText.match(/"csrf_token"\s*:\s*"([^"]+)"/)?.[1];
  const rolloutHash = bodyText.match(/"rollout_hash"\s*:\s*"([^"]+)"/)?.[1] || bodyText.match(/"client_revision"\s*:\s*(\d+)/)?.[1];
  const datr = bodyText.match(/"_js_datr"\s*:\s*\{\s*"value"\s*:\s*"([^"]+)"/)?.[1];
  const mid = bodyText.match(/"_js_mid"\s*:\s*\{\s*"value"\s*:\s*"([^"]+)"/)?.[1];
  if (!keyIdStr || !/^[0-9a-fA-F]{64}$/.test(pubKeyHex)) {
    return null;
  }
  const keyId = Number(keyIdStr);
  if (!Number.isInteger(keyId) || keyId < 0 || keyId > 255) {
    return null;
  }
  return {
    keyId,
    publicKeyHex: pubKeyHex,
    version,
    csrfToken,
    rolloutHash,
    datr,
    mid
  };
}
function sanitizeInstagramChallengePath(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return null;
  try {
    const u = trimmed.startsWith("/") ? new URL(trimmed, "https://www.instagram.com") : new URL(trimmed);
    const host = u.hostname.toLowerCase();
    if (u.protocol !== "https:" || host !== "www.instagram.com" && host !== "instagram.com") {
      return null;
    }
    if (!u.pathname.startsWith("/challenge") && !u.pathname.startsWith("/api/v1/challenge") && !u.pathname.startsWith("/accounts/")) {
      return null;
    }
    return `${u.pathname}${u.search}`;
  } catch {
    return null;
  }
}
function toInstagramChallengeApiPath(safePath) {
  return safePath;
}

// src/lib/browserAuth.ts
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
function isLoopbackIp(ip) {
  if (!ip) return false;
  const normalized = ip.trim().toLowerCase();
  if (normalized === "::1" || normalized === "localhost") return true;
  const bareV4 = normalized.startsWith("::ffff:") ? normalized.slice(7) : normalized;
  return bareV4 === "127.0.0.1" || bareV4.startsWith("127.");
}
function classifyInstagramPageUrl(urlStr) {
  let u;
  try {
    u = new URL(String(urlStr || "").trim());
  } catch {
    return "other";
  }
  const host = u.hostname.toLowerCase();
  if (host !== "www.instagram.com" && host !== "instagram.com" && host !== "m.instagram.com") {
    return "other";
  }
  const p = u.pathname.toLowerCase();
  if (p.includes("/two_factor")) {
    return "2fa";
  }
  if (p.startsWith("/challenge") || p.startsWith("/checkpoint") || p.startsWith("/accounts/suspended") || p.startsWith("/consent") || p.startsWith("/privacy/checks")) {
    return "challenge";
  }
  if (p.startsWith("/accounts/login") || p.startsWith("/accounts/emailsignup") || p.startsWith("/accounts/password") || p === "/login" || p === "/login/") {
    return "login_flow";
  }
  return "authenticated";
}
function extractInstagramCookiesFromCdp(cookies, nowEpochSec = Math.floor(Date.now() / 1e3)) {
  if (!Array.isArray(cookies) || cookies.length === 0) return null;
  const jar = /* @__PURE__ */ new Map();
  for (const c of cookies) {
    if (!c || typeof c.name !== "string" || typeof c.value !== "string") continue;
    const name = c.name.trim();
    const value = c.value.trim();
    if (!name || !value || /[;\r\n]/.test(name) || /[;\r\n]/.test(value)) continue;
    const domain = String(c.domain || "").trim().toLowerCase();
    if (domain !== ".instagram.com" && domain !== "instagram.com" && domain !== "www.instagram.com") {
      continue;
    }
    if (typeof c.expires === "number" && c.expires > 0 && c.expires < nowEpochSec) {
      continue;
    }
    if (!jar.has(name) || domain === ".instagram.com") {
      jar.set(name, value);
    }
  }
  const rawSessionId = jar.get("sessionid") || "";
  if (!rawSessionId) return null;
  let decodedSessionId = rawSessionId;
  try {
    decodedSessionId = decodeURIComponent(rawSessionId);
  } catch {
    decodedSessionId = rawSessionId;
  }
  let dsUserId = jar.get("ds_user_id") || "";
  if (!dsUserId) {
    const firstPart = decodedSessionId.split(/%3A|:/)[0];
    if (/^\d+$/.test(firstPart)) {
      dsUserId = firstPart;
      jar.set("ds_user_id", dsUserId);
    }
  }
  if (!dsUserId) return null;
  jar.set("sessionid", encodeURIComponent(decodedSessionId));
  const csrftoken = jar.get("csrftoken") || "";
  const cookieHeader = Array.from(jar.entries()).map(([k, v]) => `${k}=${v}`).join("; ");
  return {
    sessionid: decodedSessionId,
    dsUserId,
    csrftoken,
    cookieHeader
  };
}
function findInstalledChromiumBrowser(options) {
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  const exists = options?.fileExists ?? ((p) => fs.existsSync(p));
  const customPath = env.IG_BROWSER_PATH?.trim();
  if (customPath && exists(customPath)) {
    return { name: "Custom Chromium Browser", executablePath: customPath };
  }
  if (platform === "win32") {
    const programFiles = env.ProgramFiles || "C:\\Program Files";
    const programFilesX86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const localAppData = env.LocalAppData || "";
    const candidates = [
      { name: "Google Chrome", executablePath: path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe") },
      { name: "Google Chrome", executablePath: path.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe") },
      ...localAppData ? [{ name: "Google Chrome", executablePath: path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe") }] : [],
      { name: "Microsoft Edge", executablePath: path.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe") },
      { name: "Microsoft Edge", executablePath: path.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe") },
      { name: "Brave", executablePath: path.join(programFiles, "BraveSoftware", "Brave-Browser", "Application", "brave.exe") },
      ...localAppData ? [{ name: "Brave", executablePath: path.join(localAppData, "BraveSoftware", "Brave-Browser", "Application", "brave.exe") }] : []
    ];
    return candidates.find((c) => exists(c.executablePath)) || null;
  }
  if (platform === "darwin") {
    const candidates = [
      { name: "Google Chrome", executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" },
      { name: "Microsoft Edge", executablePath: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" },
      { name: "Brave", executablePath: "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" },
      { name: "Chromium", executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium" }
    ];
    return candidates.find((c) => exists(c.executablePath)) || null;
  }
  const binNames = [
    { name: "Google Chrome", bin: "google-chrome" },
    { name: "Google Chrome", bin: "google-chrome-stable" },
    { name: "Microsoft Edge", bin: "microsoft-edge" },
    { name: "Chromium", bin: "chromium" },
    { name: "Chromium", bin: "chromium-browser" },
    { name: "Brave", bin: "brave-browser" }
  ];
  const pathDirs = (env.PATH || "/usr/local/bin:/usr/bin:/bin").split(path.delimiter).filter(Boolean);
  for (const { name, bin } of binNames) {
    for (const dir of pathDirs) {
      const fullPath = path.join(dir, bin);
      if (exists(fullPath)) {
        return { name, executablePath: fullPath };
      }
    }
  }
  return null;
}
function getFreeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Failed to bind ephemeral loopback port.")));
        return;
      }
      const { port } = addr;
      srv.close((err) => err ? reject(err) : resolve(port));
    });
  });
}
async function fetchCdpVersion(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(2e3)
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}
async function fetchCdpTargets(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(2e3)
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}
async function cdpSendCommand(wsUrl, method, params = {}, timeoutMs = 8e3) {
  const WsCtor = globalThis.WebSocket;
  if (typeof WsCtor !== "function") {
    throw new Error("Node runtime does not support native WebSocket (Node 22+ required).");
  }
  const ws = new WsCtor(wsUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`CDP connect timeout (${method})`)), timeoutMs);
    ws.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
    ws.addEventListener(
      "error",
      () => {
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket connection failed (${method})`));
      },
      { once: true }
    );
  });
  try {
    const reqId = 1;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        ws.removeEventListener("message", handleMessage);
        ws.removeEventListener("close", handleClose);
        reject(new Error(`CDP command timeout (${method})`));
      }, timeoutMs);
      const handleClose = () => {
        clearTimeout(timer);
        ws.removeEventListener("message", handleMessage);
        reject(new Error(`CDP WebSocket closed before reply (${method})`));
      };
      const handleMessage = (ev) => {
        try {
          const parsed = JSON.parse(String(ev.data));
          if (parsed.id === reqId) {
            clearTimeout(timer);
            ws.removeEventListener("message", handleMessage);
            ws.removeEventListener("close", handleClose);
            if (parsed.error) {
              reject(new Error(parsed.error.message || `CDP error (${method})`));
            } else {
              resolve(parsed.result);
            }
          }
        } catch {
        }
      };
      ws.addEventListener("message", handleMessage);
      ws.addEventListener("close", handleClose, { once: true });
      ws.send(JSON.stringify({ id: reqId, method, params }));
    });
  } finally {
    try {
      ws.close();
    } catch {
    }
  }
}
async function removeProfileDirSafe(profileDir) {
  if (!profileDir) return;
  try {
    await fs.promises.rm(profileDir, {
      recursive: true,
      force: true,
      maxRetries: 8,
      retryDelay: 250
    });
  } catch {
  }
}

// server.ts
dotenv.config();
var __filename = fileURLToPath(import.meta.url);
var __dirname = path2.dirname(__filename);
var app = express();
var PORT = Number(process.env.PORT || 3e3);
app.use(express.json({ limit: "10mb" }));
var IG_WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";
var IG_ANDROID_UA = "Instagram 317.0.0.34.109 Android (33/13; 420dpi; 1080x2400; Google/google; Pixel 7; panther; gs201; en_US; 571888687)";
var IG_WEB_APP_ID = "936619743392459";
function buildIgWebHeaders(csrfToken, cookieHeader, referer, rolloutHash, extra = {}) {
  return {
    "User-Agent": IG_WEB_UA,
    Accept: "*/*",
    "X-IG-App-ID": IG_WEB_APP_ID,
    "X-ASBD-ID": "129477",
    "X-Requested-With": "XMLHttpRequest",
    ...csrfToken ? { "X-CSRFToken": csrfToken } : {},
    ...rolloutHash ? { "X-Instagram-AJAX": rolloutHash } : {},
    Origin: "https://www.instagram.com",
    Referer: referer,
    "Sec-Fetch-Site": "same-origin",
    "Sec-Fetch-Mode": "cors",
    "Sec-Fetch-Dest": "empty",
    ...cookieHeader ? { Cookie: cookieHeader } : {},
    ...extra
  };
}
var ALLOWED_MEDIA_HOST_SUFFIXES = ["cdninstagram.com", "fbcdn.net", "instagram.com"];
function isAllowedMediaHost(hostname) {
  const lower = hostname.toLowerCase();
  return ALLOWED_MEDIA_HOST_SUFFIXES.some(
    (suffix) => lower === suffix || lower.endsWith(`.${suffix}`)
  );
}
function parseSessionCookieInput(rawInput) {
  const trimmed = String(rawInput || "").trim();
  const extraCookies = /* @__PURE__ */ new Map();
  let sessionid = "";
  let dsUserId = "";
  let csrftoken = "";
  if (trimmed.includes("sessionid=")) {
    for (const part of trimmed.split(";")) {
      const idx = part.indexOf("=");
      if (idx <= 0) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (!k || !v || /[\r\n]/.test(k) || /[\r\n]/.test(v)) continue;
      if (k === "sessionid") {
        try {
          sessionid = decodeURIComponent(v);
        } catch {
          sessionid = v;
        }
      } else if (k === "ds_user_id") {
        dsUserId = v;
      } else if (k === "csrftoken") {
        csrftoken = v;
      } else {
        extraCookies.set(k, v);
      }
    }
  } else {
    try {
      sessionid = decodeURIComponent(trimmed);
    } catch {
      sessionid = trimmed;
    }
  }
  if (!dsUserId && sessionid) {
    const firstPart = sessionid.split(/%3A|:/)[0];
    if (/^\d+$/.test(firstPart)) {
      dsUserId = firstPart;
    }
  }
  const parts = [`sessionid=${encodeURIComponent(sessionid)}`];
  if (dsUserId) parts.push(`ds_user_id=${dsUserId}`);
  if (csrftoken) parts.push(`csrftoken=${csrftoken}`);
  for (const [k, v] of extraCookies.entries()) {
    parts.push(`${k}=${v}`);
  }
  return {
    sessionid,
    dsUserId,
    csrftoken,
    cookieHeader: parts.join("; ")
  };
}
function parseCookieHeaderToMap(cookieStr) {
  const map = {};
  if (!cookieStr) return map;
  for (const part of cookieStr.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    map[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return map;
}
function rawHttpsRequest(urlStr, method, headers, body, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (redirectCount > 4) {
      return reject(new Error("Too many redirects from Instagram"));
    }
    const u = new URL(urlStr);
    const reqHeaders = {
      "Accept-Language": "en-US,en;q=0.9",
      Connection: "close",
      ...headers
    };
    if (body !== void 0 && method === "POST") {
      reqHeaders["Content-Length"] = Buffer.byteLength(body, "utf8");
    }
    const req = https.request(
      {
        hostname: u.hostname,
        path: u.pathname + u.search,
        method,
        headers: reqHeaders
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(Buffer.from(c)));
        res.on("end", () => {
          const status = res.statusCode || 500;
          const location = res.headers.location;
          if (status >= 300 && status < 400 && location) {
            const nextUrl = new URL(location, urlStr).toString();
            let nextCookieHeader = headers.Cookie || "";
            const newCookies = res.headers["set-cookie"];
            if (newCookies) {
              const prevJar = parseCookieHeaderToMap(nextCookieHeader);
              const merged = mergeCookieJar(prevJar, newCookies);
              nextCookieHeader = formatCookieHeader(merged);
            }
            const nextHeaders = {
              ...headers,
              Referer: urlStr,
              ...nextCookieHeader ? { Cookie: nextCookieHeader } : {}
            };
            const isSameDomain = new URL(nextUrl).hostname.endsWith("instagram.com");
            const shouldPreservePost = method === "POST" && body !== void 0 && (status === 307 || status === 308 || isSameDomain);
            const nextMethod = shouldPreservePost ? "POST" : "GET";
            const nextBody = shouldPreservePost ? body : void 0;
            rawHttpsRequest(nextUrl, nextMethod, nextHeaders, nextBody, redirectCount + 1).then(resolve).catch(reject);
            return;
          }
          resolve({
            status,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8")
          });
        });
      }
    );
    req.setTimeout(15e3, () => req.destroy(new Error("Instagram request timed out")));
    req.on("error", reject);
    if (body !== void 0 && method === "POST") {
      req.write(body, "utf8");
    }
    req.end();
  });
}
var pendingLogins = /* @__PURE__ */ new Map();
function prunePendingLogins() {
  const cutoff = Date.now() - 10 * 60 * 1e3;
  for (const [token, entry] of pendingLogins.entries()) {
    if (entry.createdAt < cutoff) {
      pendingLogins.delete(token);
    }
  }
  while (pendingLogins.size > 200) {
    const oldest = pendingLogins.keys().next().value;
    if (!oldest) break;
    pendingLogins.delete(oldest);
  }
}
function createLoginToken(session) {
  prunePendingLogins();
  const token = crypto2.randomBytes(24).toString("hex");
  pendingLogins.set(token, { ...session, createdAt: Date.now() });
  return token;
}
async function fetchInstagramLoginBootstrap() {
  let cookieJar = {};
  const res = await rawHttpsRequest("https://www.instagram.com/accounts/login/", "GET", {
    "User-Agent": IG_WEB_UA,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    Referer: "https://www.instagram.com/",
    "Sec-Fetch-Site": "same-origin",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Dest": "document"
  });
  cookieJar = mergeCookieJar(cookieJar, res.headers["set-cookie"]);
  const meta = parseInstagramLoginMeta(res.headers, res.body);
  if (meta?.datr && !cookieJar.datr) cookieJar.datr = meta.datr;
  if (meta?.mid && !cookieJar.mid) cookieJar.mid = meta.mid;
  if (meta?.csrfToken && !cookieJar.csrftoken) cookieJar.csrftoken = meta.csrfToken;
  if (!meta) {
    throw new Error("Could not retrieve Instagram login encryption keys. Try connecting with a sessionid cookie instead.");
  }
  const csrfToken = cookieJar.csrftoken || meta.csrfToken || "";
  if (!csrfToken) {
    throw new Error("Could not initialize an Instagram CSRF session. Try again or use a sessionid cookie.");
  }
  cookieJar.csrftoken = csrfToken;
  return {
    cookieJar,
    csrfToken,
    keyId: meta.keyId,
    publicKeyHex: meta.publicKeyHex,
    version: meta.version,
    rolloutHash: meta.rolloutHash
  };
}
async function fetchDirectApiJson(apiPathAndQuery, parsedAuth, rolloutHash, userAgent) {
  const attempts = [
    {
      url: `https://www.instagram.com/api/v1/${apiPathAndQuery}`,
      headers: buildIgWebHeaders(
        parsedAuth.csrftoken,
        parsedAuth.cookieHeader,
        "https://www.instagram.com/direct/inbox/",
        rolloutHash,
        userAgent ? { "User-Agent": userAgent } : {}
      )
    },
    {
      url: `https://i.instagram.com/api/v1/${apiPathAndQuery}`,
      headers: {
        "User-Agent": IG_ANDROID_UA,
        Accept: "*/*",
        "X-IG-App-ID": IG_WEB_APP_ID,
        "Sec-Fetch-Site": "none",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Dest": "empty",
        ...parsedAuth.csrftoken ? { "X-CSRFToken": parsedAuth.csrftoken } : {},
        Cookie: parsedAuth.cookieHeader
      }
    }
  ];
  let lastStatus = 500;
  let lastJson = null;
  for (const attempt of attempts) {
    const res = await rawHttpsRequest(attempt.url, "GET", attempt.headers);
    lastStatus = res.status;
    let parsed = null;
    try {
      parsed = JSON.parse(res.body);
    } catch {
      parsed = null;
    }
    lastJson = parsed;
    const isUaMismatch = parsed && String(parsed.message || "").toLowerCase().includes("useragent mismatch");
    const shouldRetryNextHost = res.status === 404 || parsed === null || isUaMismatch;
    if (!shouldRetryNextHost) {
      return { status: res.status, json: parsed };
    }
  }
  return { status: lastStatus, json: lastJson };
}
async function scanInstagramInbox(parsedAuth, maxPages, rolloutHash, options = {}) {
  const fetchJson = options.customFetcher || ((p) => fetchDirectApiJson(p, parsedAuth, rolloutHash, options.userAgent));
  const { status: inboxStatus, json: inboxJson } = await fetchJson(
    "direct_v2/inbox/?persistentBadging=true&folder=&limit=20&thread_message_limit=25"
  );
  if (!inboxJson) {
    return {
      ok: false,
      statusCode: inboxStatus >= 400 ? inboxStatus : 401,
      message: inboxStatus === 404 ? "Instagram returned 404 on direct_v2/inbox \u2014 your sessionid may be invalid/expired or blocked from this server IP." : "Instagram rejected the session (expired, challenged, or returned non-JSON HTML)."
    };
  }
  if (inboxStatus >= 400 || !inboxJson?.inbox) {
    const detail = inboxJson?.message || inboxJson?.content?.status || (inboxJson?.challenge ? "challenge_required" : "") || `HTTP ${inboxStatus}`;
    return {
      ok: false,
      statusCode: inboxStatus >= 400 ? inboxStatus : 401,
      message: `Instagram denied inbox access (${detail}). Refresh your session or approve any security prompt in the Instagram app.`
    };
  }
  options.onInboxVerified?.();
  const parsed = await buildFriendsFromDirectInbox(inboxJson, parsedAuth.dsUserId, maxPages, fetchJson);
  return {
    ok: true,
    username: parsed.username,
    friends: parsed.friends
  };
}
var browserLoginSessions = /* @__PURE__ */ new Map();
function scheduleBrowserSessionEviction(sessionId) {
  const timer = setTimeout(() => {
    browserLoginSessions.delete(sessionId);
  }, 6e4);
  timer.unref?.();
}
async function closeBrowserLoginSession(session, phase, message) {
  session.stopped = true;
  if (phase) session.phase = phase;
  if (message) session.message = message;
  if (session.browserWsUrl) {
    try {
      await cdpSendCommand(session.browserWsUrl, "Browser.close", {}, 1500);
    } catch {
    }
  }
  try {
    if (!session.proc.killed && session.proc.exitCode === null) {
      session.proc.kill();
    }
  } catch {
  }
  await removeProfileDirSafe(session.profileDir);
  scheduleBrowserSessionEviction(session.id);
}
async function fetchDirectApiViaCdpPage(pageWsUrl, apiPathAndQuery, csrfToken) {
  try {
    const expr = `(async (pathAndQuery, csrf) => {
      try {
        const headers = {
          'x-ig-app-id': ${JSON.stringify(IG_WEB_APP_ID)},
          'x-requested-with': 'XMLHttpRequest',
        };
        if (csrf) headers['x-csrftoken'] = csrf;
        const res = await fetch('/api/v1/' + pathAndQuery, {
          method: 'GET',
          credentials: 'include',
          headers,
        });
        const text = await res.text();
        return JSON.stringify({ status: res.status, text });
      } catch (e) {
        return JSON.stringify({ status: 0, text: '' });
      }
    })(${JSON.stringify(apiPathAndQuery)}, ${JSON.stringify(csrfToken)})`;
    const evalRes = await cdpSendCommand(
      pageWsUrl,
      "Runtime.evaluate",
      { expression: expr, awaitPromise: true, returnByValue: true },
      12e3
    );
    const rawVal = evalRes?.result?.value;
    if (typeof rawVal !== "string") return { status: 0, json: null };
    const outer = JSON.parse(rawVal);
    let parsedJson = null;
    try {
      parsedJson = outer.text ? JSON.parse(outer.text) : null;
    } catch {
      parsedJson = null;
    }
    return { status: Number(outer.status || 0), json: parsedJson };
  } catch {
    return { status: 0, json: null };
  }
}
async function runBrowserLoginWatcher(session) {
  let versionInfo = null;
  for (let attempt = 0; attempt < 40 && !session.stopped; attempt++) {
    versionInfo = await fetchCdpVersion(session.port);
    if (versionInfo?.webSocketDebuggerUrl) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  if (session.stopped) return;
  if (!versionInfo?.webSocketDebuggerUrl) {
    await closeBrowserLoginSession(
      session,
      "error",
      `Could not attach to the ${session.browserName} window. Try closing extra windows or use Cookie login.`
    );
    return;
  }
  session.browserWsUrl = versionInfo.webSocketDebuggerUrl;
  const rawUa = String(versionInfo["User-Agent"] || "");
  if (rawUa && !rawUa.includes("HeadlessChrome")) {
    session.browserUserAgent = rawUa;
  }
  session.phase = "waiting";
  session.message = `Sign in on the official Instagram page inside ${session.browserName}.`;
  let scanFailureCount = 0;
  while (!session.stopped) {
    if (Date.now() - session.createdAt > 5 * 60 * 1e3) {
      await closeBrowserLoginSession(
        session,
        "error",
        "Official Instagram login timed out after 5 minutes. Please try again."
      );
      return;
    }
    const targets = await fetchCdpTargets(session.port);
    const pageTargets = targets.filter((t) => t.type === "page" && t.url);
    const classified = pageTargets.map((t) => ({ target: t, stage: classifyInstagramPageUrl(t.url) }));
    if (classified.some((item) => item.stage === "challenge")) {
      session.phase = "challenge";
      session.message = `Finish Instagram's security check inside the ${session.browserName} window.`;
      await new Promise((r) => setTimeout(r, 1e3));
      continue;
    }
    if (classified.some((item) => item.stage === "2fa")) {
      session.phase = "2fa";
      session.message = `Enter your 2FA code directly inside the ${session.browserName} window.`;
      await new Promise((r) => setTimeout(r, 1e3));
      continue;
    }
    const authItem = classified.find((item) => item.stage === "authenticated");
    if (!authItem) {
      session.phase = "waiting";
      session.message = `Waiting for you to sign in inside ${session.browserName}...`;
      await new Promise((r) => setTimeout(r, 1e3));
      continue;
    }
    let cookiesRes = null;
    try {
      cookiesRes = await cdpSendCommand(session.browserWsUrl, "Storage.getCookies");
    } catch {
      cookiesRes = null;
    }
    const extracted = extractInstagramCookiesFromCdp(cookiesRes?.cookies || []);
    if (!extracted) {
      session.phase = "waiting";
      await new Promise((r) => setTimeout(r, 1e3));
      continue;
    }
    const parsedAuth = parseSessionCookieInput(extracted.cookieHeader);
    const pageWsUrl = authItem.target.webSocketDebuggerUrl;
    let targetHost = "";
    try {
      targetHost = new URL(authItem.target.url).hostname.toLowerCase();
    } catch {
      targetHost = "";
    }
    const combinedFetcher = async (apiPathAndQuery) => {
      const nodeRes = await fetchDirectApiJson(
        apiPathAndQuery,
        parsedAuth,
        void 0,
        session.browserUserAgent
      );
      if (nodeRes.json && nodeRes.status < 400) {
        return nodeRes;
      }
      if (pageWsUrl && targetHost === "www.instagram.com") {
        const browserRes = await fetchDirectApiViaCdpPage(pageWsUrl, apiPathAndQuery, extracted.csrftoken);
        if (browserRes.json || browserRes.status > 0) {
          return browserRes;
        }
      }
      return nodeRes;
    };
    const scan = await scanInstagramInbox(parsedAuth, 3, void 0, {
      userAgent: session.browserUserAgent,
      customFetcher: combinedFetcher,
      onInboxVerified: () => {
        session.phase = "scanning";
        session.message = "Signed in! Scanning your Instagram DM reels...";
      }
    });
    if (session.stopped) return;
    if (!scan.ok) {
      const lowerMsg = scan.message.toLowerCase();
      const isPendingChallenge = lowerMsg.includes("challenge") || lowerMsg.includes("checkpoint") || lowerMsg.includes("login_required");
      if (isPendingChallenge && scanFailureCount < 15) {
        scanFailureCount++;
        session.phase = "challenge";
        session.message = `Complete verification in ${session.browserName} so Instagram unlocks Direct messages...`;
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      scanFailureCount++;
      if (scanFailureCount < 3 && scan.statusCode !== 429) {
        await new Promise((r) => setTimeout(r, 1200));
        continue;
      }
      await closeBrowserLoginSession(session, "error", scan.message);
      return;
    }
    if (scan.friends.length === 0) {
      await closeBrowserLoginSession(
        session,
        "error",
        `Signed in as @${scan.username}, but your Instagram inbox has zero DM threads to analyze.`
      );
      return;
    }
    session.result = {
      username: scan.username,
      friends: scan.friends,
      sessionCookie: extracted.cookieHeader
    };
    await closeBrowserLoginSession(session, "complete", `Signed in as @${scan.username}!`);
    return;
  }
}
app.post("/api/ig/browser-login/start", async (req, res) => {
  try {
    if (!isLoopbackIp(req.socket.remoteAddress)) {
      return res.status(400).json({
        status: "fail",
        code: "REMOTE_UNSUPPORTED",
        message: "Opening a local browser login window only works when running Reel Wrapped locally on your machine."
      });
    }
    const browser = findInstalledChromiumBrowser();
    if (!browser) {
      return res.status(400).json({
        status: "fail",
        code: "NO_LOCAL_BROWSER",
        message: "No Chrome, Edge, or Brave browser was found on this machine. Use sessionid cookie or password login instead."
      });
    }
    for (const existing of browserLoginSessions.values()) {
      if (!existing.stopped) {
        await closeBrowserLoginSession(existing, "cancelled", "Replaced by a new login window.");
      }
    }
    const port = await getFreeLoopbackPort();
    const profileDir = fs2.mkdtempSync(path2.join(os.tmpdir(), "reel-wrapped-ig-"));
    const sessionId = crypto2.randomBytes(16).toString("hex");
    const proc = spawn(
      browser.executablePath,
      [
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profileDir}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-sync",
        "--new-window",
        "--window-size=480,780",
        "https://www.instagram.com/accounts/login/"
      ],
      { stdio: "ignore" }
    );
    const session = {
      id: sessionId,
      browserName: browser.name,
      profileDir,
      port,
      proc,
      phase: "launching",
      message: `Opening official Instagram login in ${browser.name}...`,
      stopped: false,
      createdAt: Date.now()
    };
    browserLoginSessions.set(sessionId, session);
    proc.on("error", (err) => {
      if (!session.stopped) {
        void closeBrowserLoginSession(
          session,
          "error",
          `Failed to launch ${browser.name}: ${err?.message || "unknown error"}`
        );
      }
    });
    proc.on("exit", () => {
      if (!session.stopped) {
        session.stopped = true;
        session.phase = "cancelled";
        session.message = `${browser.name} window was closed before finishing Instagram login.`;
        scheduleBrowserSessionEviction(session.id);
      }
      void removeProfileDirSafe(session.profileDir);
    });
    void runBrowserLoginWatcher(session);
    return res.json({
      status: "started",
      sessionId,
      browserName: browser.name,
      message: session.message
    });
  } catch (err) {
    return res.status(500).json({
      status: "fail",
      message: err?.message || "Could not launch browser login window."
    });
  }
});
app.get("/api/ig/browser-login/status", (req, res) => {
  const sessionId = String(req.query.sessionId || "").trim();
  const session = browserLoginSessions.get(sessionId);
  if (!session) {
    return res.status(404).json({
      status: "error",
      message: "Browser login session expired or not found."
    });
  }
  if (session.phase === "complete" && session.result) {
    return res.json({
      status: "ok",
      phase: session.phase,
      message: session.message,
      username: session.result.username,
      friends: session.result.friends,
      sessionCookie: session.result.sessionCookie
    });
  }
  if (session.phase === "cancelled") {
    return res.json({
      status: "cancelled",
      phase: session.phase,
      message: session.message
    });
  }
  if (session.phase === "error") {
    return res.json({
      status: "error",
      phase: session.phase,
      message: session.message
    });
  }
  return res.json({
    status: "pending",
    phase: session.phase,
    browserName: session.browserName,
    message: session.message
  });
});
app.post("/api/ig/browser-login/cancel", async (req, res) => {
  const sessionId = String(req.body?.sessionId || "").trim();
  const session = browserLoginSessions.get(sessionId);
  if (session && !session.stopped) {
    await closeBrowserLoginSession(session, "cancelled", "Login cancelled.");
  }
  return res.json({ status: "ok" });
});
app.post("/api/ig/scan-session", async (req, res) => {
  try {
    const rawCookie = String(req.body?.sessionCookie || "").trim();
    const maxPages = Math.min(10, Math.max(1, Number(req.body?.pages || 3)));
    if (!rawCookie) {
      return res.status(400).json({ status: "fail", message: "A valid Instagram sessionid cookie is required." });
    }
    const parsedAuth = parseSessionCookieInput(rawCookie);
    if (!parsedAuth.sessionid) {
      return res.status(400).json({ status: "fail", message: "Could not find sessionid in the provided cookie." });
    }
    const result = await scanInstagramInbox(parsedAuth, maxPages);
    if (!result.ok) {
      return res.status(result.statusCode).json({ status: "fail", message: result.message });
    }
    return res.json({
      status: "ok",
      username: result.username,
      friends: result.friends
    });
  } catch (err) {
    return res.status(500).json({
      status: "fail",
      message: err?.message || "Failed to scan Instagram session."
    });
  }
});
app.post("/api/ig/login", async (req, res) => {
  try {
    const username = String(req.body?.username || "").trim();
    const password = String(req.body?.password || "");
    if (!username || !password) {
      return res.status(400).json({
        status: "fail",
        message: "Both Instagram username (or email) and password are required."
      });
    }
    const boot = await fetchInstagramLoginBootstrap();
    const encPassword = encryptInstagramPassword(
      password,
      boot.publicKeyHex,
      boot.keyId,
      boot.version
    );
    const formBody = new URLSearchParams({
      enc_password: encPassword,
      username,
      queryParams: "{}",
      optIntoOneTap: "false",
      trustedDeviceRecords: "{}"
    }).toString();
    const loginRes = await rawHttpsRequest(
      "https://www.instagram.com/api/v1/web/accounts/login/ajax/",
      "POST",
      buildIgWebHeaders(
        boot.csrfToken,
        formatCookieHeader(boot.cookieJar),
        "https://www.instagram.com/accounts/login/",
        boot.rolloutHash,
        { "Content-Type": "application/x-www-form-urlencoded" }
      ),
      formBody
    );
    const updatedJar = mergeCookieJar(boot.cookieJar, loginRes.headers["set-cookie"]);
    const nextCsrf = updatedJar.csrftoken || boot.csrfToken;
    updatedJar.csrftoken = nextCsrf;
    let loginJson = {};
    try {
      loginJson = JSON.parse(loginRes.body);
    } catch {
      return res.status(502).json({
        status: "fail",
        message: "Instagram blocked or returned a non-JSON response during login. Try signing in via sessionid cookie."
      });
    }
    if (loginJson?.authenticated && updatedJar.sessionid) {
      const sessionCookie = formatCookieHeader(updatedJar);
      const parsedAuth = parseSessionCookieInput(sessionCookie);
      const scan = await scanInstagramInbox(parsedAuth, 3, boot.rolloutHash);
      if (!scan.ok) {
        return res.status(scan.statusCode).json({ status: "fail", message: scan.message });
      }
      return res.json({
        status: "ok",
        username: scan.username || username,
        friends: scan.friends,
        sessionCookie
      });
    }
    if (loginJson?.two_factor_required && loginJson?.two_factor_info?.two_factor_identifier) {
      const info = loginJson.two_factor_info;
      const totpOn = Boolean(info.totp_two_factor_on);
      const smsOn = Boolean(info.sms_two_factor_on);
      const whatsappOn = Boolean(info.whatsapp_two_factor_on);
      const trustedNotificationOn = Boolean(
        info.show_trusted_device_option || info.trusted_notification_polling_nonce
      );
      const obfuscatedPhone = String(info.obfuscated_phone_number || "");
      const smsNotAllowedReason = String(info.sms_not_allowed_reason || "");
      console.log(`[Instagram Login] 2FA required for @${username}:`, {
        totpOn,
        smsOn,
        whatsappOn,
        trustedNotificationOn,
        obfuscatedPhone,
        smsNotAllowedReason
      });
      let preferredMethod = "1";
      if (totpOn) preferredMethod = "3";
      else if (whatsappOn && !smsOn) preferredMethod = "6";
      const methodParts = [];
      if (totpOn) methodParts.push("Authenticator app (no SMS sent automatically)");
      if (trustedNotificationOn) methodParts.push("Check notification on a trusted device");
      if (whatsappOn) methodParts.push("WhatsApp code");
      if (smsOn) methodParts.push(`SMS${obfuscatedPhone ? ` (${obfuscatedPhone})` : ""}`);
      const loginToken = createLoginToken({
        kind: "2fa",
        username: String(info.username || username),
        cookieJar: updatedJar,
        csrfToken: nextCsrf,
        rolloutHash: boot.rolloutHash,
        twoFactorIdentifier: String(info.two_factor_identifier),
        verificationMethod: preferredMethod,
        trustedNotificationNonce: info.trusted_notification_polling_nonce ? String(info.trusted_notification_polling_nonce) : void 0,
        deviceId: `android-${crypto2.randomBytes(8).toString("hex")}`
      });
      return res.status(200).json({
        status: "two_factor_required",
        loginToken,
        username: String(info.username || username),
        methodLabel: methodParts.join(" \xB7 ") || "Verification code",
        totpOn,
        smsOn,
        whatsappOn,
        trustedNotificationOn,
        obfuscatedPhone,
        smsNotAllowedReason
      });
    }
    if (loginJson?.checkpoint_url || loginJson?.challenge?.api_path || loginJson?.message === "checkpoint_required") {
      const rawChallengeTarget = String(loginJson.challenge?.api_path || loginJson.checkpoint_url || "");
      const safePath = sanitizeInstagramChallengePath(rawChallengeTarget);
      const apiPath = toInstagramChallengeApiPath(safePath || "/api/v1/challenge/");
      let currentJar = { ...updatedJar };
      let currentCsrf = nextCsrf;
      let challengeStep = "verify_code";
      let challengeMessage = "Instagram requested a security checkpoint confirmation.";
      let isLoginReview = false;
      let hasEmailOption = true;
      let hasSmsOption = true;
      try {
        const chRes = await rawHttpsRequest(
          `https://www.instagram.com${apiPath}`,
          "GET",
          buildIgWebHeaders(
            currentCsrf,
            formatCookieHeader(currentJar),
            "https://www.instagram.com/accounts/login/",
            boot.rolloutHash
          )
        );
        currentJar = mergeCookieJar(currentJar, chRes.headers["set-cookie"]);
        if (currentJar.csrftoken) currentCsrf = currentJar.csrftoken;
        let chJson = null;
        try {
          chJson = JSON.parse(chRes.body);
        } catch {
          const csrfMatch = chRes.body.match(/"csrf_token"\s*:\s*"([^"]+)"/);
          if (csrfMatch) {
            currentCsrf = csrfMatch[1];
            currentJar.csrftoken = currentCsrf;
          }
        }
        if (chJson?.step_name) {
          challengeStep = String(chJson.step_name);
        }
        if (challengeStep === "delta_login_review") {
          isLoginReview = true;
          challengeMessage = 'Instagram wants you to confirm this suspicious login ("This Was Me") either here or in your Instagram app.';
        } else if (chJson?.step_data?.phone_number && chJson?.step_data?.email) {
          challengeMessage = `Choose Email (${chJson.step_data.email}) or SMS (${chJson.step_data.phone_number}) to send a security code.`;
        } else if (chJson?.step_data?.phone_number) {
          hasEmailOption = false;
          challengeMessage = `Send or enter the security code for ${chJson.step_data.phone_number}.`;
        } else if (chJson?.step_data?.email) {
          hasSmsOption = false;
          challengeMessage = `Send or enter the security code for ${chJson.step_data.email}.`;
        } else if (chJson?.step_data?.choice) {
          challengeMessage = "Choose Email or SMS below to send your security checkpoint code.";
        }
      } catch {
      }
      const loginToken = createLoginToken({
        kind: "challenge",
        username,
        cookieJar: currentJar,
        csrfToken: currentCsrf,
        rolloutHash: boot.rolloutHash,
        challengePath: apiPath
      });
      return res.status(200).json({
        status: "challenge_required",
        loginToken,
        stepName: challengeStep,
        message: challengeMessage,
        isLoginReview,
        hasEmailOption,
        hasSmsOption
      });
    }
    if (loginRes.status === 429) {
      return res.status(429).json({
        status: "fail",
        message: "Instagram rate-limited login attempts from this IP. Wait a few minutes or connect with a sessionid cookie."
      });
    }
    if (loginJson?.user === false) {
      return res.status(401).json({
        status: "fail",
        message: "No Instagram account found with that username or email."
      });
    }
    if (loginJson?.user === true && loginJson?.authenticated === false) {
      return res.status(401).json({
        status: "fail",
        message: "Incorrect Instagram password. Please check your credentials and try again."
      });
    }
    return res.status(401).json({
      status: "fail",
      message: loginJson?.message || "Instagram did not grant a session. Try again or use a sessionid cookie."
    });
  } catch (err) {
    return res.status(500).json({
      status: "fail",
      message: err?.message || "Instagram login failed."
    });
  }
});
app.post("/api/ig/login/2fa/resend-sms", async (req, res) => {
  try {
    const loginToken = String(req.body?.loginToken || "").trim();
    const pending = pendingLogins.get(loginToken);
    if (!pending || pending.kind !== "2fa" || !pending.twoFactorIdentifier) {
      return res.status(400).json({
        status: "fail",
        message: "Two-factor session expired. Please sign in again or use a sessionid cookie."
      });
    }
    const smsBody = new URLSearchParams({
      two_factor_identifier: pending.twoFactorIdentifier,
      username: pending.username,
      device_id: pending.deviceId || `android-${crypto2.randomBytes(8).toString("hex")}`,
      ...pending.csrfToken ? { csrf_token: pending.csrfToken } : {}
    }).toString();
    const candidateUrls = [
      "https://www.instagram.com/api/v1/web/accounts/send_two_factor_login_sms/",
      "https://i.instagram.com/api/v1/accounts/send_two_factor_login_sms/",
      "https://www.instagram.com/api/v1/web/accounts/resend_two_factor_sms/",
      "https://www.instagram.com/accounts/login/ajax/two_factor/resend_sms/",
      "https://i.instagram.com/api/v1/two_factor/resend_sms/"
    ];
    let lastStatus = 400;
    let lastJson = null;
    let success = false;
    let phone = "";
    for (const url of candidateUrls) {
      const isMobile = url.includes("i.instagram.com");
      const reqHeaders = isMobile ? {
        "User-Agent": IG_ANDROID_UA,
        "X-IG-Capabilities": "36r/Fx8=",
        "X-IG-Connection-Type": "WIFI",
        "X-CSRFToken": pending.csrfToken,
        Cookie: formatCookieHeader(pending.cookieJar),
        "Content-Type": "application/x-www-form-urlencoded"
      } : buildIgWebHeaders(
        pending.csrfToken,
        formatCookieHeader(pending.cookieJar),
        "https://www.instagram.com/accounts/login/two_factor",
        pending.rolloutHash,
        { "Content-Type": "application/x-www-form-urlencoded" }
      );
      try {
        const smsRes = await rawHttpsRequest(url, "POST", reqHeaders, smsBody);
        pending.cookieJar = mergeCookieJar(pending.cookieJar, smsRes.headers["set-cookie"]);
        if (pending.cookieJar.csrftoken) pending.csrfToken = pending.cookieJar.csrftoken;
        lastStatus = smsRes.status;
        try {
          lastJson = JSON.parse(smsRes.body);
        } catch {
          lastJson = null;
        }
        console.log(`[Instagram 2FA SMS] Endpoint ${url} returned HTTP ${smsRes.status}:`, lastJson);
        if (smsRes.status === 200 && lastJson?.status !== "fail") {
          success = true;
          if (lastJson?.two_factor_info?.two_factor_identifier) {
            pending.twoFactorIdentifier = String(lastJson.two_factor_info.two_factor_identifier);
          }
          pending.verificationMethod = "1";
          phone = String(lastJson?.two_factor_info?.obfuscated_phone_number || "");
          break;
        }
      } catch (err) {
        console.warn(`[Instagram 2FA SMS] Endpoint ${url} failed:`, err?.message);
      }
    }
    if (!success) {
      const isTotp = pending.verificationMethod === "3" || lastJson?.two_factor_info?.totp_two_factor_on;
      const rawMsg = String(lastJson?.message || "").toLowerCase();
      let reason = lastJson?.message || lastJson?.two_factor_info?.sms_not_allowed_reason;
      if (isTotp || rawMsg.includes("sms_not_allowed") || rawMsg.includes("authenticator")) {
        reason = "Instagram has Authenticator App (TOTP) enabled for this account and declined sending an SMS code. Open Google Authenticator, Duo, or your phone authenticator app to enter the 6-digit code.";
      } else if (rawMsg.includes("checkpoint_required")) {
        reason = 'Instagram flagged this login as suspicious and declined SMS dispatch. Open the Instagram app on your phone, tap "This Was Me", or connect instantly using your sessionid cookie.';
      } else if (!reason) {
        reason = "Instagram declined sending an SMS verification code (carrier rate-limit or SMS disabled by Meta for this account). Try entering your 6-digit code from Google Authenticator, approve the notification in the Instagram app, or connect via sessionid cookie.";
      }
      return res.status(lastStatus >= 400 ? lastStatus : 400).json({
        status: "fail",
        message: reason,
        isTotp: Boolean(isTotp)
      });
    }
    return res.json({
      status: "sms_sent",
      message: phone ? `Instagram accepted the SMS request for ${phone}. Check your texts for the 6-digit code.` : "Instagram accepted the SMS request. Check your phone for the 6-digit code."
    });
  } catch (err) {
    return res.status(500).json({
      status: "fail",
      message: err?.message || "Failed to request Instagram SMS code."
    });
  }
});
app.post("/api/ig/login/2fa/poll", async (req, res) => {
  try {
    const loginToken = String(req.body?.loginToken || "").trim();
    const pending = pendingLogins.get(loginToken);
    if (!pending || pending.kind !== "2fa" || !pending.twoFactorIdentifier) {
      return res.status(400).json({
        status: "fail",
        message: "Two-factor session expired. Please sign in again."
      });
    }
    const pollBody = new URLSearchParams({
      two_factor_identifier: pending.twoFactorIdentifier,
      username: pending.username,
      device_id: pending.deviceId || "android-0000000000000000",
      ...pending.trustedNotificationNonce ? { trusted_notification_polling_nonce: pending.trustedNotificationNonce } : {}
    }).toString();
    const pollRes = await rawHttpsRequest(
      "https://i.instagram.com/api/v1/two_factor/check_trusted_notification_status/",
      "POST",
      {
        "User-Agent": IG_ANDROID_UA,
        "X-IG-App-ID": IG_WEB_APP_ID,
        "X-CSRFToken": pending.csrfToken,
        "Sec-Fetch-Site": "none",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Dest": "empty",
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: formatCookieHeader(pending.cookieJar)
      },
      pollBody
    );
    let pollJson = {};
    try {
      pollJson = JSON.parse(pollRes.body);
    } catch {
      return res.status(502).json({
        status: "fail",
        message: "Unexpected response while checking trusted device approval."
      });
    }
    const reviewStatus = Number(pollJson?.review_status);
    if (reviewStatus !== 1) {
      return res.json({
        status: "pending",
        reviewStatus,
        message: reviewStatus === 0 ? "The login notification was declined on the trusted device." : 'Still waiting for you to tap "Approve" in your Instagram app notification.'
      });
    }
    const completeBody = new URLSearchParams({
      username: pending.username,
      verificationCode: "",
      identifier: pending.twoFactorIdentifier,
      queryParams: '{"next":"/"}',
      trust_signal: "true",
      verification_method: "4"
    }).toString();
    const completeRes = await rawHttpsRequest(
      "https://www.instagram.com/api/v1/web/accounts/login/ajax/two_factor/",
      "POST",
      buildIgWebHeaders(
        pending.csrfToken,
        formatCookieHeader(pending.cookieJar),
        "https://www.instagram.com/accounts/login/two_factor",
        pending.rolloutHash,
        { "Content-Type": "application/x-www-form-urlencoded" }
      ),
      completeBody
    );
    const updatedJar = mergeCookieJar(pending.cookieJar, completeRes.headers["set-cookie"]);
    let completeJson = {};
    try {
      completeJson = JSON.parse(completeRes.body);
    } catch {
    }
    if (!completeJson?.authenticated || !updatedJar.sessionid) {
      return res.status(401).json({
        status: "fail",
        message: completeJson?.message || "Device approval succeeded, but session exchange failed."
      });
    }
    pendingLogins.delete(loginToken);
    const sessionCookie = formatCookieHeader(updatedJar);
    const parsedAuth = parseSessionCookieInput(sessionCookie);
    const scan = await scanInstagramInbox(parsedAuth, 3, pending.rolloutHash);
    if (!scan.ok) {
      return res.status(scan.statusCode).json({ status: "fail", message: scan.message });
    }
    return res.json({
      status: "ok",
      username: scan.username || pending.username,
      friends: scan.friends,
      sessionCookie
    });
  } catch (err) {
    return res.status(500).json({
      status: "fail",
      message: err?.message || "Failed to poll trusted device notification."
    });
  }
});
app.post("/api/ig/login/2fa", async (req, res) => {
  try {
    const loginToken = String(req.body?.loginToken || "").trim();
    const verificationCode = String(req.body?.verificationCode || "").replace(/\s+/g, "");
    if (!loginToken || !/^\d{6,8}$/.test(verificationCode)) {
      return res.status(400).json({
        status: "fail",
        message: "Enter a valid 6-to-8 digit verification code."
      });
    }
    const pending = pendingLogins.get(loginToken);
    if (!pending || pending.kind !== "2fa" || !pending.twoFactorIdentifier) {
      return res.status(400).json({
        status: "fail",
        message: "Two-factor session expired. Please sign in again."
      });
    }
    const submit2fa = async (methodCode) => {
      const formBody = new URLSearchParams({
        username: pending.username,
        verificationCode,
        identifier: pending.twoFactorIdentifier,
        queryParams: '{"next":"/"}',
        trust_signal: "true",
        verification_method: methodCode
      }).toString();
      return rawHttpsRequest(
        "https://www.instagram.com/api/v1/web/accounts/login/ajax/two_factor/",
        "POST",
        buildIgWebHeaders(
          pending.csrfToken,
          formatCookieHeader(pending.cookieJar),
          "https://www.instagram.com/accounts/login/two_factor",
          pending.rolloutHash,
          { "Content-Type": "application/x-www-form-urlencoded" }
        ),
        formBody
      );
    };
    const primaryMethod = pending.verificationMethod || "3";
    const methodOrder = Array.from(/* @__PURE__ */ new Set([primaryMethod, "3", "1", "2", "6"]));
    let twoFaRes = await submit2fa(methodOrder[0]);
    let twoFaJson = {};
    try {
      twoFaJson = JSON.parse(twoFaRes.body);
    } catch {
    }
    for (let i = 1; i < methodOrder.length && !twoFaJson?.authenticated && twoFaRes.status !== 429; i++) {
      const altRes = await submit2fa(methodOrder[i]);
      try {
        const altJson = JSON.parse(altRes.body);
        if (altJson?.authenticated) {
          twoFaRes = altRes;
          twoFaJson = altJson;
          break;
        }
      } catch {
      }
    }
    const updatedJar = mergeCookieJar(pending.cookieJar, twoFaRes.headers["set-cookie"]);
    if (!twoFaJson?.authenticated || !updatedJar.sessionid) {
      return res.status(401).json({
        status: "fail",
        message: twoFaJson?.message || "Verification code was rejected by Instagram."
      });
    }
    pendingLogins.delete(loginToken);
    const sessionCookie = formatCookieHeader(updatedJar);
    const parsedAuth = parseSessionCookieInput(sessionCookie);
    const scan = await scanInstagramInbox(parsedAuth, 3, pending.rolloutHash);
    if (!scan.ok) {
      return res.status(scan.statusCode).json({ status: "fail", message: scan.message });
    }
    return res.json({
      status: "ok",
      username: scan.username || pending.username,
      friends: scan.friends,
      sessionCookie
    });
  } catch (err) {
    return res.status(500).json({
      status: "fail",
      message: err?.message || "Two-factor verification failed."
    });
  }
});
app.post("/api/ig/login/challenge", async (req, res) => {
  try {
    const loginToken = String(req.body?.loginToken || "").trim();
    const securityCode = String(req.body?.securityCode || "").replace(/\s+/g, "");
    const choice = req.body?.choice !== void 0 ? String(req.body.choice) : void 0;
    if (!loginToken) {
      return res.status(400).json({ status: "fail", message: "Missing checkpoint session token." });
    }
    const pending = pendingLogins.get(loginToken);
    if (!pending || pending.kind !== "challenge" || !pending.challengePath) {
      return res.status(400).json({ status: "fail", message: "Checkpoint session expired. Please sign in again." });
    }
    if (!securityCode && choice === void 0) {
      return res.status(400).json({ status: "fail", message: "Enter the security code from your email or SMS." });
    }
    const params = new URLSearchParams();
    if (securityCode) params.set("security_code", securityCode);
    if (choice !== void 0) params.set("choice", choice);
    if (pending.csrfToken) params.set("csrf_token", pending.csrfToken);
    const primaryPath = pending.challengePath;
    const alternatePath = primaryPath.startsWith("/api/v1") ? primaryPath.replace(/^\/api\/v1/, "") : `/api/v1${primaryPath}`;
    const candidatePaths = Array.from(/* @__PURE__ */ new Set([primaryPath, alternatePath]));
    let chRes = null;
    let chJson = null;
    let success = false;
    for (const cPath of candidatePaths) {
      const targetUrl = `https://www.instagram.com${cPath}`;
      try {
        const attemptRes = await rawHttpsRequest(
          targetUrl,
          "POST",
          buildIgWebHeaders(
            pending.csrfToken,
            formatCookieHeader(pending.cookieJar),
            targetUrl,
            pending.rolloutHash,
            { "Content-Type": "application/x-www-form-urlencoded" }
          ),
          params.toString()
        );
        pending.cookieJar = mergeCookieJar(pending.cookieJar, attemptRes.headers["set-cookie"]);
        if (pending.cookieJar.csrftoken) pending.csrfToken = pending.cookieJar.csrftoken;
        let parsed = null;
        try {
          parsed = JSON.parse(attemptRes.body);
        } catch {
          parsed = null;
        }
        chRes = attemptRes;
        chJson = parsed;
        if (attemptRes.status < 400 && (!parsed || parsed.status !== "fail")) {
          success = true;
          break;
        }
      } catch {
      }
    }
    const updatedJar = pending.cookieJar;
    if (updatedJar.sessionid || chJson?.logged_in_user) {
      pendingLogins.delete(loginToken);
      const sessionCookie = formatCookieHeader(updatedJar);
      const parsedAuth = parseSessionCookieInput(sessionCookie);
      const scan = await scanInstagramInbox(parsedAuth, 3, pending.rolloutHash);
      if (!scan.ok) {
        return res.status(scan.statusCode).json({ status: "fail", message: scan.message });
      }
      return res.json({
        status: "ok",
        username: scan.username || pending.username,
        friends: scan.friends,
        sessionCookie
      });
    }
    if (choice !== void 0) {
      if (success) {
        const target = chJson?.step_data?.phone_number || chJson?.step_data?.email || (choice === "1" ? "your email" : "your phone");
        return res.json({
          status: "challenge_code_sent",
          message: `Instagram accepted the request (${target}). Enter the 6-digit code once it arrives.`
        });
      }
      const rawMsg = String(chJson?.message || "").toLowerCase();
      let failMessage = chJson?.message;
      if (!failMessage || rawMsg.includes("checkpoint_required")) {
        failMessage = `Instagram declined dispatching a code via ${choice === "1" ? "Email" : "SMS"}. Meta security policy blocks automated code delivery for unverified client IP addresses. Please open the Instagram app on your phone, tap "This Was Me", or connect instantly using your sessionid cookie.`;
      }
      return res.status(400).json({
        status: "fail",
        message: failMessage
      });
    }
    return res.status(401).json({
      status: "fail",
      message: chJson?.message || "Security code was not accepted by Instagram. Double-check the 6-digit code or connect using a sessionid cookie."
    });
  } catch (err) {
    return res.status(500).json({
      status: "fail",
      message: err?.message || "Checkpoint verification failed."
    });
  }
});
app.post("/api/ig/scan-thread", async (req, res) => {
  try {
    const rawCookie = String(req.body?.sessionCookie || "").trim();
    const threadId = String(req.body?.threadId || "").trim();
    const startCursor = String(req.body?.cursor || "").trim();
    const pages = Math.min(20, Math.max(1, Number(req.body?.pages || 5)));
    if (!rawCookie || !threadId || !startCursor) {
      return res.status(400).json({ status: "fail", message: "Missing sessionCookie, threadId, or cursor." });
    }
    const parsedAuth = parseSessionCookieInput(rawCookie);
    if (!parsedAuth.sessionid) {
      return res.status(400).json({ status: "fail", message: "Invalid sessionid cookie." });
    }
    let cursor = startCursor;
    let hasOlder = true;
    const collected = [];
    for (let p = 0; p < pages && hasOlder && cursor; p++) {
      const tRes = await fetchDirectApiJson(
        `direct_v2/threads/${encodeURIComponent(threadId)}/?cursor=${encodeURIComponent(cursor)}&limit=40`,
        parsedAuth
      );
      if (tRes.status !== 200 || !tRes.json) break;
      const pageThread = tRes.json?.thread;
      const pageItems = pageThread?.items || [];
      for (const item of pageItems) {
        const extracted = extractDirectItemData(item);
        const tsMs = parseTimestampMs(item.timestamp);
        if (extracted.isReel) {
          collected.push({
            id: String(item.item_id || ""),
            userId: String(item.user_id || ""),
            timestampMs: tsMs,
            isReel: true,
            ownerHandle: extracted.ownerHandle,
            captionText: extracted.captionText,
            shortcode: extracted.shortcode,
            reelUrl: extracted.reelUrl,
            videoUrl: extracted.videoUrl
          });
        }
      }
      cursor = pageThread?.oldest_cursor || null;
      hasOlder = Boolean(pageThread?.has_older && cursor && pageItems.length > 0);
    }
    return res.json({
      status: "ok",
      viewerPk: parsedAuth.dsUserId,
      items: collected,
      nextCursor: cursor,
      hasOlder
    });
  } catch (err) {
    return res.status(500).json({ status: "fail", message: err?.message || "Thread scan failed." });
  }
});
app.get("/api/ig/media-proxy", (req, res) => {
  const targetUrl = String(req.query.url || "").trim();
  if (!targetUrl.startsWith("https://")) {
    return res.status(400).send("Invalid media URL");
  }
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return res.status(400).send("Malformed URL");
  }
  if (!isAllowedMediaHost(parsed.hostname)) {
    return res.status(403).send("Host not allowlisted");
  }
  const headers = {
    "User-Agent": IG_WEB_UA,
    Referer: "https://www.instagram.com/",
    Accept: "image/avif,image/webp,image/apng,video/mp4,*/*;q=0.8"
  };
  if (req.headers.range) {
    headers.Range = String(req.headers.range);
  }
  const fetchWithRedirects = (urlToFetch, depth) => {
    if (depth > 3) {
      if (!res.headersSent) res.status(502).send("Too many redirects");
      return;
    }
    let nextParsed;
    try {
      nextParsed = new URL(urlToFetch);
    } catch {
      if (!res.headersSent) res.status(400).send("Malformed redirect URL");
      return;
    }
    if (nextParsed.protocol !== "https:" || !isAllowedMediaHost(nextParsed.hostname)) {
      if (!res.headersSent) res.status(403).send("Redirect target not allowlisted");
      return;
    }
    https.get(urlToFetch, { headers }, (upRes) => {
      const code = upRes.statusCode || 200;
      if (code >= 300 && code < 400 && upRes.headers.location) {
        upRes.resume();
        const redirected = new URL(upRes.headers.location, urlToFetch).toString();
        fetchWithRedirects(redirected, depth + 1);
        return;
      }
      res.status(code);
      if (upRes.headers["content-type"]) res.setHeader("Content-Type", upRes.headers["content-type"]);
      if (upRes.headers["content-length"]) res.setHeader("Content-Length", upRes.headers["content-length"]);
      if (upRes.headers["content-range"]) res.setHeader("Content-Range", upRes.headers["content-range"]);
      if (upRes.headers["accept-ranges"]) res.setHeader("Accept-Ranges", upRes.headers["accept-ranges"]);
      res.setHeader("Cache-Control", "public, max-age=1800");
      upRes.pipe(res);
    }).on("error", () => {
      if (!res.headersSent) res.status(502).send("Media proxy stream failed");
    });
  };
  fetchWithRedirects(targetUrl, 0);
});
app.post("/api/ai/roast", async (req, res) => {
  try {
    const friend = req.body?.friend;
    if (!friend || typeof friend.name !== "string") {
      return res.status(400).json({ status: "fail", message: "A valid friend dossier is required." });
    }
    const viewerName = String(req.body?.viewerName || "You").trim();
    const rawStyle = String(req.body?.style || "roast").toLowerCase();
    const style = rawStyle === "diagnosis" || rawStyle === "wholesome" ? rawStyle : "roast";
    const apiKey = process.env.GEMINI_API_KEY;
    const hasValidKey = Boolean(apiKey && apiKey !== "MY_GEMINI_API_KEY" && apiKey.trim().length > 0);
    if (hasValidKey) {
      try {
        const ai = new GoogleGenAI({ apiKey: apiKey.trim() });
        const prompt = buildGeminiPrompt(friend, viewerName, style);
        const modelName = process.env.GEMINI_MODEL || "gemini-2.5-flash";
        const aiResponse = await Promise.race([
          ai.models.generateContent({
            model: modelName,
            contents: prompt
          }),
          new Promise(
            (_, reject) => setTimeout(() => reject(new Error("Gemini API timeout (8s)")), 8e3)
          )
        ]);
        const text = aiResponse?.text?.trim();
        if (text) {
          return res.json({
            status: "ok",
            analysis: text,
            source: "gemini",
            model: modelName,
            style
          });
        }
      } catch (err) {
        console.warn("Gemini API request failed, falling back to local analysis:", err?.message || err);
      }
    }
    const localText = generateLocalAiRoast(friend, viewerName, style);
    return res.json({
      status: "ok",
      analysis: localText,
      source: "local",
      style
    });
  } catch (err) {
    return res.status(500).json({ status: "fail", message: err?.message || "Failed to generate AI analysis." });
  }
});
app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});
async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path2.join(__dirname, "dist")));
    app.get("*", (_req, res) => {
      res.sendFile(path2.join(__dirname, "dist", "index.html"));
    });
  }
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Reel Wrapped listening on http://localhost:${PORT}`);
  });
}
var cleanupAndExit = async () => {
  for (const session of browserLoginSessions.values()) {
    if (!session.stopped) {
      await closeBrowserLoginSession(session, "cancelled", "Server stopping.");
    }
  }
  process.exit(0);
};
process.on("SIGINT", () => {
  void cleanupAndExit();
});
process.on("SIGTERM", () => {
  void cleanupAndExit();
});
startServer();
