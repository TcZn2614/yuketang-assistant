'use strict';

/**
 * 雨课堂无头浏览器自动上课与答题
 * 依赖 Playwright，复用 login.js 保存的登录态
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const config = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8'));
const userDataDir = path.resolve(DIR, config.userDataDir || './user-data');
const logFile = path.resolve(DIR, config.logFile || './run.log');

// Windows 下新日志写 UTF-8 BOM，保证记事本不乱码；Linux 不写（避免 cat 开头出现 BOM）
try {
  if (process.platform === 'win32' && !fs.existsSync(logFile)) {
    fs.writeFileSync(logFile, '\uFEFF', 'utf8');
  }
} catch (e) {}

const state = {
  answered: new Set(),   // 已提交的习题 URL
  opened: new Set(),     // 已点开的习题卡 href
  solving: false,
  lastRefresh: 0,
  lastStatus: '启动',
  lastLogAt: Date.now(),
  cycleCount: 0,
  reloadCount: 0,
  guardFails: 0,
  lastGuardAt: 0,
  lastExitAt: 0,
  exitCount: {},
  ignoreDownUntil: 0,
  loggedOutWarned: false
};

function log(...args) {
  const line = '[' + new Date().toLocaleTimeString('zh-CN') + '] ' + args.map((a) => {
    if (typeof a === 'string') return a;
    try { return JSON.stringify(a); } catch (e) { return String(a); }
  }).join(' ');
  console.log(line);
  state.lastLogAt = Date.now();
  try { fs.appendFileSync(logFile, line + '\n'); } catch (e) {}
}

function status(text) {
  state.lastStatus = String(text).slice(0, 120);
  log(state.lastStatus);
}

/* ============ 探测所有 frame ============ */
function withTimeout(promise, ms, tag) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout ' + ms + 'ms ' + (tag || ''))), ms))
  ]);
}

async function scanFrames(page) {
  const frames = page.frames();
  const mainFrame = page.mainFrame();
  const results = [];
  for (const frame of frames) {
    try {
      const isMain = frame === mainFrame;
      const info = await withTimeout(frame.evaluate((mainFlag) => {
        const q = (s) => Array.from(document.querySelectorAll(s));
        const opts = q('.options-item');
        const submit = q('.submit-btn');
        const papers = q('a.timeline__paper');
        const bars = q('.jump_lesson__bar');

        // 下课提示：<div class="timeline__msg f14"><div class="timeline__msg-content">下课啦！</div></div>
        // 只认「下课」，排除「上课啦」「课间休息」等其它时间线消息
        let downClass = false;
        let downText = '';
        for (const el of q('.timeline__msg-content, .timeline__msg')) {
          const t = (el.textContent || '').replace(/\s+/g, '');
          if (/下课/.test(t)) { downClass = true; downText = t.slice(0, 20); break; }
        }

        let loggedOut = false;
        // 只在顶层 frame 判断登录态，避免被第三方 iframe（hcaptcha 等）误判
        if (mainFlag) {
          const url = location.href;
          const isLoginUrl = /\/login|passport|signin/i.test(url);
          // 登录框必须可见才算未登录（主页 DOM 里常有隐藏的登录表单）
          const loginInput = document.querySelector('input[name="loginname"]');
          const loginVisible = !!(loginInput && (loginInput.offsetParent !== null) &&
            getComputedStyle(loginInput).display !== 'none');
          const hasLoggedInMarker = !!(document.querySelector('.J_nav, .nav-item, .timeline-wrapper, .jump_lesson__bar, .student__header'));
          loggedOut = isLoginUrl || (loginVisible && !hasLoggedInMarker);
        }

        return {
          href: location.href,
          title: document.title || '',
          isMain: mainFlag,
          counts: { options: opts.length, submit: submit.length, papers: papers.length, bars: bars.length },
          downClass,
          downText,
          loggedOut
        };
      }, isMain), 4000, frame.url && frame.url());
      results.push({ frame, ...info });
    } catch (e) {
      results.push({ frame, href: '', counts: {}, error: String(e && e.message || e) });
    }
  }
  return results;
}

/* ============ 提取题目信息 ============ */
async function extractQuiz(quizFrame) {
  return quizFrame.evaluate(() => {
    const abs = (u) => { try { return new URL(u, location.href).href; } catch (e) { return u; } };
    const opts = Array.from(document.querySelectorAll('.options-item'));
    const options = opts.map((li, i) => {
      const label = li.querySelector('.options-label');
      const key = (label && (label.getAttribute('data-option') || label.textContent.trim())) || String.fromCharCode(65 + i);
      return { key, text: (li.innerText || li.textContent || '').trim().replace(new RegExp('^' + key + '\\s*'), '') };
    });
    const imgs = Array.from(document.querySelectorAll('img'))
      .map((im) => ({ src: abs(im.src || ''), w: im.naturalWidth || 0, h: im.naturalHeight || 0 }))
      .filter((x) => /^https?:/.test(x.src));
    const covers = imgs.filter((x) => /cover\d+/.test(x.src)).map((x) => x.src);
    const others = imgs.filter((x) => x.w >= 600 && x.h >= 300).map((x) => x.src);
    let urls = Array.from(new Set([...covers, ...others]));
    if (covers.length) urls = [...covers, ...urls.filter((u) => !covers.includes(u))];
    return {
      href: location.href,
      options,
      urls: urls.slice(0, 6),
      questionType: /MultipleChoice/.test(opts[0] && opts[0].className || '') ? 'multiple' : 'single'
    };
  });
}

/* ============ 调用 DeepSeek 视觉模型 ============ */
async function callVision(urls, optText, questionType, page) {
  const sys = '你是答题助手。仔细看图片里的题目并解答。回复第一句话必须是「答案是X」（X为选项字母，多选如AB），之后无需额外说明。';
  const textPart = '图片是雨课堂课堂习题的幻灯片，请仔细读出题目和选项内容并解答。可见选项：' + optText + '。' +
    '请从图片自行判断这是单选还是多选（注意题面上的「单选题」「多选题」标注）：单选题只给一个字母，多选题给出所有正确字母。' +
    '回复第一句话必须是「答案是X」，例如「答案是B」或「答案是AC」。';
  const content = [{ type: 'text', text: textPart }];
  urls.forEach((u) => content.push({ type: 'image_url', image_url: { url: u, detail: 'high' } }));
  const body = {
    model: config.model || 'deepseek-flash',
    messages: [{ role: 'system', content: sys }, { role: 'user', content }],
    temperature: 0,
    max_tokens: Number(config.answerMaxTokens) || 4096,
    stream: false
  };
  if (/api\.deepseek\.com/.test(config.apiEndpoint) && config.disableThinking !== true) {
    body.thinking = { type: 'enabled' };
    body.reasoning_effort = config.reasoningEffort || 'high';
  } else if (/api\.deepseek\.com/.test(config.apiEndpoint)) {
    body.thinking = { type: 'disabled' };
    body.reasoning_effort = 'none';
  }

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), Number(config.timeoutMs) || 30000);
  let resp;
  try {
    resp = await fetch(config.apiEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + config.apiKey },
      body: JSON.stringify(body),
      signal: ctl.signal
    });
  } finally {
    clearTimeout(timer);
  }
  const txt = await resp.text();
  if (!resp.ok) throw new Error('模型接口 ' + resp.status + '：' + txt.slice(0, 200));
  const data = JSON.parse(txt);
  const choice = (data.choices && data.choices[0]) || {};
  const message = choice.message || {};
  return {
    content: message.content || '',
    reasoning: message.reasoning_content || '',
    finishReason: choice.finish_reason || ''
  };
}

/* ============ 解析答案 ============ */
function parseKeys(s, strict) {
  const up = String(s || '').toUpperCase();
  const ans = up.match(/答案\s*(?:是|为|：|:)?\s*([A-Z](?:\s*[、,，]?\s*[A-Z]){0,7})/);
  if (ans) return Array.from(new Set((ans[1].match(/[A-Z]/g) || []))).slice(0, 6);
  const line = up.match(/(?:^|\n)\s*([A-Z]{1,8})\s*(?:\n|$)/);
  if (line) return Array.from(new Set(line[1].split(''))).slice(0, 6);
  if (strict) return [];
  const m = up.match(/\b[A-Z]\b/g) || [];
  return Array.from(new Set(m)).slice(0, 6);
}

/* ============ 点击选项（touch + mouse 完整序列） ============ */
async function clickOptions(frame, keys) {
  return frame.evaluate((answerKeys) => {
    const out = [];
    const opts = Array.from(document.querySelectorAll('.options-item'));
    const fireMouse = (el, type) => el.dispatchEvent(new MouseEvent(type, {
      bubbles: true, cancelable: true, view: window, button: 0, buttons: type === 'mousedown' ? 1 : 0
    }));
    const firePointer = (el, type) => el.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, view: window, pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0
    }));
    const fireTouch = (el, type) => {
      const t = new Touch({ identifier: 1, target: el, clientX: 1, clientY: 1, pageX: 1, pageY: 1, screenX: 1, screenY: 1 });
      el.dispatchEvent(new TouchEvent(type, {
        bubbles: true, cancelable: true, view: window,
        touches: type === 'touchend' ? [] : [t],
        targetTouches: type === 'touchend' ? [] : [t],
        changedTouches: [t]
      }));
    };
    const hitAll = (el) => {
      fireTouch(el, 'touchstart'); firePointer(el, 'pointerdown'); fireMouse(el, 'mousedown');
      fireTouch(el, 'touchend'); firePointer(el, 'pointerup'); fireMouse(el, 'mouseup');
      firePointer(el, 'click'); fireMouse(el, 'click');
      if (typeof el.click === 'function') el.click();
    };
    for (const li of opts) {
      const label = li.querySelector('.options-label');
      const key = (label && (label.getAttribute('data-option') || label.textContent.trim())) || '';
      if (answerKeys.indexOf(String(key).toUpperCase()) === -1) continue;
      if (label) hitAll(label);
      hitAll(li);
      out.push(key);
    }
    return out;
  }, keys);
}

/* ============ 验证选中状态 ============ */
async function verifySelected(frame) {
  return frame.evaluate(() => Array.from(document.querySelectorAll('.options-item')).map((li) => {
    const label = li.querySelector('.options-label');
    const key = label ? (label.getAttribute('data-option') || label.textContent.trim()) : '';
    return {
      key,
      selected: /selected|active|checked|choosed/i.test((label ? label.className : '') + ' ' + li.className)
    };
  }));
}

/* ============ 提交 ============ */
async function submitQuiz(frame) {
  return frame.evaluate(() => {
    const btn = document.querySelector('.submit-btn');
    if (!btn) return false;
    const fireMouse = (t) => btn.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window, button: 0 }));
    const firePointer = (t) => btn.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, view: window, pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0 }));
    const t = new Touch({ identifier: 1, target: btn, clientX: 1, clientY: 1 });
    btn.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [t], targetTouches: [t], changedTouches: [t] }));
    firePointer('pointerdown'); fireMouse('mousedown');
    btn.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [t] }));
    firePointer('pointerup'); fireMouse('mouseup'); firePointer('click'); fireMouse('click');
    if (typeof btn.click === 'function') btn.click();
    return true;
  });
}

/* ============ 答题主流程 ============ */
async function answerQuiz(quiz, page) {
  if (state.solving) return;
  const key = quiz.href;
  if (state.answered.has(key)) {
    status('本题已提交，等待下一题');
    return;
  }
  state.solving = true;
  try {
    status('发现题目，提取题图…');
    const info = await extractQuiz(quiz.frame);
    log('题目页:', info.href, '选项:', info.options.map((o) => o.key).join(''), '题图:', info.urls.length);
    if (!info.options.length || !info.urls.length) {
      status('题图或选项为空，跳过');
      return;
    }
    const optText = info.options.map((o) => o.key).join(' ');
    let result = null;
    try {
      result = await callVision(info.urls.slice(0, 3), optText, info.questionType, page);
      log('模型回复 finish:', result.finishReason, 'content:', result.content.slice(0, 120));
    } catch (e) {
      status('模型调用失败: ' + (e && e.message));
      return;
    }
    let keys = parseKeys(result.content, false);
    if (!keys.length && result.reasoning) keys = parseKeys(result.reasoning.slice(-300), true);
    if (!keys.length) {
      status('未解析出答案，跳过');
      return;
    }

    const clicked = await clickOptions(quiz.frame, keys);
    await quiz.frame.waitForTimeout(400);
    const rows = await verifySelected(quiz.frame);
    const anySelected = rows.some((o) => o.selected);
    log('点击:', clicked.join(''), '验证:', JSON.stringify(rows));
    if (!anySelected) {
      status('选项未选中，停止提交');
      return;
    }
    await submitQuiz(quiz.frame);
    state.answered.add(key);
    status('已提交答案: ' + keys.join('') + '（' + info.href + '）');
    await quiz.frame.waitForTimeout(800);
    // 尝试点下一题
    await tryNextQuestion(quiz.frame);
  } catch (e) {
    status('答题异常: ' + (e && e.message));
    log('答题异常堆栈:', (e && e.stack || '').slice(0, 500));
  } finally {
    state.solving = false;
  }
}

async function tryNextQuestion(frame) {
  try {
    const clicked = await frame.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('button, a, [class*="btn"]'));
      const next = btns.find((b) => /^(下一题|下一页|继续|下一道)$/.test((b.textContent || '').trim()));
      if (next) { next.click(); return (next.textContent || '').trim(); }
      const back = btns.find((b) => /^(返回课堂|返回|回到课堂)$/.test((b.textContent || '').trim()));
      if (back) { back.click(); return (back.textContent || '').trim(); }
      return '';
    });
    if (clicked) log('点击:', clicked);
  } catch (e) {}
}

/* ============ 点开未完成习题卡 ============ */
async function openExercise(lesson) {
  const result = await lesson.frame.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('a.timeline__paper')).filter((a) => {
      const complete = a.querySelector('.status-complete');
      const status = a.querySelector('.status');
      const href = a.getAttribute('href') || '';
      if (!/\/exercise\/\d+/.test(href) || complete) return false;
      if (status && /已完成/.test(status.textContent || '') && !/未完成/.test(status.textContent || '')) return false;
      return true;
    });
    if (!cards.length) return { opened: false, total: document.querySelectorAll('a.timeline__paper').length };
    const target = cards.find((c) => !window.__ytOpened || !window.__ytOpened.has(c.getAttribute('href'))) || cards[cards.length - 1];
    if (!window.__ytOpened) window.__ytOpened = new Set();
    window.__ytOpened.add(target.getAttribute('href'));
    const fire = (el, type) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, button: 0 }));
    const fireT = (el, type) => {
      const t = new Touch({ identifier: 1, target: el, clientX: 1, clientY: 1 });
      el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [t], targetTouches: type === 'touchend' ? [] : [t], changedTouches: [t] }));
    };
    fireT(target, 'touchstart'); fire(target, 'mousedown');
    fireT(target, 'touchend'); fire(target, 'mouseup'); fire(target, 'click');
    if (typeof target.click === 'function') target.click();
    return { opened: true, href: target.getAttribute('href') };
  });
  if (result.opened) status('已进入习题: ' + result.href);
  else status('课堂中，无未完成习题（共 ' + result.total + ' 题）');
}

/* ============ 进入课堂 ============ */
async function enterClass(home) {
  const result = await home.frame.evaluate(() => {
    const bars = Array.from(document.querySelectorAll('.jump_lesson__bar'));
    if (!bars.length) return null;
    const bar = bars[0];
    const name = ((bar.querySelector('.main--name') || bar).textContent || '').trim().slice(0, 30);
    const fire = (el, type) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, button: 0 }));
    const fireT = (el, type) => {
      const t = new Touch({ identifier: 1, target: el, clientX: 1, clientY: 1 });
      el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [t], targetTouches: type === 'touchend' ? [] : [t], changedTouches: [t] }));
    };
    fireT(bar, 'touchstart'); fire(bar, 'mousedown');
    fireT(bar, 'touchend'); fire(bar, 'mouseup'); fire(bar, 'click');
    if (typeof bar.click === 'function') bar.click();
    return name;
  });
  if (result) status('检测到上课提示「' + result + '」，已进入课堂');
}

/* ============ 页面自愈 ============ */
let currentPage = null;

async function recoverPage(page, url) {
  status('页面崩溃，重建标签页');
  try {
    const np = await page.context().newPage();
    try { await page.close(); } catch (e) {}
    currentPage = np;
    try {
      await np.goto(url, { waitUntil: 'commit', timeout: 15000 });
      await np.waitForTimeout(1500);
    } catch (e) {
      status('重建后导航失败: ' + (e && e.message || '').slice(0, 80));
    }
    return np;
  } catch (e) {
    status('重建标签页失败: ' + (e && e.message || '').slice(0, 80));
    return page;
  }
}

/* 导航到旧版主页
   关键：必须显式请求 /web?old=1。
   服务端行为：
     请求 /web?old=1  -> 302 -> /web?index      （旧版主页，正确）
     访问/reload /web?index -> 302 -> /v2/web/index（新版，错误）
   所以永远不能 reload 当前地址，只能重新请求 ?old=1。 */
async function navigateHome(page) {
  state.reloadCount = (state.reloadCount || 0) + 1;
  // 每 25 次导航主动换新标签页，避免同一渲染进程内存累积崩溃
  if (state.reloadCount % 25 === 0) {
    status('已导航 ' + state.reloadCount + ' 次，预防性重建标签页');
    return await recoverPage(page, config.homeUrl);
  }
  try {
    await page.goto(config.homeUrl, { waitUntil: 'commit', timeout: 15000 });
    await page.waitForTimeout(1500);
    return page;
  } catch (e) {
    const msg = (e && e.message) || '';
    if (/crash|Target closed|Protocol error/i.test(msg)) {
      return await recoverPage(page, config.homeUrl);
    }
    status('主页导航失败: ' + msg.slice(0, 80));
    return page;
  }
}

/* ============ v2 页面守卫 ============ */
async function guardLegacy(page) {
  const href = page.url() || '';
  if (!/\/v2\/web/.test(href)) {
    state.guardFails = 0;
    return false;
  }

  // 冷却：避免每次轮询都狂跳，把日志刷爆
  const now = Date.now();
  if (now - (state.lastGuardAt || 0) < 6000) return true;
  state.lastGuardAt = now;

  state.guardFails = (state.guardFails || 0) + 1;
  const fails = state.guardFails;

  // 连续 3 次切不回，说明 ?old=1 入口本身失效，放缓到 30 秒一次
  if (fails > 3) {
    status('连续 ' + fails + ' 次未能切回旧版，30 秒后重试（如长期如此请手动打开 /web?old=1 确认）');
    state.lastGuardAt = now + 24000;
    return true;
  }

  status('检测到 v2 新界面（第 ' + fails + ' 次），重新请求 ?old=1 切回旧版');
  const np = await navigateHome(page);
  currentPage = np;
  const landed = np.url() || '';
  if (/\/v2\/web/.test(landed)) {
    status('切回失败，落地仍是 ' + landed.slice(8, 60) + '（' + fails + '/3）');
  } else {
    state.guardFails = 0;
    status('已回到旧版: ' + landed.slice(8, 60));
  }
  return true;
}

/* ============ 主页刷新检测 ============ */
async function maybeRefresh(page, frames) {
  const sec = Math.max(3, Number(config.homeRefreshSec) || 10);
  const inLesson = frames.some((f) => /\/lesson\//.test(f.href || ''));
  // 只要不在课程页，就视为需要轮询上课提示（不再死抠 URL 是否等于 ?old=1）
  if (inLesson) {
    status('课堂进行中，暂停主页刷新');
    return;
  }
  const now = Date.now();
  const left = sec * 1000 - (now - state.lastRefresh);
  if (left > 0) {
    status('主页待命 · ' + Math.ceil(left / 1000) + '秒后刷新 · ' + (page.url() || '').slice(8, 60));
    return;
  }
  state.lastRefresh = now;
  status('主页无课程，刷新检测上课（当前 ' + (page.url() || '').slice(8, 60) + '）');
  const np = await navigateHome(page);
  currentPage = np;
  const landed = np.url() || '';
  if (/\/v2\/web/.test(landed)) {
    status('刷新落地到新版 ' + landed.slice(8, 60) + '，下一轮强制切回旧版');
  } else {
    status('刷新完成，落地页 ' + landed.slice(8, 60));
  }
}

/* ============ 下课返回主页 ============ */
async function exitClass(page, frame) {
  const now = Date.now();
  // 冷却：导航本身要几秒，期间不要重复触发
  if (now - (state.lastExitAt || 0) < 12000) return;
  state.lastExitAt = now;

  // 同一课堂反复退出说明可能是老师拖堂（下课提示还在但仍在讲课），
  // 退满 3 次后忽略下课提示 5 分钟，避免「进课堂->看到下课->退出->再进课堂」死循环
  const href = (frame && frame.href) || '';
  const lid = (href.match(/\/lesson\/(?:student\/v3\/)?(\d+)/) || [])[1] || href.slice(0, 40);
  state.exitCount = state.exitCount || {};
  state.exitCount[lid] = (state.exitCount[lid] || 0) + 1;
  if (state.exitCount[lid] > 3) {
    state.ignoreDownUntil = now + 300000;
    status('同一课堂已退出 ' + state.exitCount[lid] + ' 次，疑似拖堂，忽略下课提示 5 分钟');
    return;
  }

  const text = (frame && frame.downText) || '下课啦';
  status('检测到下课提示「' + text + '」，返回主页');
  const np = await navigateHome(page);
  currentPage = np;
  const landed = np.url() || '';
  if (/\/lesson\//.test(landed)) {
    status('返回主页失败，仍在课堂页 ' + landed.slice(8, 60));
    return;
  }
  // 重新开始主页刷新计时，避免刚回来就立刻再刷一次
  state.lastRefresh = Date.now();
  status('已退出课堂，回到主页等待下一节课 · ' + landed.slice(8, 60));
}

/* ============ 主循环 ============ */
async function cycle(page) {
  // 0. 被弹回新版界面时立即纠正（新版 DOM 结构完全不同，永远检测不到上课条）
  if (await guardLegacy(page)) return;

  const frames = await scanFrames(page);
  // 仅顶层 frame 的登录判断生效，且连续两次确认才报警，避免瞬时误判
  const main = frames.find((f) => f.isMain);
  if (main && main.loggedOut) {
    if (!state.loggedOutWarned) {
      state.loggedOutWarned = true;
      status('检测到未登录（页面: ' + (main.href || '未知') + '），请先运行 npm run login');
    }
    return;
  }
  state.loggedOutWarned = false;

  // 1. 下课：最高优先级，立即退出课堂回主页，不再答题
  const over = frames.find((f) => f.downClass);
  if (over && Date.now() >= (state.ignoreDownUntil || 0)) { await exitClass(page, over); return; }

  // 2. 答题页
  const quiz = frames.find((f) => f.counts && f.counts.options >= 2 && f.counts.submit >= 1);
  if (quiz) { await answerQuiz(quiz, page); return; }

  // 3. 课堂时间线（有习题卡）
  const lesson = frames.find((f) => f.counts && f.counts.papers >= 1);
  if (lesson) { await openExercise(lesson); return; }

  // 4. 主页上课提示
  const home = frames.find((f) => f.counts && f.counts.bars >= 1);
  if (home) { await enterClass(home); return; }

  // 5. 主页刷新
  await maybeRefresh(page, frames);
}

async function main() {
  log('========== 雨课堂无头助手启动 ==========');
  log('配置:', { model: config.model, headless: config.headless, pollMs: config.pollMs, homeRefreshSec: config.homeRefreshSec });
  if (!config.apiKey) {
    log('错误: 请在 config.json 中填写 apiKey');
    process.exit(1);
  }
  if (!fs.existsSync(userDataDir)) {
    log('错误: 未找到登录态目录 ' + userDataDir + '，请先运行 npm run login');
    process.exit(1);
  }

  const { resolveBrowserOptions } = require('./browser');
  const resolved = resolveBrowserOptions(config, {
    headless: config.headless !== false,
    viewport: { width: 1280, height: 800 },
    hasTouch: true,
    isMobile: false,
    args: ['--disable-blink-features=AutomationControlled']
  });
  if (resolved.warning) log('警告:', resolved.warning);
  log('浏览器:', resolved.source);

  const context = await chromium.launchPersistentContext(userDataDir, resolved.options);

  let page = context.pages()[0] || await context.newPage();
  currentPage = page;

  // 自动接受所有原生弹窗（雨课堂离开课堂时可能弹 beforeunload 确认框，会阻塞导航）
  context.on('page', (p) => {
    p.on('dialog', async (d) => {
      log('自动确认弹窗: ' + d.type() + ' ' + (d.message() || '').slice(0, 40));
      try { await d.accept(); } catch (e) {}
    });
  });
  page.on('dialog', async (d) => {
    log('自动确认弹窗: ' + d.type() + ' ' + (d.message() || '').slice(0, 40));
    try { await d.accept(); } catch (e) {}
  });

  try {
    await page.goto(config.homeUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  } catch (e) {
    log('打开主页失败:', e.message);
  }

  // 优雅退出
  const shutdown = async () => {
    log('收到退出信号，关闭浏览器');
    try { await context.close(); } catch (e) {}
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  const pollMs = Math.max(1000, Number(config.pollMs) || 3000);
  log('主循环启动，间隔 ' + pollMs + 'ms');
  while (true) {
    state.cycleCount++;
    // 页面被重建时切换到新页面
    if (currentPage && currentPage !== page && !currentPage.isClosed()) page = currentPage;
    try {
      // 页面被用户关掉或崩溃时自动重开
      if (page.isClosed()) {
        log('页面已关闭，重新打开主页');
        page = await context.newPage();
        currentPage = page;
        await page.goto(config.homeUrl, { waitUntil: 'commit', timeout: 15000 }).catch(() => {});
      }
      await cycle(page);
    } catch (e) {
      log('循环异常:', (e && e.message) || e);
    }
    // 超过 60 秒没有任何日志时输出心跳，证明进程仍在轮询
    if (Date.now() - state.lastLogAt > 60000) {
      log('心跳: 已轮询 ' + state.cycleCount + ' 轮，当前 ' +
        ((page.url() || '').slice(8, 60) || 'unknown') + '，frames ' + page.frames().length);
    }
    // 不用 page.waitForTimeout，避免页面关闭时抛错导致进程退出
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

main().catch((e) => {
  log('致命错误:', (e && e.stack || e).toString().slice(0, 1000));
  process.exit(1);
});
