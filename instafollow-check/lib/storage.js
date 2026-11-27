/**
 * Multi-member local database, comparison engine, snapshot diff, and reset helpers.
 * Accepts an optional `storage` adapter for unit testing outside Chrome.
 */

export const INDEX_KEY = 'ig_checker_index';
export const MEMBER_KEY_PREFIX = 'ig_member_';
export const MAX_SNAPSHOTS_PER_MEMBER = 25;

export const DEFAULT_SETTINGS = {
  paceMode: 'safe',
  hideVerified: false,
  hideWhitelisted: true,
  theme: 'system'
};

function getDefaultStorage() {
  if (globalThis.chrome?.storage?.local) {
    return globalThis.chrome.storage.local;
  }
  throw new Error('No chrome.storage.local available and no custom storage adapter provided.');
}

function createEmptyIndex() {
  return {
    activeAccountKey: null,
    accounts: {},
    settings: { ...DEFAULT_SETTINGS }
  };
}

/**
 * Normalizes a user record into a compact storage representation.
 * @param {object} user
 * @returns {{id: string, u: string, n: string, v: number, p: number, a?: string}}
 */
export function normalizeUser(user) {
  const username = String(user?.u ?? user?.username ?? '').trim().replace(/^@/, '');
  const id = user?.id !== undefined && user?.id !== null && String(user.id).trim() !== ''
    ? String(user.id).trim()
    : (user?.pk !== undefined && user?.pk !== null ? String(user.pk).trim() : '');
  const fullName = String(user?.n ?? user?.fullName ?? user?.full_name ?? '').trim();
  const isVerified = user?.v ? 1 : (user?.is_verified ? 1 : 0);
  const isPrivate = user?.p ? 1 : (user?.is_private ? 1 : 0);
  const avatar = String(user?.a ?? user?.avatarUrl ?? user?.profile_pic_url ?? '').trim();

  const out = {
    id,
    u: username,
    n: fullName,
    v: isVerified,
    p: isPrivate
  };
  if (avatar) {
    out.a = avatar;
  }
  return out;
}

/**
 * Produces a stable lookup key for a user (prefers numeric IG ID, falls back to lowercase username).
 * @param {{id?: string, u?: string}} user
 * @returns {string}
 */
export function getUserMatchKey(user) {
  const id = String(user?.id ?? '').trim();
  if (id) return `id:${id}`;
  const u = String(user?.u ?? '').trim().toLowerCase();
  return `u:${u}`;
}

/**
 * Produces a stable accountKey for a member profile.
 * @param {{userId?: string, username?: string}} info
 * @returns {string}
 */
export function buildAccountKey({ userId, username }) {
  const cleanId = String(userId ?? '').trim();
  if (cleanId) return `id:${cleanId}`;
  const cleanUser = String(username ?? '').trim().toLowerCase().replace(/^@/, '');
  if (!cleanUser) throw new Error('Account requires either userId or username.');
  return `u:${cleanUser}`;
}

export function memberStorageKey(accountKey) {
  return `${MEMBER_KEY_PREFIX}${accountKey}`;
}

/**
 * Deduplicates a user list, preserving richest metadata (id, name, avatar).
 * @param {Array<object>} list
 * @returns {Array<object>}
 */
export function deduplicateUsers(list) {
  const byKey = new Map();
  const usernameToKey = new Map();

  for (const raw of list || []) {
    const user = normalizeUser(raw);
    if (!user.u) continue;
    const lower = user.u.toLowerCase();
    const idKey = user.id ? `id:${user.id}` : null;
    const existingKey = (idKey && byKey.has(idKey)) ? idKey : usernameToKey.get(lower);

    if (existingKey && byKey.has(existingKey)) {
      const prev = byKey.get(existingKey);
      const merged = {
        id: prev.id || user.id,
        u: user.u || prev.u,
        n: user.n || prev.n,
        v: prev.v || user.v,
        p: prev.p || user.p,
        ...(user.a || prev.a ? { a: user.a || prev.a } : {})
      };
      const targetKey = merged.id ? `id:${merged.id}` : `u:${merged.u.toLowerCase()}`;
      if (targetKey !== existingKey) {
        byKey.delete(existingKey);
      }
      byKey.set(targetKey, merged);
      usernameToKey.set(lower, targetKey);
    } else {
      const key = idKey || `u:${lower}`;
      byKey.set(key, user);
      usernameToKey.set(lower, key);
    }
  }

  return Array.from(byKey.values());
}

/**
 * Builds a matcher over a list of users supporting ID match and username fallback.
 * @param {Array<object>} users
 */
function buildUserIndex(users) {
  const byId = new Map();
  const byUsername = new Map();
  for (const user of users || []) {
    if (user.id) byId.set(String(user.id), user);
    if (user.u) byUsername.set(user.u.toLowerCase(), user);
  }
  return {
    findMatch(candidate) {
      if (candidate.id && byId.has(String(candidate.id))) {
        return byId.get(String(candidate.id));
      }
      if (candidate.u && byUsername.has(candidate.u.toLowerCase())) {
        return byUsername.get(candidate.u.toLowerCase());
      }
      return null;
    }
  };
}

function isUserWhitelisted(user, whitelist = {}) {
  if (!whitelist || typeof whitelist !== 'object') return false;
  const idKey = user.id ? `id:${user.id}` : null;
  const uKey = user.u ? `u:${user.u.toLowerCase()}` : null;
  if (idKey && whitelist[idKey]) return true;
  if (uKey && whitelist[uKey]) return true;
  // Also scan values in case a whitelisted user later acquired an ID or renamed
  for (const entry of Object.values(whitelist)) {
    if (user.id && entry.id && String(entry.id) === String(user.id)) return true;
    if (user.u && entry.u && entry.u.toLowerCase() === user.u.toLowerCase()) return true;
  }
  return false;
}

/**
 * Computes full follower/following comparison and optional diff against a previous snapshot.
 * Pure function suitable for UI rendering and unit tests.
 */
export function computeComparison(snapshot, previousSnapshot = null, whitelist = {}, options = {}) {
  const hideVerified = Boolean(options.hideVerified);
  const hideWhitelisted = options.hideWhitelisted !== undefined ? Boolean(options.hideWhitelisted) : true;

  const followers = deduplicateUsers(snapshot?.followers || []);
  const following = deduplicateUsers(snapshot?.following || []);

  const followerIdx = buildUserIndex(followers);
  const followingIdx = buildUserIndex(following);

  const notFollowingBackRaw = [];
  const mutuals = [];
  const allFollowing = [];

  for (const user of following) {
    const followsBack = Boolean(followerIdx.findMatch(user));
    const whitelisted = isUserWhitelisted(user, whitelist);
    const annotated = { ...user, followsBack, isWhitelisted: whitelisted };
    allFollowing.push(annotated);
    if (followsBack) {
      mutuals.push(annotated);
    } else {
      notFollowingBackRaw.push(annotated);
    }
  }

  let hiddenVerifiedCount = 0;
  let hiddenWhitelistedCount = 0;
  const notFollowingBack = notFollowingBackRaw.filter((user) => {
    if (hideWhitelisted && user.isWhitelisted) {
      hiddenWhitelistedCount += 1;
      return false;
    }
    if (hideVerified && user.v) {
      hiddenVerifiedCount += 1;
      return false;
    }
    return true;
  });

  const fans = [];
  for (const user of followers) {
    const youFollow = Boolean(followingIdx.findMatch(user));
    if (!youFollow) {
      fans.push({
        ...user,
        followsBack: true,
        isWhitelisted: isUserWhitelisted(user, whitelist)
      });
    }
  }

  const whitelistedUsers = Object.entries(whitelist || {}).map(([key, entry]) => {
    const matched = followingIdx.findMatch(entry) || followerIdx.findMatch(entry);
    return {
      whitelistKey: key,
      id: matched?.id || entry.id || '',
      u: matched?.u || entry.u || '',
      n: matched?.n || entry.n || '',
      v: matched?.v || 0,
      p: matched?.p || 0,
      a: matched?.a || entry.a || '',
      addedAt: entry.addedAt || 0,
      followsBack: matched ? Boolean(followerIdx.findMatch(matched)) : null,
      youFollow: matched ? Boolean(followingIdx.findMatch(matched)) : null,
      isWhitelisted: true
    };
  });

  let changes = null;
  if (previousSnapshot) {
    const prevFollowers = deduplicateUsers(previousSnapshot.followers || []);
    const prevFollowing = deduplicateUsers(previousSnapshot.following || []);

    const prevFollowerIdx = buildUserIndex(prevFollowers);
    const prevFollowingIdx = buildUserIndex(prevFollowing);

    const unfollowedYou = [];
    for (const prevUser of prevFollowers) {
      const stillFollows = Boolean(followerIdx.findMatch(prevUser));
      if (!stillFollows) {
        const stillFollowingThem = Boolean(followingIdx.findMatch(prevUser));
        unfollowedYou.push({
          ...prevUser,
          stillFollowingThem,
          isWhitelisted: isUserWhitelisted(prevUser, whitelist)
        });
      }
    }

    const newFollowers = [];
    for (const currUser of followers) {
      const existedBefore = Boolean(prevFollowerIdx.findMatch(currUser));
      if (!existedBefore) {
        newFollowers.push({
          ...currUser,
          youFollowThem: Boolean(followingIdx.findMatch(currUser))
        });
      }
    }

    const newlyFollowing = [];
    for (const currUser of following) {
      if (!prevFollowingIdx.findMatch(currUser)) {
        newlyFollowing.push({
          ...currUser,
          followsBack: Boolean(followerIdx.findMatch(currUser))
        });
      }
    }

    const youUnfollowed = [];
    for (const prevUser of prevFollowing) {
      if (!followingIdx.findMatch(prevUser)) {
        youUnfollowed.push({
          ...prevUser,
          followsBack: Boolean(followerIdx.findMatch(prevUser))
        });
      }
    }

    // Detect renamed accounts across snapshots (same numeric ID, different username)
    const renamedMap = new Map();
    const prevById = new Map();
    for (const u of prevFollowers) {
      if (u.id) prevById.set(String(u.id), { user: u, relation: 'follower' });
    }
    for (const u of prevFollowing) {
      if (u.id) {
        const existing = prevById.get(String(u.id));
        prevById.set(String(u.id), {
          user: u,
          relation: existing ? 'mutual' : 'following'
        });
      }
    }

    const checkRenamed = (currList, roleLabel) => {
      for (const curr of currList) {
        if (!curr.id) continue;
        const prevEntry = prevById.get(String(curr.id));
        if (prevEntry && prevEntry.user.u.toLowerCase() !== curr.u.toLowerCase()) {
          renamedMap.set(String(curr.id), {
            id: String(curr.id),
            oldUsername: prevEntry.user.u,
            newUsername: curr.u,
            n: curr.n || prevEntry.user.n,
            a: curr.a || prevEntry.user.a || '',
            relation: prevEntry.relation === 'mutual' ? 'mutual' : roleLabel
          });
        }
      }
    };
    checkRenamed(followers, 'follower');
    checkRenamed(following, 'following');

    changes = {
      baselineSnapshotId: previousSnapshot.id,
      baselineCreatedAt: previousSnapshot.createdAt,
      unfollowedYou,
      newFollowers,
      renamedUsers: Array.from(renamedMap.values()),
      newlyFollowing,
      youUnfollowed
    };
  }

  return {
    summary: {
      followersCount: followers.length,
      followingCount: following.length,
      notFollowingBackTotal: notFollowingBackRaw.length,
      notFollowingBackVisible: notFollowingBack.length,
      hiddenVerifiedCount,
      hiddenWhitelistedCount,
      mutualsCount: mutuals.length,
      fansCount: fans.length,
      whitelistCount: whitelistedUsers.length
    },
    notFollowingBack,
    notFollowingBackRaw,
    allFollowing,
    mutuals,
    fans,
    whitelistedUsers,
    changes
  };
}

/**
 * Reads the global multi-member index.
 */
export async function getIndex(storage = getDefaultStorage()) {
  const res = await storage.get(INDEX_KEY);
  const raw = res?.[INDEX_KEY];
  if (!raw || typeof raw !== 'object') {
    return createEmptyIndex();
  }
  return {
    activeAccountKey: raw.activeAccountKey || null,
    accounts: raw.accounts && typeof raw.accounts === 'object' ? { ...raw.accounts } : {},
    settings: { ...DEFAULT_SETTINGS, ...(raw.settings || {}) }
  };
}

async function saveIndex(index, storage = getDefaultStorage()) {
  await storage.set({ [INDEX_KEY]: index });
  return index;
}

/**
 * Updates persisted user settings.
 */
export async function updateSettings(partialSettings, storage = getDefaultStorage()) {
  const index = await getIndex(storage);
  index.settings = { ...index.settings, ...partialSettings };
  return saveIndex(index, storage);
}

/**
 * Sets the active member account key in the index.
 */
export async function setActiveAccount(accountKey, storage = getDefaultStorage()) {
  const index = await getIndex(storage);
  if (accountKey && !index.accounts[accountKey]) {
    throw new Error(`Unknown account: ${accountKey}`);
  }
  index.activeAccountKey = accountKey || null;
  return saveIndex(index, storage);
}

/**
 * Retrieves full stored record (snapshots + whitelist) for a member.
 */
export async function getMemberData(accountKey, storage = getDefaultStorage()) {
  if (!accountKey) return null;
  const key = memberStorageKey(accountKey);
  const res = await storage.get(key);
  const data = res?.[key];
  if (!data) return null;
  return {
    accountKey: data.accountKey || accountKey,
    userId: data.userId || '',
    username: data.username || '',
    fullName: data.fullName || '',
    avatarUrl: data.avatarUrl || '',
    whitelist: data.whitelist && typeof data.whitelist === 'object' ? data.whitelist : {},
    snapshots: Array.isArray(data.snapshots) ? data.snapshots : []
  };
}

/**
 * Saves a new snapshot under the appropriate member profile.
 * If an offline-imported `u:<username>` record exists and a live scan reveals `userId`,
 * automatically merges the older `u:<username>` snapshots & whitelist into `id:<userId>`.
 */
export async function saveSnapshot(
  { userId = '', username, fullName = '', avatarUrl = '', source = 'live', followers = [], following = [], createdAt = Date.now() },
  storage = getDefaultStorage()
) {
  const cleanUsername = String(username || '').trim().replace(/^@/, '');
  if (!cleanUsername && !userId) {
    throw new Error('Cannot save snapshot without username or userId.');
  }

  const index = await getIndex(storage);
  const cleanId = String(userId || '').trim();
  const targetKey = buildAccountKey({ userId: cleanId, username: cleanUsername });

  // If targetKey is id:<userId>, check if an existing u:<username> record should be merged
  let legacyKeyToDelete = null;
  let mergedLegacyData = null;

  if (cleanId && cleanUsername) {
    const legacyKey = `u:${cleanUsername.toLowerCase()}`;
    if (index.accounts[legacyKey]) {
      mergedLegacyData = await getMemberData(legacyKey, storage);
      legacyKeyToDelete = legacyKey;
      delete index.accounts[legacyKey];
    }
  } else if (!cleanId && cleanUsername) {
    // Offline import with only username: if an id:<...> account already exists for this username, attach to it!
    const match = Object.values(index.accounts).find(
      (acc) => acc.username && acc.username.toLowerCase() === cleanUsername.toLowerCase()
    );
    if (match) {
      return saveSnapshotUnderKey(match.accountKey, index, {
        userId: match.userId,
        username: cleanUsername || match.username,
        fullName: fullName || match.fullName,
        avatarUrl: avatarUrl || match.avatarUrl || '',
        source,
        followers,
        following,
        createdAt
      }, storage);
    }
  }

  const saved = await saveSnapshotUnderKey(targetKey, index, {
    userId: cleanId,
    username: cleanUsername,
    fullName,
    avatarUrl,
    source,
    followers,
    following,
    createdAt,
    mergedLegacyData
  }, storage);

  if (legacyKeyToDelete) {
    await storage.remove(memberStorageKey(legacyKeyToDelete));
  }

  return saved;
}

async function saveSnapshotUnderKey(targetKey, index, payload, storage) {
  const existing = await getMemberData(targetKey, storage);
  const legacy = payload.mergedLegacyData;

  const mergedWhitelist = {
    ...(legacy?.whitelist || {}),
    ...(existing?.whitelist || {})
  };

  const combinedSnapshots = [
    ...(legacy?.snapshots || []),
    ...(existing?.snapshots || [])
  ];

  const snapshotId = `snap_${payload.createdAt}_${Math.random().toString(36).slice(2, 7)}`;
  const newSnapshot = {
    id: snapshotId,
    createdAt: payload.createdAt,
    source: payload.source === 'import' ? 'import' : 'live',
    followers: deduplicateUsers(payload.followers),
    following: deduplicateUsers(payload.following)
  };

  combinedSnapshots.push(newSnapshot);
  // Sort newest first and cap to MAX_SNAPSHOTS_PER_MEMBER
  combinedSnapshots.sort((a, b) => b.createdAt - a.createdAt);
  const trimmedSnapshots = combinedSnapshots.slice(0, MAX_SNAPSHOTS_PER_MEMBER);

  const memberRecord = {
    accountKey: targetKey,
    userId: payload.userId || existing?.userId || '',
    username: payload.username || existing?.username || '',
    fullName: payload.fullName || existing?.fullName || '',
    avatarUrl: payload.avatarUrl || existing?.avatarUrl || '',
    whitelist: mergedWhitelist,
    snapshots: trimmedSnapshots
  };

  await storage.set({ [memberStorageKey(targetKey)]: memberRecord });

  index.accounts[targetKey] = {
    accountKey: targetKey,
    userId: memberRecord.userId,
    username: memberRecord.username,
    fullName: memberRecord.fullName,
    avatarUrl: memberRecord.avatarUrl,
    updatedAt: payload.createdAt,
    snapshotCount: trimmedSnapshots.length
  };
  index.activeAccountKey = targetKey;
  await saveIndex(index, storage);

  return { index, member: memberRecord, snapshot: newSnapshot };
}

/**
 * Toggles a user in a member's whitelist.
 */
export async function toggleWhitelistUser(accountKey, user, storage = getDefaultStorage()) {
  const member = await getMemberData(accountKey, storage);
  if (!member) throw new Error(`Member not found: ${accountKey}`);

  const norm = normalizeUser(user);
  const whitelist = { ...member.whitelist };

  // Find existing entry by id or username
  let existingKey = null;
  for (const [k, entry] of Object.entries(whitelist)) {
    if ((norm.id && entry.id && String(entry.id) === norm.id) ||
        (norm.u && entry.u && entry.u.toLowerCase() === norm.u.toLowerCase())) {
      existingKey = k;
      break;
    }
  }

  let added = false;
  if (existingKey) {
    delete whitelist[existingKey];
  } else {
    const key = getUserMatchKey(norm);
    whitelist[key] = {
      id: norm.id,
      u: norm.u,
      n: norm.n,
      a: norm.a || '',
      addedAt: Date.now()
    };
    added = true;
  }

  member.whitelist = whitelist;
  await storage.set({ [memberStorageKey(accountKey)]: member });
  return { added, member };
}

/**
 * Deletes a single snapshot for a member.
 */
export async function deleteSnapshot(accountKey, snapshotId, storage = getDefaultStorage()) {
  const member = await getMemberData(accountKey, storage);
  if (!member) return null;

  member.snapshots = member.snapshots.filter((s) => s.id !== snapshotId);
  await storage.set({ [memberStorageKey(accountKey)]: member });

  const index = await getIndex(storage);
  if (index.accounts[accountKey]) {
    index.accounts[accountKey].snapshotCount = member.snapshots.length;
    index.accounts[accountKey].updatedAt = member.snapshots[0]?.createdAt || Date.now();
    await saveIndex(index, storage);
  }
  return member;
}

/**
 * Clears history (and optionally whitelist/profile) for a specific member,
 * leaving all other members untouched.
 */
export async function clearMemberData(accountKey, { keepWhitelist = false } = {}, storage = getDefaultStorage()) {
  const index = await getIndex(storage);

  if (keepWhitelist) {
    const member = await getMemberData(accountKey, storage);
    if (member) {
      member.snapshots = [];
      await storage.set({ [memberStorageKey(accountKey)]: member });
      if (index.accounts[accountKey]) {
        index.accounts[accountKey].snapshotCount = 0;
        await saveIndex(index, storage);
      }
    }
    return index;
  }

  await storage.remove(memberStorageKey(accountKey));
  delete index.accounts[accountKey];

  if (index.activeAccountKey === accountKey) {
    const remainingKeys = Object.keys(index.accounts);
    remainingKeys.sort((a, b) => (index.accounts[b].updatedAt || 0) - (index.accounts[a].updatedAt || 0));
    index.activeAccountKey = remainingKeys[0] || null;
  }

  return saveIndex(index, storage);
}

/**
 * Wipes the entire local extension database and restores clean defaults.
 */
export async function clearEntireDatabase(storage = getDefaultStorage()) {
  await storage.clear();
  const empty = createEmptyIndex();
  await saveIndex(empty, storage);
  return empty;
}
