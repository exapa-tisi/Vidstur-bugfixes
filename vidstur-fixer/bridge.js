// Connects the page script to the extension's saved settings and popup.
const DEFAULTS = { playback: true, recover: true, sidebar: true, sidebarMax: 60, network: true, newtab: true };
const log = [];

const push = (settings) =>
  document.dispatchEvent(new CustomEvent('vsfix:settings', { detail: JSON.stringify(settings) }));

chrome.storage.local.get(DEFAULTS).then(push);
chrome.storage.onChanged.addListener(() => chrome.storage.local.get(DEFAULTS).then(push));

document.addEventListener('vsfix:log', (e) => {
  try {
    const { kind, detail } = JSON.parse(e.detail);
    log.push({ kind: String(kind), detail: String(detail), at: Date.now() });
    if (log.length > 100) log.shift();
  } catch {}
});

if (window === window.top)
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg === 'getLog') reply(log);
  });
