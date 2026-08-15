import { getBaseDomain, updateBadge, getRatingColor } from './utils.js';

const TRUSTPILOT_ORIGIN = 'https://*.trustpilot.com/*';

let currentTabId = null;

async function checkPermission() {
  return await chrome.permissions.contains({ origins: [TRUSTPILOT_ORIGIN] });
}

async function requestPermission() {
  return await chrome.permissions.request({ origins: [TRUSTPILOT_ORIGIN] });
}

function showPermissionPrompt() {
  const loadingEl = document.getElementById('loading');
  loadingEl.textContent = 'Missing permissions. This extension requires permission to read data from trustpilot.com. Click the button below to request permissions.';

  const btn = document.createElement('button');
  btn.textContent = 'Grant Permission';
  btn.className = 'btn';
  btn.style.marginTop = '10px';
  btn.onclick = async () => {
    const granted = await requestPermission();
    if (granted) {
      window.location.reload();
    } else {
      loadingEl.textContent = 'Permission denied';
    }
  };
  loadingEl.appendChild(btn);
}

async function init() {
  const hasPermission = await checkPermission();
  if (!hasPermission) {
    showPermissionPrompt();
    return;
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTabId = tab.id;

  const url = new URL(tab.url);
  const baseDomain = getBaseDomain(url.hostname);

  fetchTrustpilotData(baseDomain, url.hostname);
}

async function fetchTrustpilotData(domain, originalHostname) {
  const loadingEl = document.getElementById('loading');

  const settings = await chrome.storage.local.get({ locale: 'www.trustpilot.com' });
  const tpUrl = `https://${settings.locale}/review/${domain}`;

  loadingEl.textContent = `Checking ${domain}... If Trustpilot shows a security check, a popup window may open briefly.`;

  const result = await chrome.runtime.sendMessage({
    type: 'GET_TRUSTPILOT_DATA',
    domain,
    originalHostname,
    tpUrl
  });

  if (result?.data) {
    const data = result.data;
    updateBadge(data.score.toString(), currentTabId);
    renderUI(data, domain);
    return;
  }

  loadingEl.textContent = `No Trustpilot page found for: ${domain}.`;
  if (domain !== originalHostname) {
    const retryBtn = document.createElement('button');
    retryBtn.textContent = `Try specific: ${originalHostname}`;
    retryBtn.style.marginTop = "10px";
    retryBtn.onclick = () => fetchTrustpilotData(originalHostname, originalHostname);
    loadingEl.appendChild(retryBtn);
  }
}

function renderUI(data, domain) {
  document.getElementById('loading').classList.add('hidden');
  document.getElementById('content').classList.remove('hidden');
  document.getElementById('business-name').textContent = data.name || domain;
  document.getElementById('domain-name').textContent = domain;

  const color = getRatingColor(data.score);
  const ratingEl = document.getElementById('rating-val');

  ratingEl.textContent = `${data.score} / 5`;
  ratingEl.style.color = color;

  document.getElementById('review-count').textContent = `${data.reviews.toLocaleString()} reviews`;
  document.getElementById('tp-link').href = data.url;
}

init();
