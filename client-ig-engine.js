// ============================================================================
// REEL WRAPPED '25 • 100% STANDALONE CLIENT-SIDE MOBILE INSTAGRAM ENGINE
// Zero External Server • Zero Termux • Native InstagramAuth / CapacitorHttp • Pure Local Storage
// ============================================================================

(function(window) {
  'use strict';

  // 1. Native HTTP Dispatcher (Runs natively in Capacitor Android without CORS)
  async function nativeRequest(url, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const headers = options.headers || {};
    const body = options.body;

    // 1A. Primary: Dedicated Native Android Plugin (Direct HttpURLConnection, zero CORS, auto GZIP)
    const igAuth = window.Capacitor?.Plugins?.InstagramAuth;
    if (igAuth && typeof igAuth.nativeRequest === 'function') {
      try {
        const res = await igAuth.nativeRequest({
          url,
          method,
          headers,
          body: body ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined
        });
        const rawBody = res.body || '';
        let parsed = null;
        try { parsed = JSON.parse(rawBody); } catch (_) {}
        return {
          status: res.status,
          headers: res.headers || {},
          body: rawBody,
          json: parsed || {},
          ok: Boolean(res.ok)
        };
      } catch (nativeErr) {
        console.warn('[ClientIG] Native plugin request error, trying fallback:', nativeErr);
      }
    }

    // 1B. Secondary: CapacitorHttp Plugin
    if (window.Capacitor?.Plugins?.CapacitorHttp) {
      try {
        const res = await window.Capacitor.Plugins.CapacitorHttp.request({
          method,
          url,
          headers,
          data: body ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
          responseType: 'text'
        });
        const rawBody = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
        let parsed = typeof res.data === 'object' && res.data !== null ? res.data : null;
        if (!parsed) {
          try { parsed = JSON.parse(rawBody); } catch (_) {}
        }
        return {
          status: res.status,
          headers: res.headers || {},
          body: rawBody,
          json: parsed || {},
          ok: res.status >= 200 && res.status < 300
        };
      } catch (err) {
        console.warn('[ClientIG] CapacitorHttp request error:', err);
      }
    }

    // 1C. Tertiary: Standard browser fetch fallback
    try {
      const resp = await fetch(url, options);
      const rawText = await resp.text();
      let parsed = null;
      try { parsed = JSON.parse(rawText); } catch (_) {}
      return {
        status: resp.status,
        headers: Object.fromEntries(resp.headers.entries()),
        body: rawText,
        json: parsed || {},
        ok: resp.ok
      };
    } catch (err) {
      return {
        status: 0,
        headers: {},
        body: '',
        json: {},
        ok: false,
        error: err.message || String(err)
      };
    }
  }

  // 2. Compute Streak Stats (Deterministic, matching server.ts & app.py)
  function computeStreakStats(daySet) {
    const sortedDays = Array.from(daySet).sort((a, b) => a - b);
    let bestStreak = sortedDays.length > 0 ? 1 : 0;
    let curStreak = sortedDays.length > 0 ? 1 : 0;
    for (let i = 1; i < sortedDays.length; i++) {
      if (sortedDays[i] - sortedDays[i - 1] === 1) {
        curStreak++;
        if (curStreak > bestStreak) bestStreak = curStreak;
      } else if (sortedDays[i] !== sortedDays[i - 1]) {
        curStreak = 1;
      }
    }
    let activeStreak = 0;
    if (sortedDays.length > 0) {
      const todayEpoch = Math.floor(Date.now() / 86400000);
      const lastDay = sortedDays[sortedDays.length - 1];
      if (todayEpoch - lastDay <= 2) {
        activeStreak = 1;
        for (let i = sortedDays.length - 1; i > 0; i--) {
          if (sortedDays[i] - sortedDays[i - 1] === 1) {
            activeStreak++;
          } else if (sortedDays[i] !== sortedDays[i - 1]) {
            break;
          }
        }
      }
    }
    const displayStreak = activeStreak > 0 ? activeStreak : bestStreak;
    const streakLabel =
      activeStreak > 0
        ? `🔥 ${activeStreak}d Active Streak`
        : bestStreak > 0
        ? `⚡ ${bestStreak}d Peak Streak`
        : 'No streak yet';
    return { activeStreak, bestStreak, displayStreak, streakLabel };
  }

  // 3. Compute Response Reflex Label (matching server.ts)
  function computeResponseReflexLabel(allItems, viewerPk) {
    const sorted = [...allItems]
      .map((item) => {
        const tsMicro = Number(item.timestamp || 0);
        const tsSec = tsMicro > 1e14 ? tsMicro / 1e6 : tsMicro > 1e11 ? tsMicro / 1e3 : tsMicro;
        return {
          isMe: String(item.user_id || '') === String(viewerPk),
          tsSec,
        };
      })
      .filter((x) => x.tsSec > 0)
      .sort((a, b) => a.tsSec - b.tsSec);

    const deltas = [];
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].isMe !== sorted[i - 1].isMe) {
        const dt = sorted[i].tsSec - sorted[i - 1].tsSec;
        if (dt > 2 && dt < 43200) deltas.push(dt);
      }
    }
    if (deltas.length === 0) return '⚡ Instant Reflex';
    deltas.sort((a, b) => a - b);
    const med = deltas[Math.floor(deltas.length / 2)];
    if (med < 60) return `⚡ ${Math.max(5, Math.round(med))}s Avg Reaction`;
    if (med < 3600) return `⚡ ${Math.round(med / 60)}m Avg Reflex`;
    return `☕ ${(med / 3600).toFixed(1)}h Reflex`;
  }

  // 4. Token & Cookie Extractors
  function extractAuthTokens(cookiesInput) {
    let sessionid = '';
    let ds_user_id = '';
    let csrftoken = '';
    let cookieString = '';

    if (typeof cookiesInput === 'string') {
      const trimmed = cookiesInput.trim();
      cookieString = trimmed;
      const sMatch = trimmed.match(/sessionid=([^;]+)/);
      if (sMatch) {
        sessionid = decodeURIComponent(sMatch[1].trim());
      } else if (!trimmed.includes(';') && !trimmed.includes('=')) {
        sessionid = decodeURIComponent(trimmed);
      }
      const uMatch = trimmed.match(/ds_user_id=([^;]+)/);
      if (uMatch) ds_user_id = uMatch[1].trim();
      const cMatch = trimmed.match(/csrftoken=([^;]+)/);
      if (cMatch) csrftoken = cMatch[1].trim();
    } else if (typeof cookiesInput === 'object' && cookiesInput !== null) {
      sessionid = cookiesInput.sessionid || '';
      ds_user_id = cookiesInput.ds_user_id || '';
      csrftoken = cookiesInput.csrftoken || '';
      cookieString = cookiesInput.cookieString || '';

      if (!sessionid && cookieString) {
        const sMatch = cookieString.match(/sessionid=([^;]+)/);
        if (sMatch) sessionid = decodeURIComponent(sMatch[1].trim());
      }
      if (!ds_user_id && cookieString) {
        const uMatch = cookieString.match(/ds_user_id=([^;]+)/);
        if (uMatch) ds_user_id = uMatch[1].trim();
      }
      if (!csrftoken && cookieString) {
        const cMatch = cookieString.match(/csrftoken=([^;]+)/);
        if (cMatch) csrftoken = cMatch[1].trim();
      }
    }

    // Safe extraction of ds_user_id from sessionid if still empty
    // Format is always: <ds_user_id>%3A... or <ds_user_id>:...
    if (!ds_user_id && sessionid) {
      const parts = sessionid.split(/%3A|:/);
      if (parts.length > 1 && /^\d+$/.test(parts[0])) {
        ds_user_id = parts[0];
      }
    }

    if (!cookieString && sessionid) {
      cookieString = `sessionid=${encodeURIComponent(sessionid)}; ds_user_id=${ds_user_id || ''}; csrftoken=${csrftoken || ''};`;
    }

    return { sessionid, ds_user_id, csrftoken, cookieString };
  }

  // 5. Build Instagram Mobile API Headers with official Bearer IGT token
  function buildIgHeaders(sessionid, uid, cookieString = '') {
    let bearer = '';
    try {
      const payload = {
        ds_user_id: String(uid),
        sessionid: sessionid,
        should_use_header_over_cookies: true
      };
      const jsonStr = JSON.stringify(payload);
      const b64 = (typeof btoa === 'function')
        ? btoa(jsonStr)
        : (typeof Buffer !== 'undefined' ? Buffer.from(jsonStr).toString('base64') : '');
      if (b64) bearer = `Bearer IGT:2:${b64}`;
    } catch (_) {}

    const cookieHeader = cookieString || `sessionid=${encodeURIComponent(sessionid)}; ds_user_id=${uid || ''};`;

    const headers = {
      'User-Agent': 'Instagram 449.0.0.52.84 Android (34/14; 480dpi; 1344x2992; Google/google; Pixel 8 Pro; husky; husky; en_US; 1079242191)',
      'Accept': '*/*',
      'Accept-Language': 'en-US',
      'X-IG-Capabilities': '3brTv10=',
      'X-IG-App-ID': '567067343352427',
      'IG-INTENDED-USER-ID': String(uid || ''),
      'IG-U-DS-USER-ID': String(uid || ''),
      'Cookie': cookieHeader,
      'Accept-Encoding': 'gzip, deflate'
    };

    if (bearer) {
      headers['Authorization'] = bearer;
    }

    return headers;
  }

  // 5b. Fetch Profile & Media Analytics (Likes, Comments, Views & Hashtags from user profile)
  async function fetchUserProfileAnalytics(sessionid, ds_user_id, cookieString, username, viewerPk) {
    const cleanUsername = String(username || '').trim().replace(/^@/, '');
    const profileStats = {
      username: cleanUsername,
      fullName: '',
      biography: '',
      profilePicUrl: '',
      followers: 0,
      following: 0,
      postsCount: 0,
      totalLikes: 0,
      totalComments: 0,
      totalViews: 0,
      hashtags: [],
      mostSharedHashtag: '#reels',
      mostSharedHashtagCount: 0
    };

    if (!cleanUsername) return profileStats;

    const webHeaders = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Accept': '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      'X-IG-App-ID': '936619743392459',
      'X-ASBD-ID': '129477',
      'X-Requested-With': 'XMLHttpRequest',
      'Cookie': cookieString || `sessionid=${encodeURIComponent(sessionid)}; ds_user_id=${ds_user_id || ''};`,
      'Referer': `https://www.instagram.com/${cleanUsername}/`,
      'Origin': 'https://www.instagram.com',
    };

    const hashtagMap = {};

    try {
      const res = await nativeRequest(
        `https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(cleanUsername)}`,
        { method: 'GET', headers: webHeaders }
      );
      if (res.status === 200 && res.json?.data?.user) {
        const u = res.json.data.user;
        profileStats.fullName = u.full_name || '';
        profileStats.biography = u.biography || '';
        profileStats.profilePicUrl = u.profile_pic_url_hd || u.profile_pic_url || '';
        profileStats.followers = Number(u.edge_followed_by?.count || 0);
        profileStats.following = Number(u.edge_follow?.count || 0);

        const media = u.edge_owner_to_timeline_media;
        if (media) {
          profileStats.postsCount = Number(media.count || 0);
          const edges = media.edges || [];
          for (const edge of edges) {
            const node = edge.node || {};
            const likes = Number(node.edge_liked_by?.count || node.like_count || 0);
            const comments = Number(node.edge_media_to_comment?.count || node.comment_count || 0);
            const views = Number(node.video_view_count || node.video_play_count || 0);
            profileStats.totalLikes += likes;
            profileStats.totalComments += comments;
            profileStats.totalViews += views;

            const caption = node.edge_media_to_caption?.edges?.[0]?.node?.text || node.caption?.text || '';
            const tags = caption.match(/(?:^|[\s.,!?;:])#([a-zA-Z0-9_\u00c0-\u024e\u1e00-\u1eff]+)/gu) || [];
            tags.forEach((raw) => {
              const m = raw.trim().match(/#([a-zA-Z0-9_\u00c0-\u024e\u1e00-\u1eff]+)/u);
              if (m && m[1]) {
                const lower = `#${m[1].toLowerCase()}`;
                hashtagMap[lower] = (hashtagMap[lower] || 0) + 1;
              }
            });
          }
        }
      }
    } catch (e) {
      console.warn('[ClientIG] web_profile_info fetch skipped:', e);
    }

    // Fallback: If 0 posts or web_profile_info restricted, try feed/user
    if (profileStats.postsCount === 0 && viewerPk) {
      try {
        const feedRes = await nativeRequest(
          `https://www.instagram.com/api/v1/feed/user/${encodeURIComponent(viewerPk)}/`,
          { method: 'GET', headers: webHeaders }
        );
        if (feedRes.status === 200 && feedRes.json?.items) {
          const items = feedRes.json.items;
          profileStats.postsCount = items.length;
          for (const item of items) {
            const likes = Number(item.like_count || 0);
            const comments = Number(item.comment_count || 0);
            const views = Number(item.view_count || item.play_count || 0);
            profileStats.totalLikes += likes;
            profileStats.totalComments += comments;
            profileStats.totalViews += views;

            const caption = item.caption?.text || '';
            const tags = caption.match(/(?:^|[\s.,!?;:])#([a-zA-Z0-9_\u00c0-\u024e\u1e00-\u1eff]+)/gu) || [];
            tags.forEach((raw) => {
              const m = raw.trim().match(/#([a-zA-Z0-9_\u00c0-\u024e\u1e00-\u1eff]+)/u);
              if (m && m[1]) {
                const lower = `#${m[1].toLowerCase()}`;
                hashtagMap[lower] = (hashtagMap[lower] || 0) + 1;
              }
            });
          }
        }
      } catch (e) {
        console.warn('[ClientIG] feed/user fallback skipped:', e);
      }
    }

    const sortedTags = Object.entries(hashtagMap)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([tag, count]) => ({
        tag,
        count,
        pct: `${Math.min(99, Math.max(10, Math.round((count * 100) / Math.max(1, profileStats.postsCount || 1))))}%`
      }));

    profileStats.hashtags = sortedTags;
    if (sortedTags.length > 0) {
      profileStats.mostSharedHashtag = sortedTags[0].tag;
      profileStats.mostSharedHashtagCount = sortedTags[0].count;
    }

    return profileStats;
  }

  // 6. In-App Mobile Direct Inbox Scanner
  async function clientScanLiveInbox(cookiesInput, myUsername = '', options = {}) {
    const maxPagesPerThread = options.maxPagesPerThread || 50;
    const onProgress = options.onProgress || null;

    const auth = extractAuthTokens(cookiesInput);
    if (!auth.sessionid) {
      throw new Error('Valid Instagram sessionid is required to fetch DMs.');
    }

    const { sessionid, ds_user_id, csrftoken, cookieString } = auth;
    const igHeaders = buildIgHeaders(sessionid, ds_user_id, cookieString);

    console.log('[ClientIG] Initiating live DM inbox scan for user ID:', ds_user_id || 'unknown');

    // Step 1: Call mobile inbox endpoint (with Bearer IGT token)
    let inboxRes = await nativeRequest(
      'https://i.instagram.com/api/v1/direct_v2/inbox/?limit=20',
      {
        method: 'GET',
        headers: igHeaders
      }
    );

    // Fallback: Web API endpoint if mobile API failed
    let useMobileApi = true;
    if (inboxRes.status >= 400 || !inboxRes.json?.inbox) {
      console.warn('[ClientIG] Mobile API returned', inboxRes.status, 'trying Web API fallback...');
      useMobileApi = false;
      inboxRes = await nativeRequest(
        'https://www.instagram.com/api/v1/direct_v2/inbox/?persistentBadging=true&folder=&limit=20&thread_message_limit=20',
        {
          method: 'GET',
          headers: {
            'User-Agent': 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
            'Accept': '*/*',
            'Accept-Language': 'en-US,en;q=0.9',
            'X-IG-App-ID': '936619743392459',
            'X-ASBD-ID': '129477',
            'X-Requested-With': 'XMLHttpRequest',
            'Origin': 'https://www.instagram.com',
            'Referer': 'https://www.instagram.com/direct/inbox/',
            'Cookie': cookieString,
            ...(csrftoken ? { 'X-CSRFToken': csrftoken } : {}),
            'Accept-Encoding': 'gzip, deflate'
          }
        }
      );
    }

    if (inboxRes.status >= 400 || !inboxRes.json?.inbox) {
      const msg = inboxRes.json?.message || 'Instagram session expired or invalid. Please tap 1-Click Login to re-authenticate.';
      throw new Error(msg);
    }

    const inboxJson = inboxRes.json;
    const viewerPk = String(inboxJson.viewer?.pk || ds_user_id || '');
    const realViewerUsername = inboxJson.viewer?.username || myUsername || 'instagram_user';
    const viewerAvatar = inboxJson.viewer?.profile_pic_url || '';
    const threads = inboxJson.inbox?.threads || [];
    const friends = [];
    let cumulativeScannedMessages = 0;
    let cumulativeTotalReels = 0;
    let cumulativeTotalLikes = 0;
    let cumulativeTotalComments = 0;
    const globalHashtagMap = {};

    const threadLimit = Math.min(threads.length, 15);
    console.log(`[ClientIG] Successfully loaded inbox! Found ${threads.length} threads. Processing top ${threadLimit}...`);

    // Step 2: Iterate and paginate threads
    for (let idx = 0; idx < threadLimit; idx++) {
      const t = threads[idx];
      const threadId = t.thread_id;
      const users = t.users || [];
      const primaryUser = users[0] || {};
      const friendName = t.thread_title || primaryUser.full_name || primaryUser.username || `Friend ${idx + 1}`;
      const friendHandle = `@${primaryUser.username || friendName.toLowerCase().replace(/[^a-z0-9_]/g, '')}`;
      const avatarUrl = primaryUser.profile_pic_url || 'https://api.dicebear.com/7.x/identicon/svg?seed=' + encodeURIComponent(friendHandle);

      const allItems = [...(t.items || [])];
      let cursor = t.oldest_cursor || t.prev_cursor || t.cursor;
      let hasOlder = Boolean(t.has_older && cursor);
      let pagesFetched = 0;

      while (hasOlder && cursor && pagesFetched < maxPagesPerThread) {
        pagesFetched++;
        let pageThread = null;
        let pageItems = [];

        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const threadUrl = useMobileApi
              ? `https://i.instagram.com/api/v1/direct_v2/threads/${threadId}/?limit=40&cursor=${encodeURIComponent(cursor)}`
              : `https://www.instagram.com/api/v1/direct_v2/threads/${threadId}/?cursor=${encodeURIComponent(cursor)}&limit=40`;

            const tRes = await nativeRequest(threadUrl, {
              method: 'GET',
              headers: useMobileApi ? igHeaders : {
                'User-Agent': 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
                'Accept': '*/*',
                'Cookie': cookieString,
                ...(csrftoken ? { 'X-CSRFToken': csrftoken } : {}),
                'X-IG-App-ID': '936619743392459',
                'X-ASBD-ID': '129477',
                'X-Requested-With': 'XMLHttpRequest',
                'Referer': 'https://www.instagram.com/direct/inbox/',
              }
            });

            if (tRes.status === 200 && tRes.json?.thread) {
              pageThread = tRes.json.thread;
              pageItems = pageThread.items || [];
              break;
            } else if (tRes.status === 429) {
              await new Promise(r => setTimeout(r, 1500));
            } else if (useMobileApi) {
              useMobileApi = false;
            }
          } catch (_) {
            await new Promise(r => setTimeout(r, 500));
          }
        }

        if (pageThread && pageItems.length > 0) {
          allItems.push(...pageItems);
          const nextCursor = pageThread.oldest_cursor || pageThread.prev_cursor || pageThread.cursor;
          cursor = nextCursor;
          hasOlder = Boolean(pageThread.has_older && nextCursor);
        } else if (pageThread) {
          hasOlder = Boolean(pageThread.has_older && (pageThread.oldest_cursor || pageThread.prev_cursor));
          if (!hasOlder) break;
        } else {
          console.warn(`[ClientIG] Transient error on thread ${threadId}, keeping cursor ${cursor}`);
          break;
        }

        // Live progress during pagination!
        if (onProgress) {
          let curReels = 0;
          for (let i = 0; i < allItems.length; i++) {
            const it = allItems[i];
            const iType = it.item_type || '';
            if (iType === 'clip' || iType === 'media_share' || iType === 'felix_share' ||
                iType === 'xma_reel_share' || iType === 'xma_media_share' || iType === 'xma_clip' ||
                it.xma_media_share?.[0] || it.clip?.clip || it.media_share || it.felix_share?.video) {
              curReels++;
            }
          }
          onProgress(idx + 1, threadLimit, cumulativeScannedMessages + allItems.length, cumulativeTotalReels + curReels, friends, {
            currentFriend: friendName,
            friendHandle,
            currentThreadReels: curReels,
            pagesFetched,
            totalScannedMessages: cumulativeScannedMessages + allItems.length,
            isCounting: true,
            hasOlder,
            scanComplete: !hasOlder
          });
        }

        await new Promise(r => setTimeout(r, 50));
      }

      // Step 3: Parse reels and compute stats
      let friendCount = 0;
      let youCount = 0;
      let totalThreadReelLikes = 0;
      let totalThreadReelComments = 0;
      let youReelLikes = 0;
      let friendReelLikes = 0;
      let youReelComments = 0;
      let friendReelComments = 0;
      const hourly = new Array(24).fill(0);
      const daySet = new Set();
      const creatorMap = {};
      const hashtagMap = {};
      const reactionMap = {};
      const audioMap = {};
      const ghostMessages = [];

      for (const item of allItems) {
        const isMe = String(item.user_id || '') === viewerPk;
        const itemType = item.item_type || '';
        const tsMicro = Number(item.timestamp || Date.now() * 1000);
        const tsMs = tsMicro > 1e14 ? Math.floor(tsMicro / 1000) : tsMicro;
        const dt = new Date(tsMs);
        const timeStr = dt.toTimeString().slice(0, 5);

        // Reactions
        const likes = item.reactions?.likes || [];
        const emojis = item.reactions?.emojis || [];
        for (const e of emojis) {
          const em = e.emoji || '❤️';
          reactionMap[em] = (reactionMap[em] || 0) + 1;
        }
        if (likes.length > 0) {
          reactionMap['❤️'] = (reactionMap['❤️'] || 0) + likes.length;
        }

        // Support modern Instagram formats: xma_media_share, xma_clip, clip, media_share, felix_share
        const hasXma = Boolean(item.xma_media_share?.[0]);
        const hasClip = Boolean(item.clip?.clip);
        const hasMedia = Boolean(item.media_share);
        const hasFelix = Boolean(item.felix_share?.video);

        const isReel =
          itemType === 'clip' ||
          itemType === 'media_share' ||
          itemType === 'felix_share' ||
          itemType === 'xma_reel_share' ||
          itemType === 'xma_media_share' ||
          itemType === 'xma_clip' ||
          hasXma || hasClip || hasMedia || hasFelix;

        if (isReel) {
          if (isMe) youCount++;
          else friendCount++;
          hourly[dt.getHours()]++;
          daySet.add(Math.floor(tsMs / 86400000));

          let ownerHandle = '';
          let ownerPic = '';
          let captionText = '';
          let reelUrl = '';
          let rawVideoUrl = '';
          let reelLikes = 0;
          let reelComments = 0;
          let fullTagText = '';

          if (hasXma) {
            const xma = item.xma_media_share[0];
            ownerHandle = xma.header_title_text || xma.group_name || '';
            const previewMedia = xma.preview_media || {};
            reelLikes = Number(previewMedia.like_count || xma.like_count || (likes.length > 0 ? likes.length : 0));
            reelComments = Number(previewMedia.comment_count || xma.comment_count || 0);

            const parts = [
              xma.caption_body_text,
              xma.subtitle_text,
              xma.title_text,
              xma.description_text,
              xma.header_subtitle_text,
              previewMedia.caption?.text,
              item.text
            ].filter(Boolean);
            fullTagText = parts.join(' ');
            captionText = xma.caption_body_text || previewMedia.caption?.text || xma.subtitle_text || xma.title_text || fullTagText;
            reelUrl = xma.target_url || '';
            rawVideoUrl = xma.playable_url || xma.preview_url || '';
            ownerPic = xma.header_icon_url || xma.preview_url || '';
          } else if (hasClip) {
            const c = item.clip.clip;
            ownerHandle = c.user?.username || c.owner?.username || '';
            ownerPic = c.user?.profile_pic_url || '';
            captionText = c.caption?.text || '';
            reelLikes = Number(c.like_count || (likes.length > 0 ? likes.length : 0));
            reelComments = Number(c.comment_count || 0);
            fullTagText = [captionText, item.text].filter(Boolean).join(' ');
            reelUrl = c.code ? `https://www.instagram.com/reel/${c.code}/` : '';
            rawVideoUrl = c.video_versions?.[0]?.url || '';
          } else if (hasMedia) {
            const m = item.media_share;
            ownerHandle = m.user?.username || m.owner?.username || '';
            ownerPic = m.user?.profile_pic_url || '';
            captionText = m.caption?.text || '';
            reelLikes = Number(m.like_count || (likes.length > 0 ? likes.length : 0));
            reelComments = Number(m.comment_count || 0);
            fullTagText = [captionText, item.text].filter(Boolean).join(' ');
            reelUrl = m.code ? `https://www.instagram.com/reel/${m.code}/` : '';
            rawVideoUrl = m.video_versions?.[0]?.url || '';
          } else if (hasFelix) {
            const f = item.felix_share.video;
            ownerHandle = f.user?.username || f.owner?.username || '';
            captionText = f.caption?.text || '';
            reelLikes = Number(f.like_count || (likes.length > 0 ? likes.length : 0));
            reelComments = Number(f.comment_count || 0);
            fullTagText = [captionText, item.text].filter(Boolean).join(' ');
            reelUrl = f.code ? `https://www.instagram.com/reel/${f.code}/` : '';
            rawVideoUrl = f.video_versions?.[0]?.url || '';
          }

          totalThreadReelLikes += reelLikes;
          totalThreadReelComments += reelComments;
          if (isMe) {
            youReelLikes += reelLikes;
            youReelComments += reelComments;
          } else {
            friendReelLikes += reelLikes;
            friendReelComments += reelComments;
          }

          if (ownerHandle) {
            ownerHandle = ownerHandle.replace(/^@/, '');
            if (!creatorMap[ownerHandle]) {
              creatorMap[ownerHandle] = { count: 0, avatar: ownerPic };
            }
            creatorMap[ownerHandle].count++;
            if (ownerPic && !creatorMap[ownerHandle].avatar) {
              creatorMap[ownerHandle].avatar = ownerPic;
            }
          }

          // Audio metadata
          const clipMedia = item.clip?.clip || item.media_share || item.felix_share?.video || null;
          const clipsMeta = clipMedia?.clips_metadata || {};
          const musicInfo = clipsMeta.music_info?.music_asset_info || null;
          const origSound = clipsMeta.original_sound_info || null;
          let trackTitle = '';
          let trackArtist = '';
          if (musicInfo && musicInfo.title) {
            trackTitle = String(musicInfo.title).trim();
            trackArtist = String(musicInfo.display_artist || ownerHandle || 'Instagram Audio').trim();
          } else if (origSound && origSound.original_audio_title) {
            const rawTitle = String(origSound.original_audio_title).trim();
            const igArtist = origSound.ig_artist?.username || ownerHandle || 'creator';
            trackTitle = rawTitle.toLowerCase() === 'original audio' ? `Original Audio • @${igArtist}` : rawTitle;
            trackArtist = `@${igArtist}`;
          }
          if (trackTitle) {
            const key = `${trackTitle}___${trackArtist}`;
            if (!audioMap[key]) audioMap[key] = { title: trackTitle, artist: trackArtist, count: 0 };
            audioMap[key].count++;
          }

          // Hashtag extraction with Unicode support
          const rawTags = (fullTagText || captionText).match(/(?:^|[\s.,!?;:])#([a-zA-Z0-9_\u00c0-\u024e\u1e00-\u1eff]+)/gu) || [];
          rawTags.forEach((raw) => {
            const m = raw.trim().match(/#([a-zA-Z0-9_\u00c0-\u024e\u1e00-\u1eff]+)/u);
            if (m && m[1]) {
              const lower = `#${m[1].toLowerCase()}`;
              hashtagMap[lower] = (hashtagMap[lower] || 0) + 1;
              globalHashtagMap[lower] = (globalHashtagMap[lower] || 0) + 1;
            }
          });

          const reelLabel = reelUrl || (ownerHandle ? `Reel by @${ownerHandle}` : 'Shared Reel');

          if (ghostMessages.length < 300) {
            ghostMessages.push({
              time: timeStr,
              sender: isMe ? 'You' : friendName,
              is_me: isMe,
              is_reel: true,
              reel_url: reelUrl,
              text_or_url: captionText ? `${reelLabel} • ${captionText}` : reelLabel,
              creator: ownerHandle ? `@${ownerHandle}` : '@reels',
              video_url: rawVideoUrl,
              caption: captionText || `Shared Reel ${ownerHandle ? 'by @' + ownerHandle : ''} (${timeStr})`,
              likes: reelLikes,
              comments: reelComments
            });
          }
        } else if (itemType === 'text' && item.text) {
          totalThreadReelComments++;
          if (isMe) youReelComments++; else friendReelComments++;

          // Also check text messages for hashtags
          const rawTags = item.text.match(/(?:^|[\s.,!?;:])#([a-zA-Z0-9_\u00c0-\u024e\u1e00-\u1eff]+)/gu) || [];
          rawTags.forEach((raw) => {
            const m = raw.trim().match(/#([a-zA-Z0-9_\u00c0-\u024e\u1e00-\u1eff]+)/u);
            if (m && m[1]) {
              const lower = `#${m[1].toLowerCase()}`;
              hashtagMap[lower] = (hashtagMap[lower] || 0) + 1;
              globalHashtagMap[lower] = (globalHashtagMap[lower] || 0) + 1;
            }
          });

          if (ghostMessages.length < 300) {
            ghostMessages.push({
              time: timeStr,
              sender: isMe ? 'You' : friendName,
              is_me: isMe,
              is_reel: false,
              text_or_url: item.text,
              creator: '',
            });
          }
        }
      }

      const totalReels = friendCount + youCount;
      cumulativeScannedMessages += allItems.length;
      cumulativeTotalReels += totalReels;
      cumulativeTotalLikes += totalThreadReelLikes;
      cumulativeTotalComments += totalThreadReelComments;

      const denom = Math.max(1, totalReels);
      const friendRatio = totalReels > 0 ? Math.round((friendCount * 100) / denom) : 50;
      const youRatio = totalReels > 0 ? 100 - friendRatio : 50;
      const nightReels = hourly[0] + hourly[1] + hourly[2] + hourly[3] + hourly[4] + hourly[23];
      const nightScore = totalReels > 0 ? Math.min(99, Math.round((nightReels * 100) / denom)) : 0;

      const { activeStreak, bestStreak, displayStreak, streakLabel } = computeStreakStats(daySet);
      const responseReflex = computeResponseReflexLabel(allItems, viewerPk);

      // Seen status
      const lastSeenObj = t.last_seen_at || {};
      const friendPk = String(primaryUser.pk || '');
      const seenTs = lastSeenObj[friendPk]?.timestamp;
      const latestItemTs = allItems[0]?.timestamp;
      let seenStatus = 'Seen (Active)';
      let unseenCount = 0;
      if (seenTs && latestItemTs) {
        if (Number(seenTs) >= Number(latestItemTs)) {
          const diffMin = Math.max(1, Math.floor((Date.now() * 1000 - Number(seenTs)) / 60000000));
          seenStatus = diffMin < 60 ? `Seen (${diffMin}m ago)` : `Seen (${Math.floor(diffMin / 60)}h ago)`;
        } else {
          seenStatus = 'UNSEEN (Delivered)';
          unseenCount = 1;
        }
      }

      const topReactions = Object.entries(reactionMap)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([emoji, count]) => ({ emoji, count }));

      const topHashtags = Object.entries(hashtagMap)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([tag, count]) => ({
          tag,
          count,
          pct: `${Math.min(99, Math.max(10, Math.round((count * 100) / denom)))}%`,
        }));

      const topCreators = Object.entries(creatorMap)
        .sort((a, b) => b[1].count - a[1].count)
        .slice(0, 5)
        .map(([h, info], i) => ({
          rank: i + 1,
          handle: `@${h}`,
          count: info.count,
          avatar: info.avatar,
          tag: `Shared ${info.count}x in DMs`,
        }));

      const topAudioTracks = Object.values(audioMap)
        .sort((a, b) => b.count - a.count)
        .slice(0, 4);

      friends.push({
        id: `real_${threadId || idx}`,
        thread_id: threadId,
        rank: idx + 1,
        name: friendName,
        handle: friendHandle,
        avatar: avatarUrl,
        totalReels,
        totalReelLikes: totalThreadReelLikes,
        totalReelComments: totalThreadReelComments,
        youReelLikes,
        friendReelLikes,
        youReelComments,
        friendReelComments,
        messagesScanned: allItems.length,
        streak: displayStreak,
        activeStreak,
        bestStreak,
        streakLabel,
        friendRatio,
        youRatio,
        friendCount,
        youCount,
        statusTag: idx === 0 ? '#1 REAL DM' : totalReels > 20 ? 'HEAVY REELS' : 'LIVE THREAD',
        primaryRole:
          friendRatio > 60
            ? `${friendName.split(' ')[0].toUpperCase()} CARRIES THE REELS`
            : youRatio > 60
            ? 'YOU CARRY THE REELS'
            : 'BALANCED REEL SYNDICATE',
        statusSubtitle: `${friendName.split(' ')[0]} sent ${friendCount} • You sent ${youCount} (in ${allItems.length} msgs)`,
        nightScore,
        nightTitle: nightScore >= 35 ? '3 AM Night Owl Duo' : 'Daytime Reel Curators',
        nightDesc: `${nightScore}% of shared reels were sent between 11 PM and 4 AM (${allItems.length} messages scanned).`,
        topGenre: topCreators[0]
          ? `Top Creator: ${topCreators[0].handle}`
          : `${allItems.length} Msgs Scanned • ${totalReels} Reels`,
        responseReflex,
        seenStatus,
        unseenCount,
        hourlyHistogram: hourly,
        reactions: topReactions,
        hashtags: topHashtags,
        mostSharedHashtag: topHashtags[0]?.tag || '#reels',
        mostSharedHashtagCount: topHashtags[0]?.count || 0,
        audioTracks: topAudioTracks,
        creators: topCreators,
        ghostMessages,
        oldestCursor: cursor || null,
        hasOlder: Boolean(hasOlder),
        scanComplete: !hasOlder,
        savedAuth: auth,
      });

      if (onProgress) {
        const sortedSnapshot = [...friends].sort(
          (a, b) => b.totalReels - a.totalReels || (b.messagesScanned || 0) - (a.messagesScanned || 0)
        );
        sortedSnapshot.forEach((f, i) => (f.rank = i + 1));
        onProgress(idx + 1, threadLimit, cumulativeScannedMessages, cumulativeTotalReels, sortedSnapshot, {
          currentFriend: friendName,
          friendHandle,
          currentThreadReels: totalReels,
          hasOlder: Boolean(hasOlder),
          scanComplete: !hasOlder,
        });
      }
    }

    friends.sort((a, b) => b.totalReels - a.totalReels || (b.messagesScanned || 0) - (a.messagesScanned || 0));
    friends.forEach((f, i) => (f.rank = i + 1));

    // Global Top Hashtags across all threads
    const globalTopHashtags = Object.entries(globalHashtagMap)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([tag, count]) => ({
        tag,
        count,
        pct: `${Math.min(99, Math.max(10, Math.round((count * 100) / Math.max(1, cumulativeTotalReels))))}%`
      }));

    // Fetch user's own profile stats (posts, likes, comments, hashtags)
    let profileStats = null;
    try {
      profileStats = await fetchUserProfileAnalytics(sessionid, ds_user_id, cookieString, realViewerUsername, viewerPk);
    } catch (err) {
      console.warn('[ClientIG] Profile stats fetch error:', err);
    }

    if (!profileStats) {
      profileStats = {
        username: realViewerUsername,
        fullName: realViewerUsername,
        biography: '',
        profilePicUrl: viewerAvatar,
        followers: 0,
        following: 0,
        postsCount: 0,
        totalLikes: cumulativeTotalLikes,
        totalComments: cumulativeTotalComments,
        totalViews: 0,
        hashtags: globalTopHashtags,
        mostSharedHashtag: globalTopHashtags[0]?.tag || '#reels',
        mostSharedHashtagCount: globalTopHashtags[0]?.count || 0
      };
    } else {
      if (profileStats.totalLikes === 0 && cumulativeTotalLikes > 0) {
        profileStats.totalLikes = cumulativeTotalLikes;
      }
      if (profileStats.totalComments === 0 && cumulativeTotalComments > 0) {
        profileStats.totalComments = cumulativeTotalComments;
      }
      if (!profileStats.hashtags || profileStats.hashtags.length === 0) {
        profileStats.hashtags = globalTopHashtags;
        profileStats.mostSharedHashtag = globalTopHashtags[0]?.tag || '#reels';
        profileStats.mostSharedHashtagCount = globalTopHashtags[0]?.count || 0;
      }
    }

    return {
      status: 'ok',
      authMethod: 'client_in_app_engine',
      username: realViewerUsername,
      friends,
      totalScanned: friends.length,
      scannedMessages: cumulativeScannedMessages,
      totalReels: cumulativeTotalReels,
      totalLikes: cumulativeTotalLikes,
      totalComments: cumulativeTotalComments,
      globalHashtags: globalTopHashtags,
      mostSharedHashtag: profileStats.mostSharedHashtag || globalTopHashtags[0]?.tag || '#reels',
      mostSharedHashtagCount: profileStats.mostSharedHashtagCount || globalTopHashtags[0]?.count || 0,
      profilePicUrl: viewerAvatar || profileStats.profilePicUrl,
      profileStats,
      user: {
        username: realViewerUsername,
        profile_pic_url: viewerAvatar || profileStats.profilePicUrl,
        ...profileStats
      },
      cookieString: cookieString || `sessionid=${sessionid}; ds_user_id=${ds_user_id};`
    };
  }

  // 7. Direct Client Mobile Login
  async function clientInstagramLogin(username, password, sessionid) {
    if (sessionid && String(sessionid).trim()) {
      return clientScanLiveInbox(sessionid.trim(), username);
    }

    const cleanUsername = String(username || '').trim().replace(/^@/, '');
    if (!cleanUsername) {
      throw new Error('Please enter your Instagram username.');
    }

    // Step A: Fetch login page for cookies & csrf
    const pageRes = await nativeRequest('https://www.instagram.com/accounts/login/', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      }
    });

    const setCookies = pageRes.headers['set-cookie'] || pageRes.headers['Set-Cookie'] || '';
    const csrfMatch = pageRes.body.match(/csrf_token["']\s*:\s*["']([^"']+)/);
    const csrfToken = csrfMatch ? csrfMatch[1] : '';

    // Step B: Post credentials
    const ts = Math.floor(Date.now() / 1000);
    const encPass = `#PWD_INSTAGRAM_BROWSER:0:${ts}:${password}`;
    const formParams = new URLSearchParams({
      enc_password: encPass,
      username: cleanUsername,
      queryParams: '{}',
      optIntoOneTap: 'false',
      trustedDeviceRecords: '{}',
    }).toString();

    const loginRes = await nativeRequest('https://www.instagram.com/api/v1/web/accounts/login/ajax/', {
      method: 'POST',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRFToken': csrfToken,
        'X-Instagram-AJAX': '1018314112',
        'X-IG-App-ID': '936619743392459',
        'Referer': 'https://www.instagram.com/accounts/login/',
        'Origin': 'https://www.instagram.com',
      },
      body: formParams
    });

    const loginJson = loginRes.json || {};
    if (loginJson.two_factor_required) {
      return {
        status: 'two_factor_required',
        username: cleanUsername,
        two_factor_identifier: loginJson.two_factor_info?.two_factor_identifier || '2fa_client'
      };
    }

    if (loginJson.authenticated) {
      const respCookies = loginRes.headers['set-cookie'] || loginRes.headers['Set-Cookie'] || '';
      const sidMatch = respCookies.match(/sessionid=([^;]+)/);
      const sid = sidMatch ? decodeURIComponent(sidMatch[1]) : '';
      if (sid) {
        return clientScanLiveInbox({ sessionid: sid, cookieString: respCookies }, cleanUsername);
      }
    }

    if (loginJson.checkpoint_url || loginJson.message === 'checkpoint_required') {
      const fullUrl = loginJson.checkpoint_url
        ? (loginJson.checkpoint_url.startsWith('http') ? loginJson.checkpoint_url : `https://www.instagram.com${loginJson.checkpoint_url}`)
        : 'https://www.instagram.com/accounts/login/';
      const cpErr = new Error('checkpoint_required');
      cpErr.checkpointUrl = fullUrl;
      if (typeof window !== 'undefined') window.__lastCheckpointUrl = fullUrl;
      throw cpErr;
    }

    if (loginJson.message) {
      throw new Error(loginJson.message);
    }

    throw new Error('Please enter your sessionid cookie or tap 1-Click Login.');
  }

  // 7. On-Demand Thread Deep Scanner (Loads older reels in waves of 100)
  async function clientDeepScanThread(friendId, pagesToFetch = 100, onProgress = null) {
    const list = window.FRIENDS || [];
    const friend = list.find((f) => f.id === friendId || f.thread_id === friendId);
    if (!friend) {
      throw new Error('Friend not found in current active list.');
    }

    if (!friend.hasOlder || !friend.oldestCursor) {
      return {
        status: 'complete',
        message: 'All available historical reels for this friend are already loaded!',
        totalReels: friend.totalReels,
        newReelsFound: 0,
        hasOlder: false,
      };
    }

    // Retrieve auth credentials
    let auth = friend.savedAuth;
    if (!auth || !auth.sessionid) {
      if (typeof window.getActiveAccountAuthSession === 'function') {
        auth = window.getActiveAccountAuthSession();
      }
    }
    if (!auth || !auth.sessionid) {
      throw new Error('Active Instagram session expired. Please tap 1-Click Login to reconnect.');
    }

    const { sessionid, ds_user_id, csrftoken, cookieString } = auth;
    const igHeaders = buildIgHeaders(sessionid, ds_user_id, cookieString);
    const viewerPk = String(ds_user_id || '');

    let cursor = friend.oldestCursor;
    let hasOlder = friend.hasOlder;
    let pagesFetched = 0;
    const targetPages = Math.max(Number(pagesToFetch) || 100, 10);
    let totalNewReelsFound = 0;

    const existingReelUrls = new Set(
      (friend.ghostMessages || []).map((m) => m.reel_url).filter(Boolean)
    );

    while (hasOlder && cursor && pagesFetched < targetPages) {
      pagesFetched++;
      let pageThread = null;
      let pageItems = [];

      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const threadUrl = `https://i.instagram.com/api/v1/direct_v2/threads/${friend.thread_id}/?limit=40&cursor=${encodeURIComponent(cursor)}`;
          let tRes = await nativeRequest(threadUrl, {
            method: 'GET',
            headers: igHeaders,
          });

          if (tRes.status >= 400 || !tRes.json?.thread) {
            // Web API fallback
            tRes = await nativeRequest(`https://www.instagram.com/api/v1/direct_v2/threads/${friend.thread_id}/?cursor=${encodeURIComponent(cursor)}&limit=40`, {
              method: 'GET',
              headers: {
                'User-Agent': 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
                'Accept': '*/*',
                'Cookie': cookieString,
                ...(csrftoken ? { 'X-CSRFToken': csrftoken } : {}),
                'X-IG-App-ID': '936619743392459',
                'X-ASBD-ID': '129477',
                'X-Requested-With': 'XMLHttpRequest',
                'Referer': 'https://www.instagram.com/direct/inbox/',
              }
            });
          }

          if (tRes.status === 200 && tRes.json?.thread) {
            pageThread = tRes.json.thread;
            pageItems = pageThread.items || [];
            break;
          } else if (tRes.status === 429) {
            await new Promise(r => setTimeout(r, 1500));
          }
        } catch (err) {
          await new Promise(r => setTimeout(r, 500));
        }
      }

      let waveNewReels = 0;
      if (pageThread && pageItems.length > 0) {
        for (const item of pageItems) {
          const itemType = item.item_type || '';
          const isReel =
            itemType === 'clip' ||
            itemType === 'felix_share' ||
            itemType === 'media_share' ||
            itemType === 'xma_media_share' ||
            itemType === 'xma_clip' ||
            Boolean(item.clip) ||
            Boolean(item.felix_share);

          const senderId = String(item.user_id || item.sender_id || '');
          const isMe = viewerPk && senderId ? senderId === viewerPk : false;

          const tsMicro = Number(item.timestamp || 0);
          const tsSec = tsMicro > 1e14 ? tsMicro / 1e6 : tsMicro > 1e11 ? tsMicro / 1e3 : tsMicro;
          const dt = tsSec ? new Date(tsSec * 1000) : new Date();
          const timeStr = dt.toTimeString().slice(0, 5);

          if (isReel) {
            const mediaObj =
              item.clip?.clip ||
              item.clip ||
              item.felix_share?.video ||
              item.media_share ||
              item.media ||
              item.xma_media_share ||
              {};

            const reelCode =
              mediaObj.code ||
              mediaObj.shortcode ||
              item.xma_media_share?.header_title ||
              '';
            const reelUrl = reelCode ? `https://instagram.com/reel/${reelCode}/` : '';

            if (reelUrl && existingReelUrls.has(reelUrl)) continue;
            if (reelUrl) existingReelUrls.add(reelUrl);

            waveNewReels++;
            friend.totalReels = (friend.totalReels || 0) + 1;
            if (isMe) friend.youCount = (friend.youCount || 0) + 1;
            else friend.friendCount = (friend.friendCount || 0) + 1;

            const rLikes = Number(mediaObj.like_count || item.clip?.clip?.like_count || item.media_share?.like_count || item.xma_media_share?.preview_media?.like_count || 0);
            const rComments = Number(mediaObj.comment_count || item.clip?.clip?.comment_count || item.media_share?.comment_count || item.xma_media_share?.preview_media?.comment_count || 0);
            friend.totalReelLikes = (friend.totalReelLikes || 0) + rLikes;
            friend.totalReelComments = (friend.totalReelComments || 0) + rComments;
            if (isMe) {
              friend.youReelLikes = (friend.youReelLikes || 0) + rLikes;
              friend.youReelComments = (friend.youReelComments || 0) + rComments;
            } else {
              friend.friendReelLikes = (friend.friendReelLikes || 0) + rLikes;
              friend.friendReelComments = (friend.friendReelComments || 0) + rComments;
            }

            const ownerObj = mediaObj.user || mediaObj.owner || {};
            const ownerHandle = ownerObj.username || ownerObj.pk || '';
            const captionText = mediaObj.caption?.text || '';
            const reelLabel = reelUrl || (ownerHandle ? `Reel by @${ownerHandle}` : 'Shared Reel');
            const rawVideoUrl = (mediaObj.video_versions && mediaObj.video_versions[0]?.url) || '';

            // Extract hashtags from deeper wave
            const allTagText = [captionText, item.xma_media_share?.caption_body_text, item.xma_media_share?.subtitle_text, item.xma_media_share?.title_text, item.text].filter(Boolean).join(' ');
            const deeperTags = allTagText.match(/(?:^|[\s.,!?;:])#([a-zA-Z0-9_\u00c0-\u024e\u1e00-\u1eff]+)/gu) || [];
            deeperTags.forEach((raw) => {
              const m = raw.trim().match(/#([a-zA-Z0-9_\u00c0-\u024e\u1e00-\u1eff]+)/u);
              if (m && m[1]) {
                const lower = `#${m[1].toLowerCase()}`;
                if (!friend._hashtagMap) {
                  friend._hashtagMap = {};
                  (friend.hashtags || []).forEach(h => { friend._hashtagMap[h.tag] = h.count; });
                }
                friend._hashtagMap[lower] = (friend._hashtagMap[lower] || 0) + 1;
              }
            });

            if (!friend.ghostMessages) friend.ghostMessages = [];
            if (friend.ghostMessages.length < 500) {
              friend.ghostMessages.push({
                time: timeStr,
                sender: isMe ? 'You' : friend.name,
                is_me: isMe,
                is_reel: true,
                reel_url: reelUrl,
                text_or_url: captionText ? `${reelLabel} • ${captionText}` : reelLabel,
                creator: ownerHandle ? `@${ownerHandle}` : '@reels',
                video_url: rawVideoUrl,
                caption: captionText || `Shared Reel ${ownerHandle ? 'by @' + ownerHandle : ''} (${timeStr})`,
                likes: rLikes,
                comments: rComments
              });
            }
          }
        }

        totalNewReelsFound += waveNewReels;
        friend.messagesScanned = (friend.messagesScanned || 0) + pageItems.length;

        // Recalculate ratio
        const total = (friend.friendCount || 0) + (friend.youCount || 0);
        if (total > 0) {
          friend.friendRatio = Math.round(((friend.friendCount || 0) / total) * 100);
          friend.youRatio = 100 - friend.friendRatio;
        }

        const nextCursor = pageThread.oldest_cursor || pageThread.prev_cursor || pageThread.cursor;
        cursor = nextCursor;
        hasOlder = Boolean(pageThread.has_older && nextCursor);
      } else if (pageThread) {
        hasOlder = Boolean(pageThread.has_older && (pageThread.oldest_cursor || pageThread.prev_cursor));
        if (!hasOlder) break;
      } else {
        console.warn(`[ClientIG] Deep scan transient error on thread ${friend.thread_id}, keeping cursor`);
        break;
      }

      // Live progress callback on EVERY WAVE!
      if (typeof onProgress === 'function') {
        onProgress({
          wave: pagesFetched,
          totalWaves: targetPages,
          waveNewReels,
          totalNewReels: totalNewReelsFound,
          totalReels: friend.totalReels,
          messagesScanned: friend.messagesScanned,
          hasOlder: Boolean(hasOlder)
        });
      }

      await new Promise(r => setTimeout(r, 40));
    }

    friend.oldestCursor = cursor;
    friend.hasOlder = Boolean(hasOlder);
    friend.scanComplete = !friend.hasOlder;

    if (friend._hashtagMap) {
      const denom = Math.max(1, friend.totalReels || 1);
      const sorted = Object.entries(friend._hashtagMap)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([tag, count]) => ({
          tag,
          count,
          pct: `${Math.min(99, Math.max(10, Math.round((count * 100) / denom)))}%`
        }));
      friend.hashtags = sorted;
      if (sorted.length > 0) {
        friend.mostSharedHashtag = sorted[0].tag;
        friend.mostSharedHashtagCount = sorted[0].count;
      }
    }

    // Save to IndexedDB
    if (typeof window.saveFriendsToIndexedDB === 'function') {
      try {
        await window.saveFriendsToIndexedDB(window.FRIENDS);
      } catch (_) {}
    }

    return {
      status: 'ok',
      newReelsFound: totalNewReelsFound,
      totalReels: friend.totalReels,
      messagesScanned: friend.messagesScanned,
      hasOlder: friend.hasOlder,
    };
  }

  // Expose to window
  window.clientScanLiveInbox = clientScanLiveInbox;
  window.clientInstagramLogin = clientInstagramLogin;
  window.clientDeepScanThread = clientDeepScanThread;
  window.nativeCapacitorRequest = nativeRequest;
})(window);
