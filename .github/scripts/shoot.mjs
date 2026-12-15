// Takes a phone and a desktop screenshot of every public GitHub Pages site
// owned by OWNER, and writes them plus manifest.json into OUT_DIR.
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const OWNER = process.env.OWNER;
const SELF = (process.env.SELF_REPO || '').toLowerCase();   // the hub's own repo, skipped
const OUT = process.env.OUT_DIR || 'out';
const TOKEN = process.env.GITHUB_TOKEN;

const VIEWS = {
  phone: { viewport: { width: 390, height: 700 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, quality: 62 },
  desk:  { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, quality: 68 },
};
const SETTLE_MS = 3500;   // let fonts, canvases and intros settle before the shot

function pagesUrl(r) {
  const home = (r.homepage || '').trim();
  if (/^https?:\/\//i.test(home) && /github\.io|^https?:\/\/[^/]+\/?$/i.test(home) && !/github\.com/i.test(home)) return home;
  if (r.name.toLowerCase() === OWNER.toLowerCase() + '.github.io') return `https://${OWNER.toLowerCase()}.github.io/`;
  return `https://${OWNER.toLowerCase()}.github.io/${r.name}/`;
}

async function listSites() {
  if (process.env.SITES_JSON) return JSON.parse(process.env.SITES_JSON);   // local testing
  let page = 1, all = [];
  for (;;) {
    const res = await fetch(`https://api.github.com/users/${OWNER}/repos?per_page=100&type=owner&page=${page}`, {
      headers: { Accept: 'application/vnd.github+json', ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}) },
    });
    if (!res.ok) throw new Error(`GitHub API ${res.status}`);
    const batch = await res.json();
    all = all.concat(batch);
    if (batch.length < 100) break;
    page++;
  }
  return all
    .filter(r => r.has_pages && !r.private && r.name.toLowerCase() !== SELF)
    .map(r => ({
      name: r.name, desc: r.description || '', url: pagesUrl(r), repo: r.html_url,
      pushed: r.pushed_at, lang: r.language || '', archived: r.archived,
    }));
}

const safe = name => name.replace(/[^a-z0-9._-]/gi, '_');

const sites = await listSites();
console.log(`Shooting ${sites.length} sites`);
const browser = await chromium.launch();
// repos: the full list the hub shows, so the page never has to call the GitHub API itself
const manifest = { at: Date.now(), repos: sites, sites: {} };

for (const [view, opts] of Object.entries(VIEWS)) await mkdir(path.join(OUT, view), { recursive: true });

for (const site of sites) {
  const entry = { url: site.url };
  for (const [view, { quality, ...ctxOpts }] of Object.entries(VIEWS)) {
    // Heavy pages (WebGL games) can stall a screenshot: retry at 1x, then with
    // the page's animation loop paused so the browser is free to grab a frame.
    const attempts = [
      { opts: ctxOpts, label: '' },
      ...(ctxOpts.deviceScaleFactor > 1 ? [{ opts: { ...ctxOpts, deviceScaleFactor: 1 }, label: ', 1x retry' }] : []),
      { opts: { ...ctxOpts, deviceScaleFactor: 1 }, label: ', paused retry', pause: true },
    ];
    for (const { opts, label, pause } of attempts) {
      const ctx = await browser.newContext({ ...opts, colorScheme: 'dark', reducedMotion: 'no-preference' });
      const page = await ctx.newPage();
      try {
        await page.goto(site.url, { waitUntil: 'load', timeout: 45000 });
        await page.waitForTimeout(SETTLE_MS);
        if (pause) {
          await page.evaluate(() => { window.requestAnimationFrame = () => 0; });
          await page.waitForTimeout(1500);
        }
        const file = `${view}/${safe(site.name)}.jpg`;
        await page.screenshot({ path: path.join(OUT, file), type: 'jpeg', quality, timeout: 45000 });
        entry[view] = file;
        if (!entry.title) {
          entry.title = (await page.title()).trim();
          entry.description = await page.$eval('meta[name="description"]', m => m.content.trim()).catch(() => '');
        }
        console.log(`  ✓ ${site.name} (${view}${label})`);
        await ctx.close();
        break;
      } catch (err) {
        console.log(`  ✗ ${site.name} (${view}${label}): ${err.message.split('\n')[0]}`);
        await ctx.close();
      }
    }
  }
  manifest.sites[site.name] = entry;
}

await browser.close();
await writeFile(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 1));
console.log('Done');
