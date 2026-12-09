'use strict';

/**
 * 浏览器启动参数解析：优先使用 config.browserPath 指定的本机浏览器，
 * 找不到时自动回退到 Playwright 自带的 Chromium。
 */
const fs = require('fs');

function resolveBrowserOptions(config, overrides) {
  const opts = Object.assign({}, overrides || {});
  const p = config.browserPath;
  if (p && typeof p === 'string' && p.trim()) {
    const candidate = p.trim();
    if (fs.existsSync(candidate)) {
      opts.executablePath = candidate;
      return { options: opts, source: candidate, fallback: false };
    }
    return {
      options: opts,
      source: 'Playwright 自带 Chromium',
      fallback: true,
      warning: '配置的浏览器路径不存在：' + candidate + '，已回退到 Playwright Chromium'
    };
  }
  return { options: opts, source: 'Playwright 自带 Chromium', fallback: false };
}

module.exports = { resolveBrowserOptions };
