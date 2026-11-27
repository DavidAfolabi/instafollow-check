/**
 * Content script injected on https://www.instagram.com/*
 * Detects the currently logged-in viewer and performs human-paced same-origin
 * pagination of their Following and Followers lists.
 * Strictly read-only: never triggers follow/unfollow mutations.
 */

if (!globalThis.__instaFollowCheckContentLoaded) {
  globalThis.__instaFollowCheckContentLoaded = true;

  const DEFAULT_IG_APP_ID = '936619743392459';
  const GRAPHQL_HASHES = {
    followers: 'c76146de99bb02f6415203be841dd25a',
    following: 'd04b0a864b4b54837c0d870b0e77e076'
  };

  const PACE_PRESETS = {
    safe: {
      minDelayMs: 1200,
      maxDelayMs: 2300,
      breatherEveryPages: 10,
      minBreatherMs: 10000,
      maxBreatherMs: 15000
    },
    fast: {
      minDelayMs: 650,
      maxDelayMs: 1200,
      breatherEveryPages: 15,
      minBreatherMs: 6000,
      maxBreatherMs: 9000
    },
    ultrasafe: {
      minDelayMs: 2200,
      maxDelayMs: 3600,
      breatherEveryPages: 8,
      minBreatherMs: 18000,
      maxBreatherMs: 25000
    }
  };

  let activeAbortController = null;

  function getCookie(name) {
    const prefix = `${name}=`;
    const parts = document.cookie.split(';');
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed.startsWith(prefix)) {
        return decodeURIComponent(trimmed.slice(prefix.length));
      }
    }
    return '';
  }

  function randomBetween(min, max) {
    return Math.floor(min + Math.random() * (max - min + 1));
  }

  function sleepAbortable(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException('Scan cancelled by user.', 'AbortError'));
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      function onAbort() {
        clearTimeout(timer);
        reject(new DOMException('Scan cancelled by user.', 'AbortError'));
      }
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  function discoverAppId() {
    try {
      const scripts = document.querySelectorAll('script:not([src])');
      for (const script of scripts) {
        const text = script.textContent || '';
        const m1 = text.match(/"X-IG-App-ID"\s*:\s*"(\d+)"/);
        if (m1) return m1[1];
        const m2 = text.match(/"appId"\s*:\s*"(\d+)"/);
        if (m2) return m2[1];
      }
    } catch {
      // Ignore DOM scan error
    }
    return DEFAULT_IG_APP_ID;
  }

  function buildHeaders(appId) {
    const csrf = getCookie('csrftoken');
    let claim = '0';
    try {
      claim = sessionStorage.getItem('www-claim-v2') || '0';
    } catch {
      claim = '0';
    }
    const headers = {
      'X-IG-App-ID': appId || DEFAULT_IG_APP_ID,
      'X-Requested-With': 'XMLHttpRequest',
      'X-IG-WWW-Claim': claim
    };
    if (csrf) {
      headers['X-CSRFToken'] = csrf;
    }
    return headers;
  }

  function findViewerInEmbeddedJson(userId) {
    const scripts = document.querySelectorAll('script[type="application/json"]');
    for (const script of scripts) {
      const text = script.textContent || '';
      if (!text.includes(userId) && !text.includes('PolarisViewer') && !text.includes('viewer')) {
        continue;
      }
      try {
        const parsed = JSON.parse(text);
        const found = searchObjectForViewer(parsed, userId, 0);
        if (found) return found;
      } catch {
        // Ignore unparseable script tag
      }
    }
    return null;
  }

  function searchObjectForViewer(node, userId, depth) {
    if (!node || typeof node !== 'object' || depth > 10) return null;

    if (
      (String(node.id || node.pk || '') === String(userId)) &&
      typeof node.username === 'string' &&
      node.username.length > 0
    ) {
      return {
        username: node.username,
        fullName: node.full_name || '',
        avatarUrl: node.profile_pic_url || node.profile_pic_url_hd || ''
      };
    }

    if (node.viewer && typeof node.viewer === 'object' && node.viewer.username) {
      const vId = String(node.viewer.id || node.viewer.pk || '');
      if (!vId || vId === String(userId)) {
        return {
          username: node.viewer.username,
          fullName: node.viewer.full_name || '',
          avatarUrl: node.viewer.profile_pic_url || ''
        };
      }
    }

    if (Array.isArray(node)) {
      for (const item of node) {
        const res = searchObjectForViewer(item, userId, depth + 1);
        if (res) return res;
      }
    } else {
      for (const val of Object.values(node)) {
        if (val && typeof val === 'object') {
          const res = searchObjectForViewer(val, userId, depth + 1);
          if (res) return res;
        }
      }
    }
    return null;
  }

  function guessUsernameFromNavDom() {
    const reserved = new Set([
      '', 'explore', 'reels', 'direct', 'accounts', 'stories',
      'notifications', 'create', 'p', 'reel', 'tv', 'about', 'legal'
    ]);
    const links = document.querySelectorAll('nav a[href^="/"], a[href^="/"][role="link"]');
    for (const link of links) {
      const href = link.getAttribute('href') || '';
      const match = href.match(/^\/([A-Za-z0-9._]{1,30})\/?$/);
      if (!match) continue;
      const candidate = match[1];
      if (reserved.has(candidate.toLowerCase())) continue;
      const label = (link.textContent || '').trim().toLowerCase();
      const hasProfileImg = Boolean(link.querySelector('img'));
      if (hasProfileImg && (label.includes('profile') || label === '' || label === candidate.toLowerCase())) {
        return candidate;
      }
    }
    return '';
  }

  async function igFetchJson(url, headers, signal) {
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'include',
      headers,
      signal
    });
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: response.status, ok: response.ok, json };
  }

  async function detectViewer({ includeCounts = true } = {}) {
    const userId = getCookie('ds_user_id');
    if (!userId) {
      return { loggedIn: false };
    }

    const appId = discoverAppId();
    const headers = buildHeaders(appId);

    let username = '';
    let fullName = '';
    let avatarUrl = '';
    let followerCount = null;
    let followingCount = null;

    // 1. Fast embedded JSON lookup
    const embedded = findViewerInEmbeddedJson(userId);
    if (embedded) {
      username = embedded.username || '';
      fullName = embedded.fullName || '';
      avatarUrl = embedded.avatarUrl || '';
    }

    // 2. Fallback: /api/v1/users/{id}/info/
    if (!username) {
      try {
        const infoRes = await igFetchJson(
          `https://www.instagram.com/api/v1/users/${encodeURIComponent(userId)}/info/`,
          headers
        );
        const u = infoRes?.json?.user;
        if (u?.username) {
          username = u.username;
          fullName = u.full_name || fullName;
          avatarUrl = u.profile_pic_url || avatarUrl;
          if (typeof u.follower_count === 'number') followerCount = u.follower_count;
          if (typeof u.following_count === 'number') followingCount = u.following_count;
        }
      } catch {
        // Try DOM fallback next
      }
    }

    // 3. Fallback: left-nav link
    if (!username) {
      username = guessUsernameFromNavDom();
    }

    // 4. Fetch profile counts if requested and username is known
    if (includeCounts && username && (followerCount === null || followingCount === null)) {
      try {
        const profileRes = await igFetchJson(
          `https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`,
          headers
        );
        const u = profileRes?.json?.data?.user;
        if (u) {
          username = u.username || username;
          fullName = u.full_name || fullName;
          avatarUrl = u.profile_pic_url_hd || u.profile_pic_url || avatarUrl;
          if (typeof u.edge_followed_by?.count === 'number') {
            followerCount = u.edge_followed_by.count;
          }
          if (typeof u.edge_follow?.count === 'number') {
            followingCount = u.edge_follow.count;
          }
        }
      } catch {
        // Counts are optional; continue cleanly
      }
    }

    return {
      loggedIn: true,
      userId: String(userId),
      username,
      fullName,
      avatarUrl,
      followerCount,
      followingCount
    };
  }

  function emitProgress(payload) {
    try {
      void chrome.runtime.sendMessage({ type: 'SCAN_PROGRESS', ...payload });
    } catch {
      // Side panel might have closed while scan was running
    }
  }

  function normalizeRestUser(u) {
    return {
      id: String(u.pk || u.id || ''),
      u: u.username || '',
      n: u.full_name || '',
      v: u.is_verified ? 1 : 0,
      p: u.is_private ? 1 : 0,
      a: u.profile_pic_url || ''
    };
  }

  function normalizeGraphqlUser(node) {
    return {
      id: String(node.id || ''),
      u: node.username || '',
      n: node.full_name || '',
      v: node.is_verified ? 1 : 0,
      p: node.is_private ? 1 : 0,
      a: node.profile_pic_url || ''
    };
  }

  function isRateLimitedResponse(status, json) {
    if (status === 429) return true;
    if (json && json.status === 'fail') {
      const msg = String(json.message || '').toLowerCase();
      if (msg.includes('wait') || msg.includes('rate') || msg.includes('limit') || msg.includes('try again')) {
        return true;
      }
    }
    return false;
  }

  async function fetchFriendshipList({ userId, listType, expectedTotal, headers, pace, signal }) {
    const collected = new Map();
    const seenCursors = new Set();
    let maxId = null;
    let page = 0;
    let useGraphql = false;
    let rateLimitRetries = 0;

    while (true) {
      if (signal.aborted) {
        throw new DOMException('Scan cancelled by user.', 'AbortError');
      }

      const url = useGraphql
        ? `https://www.instagram.com/graphql/query/?query_hash=${GRAPHQL_HASHES[listType]}&variables=${encodeURIComponent(
            JSON.stringify({
              id: userId,
              include_reel: false,
              fetch_mutual: false,
              first: 50,
              after: maxId || undefined
            })
          )}`
        : `https://www.instagram.com/api/v1/friendships/${encodeURIComponent(userId)}/${listType}/?count=50${
            maxId ? `&max_id=${encodeURIComponent(maxId)}` : ''
          }`;

      const res = await igFetchJson(url, headers, signal);

      if (isRateLimitedResponse(res.status, res.json)) {
        if (rateLimitRetries >= 2) {
          throw new Error(
            `Instagram temporarily rate-limited ${listType} requests. Please pause a few minutes or switch to Safe/Ultra-Safe pace.`
          );
        }
        rateLimitRetries += 1;
        emitProgress({
          stage: listType,
          status: 'rate_limit_wait',
          collected: collected.size,
          expectedTotal,
          message: `Rate limit noticed — pausing 45s before retry (${rateLimitRetries}/2)...`
        });
        await sleepAbortable(45000, signal);
        continue;
      }

      if (res.status === 401 || res.status === 403) {
        throw new Error('Instagram session expired or unauthorized. Refresh instagram.com and make sure you are logged in.');
      }

      if (!useGraphql && (!res.ok || !res.json || !Array.isArray(res.json.users))) {
        if (page === 0) {
          useGraphql = true;
          continue;
        }
        throw new Error(`Unexpected response from Instagram while loading ${listType} (HTTP ${res.status}).`);
      }

      if (!useGraphql) {
        for (const u of res.json.users) {
          const norm = normalizeRestUser(u);
          if (norm.u) {
            collected.set(norm.id || norm.u.toLowerCase(), norm);
          }
        }
        page += 1;
        emitProgress({
          stage: listType,
          status: 'scanning',
          collected: collected.size,
          expectedTotal,
          page
        });

        const nextMaxId = res.json.next_max_id ? String(res.json.next_max_id) : null;
        if (!nextMaxId || res.json.big_list === false || seenCursors.has(nextMaxId)) {
          break;
        }
        seenCursors.add(nextMaxId);
        maxId = nextMaxId;
      } else {
        const edgeObj = listType === 'followers'
          ? res.json?.data?.user?.edge_followed_by
          : res.json?.data?.user?.edge_follow;
        if (!res.ok || !edgeObj || !Array.isArray(edgeObj.edges)) {
          throw new Error(`Failed to fetch ${listType} list from Instagram (HTTP ${res.status}).`);
        }
        for (const edge of edgeObj.edges) {
          if (edge?.node) {
            const norm = normalizeGraphqlUser(edge.node);
            if (norm.u) {
              collected.set(norm.id || norm.u.toLowerCase(), norm);
            }
          }
        }
        page += 1;
        emitProgress({
          stage: listType,
          status: 'scanning',
          collected: collected.size,
          expectedTotal,
          page
        });

        const pageInfo = edgeObj.page_info;
        const nextCursor = pageInfo?.has_next_page && pageInfo?.end_cursor ? String(pageInfo.end_cursor) : null;
        if (!nextCursor || seenCursors.has(nextCursor)) {
          break;
        }
        seenCursors.add(nextCursor);
        maxId = nextCursor;
      }

      // Human-paced delay between pages
      if (page > 0 && page % pace.breatherEveryPages === 0) {
        const breatherMs = randomBetween(pace.minBreatherMs, pace.maxBreatherMs);
        emitProgress({
          stage: listType,
          status: 'breather',
          collected: collected.size,
          expectedTotal,
          page,
          message: `Taking a ${Math.round(breatherMs / 1000)}s safety breather...`
        });
        await sleepAbortable(breatherMs, signal);
      } else {
        const jitterMs = randomBetween(pace.minDelayMs, pace.maxDelayMs);
        await sleepAbortable(jitterMs, signal);
      }
    }

    return Array.from(collected.values());
  }

  async function runFullScan({ paceMode = 'safe' } = {}) {
    if (activeAbortController) {
      activeAbortController.abort();
    }
    const controller = new AbortController();
    activeAbortController = controller;

    try {
      const viewer = await detectViewer({ includeCounts: true });
      if (!viewer.loggedIn || !viewer.userId) {
        throw new Error('You are not logged into Instagram in this tab. Please log in first.');
      }

      const appId = discoverAppId();
      const headers = buildHeaders(appId);
      const pace = PACE_PRESETS[paceMode] || PACE_PRESETS.safe;

      emitProgress({
        stage: 'following',
        status: 'starting',
        collected: 0,
        expectedTotal: viewer.followingCount,
        viewer
      });

      const following = await fetchFriendshipList({
        userId: viewer.userId,
        listType: 'following',
        expectedTotal: viewer.followingCount,
        headers,
        pace,
        signal: controller.signal
      });

      // Brief pause between lists
      await sleepAbortable(randomBetween(1500, 2500), controller.signal);

      emitProgress({
        stage: 'followers',
        status: 'starting',
        collected: 0,
        expectedTotal: viewer.followerCount,
        viewer
      });

      const followers = await fetchFriendshipList({
        userId: viewer.userId,
        listType: 'followers',
        expectedTotal: viewer.followerCount,
        headers,
        pace,
        signal: controller.signal
      });

      return {
        ok: true,
        viewer,
        followers,
        following
      };
    } catch (err) {
      if (err?.name === 'AbortError') {
        return { ok: false, aborted: true, error: 'Scan stopped.' };
      }
      return { ok: false, error: err?.message || 'Unknown error while scanning Instagram.' };
    } finally {
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'DETECT_VIEWER') {
      (async () => {
        try {
          const viewer = await detectViewer({ includeCounts: Boolean(message.includeCounts) });
          sendResponse({ ok: true, viewer });
        } catch (err) {
          sendResponse({ ok: false, error: err?.message || 'Could not detect viewer.' });
        }
      })();
      return true;
    }

    if (message?.type === 'START_SCAN') {
      (async () => {
        const result = await runFullScan({ paceMode: message.paceMode || 'safe' });
        sendResponse(result);
      })();
      return true;
    }

    if (message?.type === 'STOP_SCAN') {
      if (activeAbortController) {
        activeAbortController.abort();
      }
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });
}
