/**
 * Stateless Manifest V3 Service Worker for InstaFollow Check.
 * Configures the Side Panel to open when clicking the extension icon.
 */

async function configureSidePanel() {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (err) {
    console.error('Failed to configure side panel behavior:', err);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void configureSidePanel();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'PING_SW') {
    sendResponse({ ok: true });
    return false;
  }

  if (message?.type === 'OPEN_FULL_TAB') {
    (async () => {
      try {
        const url = chrome.runtime.getURL('sidepanel/sidepanel.html?mode=tab');
        const tab = await chrome.tabs.create({ url });
        sendResponse({ ok: true, tabId: tab.id });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || 'Failed to open tab' });
      }
    })();
    return true;
  }

  return false;
});

void configureSidePanel();
