// Download progress over every fetch made while the game loads (MuJoCo's wasm, the policy weights,
// the renderer's assets). File sizes come from sizes.json (written by tools/build_site.py, exact
// even when the host compresses; paths relative to base), else from Content-Length when the
// response is not compressed.

// Start counting; onProgress(fraction) on every chunk. Returns stop(), which restores fetch.
export function trackFetches(onProgress, base, sizes = {}) {
  const orig = globalThis.fetch;
  const root = new URL(base, document.baseURI).href;
  const files = new Map();
  const report = () => {
    let loaded = 0, total = 0;
    for (const f of files.values()) { loaded += f.loaded; total += Math.max(f.total, f.loaded); }
    for (const [k, n] of Object.entries(sizes)) if (!files.has(k)) total += n;  // not started yet
    onProgress(total > 0 ? Math.min(1, loaded / total) : 0);
  };
  globalThis.fetch = async (input, init) => {
    const res = await orig(input, init);
    if (!res.ok || !res.body) return res;
    const href = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, document.baseURI).href;
    const key = href.startsWith(root) ? href.slice(root.length).split(/[?#]/)[0] : href;
    if (key === 'sizes.json') return res;
    const length = res.headers.get('content-encoding') ? 0 : Number(res.headers.get('content-length')) || 0;
    const f = { loaded: 0, total: sizes[key] || length };
    files.set(key, f);
    report();
    const reader = res.body.getReader();
    const body = new ReadableStream({
      async pull(ctl) {
        const { done, value } = await reader.read();
        if (done) { f.total = f.loaded; report(); ctl.close(); return; }
        f.loaded += value.byteLength;
        report();
        ctl.enqueue(value);
      },
      cancel(reason) { return reader.cancel(reason); },
    });
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
  return () => { globalThis.fetch = orig; };
}

// Runtime file sizes of the built site ({} when absent, e.g. in the source folder).
export async function loadSizes(base) {
  try {
    const r = await fetch(new URL('sizes.json', new URL(base, document.baseURI)), { cache: 'no-cache' });
    return r.ok ? await r.json() : {};
  } catch {
    return {};
  }
}
