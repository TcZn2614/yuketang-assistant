# 雨课堂无头助手

>
>
> - 核心脚本（`index.js` / `login.js` / `browser.js` / `config.json` / `package.json`）全部来自 Linux 版，两个平台通用。
> - Linux 专属脚本（`start.sh` / `stop.sh` / `check-deps.sh`）保留。
> - **注意**：`config.json` 的 `apiKey` 当前为空，运行前必须填入你的 DeepSeek Key。
> - Windows 上登录：`npm run login`（默认无头+二维码，也可 `set HEADLESS=0 && npm run login` 弹窗登录）。
>
> 以下为原 Linux 版说明，其内容同样适用于本合并版。

本项目是雨课堂无头助手，支持手机 Linux 模拟终端（Termux + proot Ubuntu）、云服务器等无图形界面环境，也支持 Windows。

**核心改动**：新增二维码截图登录模式——无需图形界面、无需 VNC，脚本自动把登录二维码保存为 `qrcode.png`，用手机打开图片扫码即可。

---

## 一、文件清单：哪些能直接搬，哪些要重装

### ✅ 直接搬迁（纯文本 / 跨平台，Node.js 解释执行）

| 文件                     | 作用                                                                     |
| ---------------------- | ---------------------------------------------------------------------- |
| `index.js`             | 主程序（轮询、答题、下课返回、主页刷新）                                                   |
| `login.js`             | 二维码截图登录（Linux 版新增）                                                     |
| `browser.js`           | 浏览器路径解析，找不到指定路径自动回退到 Playwright Chromium                               |
| `config.json`          | 配置（已删除 `browserPath` Windows 路径；新增 `loginTimeoutSec` / `qrServerPort`） |
| `package.json`         | 依赖声明（仅 `playwright`）                                                   |
| `start.sh` / `stop.sh` | Linux 后台启停脚本（替代原 `.bat`）                                               |
| `check-deps.sh`        | 依赖自检脚本，检查 Chromium 缺哪些系统库                                              |
| `README.md`            | 本文档                                                                    |

### ❌ 不要搬，必须在 Linux 端重新生成

| 项目                    | 原因                                                        |
| --------------------- | --------------------------------------------------------- |
| `node_modules/`       | 含平台相关的原生模块；在 Linux 端 `npm install` 重装                     |
| `user-data/`          | Chrome 用 Windows DPAPI 加密 cookie，搬过去解不开；必须在 Linux 端重新登录生成 |
| `auth-state.json`     | 同上，登录后自动生成                                                |
| `log/` / `run.pid` | 运行产物（每次启动一个日志文件），无需搬迁                         |
| `qrcode.png`          | 登录时自动生成                                                   |
| `*.bat`               | Windows 专用，已用 `start.sh` / `stop.sh` 替代                   |

> `config.json` 里含你的 DeepSeek API Key，传输时注意安全。

---

## 二、迁移步骤（linux通用，win平台可做参考）

```bash
# 1. 建目录，把上面"直接搬迁"的 7 个文件放进去
mkdir -p /opt/yt && cd /opt/yt
# （用 scp / 文件管理器 / 终端复制工具传入文件）

# 2. 装 Node.js（以 Ubuntu/Debian 为例）
apt update && apt install -y nodejs npm

# 3. 装依赖
npm install

# 4. 下载 Playwright 的 Chromium 无头浏览器
npx playwright install chromium

# 5. 安装 Chromium 运行所需的系统库（必做，否则报 libnspr4.so 错误）
apt update
apt install -y libnspr4 libnss3 libatk1.0-0 libatk-bridge2.0-0 libcups2 \
  libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 \
  libgbm1 libasound2 libpango-1.0-0 libcairo2 libatspi2.0-0 libx11-6 libxcb1
# 或用 Playwright 一键安装（需 root）：
# npx playwright install-deps chromium

# 6. 自检所有依赖是否齐全
./check-deps.sh

# 7. 给脚本执行权限
chmod +x start.sh stop.sh check-deps.sh
```

### 方式 A：用系统自带的 Chrome（可选，跳过下载 Chromium）

编辑 `config.json`，加一行指定浏览器路径：

```json
"browserPath": "/usr/bin/google-chrome"
```

`browser.js` 会优先用这个路径，路径不存在时自动回退到 Playwright Chromium，不会因路径错误崩溃。

---

## 三、首次登录：二维码截图模式（无需图形界面）

```bash
cd /opt/yt
npm run login
```

你会看到：

```
[登录] 模式: 无头 + 二维码截图
[登录] 浏览器: Playwright 自带 Chromium
[登录] 二维码已保存: /opt/yt/qrcode.png
[登录] 截图方式: element (img[src*="qrcode" i])

>>> 请用手机打开 /opt/yt/qrcode.png 扫码登录
>>> Termux 可用命令: termux-open /opt/yt/qrcode.png
```

**怎么打开二维码图片**：脚本会同时启动一个本地 HTTP 服务（端口 `8080`，可用 `qrServerPort` 改），三种方式任选：

| 环境            | 方法                                                     |
| ------------- | ------------------------------------------------------ |
| **手机浏览器（推荐）** | 同一 WiFi 下访问 `http://<手机或服务器IP>:8080/`，页面里直接显示二维码，扫码最方便 |
| Termux 原生     | `termux-open qrcode.png`                               |
| proot Ubuntu  | 把 `qrcode.png` 移到手机共享目录，用相册打开                          |
| 云服务器          | `scp user@server:/opt/yt/qrcode.png .` 下载到本地           |
| 有图形界面         | `xdg-open qrcode.png`                                  |

> 实测：脚本能精确截到二维码图片本身（不是整页截图），尺寸约 160×160，手机可直接识别。

扫码并在手机上确认后，脚本每 2 秒自动检测登录状态，成功后自动保存登录态并退出。二维码约 90 秒过期，脚本会自动刷新并重新截图。

**自定义超时**（默认 300 秒）：

```bash
LOGIN_TIMEOUT=600 npm run login
```

**如果无头模式被验证码拦截**：改用有头模式（需图形界面或 Xvfb）：

```bash
HEADLESS=0 npm run login
```

---

## 四、启动与停止

```bash
# 后台启动（每次启动在 ./log/ 下新建一个日志文件）
./start.sh

# 查看实时日志（日志文件为 时间-序号.log，如 20261209-185012-1.log）
tail -f "$(ls -t log/*.log | head -1)"

# 停止
./stop.sh
```

**日志规则**：每次启动都在 `./log/` 下新建独立文件，文件名格式 `YYYYMMDD-HHmmss-序号.log`（如 `20261209-185012-1.log`）。同一秒内多次启动序号递增，不会覆盖旧日志。Windows 的 `start-hidden.bat` 同样生效。手动 `npm start` 也会自动建新文件。启动脚本会把本次日志文件名打印到控制台。

前台调试模式：

```bash
npm start        # Ctrl+C 停止
```

`start.sh` 会自动检查 node、node_modules、登录态，并防止重复启动；`stop.sh` 优先读 `run.pid`，找不到时按进程名查找，2 秒后仍未退出则强杀。

---

## 五、工作流程

```
主循环（每 pollMs=3 秒一次）
├─ v2 新版守卫 → 强制 goto /web?old=1（从不 reload）
├─ 下课检测（最高优先级）→ 回主页
├─ 答题页（选项+提交按钮）→ 题图交给 deepseek-flash 视觉识别 → touch 勾选 → 验证 → 提交
├─ 课堂时间线（有习题卡）→ 点开未完成习题
├─ 主页上课提示 → 点击进入课堂
└─ 主页无课程 → 每 10 秒刷新检测
```

每道题都是**一次独立的 API 请求**，不累积对话历史，不会超上下文。

---

## 六、常见问题

| 问题                                                | 解决                                                                                                        |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **`libnspr4.so: cannot open shared object file`** | Chromium 缺系统库，见下方"依赖缺失修复"，必须先 `apt install` 那一批库                                                          |
| `npm install` 报缺 Python/gyp                       | 手机 proot 里先 `apt install python3 make g++`，或直接跳过报错继续用                                                     |
| `npx playwright install chromium` 下载慢             | 用国内镜像：`PLAYWRIGHT_DOWNLOAD_HOST=https://npmmirror.com/mirrors/playwright npx playwright install chromium` |
| 登录脚本提示"未检测到登录"                                    | 检查 `qrcode.png` 是否清晰；二维码过期会自动刷新，耐心等下一张                                                                    |
| 登录后 `npm start` 报未登录                              | 确认 `user-data` 目录是在 Linux 端生成的（不能从 Windows 搬）                                                             |
| 程序跑一会儿就没了                                         | Android 杀后台，见"手机端保活"                                                                                      |
| 日志开头有 `\ufeff`                                    | 这是 Windows 下写的 BOM（记事本兼容）；Linux 不写。旧日志忽略即可                                                          |

### 依赖缺失修复（`libnspr4.so` 等）

这是**最常见的启动失败**。错误特征：

```
chrome-headless-shell: error while loading shared libraries:
libnspr4.so: cannot open shared object file: No such file or directory
```

原因：Playwright 下载的 Chromium 是编译好的 arm64/x64 二进制，但依赖系统提供 NSS、ATK、CUPS 等动态库。手机 proot / 精简 Linux 默认不带这些库。

**第一步：一次性装齐所有依赖**

```bash
apt update
apt install -y libnspr4 libnss3 libatk1.0-0 libatk-bridge2.0-0 libcups2 \
  libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 \
  libgbm1 libasound2 libpango-1.0-0 libcairo2 libatspi2.0-0 libx11-6 libxcb1
```

如果是 root 且 apt 源正常，也可以直接用 Playwright 的一键安装：

```bash
npx playwright install-deps chromium
```

**第二步：自检**

```bash
./check-deps.sh
```

它会逐个列出仍缺失的库。只要输出 `所有动态库依赖齐全` 就可以重新 `npm run login`。

**第三步：如果 apt 装不上（proot 常见）**

proot 里 apt 有时因权限/源问题失败。可选方案：

1. **换 apt 源**（在 `/etc/apt/sources.list` 里换成清华/阿里镜像），再 `apt update`
2. **用 Termux 原生包**：退出 proot，在 Termux 里 `pkg install nss nspr libx11 pango cairo`，很多库会共享
3. **跳过 headless shell，用完整 Chromium**：在 `login.js` / `index.js` 的 launch 配置里加 `channel: 'chromium'`，或装系统 Chromium 后在 `config.json` 里设 `browserPath: /usr/bin/chromium`

**验证修复**：重新运行 `npm run login`，若不再是 `libnspr4.so` 报错，而是进入"二维码已保存"，说明依赖已齐。

---

## 八、与原版的区别

| 项      | Windows 原版 (`yuketang-headless`)       | Linux 版 (`yuketang-headless-linux`)   |
| ------ | -------------------------------------- | ------------------------------------- |
| 登录     | 有头浏览器 + 手动按回车                          | 无头 + 二维码截图 + 自动检测                     |
| 启动脚本   | `start-hidden.bat` / `stop-hidden.bat` | `start.sh` / `stop.sh`                |
| 浏览器路径  | 写死本机 Chrome 路径                         | 无 Windows 路径，自动回退 Playwright Chromium |
| 日志 BOM | 写 BOM（记事本兼容）                           | 不写 BOM                                |
| 额外配置   | 无                                      | `loginTimeoutSec` / `qrServerPort`    |

答题逻辑、下课检测、主页刷新等核心代码与 Windows 版完全一致（已同步最新修复）。
