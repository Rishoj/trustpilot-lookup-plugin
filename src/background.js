import { getBaseDomain, updateBadge, DEFAULT_CACHE_TTL_HOURS, clearCache } from './utils.js';

const CHALLENGE_WINDOW_TIMEOUT = 60000;
const CHALLENGE_POLL_INTERVAL = 500;

async function getCacheTtl() {
  const settings = await chrome.storage.local.get({ cacheTtlHours: DEFAULT_CACHE_TTL_HOURS });
  return settings.cacheTtlHours * 60 * 60 * 1000;
}

async function getCachedData(domain) {
  const cache = await chrome.storage.local.get(domain);
  const cacheTtl = await getCacheTtl();
  if (cache[domain] && (Date.now() - cache[domain].timestamp < cacheTtl)) {
    return cache[domain].data;
  }
  return null;
}

async function cacheData(domain, data) {
  await chrome.storage.local.set({ [domain]: { data, timestamp: Date.now() } });
}

function extractNextData(html) {
  const match = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!match) return null;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

function businessDataFromJson(jsonData, tpUrl) {
  const businessUnit = jsonData?.props?.pageProps?.businessUnit;
  if (!businessUnit) return null;
  return {
    name: businessUnit.displayName,
    score: businessUnit.trustScore,
    stars: businessUnit.stars,
    reviews: businessUnit.numberOfReviews,
    url: tpUrl
  };
}

async function fetchRaw(tpUrl) {
  const response = await fetch(tpUrl, { credentials: 'include', redirect: 'follow' });
  return { status: response.status, text: await response.text() };
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Load the trustpilot review page in a real popup window so the browser challenge can run,
// wait for it to be solved (the real page contains __NEXT_DATA__), then auto-close.
async function solveChallenge(tpUrl) {
  const win = await chrome.windows.create({
    url: tpUrl,
    type: 'popup',
    width: 520,
    height: 640,
    focused: false
  });

  try {
    const [tab] = await chrome.tabs.query({ windowId: win.id });
    if (!tab) return null;

    const nextDataText = await waitForNextData(tab.id);
    if (nextDataText == null) return null;

    const jsonData = JSON.parse(nextDataText);
    return businessDataFromJson(jsonData, tpUrl);
  } catch {
    return null;
  } finally {
    try {
      await chrome.windows.remove(win.id);
    } catch {
      // Window may already be gone
    }
  }
}

async function waitForNextData(tabId) {
  const deadline = Date.now() + CHALLENGE_WINDOW_TIMEOUT;
  while (Date.now() < deadline) {
    await delay(CHALLENGE_POLL_INTERVAL);
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          const el = document.getElementById('__NEXT_DATA__');
          return el ? el.textContent : null;
        }
      });
      const text = results?.[0]?.result;
      if (text) return text;
    } catch {
      // Page may still be loading; keep polling
    }
  }
  return null;
}

async function handleGetData({ domain, tpUrl }) {
  const cached = await getCachedData(domain);
  if (cached) return { data: cached };

  let status = null;
  try {
    const result = await fetchRaw(tpUrl);
    status = result.status;
    const jsonData = extractNextData(result.text);
    if (jsonData) {
      // __NEXT_DATA__ only appears on a real Trustpilot page, never on a challenge,
      // so a missing businessUnit here means the domain does not exist.
      const data = businessDataFromJson(jsonData, tpUrl);
      if (data) {
        await cacheData(domain, data);
        return { data };
      }
      return { error: 'not-found' };
    }
  } catch {
    // Network error: treat as failure rather than a challenge
    return { error: 'not-found' };
  }

  // A non-404 response without __NEXT_DATA__ is a browser challenge.
  if (status === 404) return { error: 'not-found' };

  const data = await solveChallenge(tpUrl);
  if (data) {
    await cacheData(domain, data);
    return { data };
  }

  return { error: 'challenge-failed' };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'GET_TRUSTPILOT_DATA') {
    handleGetData(message).then(sendResponse);
    return true; // async response
  }
});

async function checkCacheAndSetBadge(tabId, urlString) {
  if (!urlString || !urlString.startsWith('http')) {
    chrome.action.setBadgeText({ text: "", tabId: tabId });
    return;
  }

  const url = new URL(urlString);
  const domain = getBaseDomain(url.hostname);

  const cache = await chrome.storage.local.get(domain);
  const cacheTtl = await getCacheTtl();

  if (cache[domain] && (Date.now() - cache[domain].timestamp < cacheTtl)) {
    updateBadge(cache[domain].data.score.toString(), tabId);
  } else {
    updateBadge("", tabId);
  }
}

async function handleClearCache() {
  await clearCache();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) updateBadge("", tab.id);
}

chrome.contextMenus.create({
  id: 'clear-cache',
  title: 'Clear Cache',
  contexts: ['action']
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'clear-cache') {
    handleClearCache();
  }
});

// Listen for tab switching
chrome.tabs.onActivated.addListener((activeInfo) => {
  chrome.tabs.get(activeInfo.tabId, (tab) => {
    checkCacheAndSetBadge(activeInfo.tabId, tab.url);
  });
});

// Listen for navigation within a tab
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete') {
    checkCacheAndSetBadge(tabId, tab.url);
  }
});
