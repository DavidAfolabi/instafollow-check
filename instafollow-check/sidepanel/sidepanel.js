import {
  getIndex,
  getMemberData,
  saveSnapshot,
  setActiveAccount,
  toggleWhitelistUser,
  deleteSnapshot,
  clearMemberData,
  clearEntireDatabase,
  updateSettings,
  computeComparison
} from '../lib/storage.js';
import { parseInstagramExportFiles } from '../lib/ig-export-parser.js';

const AVATAR_PALETTE = [
  '#e1306c', '#c13584', '#833ab4', '#5851db',
  '#405de6', '#0095f6', '#00a878', '#d97706'
];

const state = {
  index: null,
  activeMember: null,
  comparison: null,
  activeTab: 'not-following',
  baselineSnapshotId: null,
  searchQuery: '',
  igTabId: null,
  liveViewer: null,
  isScanning: false,
  pendingMemberDeleteKey: null
};

const el = {
  openFullTabBtn: document.getElementById('open-full-tab-btn'),
  themeToggleBtn: document.getElementById('theme-toggle-btn'),
  memberSelect: document.getElementById('member-select'),
  manageDataBtn: document.getElementById('manage-data-btn'),
  igSessionPill: document.getElementById('ig-session-pill'),
  igSessionText: document.getElementById('ig-session-text'),
  refreshSessionBtn: document.getElementById('refresh-session-btn'),
  scanBtn: document.getElementById('scan-btn'),
  stopScanBtn: document.getElementById('stop-scan-btn'),
  paceSelect: document.getElementById('pace-select'),
  importBtn: document.getElementById('import-btn'),
  progressBox: document.getElementById('scan-progress-box'),
  progressLabel: document.getElementById('scan-progress-label'),
  progressCount: document.getElementById('scan-progress-count'),
  progressBar: document.getElementById('scan-progress-bar'),
  progressHint: document.getElementById('scan-progress-hint'),
  statusBanner: document.getElementById('status-banner'),
  summaryStrip: document.getElementById('summary-strip'),
  statNotBack: document.getElementById('stat-not-back'),
  statUnfollowed: document.getElementById('stat-unfollowed'),
  statMutuals: document.getElementById('stat-mutuals'),
  statFans: document.getElementById('stat-fans'),
  snapshotMetaBar: document.getElementById('snapshot-meta-bar'),
  snapshotMetaText: document.getElementById('snapshot-meta-text'),
  exportCsvBtn: document.getElementById('export-csv-btn'),
  tabButtons: Array.from(document.querySelectorAll('[role="tab"]')),
  panels: {
    'not-following': document.getElementById('panel-not-following'),
    changes: document.getElementById('panel-changes'),
    following: document.getElementById('panel-following'),
    mutuals: document.getElementById('panel-mutuals'),
    fans: document.getElementById('panel-fans'),
    whitelist: document.getElementById('panel-whitelist')
  },
  lists: {
    'not-following': document.getElementById('list-not-following'),
    changes: document.getElementById('list-changes'),
    following: document.getElementById('list-following'),
    mutuals: document.getElementById('list-mutuals'),
    fans: document.getElementById('list-fans'),
    whitelist: document.getElementById('list-whitelist')
  },
  badges: {
    'not-following': document.getElementById('badge-not-following'),
    changes: document.getElementById('badge-changes'),
    following: document.getElementById('badge-following'),
    mutuals: document.getElementById('badge-mutuals'),
    fans: document.getElementById('badge-fans'),
    whitelist: document.getElementById('badge-whitelist')
  },
  filterBar: document.getElementById('filter-bar'),
  searchInput: document.getElementById('search-input'),
  hideVerifiedToggle: document.getElementById('hide-verified-toggle'),
  hideWhitelistedToggle: document.getElementById('hide-whitelisted-toggle'),
  emptyState: document.getElementById('empty-state'),
  changesControls: document.getElementById('changes-controls'),
  baselineSelect: document.getElementById('baseline-select'),
  // Import dialog
  importDialog: document.getElementById('import-dialog'),
  importUsernameInput: document.getElementById('import-username-input'),
  importDropzone: document.getElementById('import-dropzone'),
  importFileInput: document.getElementById('import-file-input'),
  importSelectedFiles: document.getElementById('import-selected-files'),
  importErrorMsg: document.getElementById('import-error-msg'),
  importSubmitBtn: document.getElementById('import-submit-btn'),
  // Manage data dialog
  manageDataDialog: document.getElementById('manage-data-dialog'),
  manageActiveName: document.getElementById('manage-active-name'),
  manageSnapshotsList: document.getElementById('manage-snapshots-list'),
  manageMembersList: document.getElementById('manage-members-list'),
  keepWhitelistCheckbox: document.getElementById('keep-whitelist-checkbox'),
  clearAllTriggerBtn: document.getElementById('clear-all-trigger-btn'),
  clearAllConfirmGroup: document.getElementById('clear-all-confirm-group'),
  clearAllCancelBtn: document.getElementById('clear-all-cancel-btn'),
  clearAllConfirmBtn: document.getElementById('clear-all-confirm-btn')
};

function formatDateTime(ts) {
  if (!ts) return 'Unknown date';
  return new Date(ts).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function hashColor(username) {
  let hash = 0;
  for (let i = 0; i < username.length; i += 1) {
    hash = (hash * 31 + username.charCodeAt(i)) | 0;
  }
  return AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length];
}

function showBanner(message, type = 'info') {
  if (!message) {
    el.statusBanner.hidden = true;
    el.statusBanner.textContent = '';
    el.statusBanner.className = 'status-banner';
    return;
  }
  el.statusBanner.hidden = false;
  el.statusBanner.textContent = message;
  el.statusBanner.className = `status-banner${type === 'error' ? ' status-banner--error' : type === 'success' ? ' status-banner--success' : ''}`;
}

function applyTheme(theme) {
  const mode = theme || 'system';
  if (mode === 'light' || mode === 'dark') {
    document.documentElement.dataset.theme = mode;
  } else {
    delete document.documentElement.dataset.theme;
  }
  el.themeToggleBtn.textContent = mode === 'light' ? '☀️' : mode === 'dark' ? '🌙' : '🌓';
  el.themeToggleBtn.title = `Theme: ${mode} (click to switch)`;
}

async function findInstagramTab() {
  const tabs = await chrome.tabs.query({ url: ['https://www.instagram.com/*', 'https://*.instagram.com/*'] });
  if (!tabs || tabs.length === 0) return null;
  const currentWindowActive = tabs.find((t) => t.active);
  return currentWindowActive || tabs[0];
}

async function ensureContentScriptAndSend(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content/instagram-scanner.js']
    });
    return await chrome.tabs.sendMessage(tabId, message);
  }
}

async function refreshInstagramSession() {
  try {
    const tab = await findInstagramTab();
    if (!tab) {
      state.igTabId = null;
      state.liveViewer = null;
      el.igSessionPill.className = 'session-pill session-pill--warn';
      el.igSessionText.textContent = 'Open instagram.com to run a live scan';
      el.scanBtn.textContent = '🔍 Scan Current Account';
      return;
    }

    state.igTabId = tab.id;
    const res = await ensureContentScriptAndSend(tab.id, { type: 'DETECT_VIEWER', includeCounts: false });
    if (res?.ok && res.viewer?.loggedIn) {
      state.liveViewer = res.viewer;
      const label = res.viewer.username ? `@${res.viewer.username}` : `Account #${res.viewer.userId}`;
      el.igSessionPill.className = 'session-pill session-pill--online';
      el.igSessionText.textContent = `Logged in as ${label}`;
      el.scanBtn.textContent = `🔍 Scan ${label}`;
    } else {
      state.liveViewer = null;
      el.igSessionPill.className = 'session-pill session-pill--warn';
      el.igSessionText.textContent = 'Instagram tab open — please log in';
      el.scanBtn.textContent = '🔍 Scan Current Account';
    }
  } catch (err) {
    state.liveViewer = null;
    el.igSessionPill.className = 'session-pill session-pill--warn';
    el.igSessionText.textContent = 'Refresh Instagram tab to connect';
    console.warn('Session check error:', err);
  }
}

function populateMemberSelect() {
  const accounts = Object.values(state.index?.accounts || {});
  accounts.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  el.memberSelect.replaceChildren();
  if (accounts.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'No saved members yet';
    el.memberSelect.appendChild(opt);
    return;
  }

  for (const acc of accounts) {
    const opt = document.createElement('option');
    opt.value = acc.accountKey;
    const name = acc.username ? `@${acc.username}` : `User ${acc.userId}`;
    const snapWord = acc.snapshotCount === 1 ? '1 scan' : `${acc.snapshotCount} scans`;
    opt.textContent = `${name} (${snapWord})`;
    if (acc.accountKey === state.index.activeAccountKey) {
      opt.selected = true;
    }
    el.memberSelect.appendChild(opt);
  }
}

function populateBaselineSelect() {
  const snapshots = state.activeMember?.snapshots || [];
  el.baselineSelect.replaceChildren();

  if (snapshots.length < 2) {
    el.changesControls.hidden = true;
    state.baselineSnapshotId = null;
    return;
  }

  el.changesControls.hidden = false;
  const olderSnapshots = snapshots.slice(1);
  if (!olderSnapshots.some((s) => s.id === state.baselineSnapshotId)) {
    state.baselineSnapshotId = olderSnapshots[0].id;
  }

  for (const snap of olderSnapshots) {
    const opt = document.createElement('option');
    opt.value = snap.id;
    const tag = snap.source === 'import' ? '📥 Import' : '🔍 Scan';
    opt.textContent = `${formatDateTime(snap.createdAt)} (${tag} · ${snap.followers.length} followers)`;
    if (snap.id === state.baselineSnapshotId) {
      opt.selected = true;
    }
    el.baselineSelect.appendChild(opt);
  }
}

function recalculateComparison() {
  const member = state.activeMember;
  if (!member || !member.snapshots || member.snapshots.length === 0) {
    state.comparison = null;
    return;
  }
  const latest = member.snapshots[0];
  const previous = member.snapshots.find((s) => s.id === state.baselineSnapshotId) || member.snapshots[1] || null;

  state.comparison = computeComparison(latest, previous, member.whitelist, {
    hideVerified: state.index.settings.hideVerified,
    hideWhitelisted: state.index.settings.hideWhitelisted
  });
}

function createAvatarElement(user) {
  const wrap = document.createElement('div');
  wrap.className = 'avatar-circle';
  wrap.style.backgroundColor = hashColor(user.u || '?');
  wrap.textContent = (user.u || '?').slice(0, 1).toUpperCase();

  if (user.a) {
    const img = document.createElement('img');
    img.src = user.a;
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
      img.remove();
    });
    wrap.appendChild(img);
  }
  return wrap;
}

function createPill(text, variant = '') {
  const span = document.createElement('span');
  span.className = `emoji-pill${variant ? ` emoji-pill--${variant}` : ''}`;
  span.textContent = text;
  return span;
}

function createUserRow(user, index, { pills = [], showWhitelistToggle = true } = {}) {
  const row = document.createElement('article');
  row.className = index >= 15 ? 'user-row deferred-row' : 'user-row';

  const main = document.createElement('div');
  main.className = 'user-main';
  main.appendChild(createAvatarElement(user));

  const info = document.createElement('div');
  info.className = 'user-info';

  const handleLine = document.createElement('div');
  handleLine.className = 'user-handle-line';

  const link = document.createElement('a');
  link.className = 'user-link';
  link.href = `https://www.instagram.com/${encodeURIComponent(user.u)}/`;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = `@${user.u}`;
  handleLine.appendChild(link);

  if (user.v) {
    const ver = document.createElement('span');
    ver.title = 'Verified account';
    ver.textContent = '☑️';
    handleLine.appendChild(ver);
  }
  if (user.p) {
    const priv = document.createElement('span');
    priv.title = 'Private account';
    priv.textContent = '🔒';
    handleLine.appendChild(priv);
  }

  info.appendChild(handleLine);

  if (user.n) {
    const full = document.createElement('div');
    full.className = 'user-fullname';
    full.textContent = user.n;
    info.appendChild(full);
  }

  if (pills.length > 0) {
    const badgeRow = document.createElement('div');
    badgeRow.className = 'badge-row';
    for (const p of pills) {
      badgeRow.appendChild(createPill(p.text, p.variant));
    }
    info.appendChild(badgeRow);
  }

  main.appendChild(info);
  row.appendChild(main);

  if (showWhitelistToggle) {
    const actions = document.createElement('div');
    actions.className = 'row-actions';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'whitelist-btn';
    btn.setAttribute('aria-pressed', user.isWhitelisted ? 'true' : 'false');
    btn.title = user.isWhitelisted ? 'Remove from Whitelist' : 'Add to Whitelist (ignore in Not Following)';
    btn.textContent = user.isWhitelisted ? '🛡️ Saved' : '🛡️';
    btn.addEventListener('click', async () => {
      await handleToggleWhitelist(user);
    });
    actions.appendChild(btn);
    row.appendChild(actions);
  }

  return row;
}

function filterBySearch(list) {
  const q = state.searchQuery.trim().toLowerCase().replace(/^@/, '');
  if (!q) return list;
  return list.filter((u) => {
    const handle = (u.u || '').toLowerCase();
    const name = (u.n || '').toLowerCase();
    return handle.includes(q) || name.includes(q);
  });
}

function renderListInto(container, items, emptyMessage, rowOptionsFn) {
  container.replaceChildren();
  const filtered = filterBySearch(items);
  if (filtered.length === 0) {
    const note = document.createElement('div');
    note.className = 'list-empty-note';
    note.textContent = state.searchQuery ? 'No accounts match your search filter.' : emptyMessage;
    container.appendChild(note);
    return;
  }

  const fragment = document.createDocumentFragment();
  for (let i = 0; i < filtered.length; i += 1) {
    const item = filtered[i];
    fragment.appendChild(createUserRow(item, i, rowOptionsFn(item)));
  }
  container.appendChild(fragment);
}

function renderChangesPanel() {
  const container = el.lists.changes;
  container.replaceChildren();

  const changes = state.comparison?.changes;
  if (!changes) {
    const note = document.createElement('div');
    note.className = 'list-empty-note';
    note.textContent = 'Run or import at least 2 scans for this member to see who unfollowed you, new followers, and renamed accounts.';
    container.appendChild(note);
    return;
  }

  const unfollowed = filterBySearch(changes.unfollowedYou);
  const newFollowers = filterBySearch(changes.newFollowers);
  const renamed = changes.renamedUsers.filter((r) => {
    const q = state.searchQuery.trim().toLowerCase().replace(/^@/, '');
    if (!q) return true;
    return r.oldUsername.toLowerCase().includes(q) || r.newUsername.toLowerCase().includes(q);
  });
  const newlyFollowing = filterBySearch(changes.newlyFollowing);
  const youUnfollowed = filterBySearch(changes.youUnfollowed);

  // Hero summary
  const hero = document.createElement('div');
  hero.className = 'changes-hero';
  const heroTitle = document.createElement('h2');
  const count = changes.unfollowedYou.length;
  heroTitle.textContent = count === 0
    ? '🎉 Nobody unfollowed you since the selected baseline!'
    : `👋 ${count} ${count === 1 ? 'follower' : 'followers'} unfollowed you since ${formatDateTime(changes.baselineCreatedAt)}`;
  const heroSub = document.createElement('p');
  heroSub.textContent = `🎉 +${changes.newFollowers.length} new followers · 🔄 ${changes.renamedUsers.length} renamed · ➕ ${changes.newlyFollowing.length} newly following`;
  hero.append(heroTitle, heroSub);
  container.appendChild(hero);

  const appendGroup = (titleText, items, rowBuilder) => {
    if (items.length === 0) return;
    const section = document.createElement('section');
    section.className = 'change-group';
    const h3 = document.createElement('h3');
    h3.textContent = `${titleText} (${items.length})`;
    section.appendChild(h3);
    const listWrap = document.createElement('div');
    listWrap.className = 'user-list';
    items.forEach((item, idx) => listWrap.appendChild(rowBuilder(item, idx)));
    section.appendChild(listWrap);
    container.appendChild(section);
  };

  appendGroup('👋 Unfollowed You', unfollowed, (u, idx) =>
    createUserRow(u, idx, {
      pills: [
        u.stillFollowingThem
          ? { text: '💔 Still following them', variant: 'bad' }
          : { text: '🚪 Neither follows', variant: '' }
      ],
      showWhitelistToggle: u.stillFollowingThem
    })
  );

  appendGroup('🎉 New Followers', newFollowers, (u, idx) =>
    createUserRow(u, idx, {
      pills: [
        u.youFollowThem
          ? { text: '🤝 Mutual', variant: 'good' }
          : { text: '🌟 Fan', variant: '' }
      ],
      showWhitelistToggle: false
    })
  );

  if (renamed.length > 0) {
    const section = document.createElement('section');
    section.className = 'change-group';
    const h3 = document.createElement('h3');
    h3.textContent = `🔄 Renamed Accounts (${renamed.length})`;
    section.appendChild(h3);
    const listWrap = document.createElement('div');
    listWrap.className = 'user-list';
    renamed.forEach((r, idx) => {
      listWrap.appendChild(
        createUserRow(
          { id: r.id, u: r.newUsername, n: r.n, a: r.a },
          idx,
          {
            pills: [{ text: `🔄 Previously @${r.oldUsername}`, variant: 'warn' }],
            showWhitelistToggle: false
          }
        )
      );
    });
    section.appendChild(listWrap);
    container.appendChild(section);
  }

  appendGroup('➕ Accounts You Started Following', newlyFollowing, (u, idx) =>
    createUserRow(u, idx, {
      pills: [
        u.followsBack
          ? { text: '🤝 Follows you', variant: 'good' }
          : { text: '💔 Not following back', variant: 'bad' }
      ],
      showWhitelistToggle: false
    })
  );

  appendGroup('➖ Accounts You Unfollowed', youUnfollowed, (u, idx) =>
    createUserRow(u, idx, {
      pills: [
        u.followsBack
          ? { text: '🌟 Still follows you', variant: 'good' }
          : { text: '🚪 Neither follows', variant: '' }
      ],
      showWhitelistToggle: false
    })
  );
}

function renderAllViews() {
  const comp = state.comparison;
  const member = state.activeMember;
  const hasSnapshot = Boolean(comp && member?.snapshots?.length > 0);

  el.emptyState.hidden = hasSnapshot;
  el.summaryStrip.hidden = !hasSnapshot;
  el.snapshotMetaBar.hidden = !hasSnapshot;
  el.filterBar.hidden = !hasSnapshot;

  if (!hasSnapshot) {
    Object.values(el.badges).forEach((b) => { b.textContent = '0'; });
    Object.values(el.lists).forEach((list) => list.replaceChildren());
    el.changesControls.hidden = true;
    return;
  }

  const { summary } = comp;
  const latest = member.snapshots[0];

  el.statNotBack.textContent = String(summary.notFollowingBackVisible);
  el.statUnfollowed.textContent = comp.changes ? String(comp.changes.unfollowedYou.length) : '—';
  el.statMutuals.textContent = String(summary.mutualsCount);
  el.statFans.textContent = String(summary.fansCount);

  const srcBadge = latest.source === 'import' ? '📥 Imported' : '🔍 Live scan';
  el.snapshotMetaText.textContent = `${srcBadge} · ${formatDateTime(latest.createdAt)} · ${summary.followingCount} following, ${summary.followersCount} followers`;

  el.badges['not-following'].textContent = String(summary.notFollowingBackVisible);
  el.badges.changes.textContent = comp.changes ? String(comp.changes.unfollowedYou.length) : '0';
  el.badges.following.textContent = String(summary.followingCount);
  el.badges.mutuals.textContent = String(summary.mutualsCount);
  el.badges.fans.textContent = String(summary.fansCount);
  el.badges.whitelist.textContent = String(summary.whitelistCount);

  renderListInto(
    el.lists['not-following'],
    comp.notFollowingBack,
    '🎉 Everyone you follow follows you back (after current filters)!',
    (u) => ({
      pills: [
        { text: '💔 Not Following Back', variant: 'bad' },
        ...(u.isWhitelisted ? [{ text: '🛡️ Whitelisted', variant: 'warn' }] : [])
      ],
      showWhitelistToggle: true
    })
  );

  renderChangesPanel();

  renderListInto(
    el.lists.following,
    comp.allFollowing,
    'You are not following anyone in this snapshot.',
    (u) => ({
      pills: [
        u.followsBack
          ? { text: '🤝 Follows you', variant: 'good' }
          : { text: "💔 Doesn't follow back", variant: 'bad' },
        ...(u.isWhitelisted ? [{ text: '🛡️ Whitelisted', variant: 'warn' }] : [])
      ],
      showWhitelistToggle: true
    })
  );

  renderListInto(
    el.lists.mutuals,
    comp.mutuals,
    'No mutual followers found.',
    () => ({
      pills: [{ text: '🤝 Mutual', variant: 'good' }],
      showWhitelistToggle: false
    })
  );

  renderListInto(
    el.lists.fans,
    comp.fans,
    'No fans (you follow back all your followers).',
    () => ({
      pills: [{ text: '🌟 Follows you · You don\'t follow', variant: 'good' }],
      showWhitelistToggle: false
    })
  );

  renderListInto(
    el.lists.whitelist,
    comp.whitelistedUsers,
    'Your whitelist is empty. Click 🛡️ on any account to keep it out of "Not Following Back".',
    (u) => ({
      pills: [
        u.followsBack === true
          ? { text: '🤝 Follows you', variant: 'good' }
          : u.followsBack === false
            ? { text: '💔 Not following back', variant: 'bad' }
            : { text: '🛡️ Saved in Whitelist', variant: 'warn' }
      ],
      showWhitelistToggle: true
    })
  );
}

function selectTab(tabName) {
  state.activeTab = tabName;
  for (const btn of el.tabButtons) {
    const isSelected = btn.dataset.tab === tabName;
    btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
    if (isSelected) {
      btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
  for (const [name, panel] of Object.entries(el.panels)) {
    const active = name === tabName;
    panel.hidden = !active;
    if (active) {
      panel.setAttribute('tabindex', '0');
    } else {
      panel.removeAttribute('tabindex');
    }
  }
}

async function loadStateFromStorage() {
  state.index = await getIndex();
  applyTheme(state.index.settings.theme);
  el.paceSelect.value = state.index.settings.paceMode || 'safe';
  el.hideVerifiedToggle.checked = Boolean(state.index.settings.hideVerified);
  el.hideWhitelistedToggle.checked = state.index.settings.hideWhitelisted !== false;

  populateMemberSelect();

  if (state.index.activeAccountKey) {
    state.activeMember = await getMemberData(state.index.activeAccountKey);
  } else {
    state.activeMember = null;
  }

  populateBaselineSelect();
  recalculateComparison();
  renderAllViews();
}

async function handleToggleWhitelist(user) {
  if (!state.activeMember) return;
  const { member } = await toggleWhitelistUser(state.activeMember.accountKey, user);
  state.activeMember = member;
  recalculateComparison();
  renderAllViews();
}

async function handleStartScan() {
  showBanner('');
  const tab = await findInstagramTab();
  if (!tab) {
    showBanner('Please open https://www.instagram.com in a Chrome tab and log in first.', 'error');
    return;
  }

  state.isScanning = true;
  el.scanBtn.disabled = true;
  el.stopScanBtn.hidden = false;
  el.progressBox.hidden = false;
  el.progressLabel.textContent = 'Connecting to Instagram tab...';
  el.progressCount.textContent = '0';
  el.progressBar.removeAttribute('value');
  el.progressHint.textContent = 'Using human-paced requests to protect your account.';

  try {
    const result = await ensureContentScriptAndSend(tab.id, {
      type: 'START_SCAN',
      paceMode: el.paceSelect.value
    });

    if (!result?.ok) {
      if (result?.aborted) {
        showBanner('Scan stopped.', 'info');
      } else {
        showBanner(result?.error || 'Scan failed.', 'error');
      }
      return;
    }

    await saveSnapshot({
      userId: result.viewer.userId,
      username: result.viewer.username,
      fullName: result.viewer.fullName,
      avatarUrl: result.viewer.avatarUrl,
      source: 'live',
      followers: result.followers,
      following: result.following
    });

    await loadStateFromStorage();
    const label = result.viewer.username ? `@${result.viewer.username}` : 'your account';
    showBanner(
      `Scan complete for ${label}: ${result.following.length} following, ${result.followers.length} followers.`,
      'success'
    );
  } catch (err) {
    showBanner(err?.message || 'Unable to scan Instagram tab. Try refreshing instagram.com.', 'error');
  } finally {
    state.isScanning = false;
    el.scanBtn.disabled = false;
    el.stopScanBtn.hidden = true;
    el.progressBox.hidden = true;
  }
}

async function handleStopScan() {
  if (!state.igTabId) return;
  try {
    await chrome.tabs.sendMessage(state.igTabId, { type: 'STOP_SCAN' });
  } catch {
    // Ignore if tab closed
  }
}

function handleScanProgress(msg) {
  if (!state.isScanning) return;
  const stageLabel = msg.stage === 'followers' ? 'Scanning Followers' : 'Scanning Following';
  el.progressLabel.textContent = stageLabel;

  if (typeof msg.expectedTotal === 'number' && msg.expectedTotal > 0) {
    const pct = Math.min(100, Math.round((msg.collected / msg.expectedTotal) * 100));
    el.progressBar.value = pct;
    el.progressCount.textContent = `${msg.collected} / ${msg.expectedTotal}`;
  } else {
    el.progressBar.removeAttribute('value');
    el.progressCount.textContent = `${msg.collected || 0}`;
  }

  if (msg.message) {
    el.progressHint.textContent = msg.message;
  } else {
    el.progressHint.textContent = 'Paced read-only requests — keeping your account safe.';
  }
}

function exportActiveTabCsv() {
  const comp = state.comparison;
  if (!comp) return;

  let rows = [];
  if (state.activeTab === 'not-following') rows = comp.notFollowingBack;
  else if (state.activeTab === 'following') rows = comp.allFollowing;
  else if (state.activeTab === 'mutuals') rows = comp.mutuals;
  else if (state.activeTab === 'fans') rows = comp.fans;
  else if (state.activeTab === 'whitelist') rows = comp.whitelistedUsers;
  else if (state.activeTab === 'changes') rows = comp.changes?.unfollowedYou || [];

  const escapeCsv = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
  const header = ['username', 'full_name', 'verified', 'private', 'profile_url'];
  const lines = [header.join(',')];

  for (const u of filterBySearch(rows)) {
    lines.push([
      escapeCsv(u.u),
      escapeCsv(u.n),
      u.v ? 'yes' : 'no',
      u.p ? 'yes' : 'no',
      escapeCsv(`https://www.instagram.com/${u.u}/`)
    ].join(','));
  }

  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const memberName = state.activeMember?.username || 'instagram';
  a.href = url;
  a.download = `${memberName}-${state.activeTab}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function openImportModal() {
  el.importErrorMsg.hidden = true;
  el.importErrorMsg.textContent = '';
  el.importFileInput.value = '';
  el.importSelectedFiles.textContent = '';
  const defaultUser = state.liveViewer?.username || state.activeMember?.username || '';
  el.importUsernameInput.value = defaultUser;
  el.importDialog.showModal();
}

async function handleImportSubmit() {
  el.importErrorMsg.hidden = true;
  const username = el.importUsernameInput.value.trim().replace(/^@/, '');
  const files = el.importFileInput.files;

  if (!username) {
    el.importErrorMsg.textContent = 'Please enter the Instagram @username this export belongs to.';
    el.importErrorMsg.hidden = false;
    return;
  }

  el.importSubmitBtn.disabled = true;
  try {
    const { followers, following } = await parseInstagramExportFiles(files);
    await saveSnapshot({
      username,
      source: 'import',
      followers,
      following
    });
    el.importDialog.close('imported');
    await loadStateFromStorage();
    showBanner(`Imported export for @${username}: ${following.length} following, ${followers.length} followers.`, 'success');
  } catch (err) {
    el.importErrorMsg.textContent = err?.message || 'Failed to parse export files.';
    el.importErrorMsg.hidden = false;
  } finally {
    el.importSubmitBtn.disabled = false;
  }
}

function renderManageDialogContents() {
  state.pendingMemberDeleteKey = null;
  el.clearAllConfirmGroup.hidden = true;
  el.clearAllTriggerBtn.hidden = false;

  const member = state.activeMember;
  el.manageActiveName.textContent = member
    ? (member.username ? `@${member.username}` : `User ${member.userId}`)
    : 'No active member';

  el.manageSnapshotsList.replaceChildren();
  if (!member || member.snapshots.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'list-empty-note';
    empty.textContent = 'No snapshots stored for the active member.';
    el.manageSnapshotsList.appendChild(empty);
  } else {
    for (const snap of member.snapshots) {
      const item = document.createElement('div');
      item.className = 'manage-item';

      const info = document.createElement('div');
      info.className = 'manage-item-info';
      const strong = document.createElement('strong');
      strong.textContent = `${snap.source === 'import' ? '📥 Import' : '🔍 Live Scan'} · ${formatDateTime(snap.createdAt)}`;
      const span = document.createElement('span');
      span.textContent = `${snap.following.length} following · ${snap.followers.length} followers`;
      info.append(strong, span);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'danger-btn compact-btn';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', async () => {
        await deleteSnapshot(member.accountKey, snap.id);
        await loadStateFromStorage();
        renderManageDialogContents();
      });

      item.append(info, delBtn);
      el.manageSnapshotsList.appendChild(item);
    }
  }

  el.manageMembersList.replaceChildren();
  const accounts = Object.values(state.index?.accounts || {});
  accounts.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  if (accounts.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'list-empty-note';
    empty.textContent = 'No members stored in the database.';
    el.manageMembersList.appendChild(empty);
  } else {
    for (const acc of accounts) {
      const item = document.createElement('div');
      item.className = 'manage-item';

      const info = document.createElement('div');
      info.className = 'manage-item-info';
      const strong = document.createElement('strong');
      strong.textContent = acc.username ? `@${acc.username}` : `User ${acc.userId}`;
      const span = document.createElement('span');
      span.textContent = `${acc.snapshotCount} saved ${acc.snapshotCount === 1 ? 'scan' : 'scans'} · Updated ${formatDateTime(acc.updatedAt)}`;
      info.append(strong, span);

      const actionWrap = document.createElement('div');
      actionWrap.className = 'confirm-inline';

      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'danger-btn compact-btn';
      clearBtn.textContent = `🧹 Clear`;

      const confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = 'danger-btn compact-btn';
      confirmBtn.textContent = 'Confirm Clear';
      confirmBtn.hidden = true;

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'ghost-btn compact-btn';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.hidden = true;

      clearBtn.addEventListener('click', () => {
        clearBtn.hidden = true;
        cancelBtn.hidden = false;
        confirmBtn.hidden = false;
      });

      cancelBtn.addEventListener('click', () => {
        confirmBtn.hidden = true;
        cancelBtn.hidden = true;
        clearBtn.hidden = false;
      });

      confirmBtn.addEventListener('click', async () => {
        const keepWhitelist = el.keepWhitelistCheckbox.checked;
        await clearMemberData(acc.accountKey, { keepWhitelist });
        await loadStateFromStorage();
        renderManageDialogContents();
        showBanner(`Cleared saved history for ${strong.textContent}.`, 'success');
      });

      actionWrap.append(cancelBtn, confirmBtn, clearBtn);
      item.append(info, actionWrap);
      el.manageMembersList.appendChild(item);
    }
  }
}

function wireEvents() {
  const params = new URLSearchParams(location.search);
  if (params.get('mode') === 'tab') {
    el.openFullTabBtn.hidden = true;
  }

  el.openFullTabBtn.addEventListener('click', async () => {
    await chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel/sidepanel.html?mode=tab') });
  });

  el.themeToggleBtn.addEventListener('click', async () => {
    const order = ['system', 'light', 'dark'];
    const current = state.index?.settings?.theme || 'system';
    const next = order[(order.indexOf(current) + 1) % order.length];
    state.index = await updateSettings({ theme: next });
    applyTheme(next);
  });

  el.memberSelect.addEventListener('change', async () => {
    const key = el.memberSelect.value;
    if (!key) return;
    await setActiveAccount(key);
    await loadStateFromStorage();
  });

  el.paceSelect.addEventListener('change', async () => {
    state.index = await updateSettings({ paceMode: el.paceSelect.value });
  });

  el.hideVerifiedToggle.addEventListener('change', async () => {
    state.index = await updateSettings({ hideVerified: el.hideVerifiedToggle.checked });
    recalculateComparison();
    renderAllViews();
  });

  el.hideWhitelistedToggle.addEventListener('change', async () => {
    state.index = await updateSettings({ hideWhitelisted: el.hideWhitelistedToggle.checked });
    recalculateComparison();
    renderAllViews();
  });

  el.searchInput.addEventListener('input', () => {
    state.searchQuery = el.searchInput.value;
    renderAllViews();
  });

  el.baselineSelect.addEventListener('change', () => {
    state.baselineSnapshotId = el.baselineSelect.value;
    recalculateComparison();
    renderAllViews();
  });

  for (const btn of el.tabButtons) {
    btn.addEventListener('click', () => {
      selectTab(btn.dataset.tab);
    });
  }

  el.refreshSessionBtn.addEventListener('click', () => {
    void refreshInstagramSession();
  });

  el.scanBtn.addEventListener('click', () => {
    void handleStartScan();
  });

  el.stopScanBtn.addEventListener('click', () => {
    void handleStopScan();
  });

  el.exportCsvBtn.addEventListener('click', exportActiveTabCsv);

  // Import dialog
  el.importBtn.addEventListener('click', openImportModal);
  el.importSubmitBtn.addEventListener('click', () => {
    void handleImportSubmit();
  });
  el.importFileInput.addEventListener('change', () => {
    const names = Array.from(el.importFileInput.files || []).map((f) => f.name);
    el.importSelectedFiles.textContent = names.length ? `Selected: ${names.join(', ')}` : '';
  });
  el.importDropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    el.importDropzone.classList.add('is-dragover');
  });
  el.importDropzone.addEventListener('dragleave', () => {
    el.importDropzone.classList.remove('is-dragover');
  });
  el.importDropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    el.importDropzone.classList.remove('is-dragover');
    if (e.dataTransfer?.files?.length) {
      el.importFileInput.files = e.dataTransfer.files;
      const names = Array.from(e.dataTransfer.files).map((f) => f.name);
      el.importSelectedFiles.textContent = `Selected: ${names.join(', ')}`;
    }
  });
  el.importDialog.addEventListener('close', () => {
    el.importDialog.returnValue = '';
  });

  // Manage Data dialog
  el.manageDataBtn.addEventListener('click', () => {
    renderManageDialogContents();
    el.manageDataDialog.showModal();
  });
  el.clearAllTriggerBtn.addEventListener('click', () => {
    el.clearAllTriggerBtn.hidden = true;
    el.clearAllConfirmGroup.hidden = false;
  });
  el.clearAllCancelBtn.addEventListener('click', () => {
    el.clearAllConfirmGroup.hidden = true;
    el.clearAllTriggerBtn.hidden = false;
  });
  el.clearAllConfirmBtn.addEventListener('click', async () => {
    await clearEntireDatabase();
    el.manageDataDialog.close('wiped');
    await loadStateFromStorage();
    showBanner('Cleared entire local database.', 'success');
  });
  el.manageDataDialog.addEventListener('close', () => {
    el.manageDataDialog.returnValue = '';
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === 'SCAN_PROGRESS') {
      handleScanProgress(message);
    }
  });

  chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
    if (changeInfo.status === 'complete' && tab?.url?.includes('instagram.com')) {
      void refreshInstagramSession();
    }
  });

  chrome.tabs.onActivated.addListener(() => {
    void refreshInstagramSession();
  });
}

async function init() {
  wireEvents();
  await loadStateFromStorage();
  await refreshInstagramSession();
}

void init();
