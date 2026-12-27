// Render the actual release in an isolated Chrome profile. All external traffic
// is blocked, including production APIs; this is a startup/UI smoke, not login.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require(process.env.GHOSTEL_PLAYWRIGHT_MODULE);

const root = path.resolve(process.env.GHOSTEL_RELEASE_BUNDLE);
const output = path.resolve(process.env.GHOSTEL_BROWSER_OUTPUT);
async function serve(directory, fallback) {
  const server = http.createServer(async (req, res) => {
    try {
      const route = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const safe = path.resolve(directory, '.' + route);
      assert.ok(safe === directory || safe.startsWith(directory + path.sep));
      let filename;
      for (const candidate of [safe, safe + '.html', path.join(safe, 'index.html')]) {
        try { if ((await fs.stat(candidate)).isFile()) { filename = candidate; break; } } catch {}
      }
      if (!filename) filename = path.join(directory, fallback);
      const body = await fs.readFile(filename);
      const types = { '.js': 'application/javascript', '.html': 'text/html', '.css': 'text/css',
        '.json':'application/json', '.wasm':'application/wasm', '.png':'image/png', '.ttf':'font/ttf', '.svg':'image/svg+xml' };
      res.writeHead(200, { 'Content-Type': types[path.extname(filename)] || 'application/octet-stream' });
      res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, url: 'http://127.0.0.1:' + server.address().port };
}

(async () => {
  await fs.mkdir(output, { recursive: true });
  const site = await serve(path.join(root, 'website-web'), 'spa.html');
  const app = await serve(path.join(root, 'app-web'), 'index.html');
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const context = await browser.newContext({ viewport: { width: 1365, height: 900 }, serviceWorkers: 'block' });
    const blocked = new Set();
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.hostname === '127.0.0.1' || url.protocol === 'data:' || url.protocol === 'blob:') return route.continue();
      blocked.add(url.origin);
      return route.abort();
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const report = { external_network_blocked: true, routes: [], startup_errors: errors };
    for (const route of ['/', '/contact', '/privacy', '/testers', '/reset-password']) {
      await page.goto(site.url + route, { waitUntil: 'networkidle' });
      await page.waitForTimeout(300);
      const text = await page.locator('body').innerText();
      assert.ok(text.trim().length > 100, 'Website route has meaningful visible UI: ' + route);
      assert.ok((await page.locator('#root').innerHTML()).trim().length > 100, 'React mounted: ' + route);
      report.routes.push({ surface: 'website', route, rendered: true });
      if (route === '/') await page.screenshot({ path: path.join(output, 'website.png'), fullPage: true });
    }
    await page.goto(app.url + '/login', { waitUntil: 'networkidle' });
    await page.waitForTimeout(1000);
    assert.ok(await page.locator('input').count() >= 2, 'App login form mounted');
    assert.ok((await page.locator('body').innerText()).trim().length > 50, 'App login visible');
    report.routes.push({ surface: 'strict-app', route: '/login', rendered: true });
    await page.screenshot({ path: path.join(output, 'app-login.png'), fullPage: true });
    report.blocked_external_origins = [...blocked].sort();
    report.browser_version = browser.version();
    await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2));
    assert.deepEqual(errors, [], 'No uncaught startup errors');
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (browser) await browser.close();
    await Promise.all([site.server, app.server].map(server => new Promise(resolve => server.close(resolve))));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
