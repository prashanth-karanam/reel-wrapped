import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import nacl from 'tweetnacl';
import sealedbox from 'tweetnacl-sealedbox-js';
import { strToU8, zipSync } from 'fflate';
import { decodeIgMojibake, extractReelShortcode, getInitials } from './mojibake';
import { gradeFor, parseLikes, scoreFeed } from './feedScoring';
import {
  aggregateGlobalStats,
  buildHighlightsFallback,
  computeNightScore,
  computeRatio,
  computeResponseReflex,
  computeStreakStats,
  formatNum,
  toLocalDateKey,
} from './telemetry';
import { buildHighlightTimeline, computeHighlightsForRange, resolveHighlightRange } from './highlights';
import {
  extractWatchHistoryFromUnzipped,
  parseWatchHistoryHtml,
  parseWatchHistoryJson,
  summarizeWatchEntries,
} from './watchHistory';
import { parseInstagramExportFiles } from './instagramParser';
import { extractFollowListsFromUnzipped, extractInstagramJsonFromZip } from './zipParser';
import { buildGeminiPrompt, generateLocalAiRoast } from './aiRoast';
import { filterAndSortFriends } from './filter';
import { buildAccountXp, levelInfoForXp } from './xp';
import { DEMO_FRIENDS } from './demoData';
import {
  encryptInstagramPassword,
  formatCookieHeader,
  mergeCookieJar,
  parseInstagramLoginMeta,
  sanitizeInstagramChallengePath,
  toInstagramChallengeApiPath,
} from './igCrypto';
import {
  classifyInstagramPageUrl,
  extractInstagramCookiesFromCdp,
  findInstalledChromiumBrowser,
  isLoopbackIp,
} from './browserAuth';
import { computeHasMoreHistory, threadItemsFromDetail } from './androidGraphql';
import { buildFriendsFromDirectInbox, friendNeedsDeepScan } from './directInboxParser';
import { parseHtmlExportDate, parseInstagramHtmlExport } from './htmlExportParser';
import { mergeLegacyItems } from './vaultDb';
import { buildFollowCheck, evaluateFollowCheckStatus, mergeFollowUsers } from './followCheck';
import {
  compareVersionNames,
  parseLatestReleasePayload,
  parseNativeUpdatePayload,
  parseUpdateManifest,
} from './update';

test('decodeIgMojibake decodes Latin-1 UTF-8 sequences and leaves normal Unicode intact', () => {
  assert.equal(decodeIgMojibake('\u00f0\u009f\u0092\u0080'), '💀');
  assert.equal(decodeIgMojibake('Maya \u00f0\u009f\u0094\u00a5'), 'Maya 🔥');
  assert.equal(decodeIgMojibake('Already clean 💀'), 'Already clean 💀');
  assert.equal(decodeIgMojibake('ASCII text'), 'ASCII text');
});

test('extractReelShortcode and getInitials handle edge cases', () => {
  assert.equal(extractReelShortcode('https://www.instagram.com/reel/C9xMaya01/?igsh=123'), 'C9xMaya01');
  assert.equal(extractReelShortcode('https://instagram.com/p/AbC_12-3/'), 'AbC_12-3');
  assert.equal(extractReelShortcode('hello world'), '');
  assert.equal(getInitials('Maya Lin'), 'ML');
  assert.equal(getInitials('@priya.codes'), 'PC');
});

test('formatNum formats integers consistently with en-US commas and handles edge cases', () => {
  assert.equal(formatNum(19060), '19,060');
  assert.equal(formatNum(2840), '2,840');
  assert.equal(formatNum(0), '0');
  assert.equal(formatNum(null), '0');
  assert.equal(formatNum(undefined), '0');
  assert.equal(formatNum(NaN), '0');
});

test('computeStreakStats returns 0 for empty input and computes active/peak streaks accurately', () => {
  const empty = computeStreakStats([], 1700000000000);
  assert.equal(empty.displayStreak, 0);
  assert.equal(empty.bestStreak, 0);

  const day = 19700;
  const nowMs = day * 86400000;
  const streaks = computeStreakStats([day - 10, day - 9, day - 8, day - 7, day - 1, day], nowMs);
  assert.equal(streaks.bestStreak, 4);
  assert.equal(streaks.activeStreak, 2);
  assert.equal(streaks.displayStreak, 2);
});

test('computeRatio always sums to 100 and handles zero totals safely', () => {
  assert.deepEqual(computeRatio(0, 0), { friendRatio: 50, youRatio: 50 });
  const r = computeRatio(2, 3);
  assert.equal(r.friendRatio, 67);
  assert.equal(r.youRatio, 33);
  assert.equal(r.friendRatio + r.youRatio, 100);
});

test('computeResponseReflex returns null without alternating turns and computes median cleanly', () => {
  assert.equal(computeResponseReflex([{ isMe: true, timestampMs: 100000 }]), null);
  const res = computeResponseReflex([
    { isMe: false, timestampMs: 1000000 },
    { isMe: true, timestampMs: 1030000 }, // 30s
    { isMe: false, timestampMs: 1090000 }, // 60s
    { isMe: true, timestampMs: 1180000 }, // 90s
  ]);
  assert.equal(res?.medianSeconds, 60);
  assert.equal(res?.label, '1m median reply');
});

test('parseInstagramExportFiles merges multi-file threads, deduplicates, infers viewer, and avoids fake likes', () => {
  const dayMs = 1730000000000;
  const file1 = {
    fileName: 'message_1.json',
    data: {
      participants: [{ name: 'Alex' }, { name: 'Maya \u00f0\u009f\u0094\u00a5' }],
      messages: [
        {
          sender_name: 'Maya \u00f0\u009f\u0094\u00a5',
          timestamp_ms: dayMs,
          share: {
            link: 'https://www.instagram.com/reel/ReelOne123/',
            original_content_owner: 'film.archive',
            share_text: 'Look at this #cinema',
          },
          reactions: [{ reaction: '\u00f0\u009f\u0092\u0080', actor: 'Alex' }],
        },
      ],
    },
  };
  const file2 = {
    fileName: 'message_2.json',
    data: {
      participants: [{ name: 'Maya \u00f0\u009f\u0094\u00a5' }, { name: 'Alex' }],
      messages: [
        // Duplicate of file1 message should be deduplicated
        {
          sender_name: 'Maya \u00f0\u009f\u0094\u00a5',
          timestamp_ms: dayMs,
          share: {
            link: 'https://www.instagram.com/reel/ReelOne123/',
          },
        },
        {
          sender_name: 'Alex',
          timestamp_ms: dayMs + 45000,
          share: {
            link: 'https://www.instagram.com/reel/ReelTwo456/',
            original_content_owner: 'tokyo.frames',
          },
        },
      ],
    },
  };
  const file3 = {
    fileName: 'message_1_other.json',
    data: {
      participants: [{ name: 'Alex' }, { name: 'Marcus' }],
      messages: [
        {
          sender_name: 'Marcus',
          timestamp_ms: dayMs + 90000,
          share: { link: 'https://www.instagram.com/reel/ReelThree789/' },
        },
      ],
    },
  };

  const parsed = parseInstagramExportFiles([file1, file2, file3], { nowMs: dayMs + 100000 });
  assert.equal(parsed.detectedViewerName, 'Alex');
  assert.equal(parsed.threadsMerged, 2);
  assert.equal(parsed.friends.length, 2);

  const maya = parsed.friends[0];
  assert.equal(maya.name, 'Maya 🔥');
  assert.equal(maya.totalReels, 2); // Not 3! Deduplicated across message_1 & message_2
  assert.equal(maya.friendCount, 1);
  assert.equal(maya.youCount, 1);
  assert.equal(maya.reactions[0].emoji, '💀');
  assert.equal(maya.totalReelLikes, null); // Never fabricated!
  assert.equal(maya.responseReflex, '45s median reply');
});

test('filterAndSortFriends and aggregateGlobalStats work deterministically', () => {
  const groups = filterAndSortFriends(DEMO_FRIENDS, '', 'groups');
  assert.equal(groups.length, 1);
  assert.equal(groups[0].name, 'Weekend Crew Chat');

  const nightOwls = filterAndSortFriends(DEMO_FRIENDS, 'maya', 'night');
  assert.equal(nightOwls.length, 1);
  assert.equal(nightOwls[0].id, 'demo_maya');

  const stats = aggregateGlobalStats(DEMO_FRIENDS);
  assert.equal(stats.totalThreads, 6);
  assert.ok(stats.totalReels > 0);
  assert.equal(computeNightScore(new Array(24).fill(0), 0), 0);
});

test('encryptInstagramPassword builds valid #PWD_INSTAGRAM_BROWSER:10 payload and decrypts cleanly', () => {
  const kp = nacl.box.keyPair();
  const pubHex = Buffer.from(kp.publicKey).toString('hex');
  const ts = 1764500000;
  const enc = encryptInstagramPassword('MySecretPass!99', pubHex, 42, '10', ts);

  assert.ok(enc.startsWith(`#PWD_INSTAGRAM_BROWSER:10:${ts}:`));
  const b64 = enc.split(':')[3];
  const buf = Buffer.from(b64, 'base64');

  assert.equal(buf[0], 1);
  assert.equal(buf[1], 42);
  const sealedLen = buf.readUInt16LE(2);
  const sealedKey = buf.subarray(4, 4 + sealedLen);
  const authTag = buf.subarray(4 + sealedLen, 4 + sealedLen + 16);
  const ciphertext = buf.subarray(4 + sealedLen + 16);

  const aesKey = sealedbox.open(Uint8Array.from(sealedKey), kp.publicKey, kp.secretKey);
  assert.ok(aesKey);

  const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(aesKey!), Buffer.alloc(12, 0));
  decipher.setAAD(Buffer.from(String(ts), 'utf8'));
  decipher.setAuthTag(authTag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  assert.equal(plain, 'MySecretPass!99');
});

test('parseInstagramLoginMeta, mergeCookieJar, and sanitizeInstagramChallengePath enforce safe boundaries', () => {
  const kp = nacl.box.keyPair();
  const pubHex = Buffer.from(kp.publicKey).toString('hex');
  const meta = parseInstagramLoginMeta(
    {
      'ig-set-password-encryption-web-key-id': '77',
      'ig-set-password-encryption-web-pub-key': pubHex,
      'ig-set-password-encryption-web-key-version': '10',
    },
    '{"csrf_token":"abc123"}'
  );
  assert.equal(meta?.keyId, 77);
  assert.equal(meta?.publicKeyHex, pubHex);
  assert.equal(meta?.csrfToken, 'abc123');

  const jar = mergeCookieJar({ mid: 'm1' }, ['csrftoken=c1; Path=/; Secure', 'sessionid=s1; HttpOnly']);
  assert.equal(formatCookieHeader(jar), 'mid=m1; csrftoken=c1; sessionid=s1');

  assert.equal(sanitizeInstagramChallengePath('/challenge/123/abc/'), '/challenge/123/abc/');
  assert.equal(sanitizeInstagramChallengePath('/api/v1/challenge/123/abc/'), '/api/v1/challenge/123/abc/');
  assert.equal(toInstagramChallengeApiPath('/challenge/123/abc/'), '/challenge/123/abc/');
  assert.equal(toInstagramChallengeApiPath('/api/v1/challenge/123/abc/'), '/api/v1/challenge/123/abc/');
  assert.equal(
    sanitizeInstagramChallengePath('https://www.instagram.com/challenge/123/?next=/'),
    '/challenge/123/?next=/'
  );
  assert.equal(sanitizeInstagramChallengePath('https://evil.example.com/challenge/123/'), null);
  assert.equal(sanitizeInstagramChallengePath('http://127.0.0.1/challenge/'), null);
});

test('parseInstagramLoginMeta ignores unrelated version:2 in HTML and extracts version:10 + datr + rolloutHash', () => {
  const kp = nacl.box.keyPair();
  const pubHex = Buffer.from(kp.publicKey).toString('hex');
  const html = `
    <script>{"schema":{"version":2},"client_revision":1056549759}</script>
    <script>{"_js_datr":{"value":"datrVal99"},"csrf_token":"csrfVal88"}</script>
    <script>["InstagramPasswordEncryption",[],{"key_id":"7","public_key":"${pubHex}","version":"10"}]</script>
  `;
  const meta = parseInstagramLoginMeta({}, html);
  assert.ok(meta);
  assert.equal(meta.keyId, 7);
  assert.equal(meta.publicKeyHex, pubHex);
  assert.equal(meta.version, '10');
  assert.equal(meta.csrfToken, 'csrfVal88');
  assert.equal(meta.rolloutHash, '1056549759');
  assert.equal(meta.datr, 'datrVal99');
});

test('extractInstagramJsonFromZip reads zip buffers and extracts Instagram messages JSON', async () => {
  const fileContent = JSON.stringify({
    participants: [{ name: 'Alex' }, { name: 'Jordan' }],
    messages: [
      {
        sender_name: 'Jordan',
        timestamp_ms: 1730000000000,
        share: { link: 'https://www.instagram.com/reel/C9xDemoZip/' },
      },
    ],
  });

  const zipData = zipSync({
    'your_instagram_activity/messages/inbox/jordan_123/message_1.json': strToU8(fileContent),
    'unrelated_notes.txt': strToU8('not a json file'),
  });

  const extracted = await extractInstagramJsonFromZip(zipData);
  assert.equal(extracted.length, 1);
  assert.ok(extracted[0].fileName.includes('message_1.json'));
  assert.equal((extracted[0].data as any).participants[0].name, 'Alex');
});

test('generateLocalAiRoast and buildGeminiPrompt generate coherent outputs across all styles', () => {
  const friend = DEMO_FRIENDS[0];

  const roast = generateLocalAiRoast(friend, 'You', 'roast');
  assert.ok(roast.length > 20);
  assert.ok(roast.includes('Maya') || roast.includes('reels'));

  const diagnosis = generateLocalAiRoast(friend, 'You', 'diagnosis');
  assert.ok(diagnosis.length > 20);
  assert.ok(diagnosis.includes('Diagnosis:') && diagnosis.includes('Prescription:'));

  const wholesome = generateLocalAiRoast(friend, 'You', 'wholesome');
  assert.ok(wholesome.length > 20);

  const promptRoast = buildGeminiPrompt(friend, 'You', 'roast');
  assert.ok(promptRoast.includes('Maya Lin'));
  assert.ok(promptRoast.includes('TELEMETRY DATA'));
});

test('classifyInstagramPageUrl detects login, 2fa, challenge, authenticated, and external pages cleanly', () => {
  assert.equal(classifyInstagramPageUrl('https://www.instagram.com/accounts/login/'), 'login_flow');
  assert.equal(classifyInstagramPageUrl('https://www.instagram.com/accounts/login/?next=%2F'), 'login_flow');
  assert.equal(classifyInstagramPageUrl('https://www.instagram.com/accounts/login/two_factor'), '2fa');
  assert.equal(classifyInstagramPageUrl('https://www.instagram.com/challenge/action/123/'), 'challenge');
  assert.equal(classifyInstagramPageUrl('https://www.instagram.com/accounts/suspended/'), 'challenge');
  assert.equal(classifyInstagramPageUrl('https://www.instagram.com/accounts/onetap/?next=%2F'), 'authenticated');
  assert.equal(classifyInstagramPageUrl('https://www.instagram.com/'), 'authenticated');
  assert.equal(classifyInstagramPageUrl('https://www.instagram.com/direct/inbox/'), 'authenticated');
  assert.equal(classifyInstagramPageUrl('https://help.instagram.com/'), 'other');
  assert.equal(classifyInstagramPageUrl('https://www.facebook.com/login.php'), 'other');
  assert.equal(classifyInstagramPageUrl('about:blank'), 'other');
});

test('extractInstagramCookiesFromCdp extracts valid non-expired Instagram auth cookies and preserves metadata', () => {
  const now = 2000000000;
  assert.equal(extractInstagramCookiesFromCdp([], now), null);
  assert.equal(
    extractInstagramCookiesFromCdp(
      [{ name: 'csrftoken', value: 'c1', domain: '.instagram.com' }],
      now
    ),
    null
  );

  // Expired sessionid is ignored
  assert.equal(
    extractInstagramCookiesFromCdp(
      [
        { name: 'sessionid', value: '12345%3Aabc%3A1', domain: '.instagram.com', expires: now - 10 },
        { name: 'ds_user_id', value: '12345', domain: '.instagram.com' },
      ],
      now
    ),
    null
  );

  const extracted = extractInstagramCookiesFromCdp(
    [
      { name: 'sessionid', value: '987654:tok:27', domain: '.instagram.com', expires: -1 },
      { name: 'csrftoken', value: 'csrf99', domain: '.instagram.com' },
      { name: 'rur', value: '"ASH\\054987654\\0541"', domain: '.instagram.com' },
      { name: 'evil', value: 'x', domain: '.evil.com' },
    ],
    now
  );
  assert.ok(extracted);
  assert.equal(extracted.sessionid, '987654:tok:27');
  assert.equal(extracted.dsUserId, '987654');
  assert.equal(extracted.csrftoken, 'csrf99');
  assert.ok(extracted.cookieHeader.includes('sessionid=987654%3Atok%3A27'));
  assert.ok(extracted.cookieHeader.includes('rur='));
  assert.ok(!extracted.cookieHeader.includes('evil='));
});

test('isLoopbackIp and findInstalledChromiumBrowser validate environment safely', () => {
  assert.equal(isLoopbackIp('127.0.0.1'), true);
  assert.equal(isLoopbackIp('::1'), true);
  assert.equal(isLoopbackIp('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackIp('203.0.113.5'), false);
  assert.equal(isLoopbackIp(undefined), false);

  const detectedWin = findInstalledChromiumBrowser({
    platform: 'win32',
    env: { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' },
    fileExists: (p) => p.endsWith('msedge.exe'),
  });
  assert.equal(detectedWin?.name, 'Microsoft Edge');

  const detectedCustom = findInstalledChromiumBrowser({
    platform: 'linux',
    env: { IG_BROWSER_PATH: '/custom/chrome' },
    fileExists: (p) => p === '/custom/chrome',
  });
  assert.equal(detectedCustom?.executablePath, '/custom/chrome');
});

test('parseLikes understands K/M suffixes, separators and junk', () => {
  assert.equal(parseLikes('12.3K'), 12300);
  assert.equal(parseLikes('1,234'), 1234);
  assert.equal(parseLikes('2M'), 2000000);
  assert.equal(parseLikes('987'), 987);
  assert.equal(parseLikes(''), null);
  assert.equal(parseLikes('liked by you'), null);
});

test('scoreFeed rewards a varied feed and flags a monotone one', () => {
  const varied = Array.from({ length: 20 }, (_, i) => ({
    author: `creator${i}`,
    caption: `post ${i}`,
    likesText: '5K',
    hasVideo: i % 2 === 0,
  }));
  const good = scoreFeed(varied);
  assert.equal(good.sampleSize, 20);
  assert.equal(good.uniqueAuthors, 20);
  assert.equal(good.medianLikes, 5000);
  assert.ok(good.variety > 90);
  assert.ok(good.balance > 95);
  assert.ok(good.overall >= 80);
  assert.equal(good.grade, gradeFor(good.overall));
  assert.equal(good.confidence, 'high');

  const monotone = Array.from({ length: 20 }, () => ({
    author: 'repost_account',
    caption: 'same thing',
    likesText: '',
    hasVideo: true,
  }));
  const bad = scoreFeed(monotone);
  assert.equal(bad.uniqueAuthors, 1);
  assert.equal(bad.topAuthorShare, 1);
  assert.equal(bad.medianLikes, null);
  assert.ok(bad.overall < good.overall);
  assert.ok(bad.recommendations.length > 0);
});

test('scoreFeed does not punish a feed just because like counts are hidden', () => {
  const posts = Array.from({ length: 20 }, (_, i) => ({
    author: `creator${i}`,
    caption: `post ${i}`,
    likesText: '',
    hasVideo: i % 2 === 0,
  }));
  const hidden = scoreFeed(posts);
  assert.equal(hidden.medianLikes, null);
  assert.equal(hidden.engagement, 0);
  assert.ok(hidden.overall >= 80);
});

test('scoreFeed buckets caption themes, spots ads and picks best/worst posts', () => {
  const posts = [
    { author: 'chef', caption: 'best biryani recipe ever', likesText: '9K', hasVideo: true },
    { author: 'gym', caption: 'gym workout for legs', likesText: '1.2K', hasVideo: true },
    { author: 'ad', caption: 'Sponsored: new sneakers', likesText: '12', hasVideo: false },
    { author: 'chef', caption: 'another dessert recipe', likesText: '3K', hasVideo: false },
  ];
  const score = scoreFeed(posts);
  assert.equal(score.themes[0].label, 'Food');
  assert.equal(score.themes[0].count, 2);
  assert.equal(score.sponsoredShare, 0.25);
  assert.equal(score.bestPost?.author, 'chef');
  assert.equal(score.bestPost?.likes, 9000);
  assert.equal(score.worstPost?.likes, 12);
  assert.ok(score.insights.some((insight) => insight.label === 'Ad-heavy feed'));
});

test('scoreFeed never produces NaN on an empty sample', () => {
  const empty = scoreFeed([]);
  assert.equal(empty.overall, 0);
  assert.equal(empty.sampleSize, 0);
  assert.equal(empty.grade, '—');
  assert.ok(Number.isFinite(empty.variety));
  assert.ok(Number.isFinite(empty.formatMix));
  assert.ok(empty.recommendations.length > 0);
});

test('computeHasMoreHistory and threadItemsFromDetail detect capped threads and escalate cleanly', () => {
  assert.deepEqual(computeHasMoreHistory(400, 1500, undefined), {
    hasOlder: false,
    nextPageCount: null,
  });
  assert.deepEqual(computeHasMoreHistory(1500, 1500, undefined), {
    hasOlder: true,
    nextPageCount: 4500,
  });
  assert.deepEqual(computeHasMoreHistory(4500, 4500, true), {
    hasOlder: true,
    nextPageCount: 13500,
  });
  assert.deepEqual(computeHasMoreHistory(1500, 1500, false), {
    hasOlder: false,
    nextPageCount: null,
  });

  const detail = threadItemsFromDetail({
    data: {
      get_slide_thread_nullable: {
        as_ig_direct_thread: {
          viewer: { id: '100' },
          users: [{ id: '200', interop_messaging_user_fbid: 'fb200' }],
          slide_messages: {
            page_info: { has_previous_page: true },
            edges: [
              {
                node: {
                  id: 'm1',
                  sender_fbid: 'fb200',
                  timestamp_ms: 1730000000000,
                  content_type: 'TEXT',
                  text_body: 'hello',
                },
              },
            ],
          },
        },
      },
    },
  });
  assert.equal(detail.rawEdgeCount, 1);
  assert.equal(detail.hasPreviousPage, true);
  assert.equal(detail.items.length, 1);

  const detailOlder = threadItemsFromDetail({
    data: {
      get_slide_thread_nullable: {
        as_ig_direct_thread: {
          viewer_id: '10',
          slide_messages: {
            page_info: { has_previous_page: false, has_next_page: true },
            edges: [
              {
                node: {
                  id: 'm2',
                  timestamp_ms: 1700000001000,
                  sender_fbid: '2',
                  content_type: 'TEXT',
                  text_body: 'hi',
                },
              },
            ],
          },
        },
      },
    },
  });
  assert.equal(detailOlder.hasPreviousPage, false);
  assert.equal(detailOlder.hasNextPage, true);
  assert.equal(computeHasMoreHistory(detailOlder.rawEdgeCount, 1000, detailOlder.hasNextPage).hasOlder, true);

  // IGDMessageListOffMsysQuery uses fetch__SlideThread with sender_igid + end_cursor.
  const pageResult = threadItemsFromDetail({
    data: {
      fetch__SlideThread: {
        id: 'slide_999',
        as_ig_direct_thread: {
          id: '999',
          slide_messages: {
            page_info: { has_previous_page: false, has_next_page: true, end_cursor: 'cursor_abc' },
            edges: [
              {
                node: {
                  id: 'm3',
                  sender_igid: '10',
                  timestamp_ms: 1700000002000,
                  content_type: 'TEXT',
                  text_body: 'watch https://www.instagram.com/reel/Cxyz123/',
                },
              },
            ],
          },
        },
      },
    },
  }, '10');
  assert.equal(pageResult.endCursor, 'cursor_abc');
  assert.equal(pageResult.slideThreadId, 'slide_999');
  assert.equal(pageResult.viewerPk, '10');
  assert.equal(pageResult.items[0].item_type, 'xma_media_share');
  assert.equal(pageResult.items[0].user_id, '10');
});

test('friendNeedsDeepScan flags legacy partial scans and preserves verified completion', () => {
  const base = DEMO_FRIENDS[0];
  assert.equal(friendNeedsDeepScan({ ...base, threadId: undefined }), false);
  assert.equal(
    friendNeedsDeepScan({ ...base, threadId: 't1', hasOlder: true, historyCursorVer: 2, scanComplete: false }),
    true
  );
  // Pre-v2 scan with even 20+ messages and no verified scanComplete should still dig deeper
  assert.equal(
    friendNeedsDeepScan({
      ...base,
      threadId: 't2',
      hasOlder: false,
      scanComplete: false,
      historyCursorVer: undefined,
      messagesScanned: 80,
    }),
    true
  );
  // Verified cursor v2 scan at true end should stop cleanly
  assert.equal(
    friendNeedsDeepScan({
      ...base,
      threadId: 't3',
      hasOlder: false,
      scanComplete: true,
      historyCursorVer: 2,
      messagesScanned: 80,
    }),
    false
  );
});

test('parseInstagramHtmlExport reads HTML export chat pages (reel attachments, text, dates)', () => {
  const html = `
    <h1>bestie</h1><aside>Generated by my_user on <time>Wednesday</time></aside>
    <div class="pam _3-95 _2ph- _a6-g uiBoxWhite noborder"><h2 class="_3-95 _2pim">bestie</h2><div class="_3-95 _a6-p"><div><div></div><div>bestie sent an attachment.</div><div><div><div>Funny #reels clip</div><div>page.one</div><div><a target="_blank" href="https://www.instagram.com/reel/ABC123/?id=1_2">https://www.instagram.com/reel/ABC123/?id=1_2</a></div></div></div><div></div></div></div><div class="_3-94 _a6-o">Dec 08, 2026 5:11 am</div></div>
    <div class="pam _3-95 _2ph- _a6-g uiBoxWhite noborder"><h2 class="_3-95 _2pim">me</h2><div class="_3-95 _a6-p"><div><div></div><div>Ooh acha &#039;lol&#039;</div><div></div><div></div></div></div><div class="_3-94 _a6-o">Dec 04, 2026 4:25 am</div></div>
  `;
  const thread = parseInstagramHtmlExport(html, 'inbox/bestie_1/message_1.html');
  assert.ok(thread);
  assert.equal(thread.title, 'bestie');
  assert.equal(thread.messages.length, 2);
  assert.equal(thread.messages[0].sender_name, 'bestie');
  assert.equal(thread.messages[0].share?.link, 'https://www.instagram.com/reel/ABC123/?id=1_2');
  assert.equal(thread.messages[0].share?.share_text, 'Funny #reels clip');
  assert.equal(thread.messages[0].share?.original_content_owner, 'page.one');
  assert.equal(thread.messages[0].timestamp_ms, Date.UTC(2026, 11, 8, 5, 11));
  assert.equal(thread.messages[1].content, "Ooh acha 'lol'");
  assert.equal(thread.messages[1].sender_name, 'me');
  assert.deepEqual(thread.participants.map((p) => p.name), ['bestie', 'me']);
});

test('live direct inbox dossiers feed the Top highlights fallback', async () => {
  const base = Date.UTC(2026, 11, 8, 10, 0, 0);
  const inbox = {
    viewer: { pk: '1', username: 'me' },
    inbox: {
      threads: [
        {
          thread_id: 't1',
          thread_title: 'Alex',
          users: [{ pk: '2', username: 'alex', full_name: 'Alex' }],
          items: [
            {
              item_id: 'm1',
              user_id: '1',
              timestamp: base,
              item_type: 'xma_media_share',
              xma_media_share: [{ target_url: 'https://www.instagram.com/reel/AAA/' }],
            },
            { item_id: 'm2', user_id: '2', timestamp: base + 30000, item_type: 'text', text: 'lol' },
            {
              item_id: 'm3',
              user_id: '1',
              timestamp: base + 600000,
              item_type: 'xma_media_share',
              xma_media_share: [{ target_url: 'https://www.instagram.com/reel/CCC/' }],
              reactions: { emojis: [{ emoji: '💀', timestamp: base + 600000 + 20000 }] },
            },
          ],
          has_older: false,
        },
      ],
    },
  };
  const built = await buildFriendsFromDirectInbox(inbox, '1', 0, async () => ({ status: 0, json: null }));
  assert.equal(built.friends.length, 1);
  const h = buildHighlightsFallback(built.friends);
  assert.equal(h.fastestReelReply?.seconds, 30);
  assert.equal(h.fastestReelReaction?.seconds, 20);
  assert.equal(h.fastestReelReaction?.emoji, '💀');
  assert.ok(h.busiestReelHour);
  assert.ok(h.busiestReelDate);
  assert.equal(h.topSendHour?.count, 2);
  assert.ok(h.topSendDate);
});

test('top highlights show all counts, watch history and time ranges work', async () => {
  const base = Date.UTC(2026, 11, 8, 10, 0, 0);
  const inbox = {
    viewer: { pk: '1', username: 'me' },
    inbox: {
      threads: [
        {
          thread_id: 't1',
          thread_title: 'Alex',
          users: [{ pk: '2', username: 'alex', full_name: 'Alex' }],
          items: [
            {
              item_id: 'm1',
              user_id: '1',
              timestamp: base,
              item_type: 'xma_media_share',
              xma_media_share: [{ target_url: 'https://www.instagram.com/reel/AAA/' }],
            },
            { item_id: 'm2', user_id: '2', timestamp: base + 30000, item_type: 'text', text: 'lol' },
            {
              item_id: 'm3',
              user_id: '1',
              timestamp: base + 86400000,
              item_type: 'xma_media_share',
              xma_media_share: [{ target_url: 'https://www.instagram.com/reel/CCC/' }],
              reactions: { emojis: [{ emoji: '💀', timestamp: base + 86400000 + 20000 }] },
            },
            {
              item_id: 'm4',
              user_id: '2',
              timestamp: base + 86400000 + 40000,
              item_type: 'xma_media_share',
              xma_media_share: [{ target_url: 'https://www.instagram.com/reel/DDD/' }],
            },
          ],
          has_older: false,
        },
      ],
    },
  };
  const built = await buildFriendsFromDirectInbox(inbox, '1', 0, async () => ({ status: 0, json: null }));
  const friend = built.friends[0];
  assert.ok(friend.highlightDays && Object.keys(friend.highlightDays).length === 2);
  const now = base + 2 * 86400000;
  const watchHistory = summarizeWatchEntries(
    [
      { code: 'W1', timestampMs: base + 1000 },
      { code: 'W2', timestampMs: base + 86400000 + 1000 },
      { code: 'W3', timestampMs: base + 86400000 + 2000 },
    ],
    'export_zip',
    now
  );
  assert.ok(watchHistory);
  assert.equal(watchHistory!.reelsWatched, 3);

  const timeline = buildHighlightTimeline(built.friends, watchHistory);
  const all = computeHighlightsForRange(
    built.friends,
    timeline,
    watchHistory,
    { preset: 'all' },
    4,
    now
  );
  assert.equal(all.totalReels, 3);
  assert.equal(all.reelsSent, 2);
  assert.equal(all.reelsReceived, 1);
  assert.equal(all.reelsWatched, 3);
  assert.equal(all.totalReactions, 1);
  assert.equal(all.reelsLiked, 4);
  assert.equal(all.fastestReelReply?.seconds, 30);
  assert.equal(all.fastestReelReaction?.seconds, 20);
  assert.equal(all.emojiStats[0].emoji, '💀');
  assert.ok(all.busiestReelDate && all.busiestReelHour);

  const dayOne = toLocalDateKey(base);
  const dayTwo = toLocalDateKey(base + 86400000);
  const justDayOne = computeHighlightsForRange(
    built.friends,
    timeline,
    watchHistory,
    { preset: 'custom', from: dayOne, to: dayOne },
    0,
    now
  );
  assert.equal(justDayOne.totalReels, 1);
  assert.equal(justDayOne.reelsSent, 1);
  assert.equal(justDayOne.reelsWatched, 1);
  assert.equal(justDayOne.totalReactions, 0);

  // Reversed custom dates are swapped, and invalid dates fall back safely.
  const swapped = resolveHighlightRange(
    { preset: 'custom', from: dayTwo, to: dayOne },
    now,
    { minDate: dayOne, maxDate: dayTwo }
  );
  assert.equal(swapped.from, dayOne);
  assert.equal(swapped.to, dayTwo);
  const bad = resolveHighlightRange({ preset: 'custom', from: 'nope', to: '2026-99-99' }, now, undefined);
  assert.equal(bad.from, null);
  assert.equal(bad.to, null);

  const emptyRange = computeHighlightsForRange(
    built.friends,
    timeline,
    watchHistory,
    { preset: 'custom', from: '2020-01-01', to: '2020-01-02' },
    0,
    now
  );
  assert.equal(emptyRange.totalReels, 0);
  assert.equal(emptyRange.reelsWatched, 0);
  assert.equal(emptyRange.emojiStats.length, 0);

  const week = resolveHighlightRange({ preset: 'week' }, now, undefined);
  assert.equal(week.to, toLocalDateKey(now));
  const month = resolveHighlightRange({ preset: 'month' }, now, undefined);
  assert.equal(month.to, toLocalDateKey(now));
});

test('watch history HTML, JSON and ZIP parsing count reels watched with dates', async () => {
  const html = `<main>
    <div class="pam _3-95"><div class="_3-95 _a6-p"><table>
      <tr><td colspan="2" class="_a6_q">URL<div><a href="https://www.instagram.com/reel/H1/"></a></div></td></tr>
      <tr><td class="_a6_q">Caption</td><td class="_2piu">Cat reel</td></tr>
    </table></div><div class="_3-94 _a6-o">Dec 08, 2026 5:11 am</div></div>
  </main>`;
  const parsedHtml = parseWatchHistoryHtml(html);
  assert.equal(parsedHtml.length, 1);
  assert.equal(parsedHtml[0].code, 'H1');
  assert.ok(parsedHtml[0].timestampMs > 0);

  const json = JSON.stringify([
    {
      title: 'Reel one',
      string_map_data: {
        URL: { href: 'https://www.instagram.com/reel/J1/' },
        Time: { timestamp: 1795934444 },
      },
    },
    {
      label_values: [
        { label: 'URL', href: 'https://www.instagram.com/reel/J2/' },
        { label: 'Time', value: 'Dec 08, 2026 5:11 am' },
      ],
    },
  ]);
  const parsedJson = parseWatchHistoryJson(json);
  assert.equal(parsedJson.length, 2);

  const duplicated = summarizeWatchEntries(
    [...parsedHtml, ...parsedHtml, ...parsedJson],
    'export_zip'
  );
  assert.equal(duplicated?.reelsWatched, 3);
  assert.ok(Object.keys(duplicated?.days || {}).length >= 1);

  const fromZip = extractWatchHistoryFromUnzipped({
    'ads_information/ads_and_topics/videos_watched.html': strToU8(html),
  });
  assert.equal(fromZip?.reelsWatched, 1);
  assert.equal(fromZip?.source, 'export_zip');
});

test('watch history export rows with only author and time still count', () => {
  const html = `<main>
    <div class="pam _3-95"><table>
      <tr><td class="_a6_q">Username</td><td class="_2piu">creator.one</td></tr>
    </table><div class="_3-94 _a6-o">Dec 08, 2026 5:11 am</div></div>
  </main>`;
  const parsedHtml = parseWatchHistoryHtml(html);
  assert.equal(parsedHtml.length, 1);
  assert.equal(parsedHtml[0].author, 'creator.one');

  const json = JSON.stringify([
    {
      string_map_data: {
        Username: { value: 'creator.two' },
        Time: { timestamp: 1795934444 },
      },
    },
  ]);
  const parsedJson = parseWatchHistoryJson(json);
  assert.equal(parsedJson.length, 1);
  assert.equal(parsedJson[0].author, 'creator.two');

  const summary = summarizeWatchEntries([...parsedHtml, ...parsedJson], 'export_zip');
  assert.equal(summary?.reelsWatched, 2);
});

test('ZIP export highlights include per-day buckets for range filtering', () => {
  const ts = Date.UTC(2026, 11, 8, 12, 0, 0);
  const parsed = parseInstagramExportFiles(
    [
      {
        fileName: 'message_1.json',
        data: {
          participants: [{ name: 'Alex' }, { name: 'Me' }],
          messages: [
            {
              sender_name: 'Me',
              timestamp_ms: ts,
              share: { link: 'https://www.instagram.com/reel/R1/' },
              reactions: [{ reaction: '🔥' }],
            },
            {
              sender_name: 'Alex',
              timestamp_ms: ts + 90000,
              share: { link: 'https://www.instagram.com/reel/R2/' },
            },
          ],
        },
      },
    ],
    { viewerName: 'Me', nowMs: ts + 100000 }
  );
  const key = toLocalDateKey(ts);
  assert.ok(parsed.friends[0].highlightDays?.[key]);
  const timeline = buildHighlightTimeline(parsed.friends, null);
  const all = computeHighlightsForRange(
    parsed.friends,
    timeline,
    null,
    { preset: 'all' },
    0,
    ts + 100000
  );
  assert.equal(all.totalReels, 2);
  assert.equal(all.reelsSent, 1);
  assert.equal(all.reelsReceived, 1);
  assert.equal(all.totalReactions, 1);
  assert.equal(all.emojiStats[0].emoji, '🔥');
  const sameDay = computeHighlightsForRange(
    parsed.friends,
    timeline,
    null,
    { preset: 'custom', from: key, to: key },
    0,
    ts + 100000
  );
  assert.equal(sameDay.totalReels, 2);
  assert.equal(sameDay.fastestReelReply?.seconds, 90);
});

test('HTML timestamps with a comma after the year and hidden marks keep their real time', () => {
  assert.equal(parseHtmlExportDate('Sep 8, 2016, 4:36 PM'), Date.UTC(2016, 8, 8, 16, 36));
  assert.equal(parseHtmlExportDate('\u200eDec 08, 2026, 5:11 am'), Date.UTC(2026, 11, 8, 5, 11));
  const html = `<h1>friend</h1><div class="pam _3-95"><h2>friend</h2><div class="_3-95 _a6-p"><div><div>hi</div></div></div><div class="foo _3-94 _a6-o">Sep 8, 2016, 4:36 PM</div></div>`;
  const thread = parseInstagramHtmlExport(html, 'inbox/friend_1/message_1.html');
  assert.ok(thread);
  assert.equal(thread.messages[0].timestamp_ms, Date.UTC(2016, 8, 8, 16, 36));
});

test('XP levels and friendship XP use visible activity rules', () => {
  assert.equal(levelInfoForXp(0).level, 1);
  assert.equal(levelInfoForXp(500).level, 2);
  assert.equal(levelInfoForXp(1500).level, 3);
  assert.equal(levelInfoForXp(0).progress, 0);
  assert.ok(levelInfoForXp(1000).progress > 0);
  const account = buildAccountXp([
    {
      ...DEMO_FRIENDS[0],
      totalReels: 100,
      messagesScanned: 500,
      streak: 0,
      activeStreak: 0,
      bestStreak: 10,
      reactions: [{ emoji: '🔥', count: 25 }],
    },
  ]);
  assert.equal(account.friends[0].xp, 1750);
  assert.equal(account.xp, 1750);
  assert.equal(account.level, 3);
});

test('threadItemsFromDetail extracts reactions from arrays, Relay edges, REST objects, and non-text items', () => {
  const detail = threadItemsFromDetail({
    data: {
      fetch__SlideThread: {
        id: 'slide_1',
        as_ig_direct_thread: {
          id: '1',
          viewer: { id: '10' },
          slide_messages: {
            edges: [
              {
                node: {
                  id: 'm_arr',
                  sender_igid: '20',
                  timestamp_ms: 1730000001000,
                  content_type: 'TEXT',
                  text_body: 'hello',
                  msg_reactions: [{ reaction: '😂', timestamp: 1730000002000 }],
                },
              },
              {
                node: {
                  id: 'm_conn',
                  sender_igid: '20',
                  timestamp_ms: 1730000003000,
                  content_type: 'IMAGE',
                  msg_reactions: {
                    edges: [{ node: { emoji_char: '🔥' } }],
                  },
                },
              },
              {
                node: {
                  id: 'm_rest',
                  sender_igid: '10',
                  timestamp_ms: 1730000004000,
                  content_type: 'MEDIA',
                  reactions: {
                    likes: [{ timestamp: 1730000005000 }],
                  },
                },
              },
            ],
          },
        },
      },
    },
  });
  assert.equal(detail.items.length, 3);
  assert.equal(detail.items[0].reactions?.emojis?.[0]?.emoji, '😂');
  assert.equal(detail.items[1].item_type, 'reaction_holder');
  assert.equal(detail.items[1].reactions?.emojis?.[0]?.emoji, '🔥');
  assert.equal(detail.items[2].item_type, 'reaction_holder');
  assert.equal(detail.items[2].reactions?.likes?.length, 1);

  const merged = mergeLegacyItems(
    [{ item_id: 'm_arr', user_id: '20', timestamp: 1730000001000, item_type: 'text', text: 'hello' }],
    detail.items
  );
  const updated = merged.find((it) => it.item_id === 'm_arr');
  assert.equal(updated?.reactions?.emojis?.[0]?.emoji, '😂');
});

test('buildFollowCheck identifies not-following-back, not-followed-back, and mutuals', () => {
  assert.equal(buildFollowCheck([], [{ username: '@a', fullName: '' }]), null);
  const res = buildFollowCheck(
    [{ username: 'Alice', fullName: 'Alice' }, { username: '@carol', fullName: 'Carol' }],
    [{ username: '@alice', fullName: 'Alice' }, { username: 'Bob', fullName: 'Bob' }]
  );
  assert.ok(res);
  assert.deepEqual(res!.notFollowingBack.map((u) => u.username), ['@bob']);
  assert.deepEqual(res!.notFollowedBack.map((u) => u.username), ['@carol']);
  assert.deepEqual(res!.mutuals.map((u) => u.username), ['@alice']);
});

test('mergeFollowUsers unions lists by username with newer data winning', () => {
  const merged = mergeFollowUsers(
    [{ username: '@alice', fullName: 'Old', pk: '1' }, { username: 'bob', fullName: 'Bob' }],
    [{ username: 'Alice', fullName: 'New' }, { username: '@carol', fullName: 'Carol' }]
  );
  assert.deepEqual(merged.map((u) => u.username), ['@alice', '@bob', '@carol']);
  assert.equal(merged.find((u) => u.username === '@alice')?.fullName, 'New');
});

test('parseUpdateManifest returns direct APK update when remote versionCode is newer', () => {
  assert.equal(parseUpdateManifest({ versionCode: 5, apkUrl: 'https://example.com/app.apk' }, 5), null);
  assert.equal(parseUpdateManifest({ versionCode: 6, apkUrl: '' }, 5), null);
  const info = parseUpdateManifest(
    {
      versionCode: 6,
      versionName: '2.8.3',
      apkUrl: 'https://github.com/prashanth-karanam/reel-wrapped/releases/download/v2.8.3/instaone-v2.8.3.apk',
      message: 'Bug fixes',
      notes: ['Fix follow check', 'Fix reactions'],
    },
    5
  );
  assert.ok(info);
  assert.equal(info!.versionCode, 6);
  assert.equal(info!.versionName, '2.8.3');
  assert.ok(info!.url.endsWith('.apk'));
  assert.equal(info!.notes.length, 2);
});

test('extractFollowListsFromUnzipped parses JSON and HTML followers/following files', () => {
  const lists = extractFollowListsFromUnzipped({
    'connections/followers_and_following/followers_1.json': strToU8(
      JSON.stringify([{ string_list_data: [{ value: 'alice', href: 'https://www.instagram.com/alice' }] }])
    ),
    'connections/followers_and_following/following.json': strToU8(
      JSON.stringify({
        relationships_following: [
          { title: 'alice', string_list_data: [{ href: 'https://www.instagram.com/_u/alice' }] },
          { string_list_data: [{ value: 'bob' }] },
        ],
      })
    ),
  });
  assert.deepEqual(lists.followers.map((u) => u.username), ['@alice']);
  assert.deepEqual(lists.following.map((u) => u.username), ['@alice', '@bob']);
});

test('compareVersionNames and parseLatestReleasePayload detect GitHub release updates accurately', () => {
  assert.equal(compareVersionNames('2.8.6', '2.8.5'), 1);
  assert.equal(compareVersionNames('2.8.5', '2.8.5'), 0);
  assert.equal(compareVersionNames('2.8.4', '2.8.5'), -1);

  const rel = parseLatestReleasePayload(
    {
      tag_name: 'v2.8.7',
      body: 'Fix follow check page scraping\n\nversionCode: 17',
      assets: [
        { name: 'instaone.apk', browser_download_url: 'https://example.com/instaone.apk' },
        { name: 'instaone-v2.8.7.apk', browser_download_url: 'https://example.com/instaone-v2.8.7.apk' },
      ],
    },
    16,
    '2.8.6'
  );
  assert.ok(rel);
  assert.equal(rel!.versionCode, 17);
  assert.equal(rel!.versionName, '2.8.7');
  assert.equal(rel!.url, 'https://example.com/instaone-v2.8.7.apk');

  const noCodeRel = parseNativeUpdatePayload(
    JSON.stringify({
      tag_name: 'v2.8.7',
      body: 'Update via semver fallback',
      assets: [{ name: 'instaone.apk', browser_download_url: 'https://example.com/instaone.apk' }],
    }),
    16,
    '2.8.6'
  );
  assert.ok(noCodeRel);
  assert.equal(noCodeRel!.versionName, '2.8.7');
  assert.equal(
    parseNativeUpdatePayload(
      JSON.stringify({
        tag_name: 'v2.8.6',
        assets: [{ name: 'instaone.apk', browser_download_url: 'https://example.com/instaone.apk' }],
      }),
      16,
      '2.8.6'
    ),
    null
  );
});

test('evaluateFollowCheckStatus detects truncated following/followers and live refreshes', () => {
  const truncated = evaluateFollowCheckStatus(
    149,
    50,
    { expectedFollowers: 150, expectedFollowing: 180, followersComplete: true, followingComplete: false },
    false
  );
  assert.equal(truncated.incompleteFollowers, false);
  assert.equal(truncated.incompleteFollowing, true);
  assert.equal(truncated.isIncomplete, true);
  assert.equal(truncated.canTrustDiff, false);
  assert.deepEqual(truncated.partialReasons, ['following (50 of 180)']);

  const underExpectedWithoutFlag = evaluateFollowCheckStatus(
    149,
    50,
    { expectedFollowing: 120 },
    false
  );
  assert.equal(underExpectedWithoutFlag.incompleteFollowing, true);
  assert.equal(underExpectedWithoutFlag.canTrustDiff, false);

  const refreshing = evaluateFollowCheckStatus(
    149,
    150,
    { expectedFollowers: 150, expectedFollowing: 150, followersComplete: true, followingComplete: true },
    true
  );
  assert.equal(refreshing.isIncomplete, false);
  assert.equal(refreshing.canTrustDiff, false);

  const complete = evaluateFollowCheckStatus(
    149,
    148,
    { expectedFollowers: 152, expectedFollowing: 150, followersComplete: true, followingComplete: true },
    false
  );
  assert.equal(complete.isIncomplete, false);
  assert.equal(complete.canTrustDiff, true);
  assert.deepEqual(complete.partialReasons, []);
});
