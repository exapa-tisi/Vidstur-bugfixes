// Runs inside vidstur.com itself (MAIN world), before any of the site's code.
// Each section says which site bug it works around.
(() => {
  'use strict';
  if (window.__vidsturFixer) return;
  window.__vidsturFixer = true;

  // ---------------------------------------------------------------- settings
  const cfg = { playback: true, recover: true, sidebar: true, sidebarMax: 60, network: true, newtab: true };
  const report = (kind, detail = '') =>
    document.dispatchEvent(new CustomEvent('vsfix:log', { detail: JSON.stringify({ kind, detail: String(detail).slice(0, 160) }) }));
  document.addEventListener('vsfix:settings', (e) => {
    try {
      const next = JSON.parse(e.detail);
      for (const k in cfg) if (typeof next[k] === typeof cfg[k]) cfg[k] = next[k];
    } catch {}
  });

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------------------------------------------------------------- gestures
  // Needed to tell "the user paused this" from "the site paused this".
  let gesture = null;
  const onGesture = (e) => {
    if (e.isTrusted) gesture = { type: e.type, key: e.key, target: e.target, at: performance.now() };
  };
  window.addEventListener('click', onGesture, true);
  window.addEventListener('keydown', onGesture, true);

  const playerOf = (el) => el.parentElement?.closest('.plyr, .videoframe, .verticals-frame, [class*="player"]') || el.parentElement;
  const toggleGestureOn = (el) => {
    const g = gesture;
    if (!g || performance.now() - g.at > 300) return null;
    if (g.type === 'keydown' && ![' ', 'k', 'K', 'Enter'].includes(g.key)) return null;
    const box = playerOf(el);
    return box && g.target instanceof Node && box.contains(g.target) ? g : null;
  };

  // ---------------------------------------------------------------- playback
  const proto = HTMLMediaElement.prototype;
  const nativePlay = proto.play;
  const nativePause = proto.pause;

  const states = new WeakMap();
  const stateOf = (el) => {
    let s = states.get(el);
    if (!s) states.set(el, (s = { rendered: false, forgave: false, pausedBy: null, pausedAt: -Infinity, loads: 0, retry: null }));
    return s;
  };

  const track = (type, fn) =>
    document.addEventListener(type, (e) => e.target instanceof HTMLMediaElement && fn(e.target, stateOf(e.target)), true);
  track('emptied', (el, s) => { s.rendered = s.forgave = false; s.pausedBy = null; s.loads++; });
  track('playing', (el, s) => { s.rendered = true; });
  track('play', (el, s) => { s.pausedBy = null; });
  track('pause', (el, s) => { s.pausedAt = performance.now(); });

  const until = (test, ms) => new Promise((resolve) => {
    const end = performance.now() + ms;
    const tick = () => (test() ? resolve(true) : performance.now() > end ? resolve(false) : setTimeout(tick, 100));
    tick();
  });

  // Bug: any failed play() is treated as "autoplay was blocked", so the site
  // restarts the video MUTED. But play() also fails when the site swaps the ad
  // for the video, or when the user pauses while it is still loading.
  const afterAbort = async (el, s, loads, err) => {
    if (s.pausedBy) return; // the user paused: leave it paused
    const swapped = await until(() => s.loads !== loads || !el.isConnected, /new load/i.test(err.message) ? 500 : 3000);
    if (!swapped || !el.isConnected) throw err;
    const ready = await until(() => el.readyState >= 2 || !el.isConnected || s.pausedBy, 20000);
    if (s.pausedBy || !el.isConnected || !el.paused) return;
    if (!ready) throw err;
    report('Resumed after a source swap');
    return nativePlay.call(el);
  };

  proto.play = function () {
    if (!cfg.playback) return nativePlay.call(this);
    const s = stateOf(this);
    // The user paused and has done nothing since: the site must not restart it.
    if (s.pausedBy && s.pausedBy === gesture) {
      report('Kept your pause');
      return Promise.resolve();
    }
    const loads = s.loads;
    return nativePlay.call(this).catch((err) => {
      if (!err || err.name !== 'AbortError') throw err;
      if (!s.retry) s.retry = afterAbort(this, s, loads, err).finally(() => { s.retry = null; });
      return s.retry;
    });
  };

  // Bug: while a video loads it already counts as "playing", so clicking it to
  // start it actually pauses it. Before the first frame, the first click means play.
  proto.pause = function () {
    if (cfg.playback && !this.paused) {
      const s = stateOf(this);
      const g = toggleGestureOn(this);
      if (g) {
        if (!s.rendered && !s.forgave && this.readyState < 3) {
          s.forgave = true;
          report('Ignored a pause while loading');
          return;
        }
        s.pausedBy = g;
      }
    }
    return nativePause.call(this);
  };

  // ---------------------------------------------------------------- recovery
  // Bug: the video player ignores fatal decode errors, and answers a failed
  // playlist download with a call that does nothing. Either way the video is dead.
  const players = new Map(); // hls.js instance -> recovery state
  const isLive = (hls) => !!hls.config?.liveDurationInfinity;

  const resume = (hls, el, wasPlaying) => {
    if (!wasPlaying) return;
    until(() => el.readyState >= 2 || !players.has(hls), 15000).then(() => {
      if (!players.has(hls) || !el.paused || stateOf(el).pausedBy) return;
      nativePlay.call(el).catch((err) => {
        if (err.name !== 'NotAllowedError') return;
        el.muted = true; // no click on this page yet, so the browser only allows silent playback
        nativePlay.call(el).catch(() => {});
      });
    });
  };

  const reloadSource = async (hls, r) => {
    if (r.reloading || r.reloads >= 6) return;
    r.reloading = true;
    await sleep(Math.min(8000, 1000 * 2 ** r.reloads));
    if (!navigator.onLine) await until(() => navigator.onLine || !players.has(hls), 6e5);
    r.reloading = false;
    if (!players.has(hls) || !r.url) return;
    r.reloads++;
    report('Retried a failed video download', `attempt ${r.reloads}`);
    hls.loadSource(r.url);
  };

  const onHlsError = (hls, r, data) => {
    if (!cfg.recover || !data?.fatal) return;
    const el = hls.media;
    if (data.type === 'networkError' && /^manifest/i.test(data.details)) return void reloadSource(hls, r);
    // The live player has its own decode recovery; the normal one has none.
    if (data.type !== 'mediaError' || isLive(hls) || !el) return;
    const now = performance.now();
    if (now - r.mediaAt > 60000) r.media = 0;
    r.mediaAt = now;
    if (++r.media > 3) return;
    // A decode error pauses the video by itself, so a pause moments ago still counts as playing.
    const s = stateOf(el);
    const wasPlaying = !el.paused || (!s.pausedBy && now - s.pausedAt < 2000);
    report('Recovered from a decode error', data.details);
    if (r.media === 2) hls.swapAudioCodec();
    hls.recoverMediaError();
    resume(hls, el, wasPlaying);
  };

  const patchHls = (Hls) => {
    const p = Hls?.prototype;
    if (!p || p.__vsfix || typeof p.trigger !== 'function' || typeof p.loadSource !== 'function') return;
    p.__vsfix = true;
    const { trigger, destroy } = p;
    p.trigger = function (event, data) {
      let r = players.get(this);
      if (!r) players.set(this, (r = { url: '', reloads: 0, reloading: false, media: 0, mediaAt: 0 }));
      if (this.url) r.url = this.url;
      if (event === 'hlsManifestParsed') r.reloads = 0;
      const out = trigger.call(this, event, data);
      if (event === 'hlsError') setTimeout(() => players.has(this) && onHlsError(this, r, data), 0);
      return out;
    };
    p.destroy = function () {
      const out = destroy.call(this);
      players.delete(this);
      return out;
    };
  };

  // Importing the same URL the site uses returns the same module object, which
  // is how we reach the player class. The file name hash changes on each deploy.
  try {
    new PerformanceObserver((list) => {
      for (const { name } of list.getEntries())
        if (/^https:\/\/vidstur\.com\/assets\/hls-[\w-]+\.js$/.test(name))
          import(name).then((m) => patchHls(m.Hls || m.default)).catch(() => {});
    }).observe({ type: 'resource', buffered: true });
  } catch {}

  window.addEventListener('online', () => {
    if (!cfg.recover) return;
    for (const hls of players.keys()) if (hls.media && hls.levels?.length) {
      report('Resumed download after reconnecting');
      hls.startLoad(isLive(hls) ? -1 : hls.media.currentTime);
    }
  });

  // Watchdog: a video that should be playing while nothing at all is moving: not
  // the picture, the buffer or the download. The live player has its own watchdog.
  const watch = new Map();
  track('play', (el) => { if (!watch.has(el)) watch.set(el, { sig: '', since: performance.now(), step: 0, mark: 0 }); });
  track('emptied', (el) => { const w = watch.get(el); if (w) w.since = performance.now(); });
  const progress = (hls, el) => {
    const n = el.buffered.length;
    return [el.currentTime, n && el.buffered.end(n - 1), hls.streamController?.fragCurrent?.stats?.loaded].join();
  };
  setInterval(() => {
    const now = performance.now();
    for (const [el, w] of watch) {
      if (!el.isConnected || el.ended) { watch.delete(el); continue; }
      let hls = null;
      for (const h of players.keys()) if (h.media === el) hls = h;
      const idle = !cfg.recover || !hls || isLive(hls) || el.paused || document.hidden || !navigator.onLine;
      const sig = hls ? progress(hls, el) : '';
      if (idle || sig !== w.sig) {
        w.sig = sig; w.since = now;
        if (Math.abs(el.currentTime - w.mark) > 5) w.step = 0; // really playing again
        continue;
      }
      const stuck = now - w.since;
      if (w.step === 0 && stuck > 8000) {
        w.step = 1;
        report('Restarted a stalled video');
        hls.startLoad(el.currentTime);
        for (let i = 0; i < el.buffered.length; i++)
          if (el.buffered.start(i) <= el.currentTime && el.buffered.end(i) - el.currentTime > 0.5) { el.currentTime += 0.1; break; }
      } else if (w.step === 1 && stuck > 12000) {
        w.step = 2;
        report('Rebuilt a stalled player');
        hls.recoverMediaError();
        resume(hls, el, true);
      } else continue;
      w.mark = el.currentTime; w.sig = progress(hls, el); w.since = now;
    }
  }, 1000);

  // ---------------------------------------------------------------- network
  const nativeFetch = window.fetch;
  const inFlight = new Map();

  // Reads {"videos":[ ... ]} only until `max` entries have arrived, then cancels.
  const firstVideos = async (res, max) => {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let text = '', i = 0, depth = 0, inString = false, escaped = false, count = 0, checked = false;
    for (;;) {
      const { done, value } = await reader.read();
      text += done ? decoder.decode() : decoder.decode(value, { stream: true });
      if (!checked && text.length > 20) {
        checked = true;
        if (!/^\s*\{\s*"videos"\s*:\s*\[/.test(text)) max = Infinity; // format changed: pass through
      }
      for (; i < text.length; i++) {
        const c = text[i];
        if (inString) {
          if (escaped) escaped = false;
          else if (c === '\\') escaped = true;
          else if (c === '"') inString = false;
        } else if (c === '"') inString = true;
        else if (c === '{' || c === '[') depth++;
        else if (c === '}' || c === ']') {
          depth--;
          if (c === '}' && depth === 2 && ++count >= max) {
            reader.cancel().catch(() => {});
            return { text: text.slice(0, i + 1) + ']}', trimmed: true };
          }
        }
      }
      if (done) return { text, trimmed: false };
    }
  };

  // Bug: every watch page downloads and renders EVERY video on the site in its
  // sidebar, and redraws all of them several times a second during playback.
  const slimSidebar = async (input, init) => {
    const res = await nativeFetch.call(window, input, init);
    if (!res.ok || !res.body) return res;
    const { text, trimmed } = await firstVideos(res, Math.max(12, cfg.sidebarMax));
    if (trimmed) report('Shortened the sidebar', `kept ${cfg.sidebarMax} videos`);
    return new Response(text, { status: res.status, statusText: res.statusText, headers: { 'content-type': 'application/json' } });
  };

  // Bug: one dropped request shows "video not found" or an empty page.
  const withRetry = async (input, init) => {
    for (let n = 0; ; n++) {
      let res, err;
      try { res = await nativeFetch.call(window, input, init); } catch (e) { err = e; }
      const failed = err ? err.name !== 'AbortError' : [502, 503, 504, 520, 522, 524].includes(res.status);
      if (!failed || n >= 2 || init?.signal?.aborted) {
        if (err) throw err;
        return res;
      }
      await sleep(600 * (n + 1));
      report('Retried a failed request', new URL(input, location.href).pathname.split('/')[1]);
    }
  };

  const RETRY = /^\/(videodata\/[^/]+|for-you|getverticals|getvideos|live\/api\/streams\/[^/]+)$/;
  const POLLED = /^\/(live\/api\/streams\/live|videos\/ai-live-flags)$/;
  const visible = () => new Promise((resolve) => {
    if (!document.hidden) return resolve();
    const on = () => { if (!document.hidden) { document.removeEventListener('visibilitychange', on); resolve(); } };
    document.addEventListener('visibilitychange', on);
  });

  window.fetch = function (input, init) {
    let url;
    try {
      if (typeof input === 'string' || input instanceof URL) url = new URL(input, location.href);
    } catch {}
    const method = (init?.method || 'GET').toUpperCase();
    if (!url || url.origin !== location.origin || method !== 'GET') return nativeFetch.call(this, input, init);

    if (cfg.sidebar && url.pathname === '/getvideos' && url.searchParams.has('exclude'))
      return slimSidebar(input, init).catch(() => nativeFetch.call(window, input, init));

    if (!cfg.network || init?.signal || !RETRY.test(url.pathname) && !POLLED.test(url.pathname))
      return nativeFetch.call(this, input, init);

    // Identical requests made at the same moment share one download, and the live
    // list stops refreshing in background tabs.
    const key = `${url.href}|${init?.credentials || ''}|${init?.cache || ''}`;
    let shared = inFlight.get(key);
    if (!shared) {
      shared = (POLLED.test(url.pathname) ? visible() : Promise.resolve())
        .then(() => withRetry(input, init))
        .finally(() => inFlight.delete(key));
      inFlight.set(key, shared);
    }
    return shared.then((res) => res.clone());
  };

  // ---------------------------------------------------------------- new tabs
  // Bug: video cards are not links, so middle-click and Ctrl+click do nothing useful.
  const cardUrl = (target) => {
    const card = target instanceof Element && target.closest('.vc-card');
    if (!card || target.closest('a[href], button')) return null;
    const key = Object.keys(card).find((k) => k.startsWith('__reactFiber$'));
    for (let f = card[key], n = 0; f && n < 6; f = f.return, n++) {
      const p = f.memoizedProps;
      if (typeof p?.href === 'string' && p.href) return p.href;
      const id = p?.videoId;
      if (typeof id === 'string' && /^[\w-]+$/.test(id)) return `/video/${id}`;
    }
    return null;
  };
  const openCard = (e) => {
    if (!cfg.newtab || !e.isTrusted) return;
    const wants = e.type === 'auxclick' ? e.button === 1 : e.button === 0 && (e.ctrlKey || e.metaKey);
    const path = wants && cardUrl(e.target);
    if (!path) return;
    const url = new URL(path, location.href);
    if (url.origin !== location.origin) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const a = document.createElement('a');
    a.href = url.href;
    a.rel = 'noopener';
    a.dispatchEvent(new MouseEvent('click', { ctrlKey: true, metaKey: /Mac/.test(navigator.platform), cancelable: true }));
    report('Opened a video in a new tab');
  };
  window.addEventListener('click', openCard, true);
  window.addEventListener('auxclick', openCard, true);
  window.addEventListener('mousedown', (e) => {
    if (cfg.newtab && e.button === 1 && cardUrl(e.target)) e.preventDefault(); // no autoscroll cursor
  }, true);
})();
