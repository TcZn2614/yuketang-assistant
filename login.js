'use strict';

/**
 * 无图形界面登录（Linux / 手机终端专用）
 *
 * 流程：
 *   1. 无头启动浏览器，打开雨课堂登录页
 *   2. 把二维码截图保存为 qrcode.png（优先二维码元素，找不到就截整页）
 *   3. 你用手机/另一台设备打开 qrcode.png 扫码登录
 *   4. 脚本轮询检测登录状态，成功后把登录态写入 user-data 和 auth-state.json
 *
 * 用法：
 *   npm run login                 无头 + 二维码截图（默认，手机终端用这个）
 *   HEADLESS=0 npm run login      有头模式（有图形界面时用）
 *   LOGIN_TIMEOUT=600 npm run login  自定义超时秒数
 */

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const http = require('http');

const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
const userDataDir = path.resolve(__dirname, config.userDataDir || './user-data');
const qrPath = path.resolve(__dirname, 'qrcode.png');
const statePath = path.resolve(__dirname, 'auth-state.json');
const timeoutMs = Math.max(30000, Number(process.env.LOGIN_TIMEOUT || config.loginTimeoutSec || 300) * 1000);
const headless = process.env.HEADLESS !== '0';

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function log() { console.log('[登录]', ...Array.prototype.slice.call(arguments)); }

/** 判断是否已登录：URL 不在登录页 + 有已登录标志 + 登录框不可见 */
async function isLoggedIn(page) {
  try {
    return await page.evaluate(function () {
      const url = location.href;
      if (/login|passport|signin/i.test(url)) return false;
      const hasNav = !!document.querySelector(
        '.J_nav, .nav-item, .timeline-wrapper, .jump_lesson__bar, .student__header, .main-name'
      );
      const inp = document.querySelector('input[name="loginname"]');
      const visible = !!(inp && inp.offsetParent !== null);
      return hasNav && !visible;
    });
  } catch (e) { return false; }
}

/** 找二维码元素并截图；找不到就截整页 */
async function captureQr(page) {
  const selectors = [
    'img[src*="qrcode" i]', 'img[src*="qr" i]', 'img[alt*="二维码"]',
    '.qrcode', '.qr-code', '.qrcode-img', '#qrcode', '#qr-code',
    '.login-qr', '.wechat-qr', 'canvas'
  ];

  // 主文档
  for (const sel of selectors) {
    try {
      const el = page.locator(sel).first();
      if (await el.count() > 0 && await el.isVisible({ timeout: 800 })) {
        await el.screenshot({ path: qrPath, timeout: 6000 });
        return { mode: 'element', selector: sel, frame: 'main' };
      }
    } catch (e) {}
  }
  // 子 iframe（雨课堂登录页常把二维码放在 iframe 里）
  for (const f of page.frames()) {
    if (f === page.mainFrame()) continue;
    for (const sel of selectors) {
      try {
        const el = f.locator(sel).first();
        if (await el.count() > 0 && await el.isVisible({ timeout: 500 })) {
          await el.screenshot({ path: qrPath, timeout: 6000 });
          return { mode: 'element', selector: sel, frame: f.url().slice(0, 80) };
        }
      } catch (e) {}
    }
  }
  // 兜底：整页截图（二维码在页面上就一定能看到）
  await page.screenshot({ path: qrPath, fullPage: false, timeout: 12000 });
  return { mode: 'fullpage', selector: '', frame: 'main' };
}

async function main() {
  log('========== 无图形界面登录 ==========');
  log('模式:', headless ? '无头 + 二维码截图' : '有头浏览器');
  log('超时:', Math.round(timeoutMs / 1000) + ' 秒');
  log('数据目录:', userDataDir);

  if (!fs.existsSync(userDataDir)) fs.mkdirSync(userDataDir, { recursive: true });

  const { resolveBrowserOptions } = require('./browser');
  const resolved = resolveBrowserOptions(config, {
    headless: headless,
    viewport: { width: 1280, height: 800 },
    hasTouch: true,
    isMobile: false,
    args: ['--disable-blink-features=AutomationControlled']
  });
  if (resolved.warning) log('警告:', resolved.warning);
  log('浏览器:', resolved.source);

  const context = await chromium.launchPersistentContext(userDataDir, resolved.options);
  const page = context.pages()[0] || await context.newPage();

  await page.goto(config.homeUrl, { waitUntil: 'domcontentloaded', timeout: 40000 }).catch(function (e) {
    log('打开登录页异常:', e.message.slice(0, 80));
  });
  await sleep(2500);

  // 已经登录过则直接保存，无需扫码
  if (await isLoggedIn(page)) {
    log('检测到已有登录态，无需重新扫码');
    await context.storageState({ path: statePath }).catch(function () {});
    log('登录态已保存');
    await context.close();
    setTimeout(function () { process.exit(0); }, 300);
    return;
  }

  const shot = await captureQr(page);
  log('二维码已保存:', qrPath);
  log('截图方式:', shot.mode + (shot.selector ? ' (' + shot.selector + ')' : ''));

  // 启动本地 HTTP 服务：手机浏览器直接访问 http://<手机IP>:8080/qrcode.png 扫码
  let qrServer = null;
  const port = Number(config.qrServerPort) || 8080;
  try {
    qrServer = http.createServer(function (req, res) {
      if (req.url.indexOf('qrcode') !== -1 && fs.existsSync(qrPath)) {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
        fs.createReadStream(qrPath).pipe(res);
      } else if (req.url === '/' || req.url.indexOf('index') !== -1) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><meta charset="utf-8"><title>雨课堂登录二维码</title><h2>用手机扫这个二维码</h2><img src="/qrcode.png" style="max-width:100%"><p>扫码并在手机上确认后，脚本自动检测。</p>');
      } else {
        res.writeHead(404); res.end('not found');
      }
    });
    qrServer.on('error', function (e) {
      log('二维码服务端口 ' + port + ' 不可用（' + e.code + '），请直接打开图片扫码');
    });
    qrServer.listen(port, '0.0.0.0', function () {
      log('');
      log('>>> 扫码方式一：手机浏览器打开 http://<本机IP>:' + port + '/');
      log('>>> 扫码方式二：打开图片 ' + qrPath + '（Termux: termux-open ' + qrPath + '）');
      log('>>> 扫码后请在手机上确认，脚本会自动检测');
      log('');
    });
  } catch (e) {
    log('本地二维码服务启动失败，请直接打开图片:', e.message);
  }

  const deadline = Date.now() + timeoutMs;
  let nextRefresh = Date.now() + 90000; // 二维码约 90 秒过期，到期自动刷新
  let success = false;
  let tick = 0;

  while (Date.now() < deadline) {
    await sleep(2000);
    tick++;
    if (await isLoggedIn(page)) { success = true; break; }

    // 二维码过期：重新加载页面并重新截图
    if (Date.now() >= nextRefresh) {
      nextRefresh = Date.now() + 90000;
      log('二维码可能已过期，正在刷新（第 ' + Math.floor((tick * 2) / 90 + 1) + ' 张）');
      await page.goto(config.homeUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(function () {});
      await sleep(2000);
      if (await isLoggedIn(page)) { success = true; break; }
      await captureQr(page);
      log('新二维码已保存:', qrPath, '— 浏览器访问 http://<本机IP>:' + port + '/ 查看');
    } else if (tick % 15 === 0) {
      log('等待扫码中… 剩余 ' + Math.max(0, Math.round((deadline - Date.now()) / 1000)) + ' 秒');
    }
  }

  if (success) {
    log('✓ 登录成功');
    await context.storageState({ path: statePath }).catch(function (e) {
      log('保存 auth-state.json 失败:', e.message);
    });
    log('登录态已写入:', userDataDir);
    log('现在可以运行: npm start 或 ./start.sh');
  } else {
    log('✗ 超时未检测到登录，请重新运行 npm run login');
  }

  await context.close();
  if (qrServer) { try { qrServer.close(); } catch (e) {} }
  setTimeout(function () { process.exit(success ? 0 : 2); }, 300);
}

main().catch(function (e) {
  console.error('[登录] 失败:', e);
  process.exit(1);
});
