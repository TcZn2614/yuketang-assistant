// 探测雨课堂主页加载时发出的所有 XHR/fetch 请求，用于找到「课程列表 / 上课提示」接口
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const config = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8'));
const { resolveBrowserOptions } = require('./browser');

(async () => {
  const userDataDir = path.resolve(DIR, process.argv[2] || config.userDataDir);
  const resolved = resolveBrowserOptions(config, {
    headless: true,
    viewport: { width: 1280, height: 800 },
    hasTouch: true,
    args: ['--disable-blink-features=AutomationControlled']
  });
  const context = await chromium.launchPersistentContext(userDataDir, resolved.options);
  const page = context.pages()[0] || await context.newPage();

  const hits = [];
  page.on('request', (req) => {
    const t = req.resourceType();
    if (t === 'xhr' || t === 'fetch') {
      hits.push({ m: req.method(), url: req.url(), body: (req.postData() || '').slice(0, 200) });
    }
  });
  page.on('response', async (res) => {
    const u = res.url();
    if (!/yuketang\.cn/.test(u)) return;
    const ct = (res.headers()['content-type'] || '');
    if (!/json/.test(ct)) return;
    for (const h of hits) {
      if (h.url === u && h.status === undefined) {
        h.status = res.status();
        try { h.preview = (await res.text()).slice(0, 400); } catch (e) {}
        break;
      }
    }
  });

  await page.goto(config.homeUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch((e) => console.log('goto:', e.message));
  await page.waitForTimeout(12000);

  const barCount = await page.evaluate(() => document.querySelectorAll('.jump_lesson__bar').length).catch(() => -1);
  console.log('落地页:', page.url());
  console.log('上课条数量:', barCount);
  console.log('=== XHR 请求 (' + hits.length + ') ===');
  hits.forEach((h) => {
    console.log(h.m, h.status, h.url.replace(/^https?:\/\/[^/]+/, ''));
    if (h.body) console.log('   body:', h.body);
    if (h.preview) console.log('   resp:', h.preview.replace(/\s+/g, ' ').slice(0, 300));
  });

  fs.writeFileSync(path.join(DIR, 'probe-api.json'), JSON.stringify({ url: page.url(), barCount, hits }, null, 2));
  await context.close();
  process.exit(0);
})().catch((e) => { console.error('失败:', e.message); process.exit(1); });
