/* 離線讀取（v20261219s）
   - 網頁本身：先用存在裝置上的那份馬上打開，同時在背景抓最新的存起來；網頁打開後會自己檢查版本，有新版就重新載入
   - 帶版本號（?v=）的檔案：同一個版本內容不會變，存過就直接用；換版本時檔名跟著變，會重新抓
   - 字型（Google Fonts）：先用存的；設定檔在背景更新，字型檔內容不會變、存過就不再抓
   - 照片（Cloudflare／GitHub 的 images/）：檔名不會變，存過就直接用；縮圖由網頁通知後全部預存，大圖看過才存
   - 酒款資料（GitHub API）不經過這裡，由網頁自己在每次同步後存一份 */
const SHELL = 'cellar-shell-v1', FONT = 'cellar-font-v1', IMG = 'cellar-img-v1', KEEP = [SHELL, FONT, IMG, 'cellar-data'];
const SCOPE = self.registration.scope;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (!KEEP.includes(k)) await caches.delete(k);
  await self.clients.claim();
})()));

const isImg = u => /\/images\/[^/]+\.(jpe?g|png|webp)$/i.test(u.pathname) && u.origin !== location.origin;
self.addEventListener('fetch', e => {
  const r = e.request; if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.origin === location.origin) { if (u.pathname.endsWith('/sw.js')) return; e.respondWith(shell(e, r, u)); }
  else if (u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com') e.respondWith(swr(e, r, FONT, u.hostname === 'fonts.gstatic.com'));
  else if (isImg(u)) e.respondWith(img(r.url));
});

// 同一個檔案只留最新版本（app.js?v=舊版 換成新版）；帶 t= 的是檢查版本用的，不存
async function put(c, key, res) {
  const p = new URL(key).pathname;
  await c.put(key, res);
  for (const k of await c.keys()) if (k.url !== key && new URL(k.url).pathname === p) await c.delete(k);
}
const timeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
// app.js、style.css 內文有寫版本：和網址的版本一致才存（剛上線那幾分鐘可能拿到不同步的檔案，存了會一直用錯）
async function save(c, key, res, ver) {
  if (ver && /\/(app\.js|style\.css)$/.test(new URL(key).pathname) && !(await res.clone().text()).includes(ver)) return;
  return put(c, key, res);
}
async function shell(e, r, u) {
  const c = await caches.open(SHELL), nav = r.mode === 'navigate' && [SCOPE, SCOPE + 'index.html'].includes(u.origin + u.pathname);
  const key = nav ? SCOPE : r.url, store = nav || !u.searchParams.has('t');
  const ver = !nav && !u.searchParams.has('t') && u.searchParams.get('v');
  if (nav || ver) { const m = await c.match(key); if (m) { if (nav) e.waitUntil(fetch(SCOPE, {cache: 'no-cache'}).then(res => res.ok && res.type === 'basic' ? put(c, SCOPE, res) : null).catch(() => {})); return m; } }
  const net = fetch(r).then(res => { if (store && res.ok && res.type === 'basic') save(c, key, res.clone(), ver); return res; });
  try { return await timeout(net, nav ? 4000 : 8000); }
  catch {
    const m = await c.match(key) || await c.match(key, {ignoreSearch: true});
    return m || net;
  }
}
async function swr(e, r, name, fixed) {   // fixed：字型檔網址固定、內容不會變，存過就不再抓
  const c = await caches.open(name), m = await c.match(r, {ignoreVary: true}) || await c.match(r.url, {ignoreVary: true});
  if (m && fixed) return m;
  const net = fetch(r).then(res => { if (res.ok || res.type === 'opaque') c.put(r, res.clone()); return res; });
  if (m) { e.waitUntil(net.catch(() => {})); return m; }
  return net;
}
async function img(url) {
  const c = await caches.open(IMG), m = await c.match(url); if (m) return m;
  const res = await fetch(url, {mode: 'cors', credentials: 'omit'});
  if (res.ok) c.put(url, res.clone());
  return res;
}

// 網頁通知：把網頁檔案、全部縮圖、已下載的字型存起來（已存過的略過，同時 4 張）
self.addEventListener('message', e => {
  const m = e.data || {};
  if (m.type === 'prefetch') e.waitUntil(prefetch(m.shell || [], m.imgs || [], m.fonts || []));
});
async function prefetch(shellUrls, imgs, fonts) {
  const fc = await caches.open(FONT);
  for (const u of fonts) {
    try { if (await fc.match(u, {ignoreVary: true})) continue; const css = /googleapis/.test(u); const res = await fetch(u, css ? {} : {mode: 'cors', credentials: 'omit'}); if (res.ok) await fc.put(u, res); } catch {}
  }
  const sc = await caches.open(SHELL);
  for (const u of shellUrls) {
    try { if (await sc.match(u)) continue; const res = await fetch(u); if (res.ok && res.type === 'basic') await save(sc, u, res, new URL(u).searchParams.get('v')); } catch {}
  }
  const ic = await caches.open(IMG), todo = [];
  for (const u of imgs) if (!(await ic.match(u))) todo.push(u);
  let i = 0;
  const run = async () => { while (i < todo.length) { const u = todo[i++]; try { const res = await fetch(u, {mode: 'cors', credentials: 'omit', priority: 'low'}); if (res.ok) await ic.put(u, res); } catch {} } };
  await Promise.all([run(), run(), run(), run()]);
}
