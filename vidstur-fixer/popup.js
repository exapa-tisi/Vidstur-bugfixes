const DEFAULTS = { playback: true, recover: true, sidebar: true, sidebarMax: 60, network: true, newtab: true };

chrome.storage.local.get(DEFAULTS).then((settings) => {
  for (const [key, value] of Object.entries(settings)) {
    const el = document.getElementById(key);
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = value;
    else el.value = String(value);
    el.addEventListener('change', () =>
      chrome.storage.local.set({ [key]: el.type === 'checkbox' ? el.checked : Number(el.value) }));
  }
});

(async () => {
  const list = document.getElementById('log');
  const row = (left, right = '') => {
    const li = document.createElement('li');
    for (const text of [left, right]) li.append(Object.assign(document.createElement('span'), { textContent: text }));
    list.append(li);
  };
  let log;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    log = await chrome.tabs.sendMessage(tab.id, 'getLog');
  } catch {
    return row('Open a Vidstur page to see its fixes.');
  }
  const counts = new Map();
  for (const { kind } of log || []) counts.set(kind, (counts.get(kind) || 0) + 1);
  if (!counts.size) return row('Nothing has needed fixing yet.');
  for (const [kind, n] of counts) row(kind, `×${n}`);
})();
