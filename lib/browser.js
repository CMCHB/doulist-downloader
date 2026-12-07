// 浏览器驱动：检索和获取下载链接需要真实浏览器（通过人机验证、使用登录状态）。
// 支持两类：Tabbit 浏览器（经 tabbit-cli，直接用其现有登录），以及 Chrome / Edge / Brave 等 Chromium 内核浏览器（经 Playwright 远程调试）。
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const T = require('./tabbit');

const ROOT = path.join(__dirname, '..');
const env = k => process.env[k] || '';
const WIN = process.platform === 'win32';

const KNOWN = [
  { id: 'chrome', name: 'Google Chrome', paths: WIN
    ? [`${env('ProgramFiles')}\\Google\\Chrome\\Application\\chrome.exe`, `${env('ProgramFiles(x86)')}\\Google\\Chrome\\Application\\chrome.exe`, `${env('LOCALAPPDATA')}\\Google\\Chrome\\Application\\chrome.exe`]
    : ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'] },
  { id: 'edge', name: 'Microsoft Edge', paths: WIN
    ? [`${env('ProgramFiles(x86)')}\\Microsoft\\Edge\\Application\\msedge.exe`, `${env('ProgramFiles')}\\Microsoft\\Edge\\Application\\msedge.exe`]
    : ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/usr/bin/microsoft-edge'] },
  { id: 'brave', name: 'Brave', paths: WIN
    ? [`${env('ProgramFiles')}\\BraveSoftware\\Brave-Browser\\Application\\brave.exe`, `${env('LOCALAPPDATA')}\\BraveSoftware\\Brave-Browser\\Application\\brave.exe`]
    : ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', '/usr/bin/brave-browser'] },
  { id: 'chromium', name: 'Chromium', paths: WIN
    ? [`${env('LOCALAPPDATA')}\\Chromium\\Application\\chrome.exe`]
    : ['/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/chromium', '/usr/bin/chromium-browser'] },
];

// 检测本机可用的浏览器，供界面下拉框使用
function detect() {
  const list = [];
  if (T.available()) list.push({ id: 'tabbit', name: 'Tabbit（直接使用 Tabbit 里已有的登录）', path: T.CLI });
  for (const b of KNOWN) {
    const p = b.paths.find(x => x && fs.existsSync(x));
    if (p) list.push({ id: b.id, name: `${b.name}（独立下载配置，首次需在弹出的窗口中登录）`, path: p });
  }
  list.push({ id: 'custom', name: '其他 Chromium 内核浏览器（手动填写程序路径）', path: '' });
  return { list, auto: list[0].id };
}

function resolve(opts) {
  const { list, auto } = detect();
  let id = opts.browser && opts.browser !== 'auto' ? opts.browser : auto;
  if (id === 'custom') {
    const p = (opts.browserPath || '').trim().replace(/^"|"$/g, '');
    if (!p || !fs.existsSync(p)) throw new Error('请填写有效的浏览器程序路径，例如 C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
    return { id: 'custom', path: p };
  }
  const b = list.find(x => x.id === id);
  if (!b) throw new Error(`本机没有找到所选浏览器（${id}），请换一个或选择“其他”并填写路径`);
  return b;
}

// ---------- Tabbit ----------
function tabbitDriver() {
  return {
    kind: 'tabbit', label: 'Tabbit',
    exec: (task, code, arg, timeout) => T.exec(task, code, arg, timeout),
    finish: task => T.finish(task),
    async openForLogin(url) {
      await T.exec('豆列下载器-登录', 'await page.goto(ARG, { waitUntil: "domcontentloaded", timeout: 60000 }); return true;', url, 90000);
      // 不关闭该页面，留给用户登录
    },
    loginHint: site => `${site} 在 Tabbit 浏览器中未登录。已在 Tabbit 中打开该站点，请登录后再点“开始下载”。`,
  };
}

// ---------- Chromium 系（Playwright 经远程调试端口连接） ----------
function portFree(port) {
  return new Promise(r => { const s = net.createServer().once('error', () => r(false)).once('listening', () => s.close(() => r(true))).listen(port, '127.0.0.1'); });
}

function chromiumDriver(b) {
  const { chromium } = require('playwright-core');
  const key = b.id === 'custom' ? 'custom-' + Buffer.from(b.path).toString('hex').slice(-8) : b.id;
  const profile = path.join(ROOT, 'browser-profile', key);
  const port = 9300 + ([...key].reduce((a, c) => a + c.charCodeAt(0), 0) % 500);
  const pages = new Map();
  let browser = null, ctx = null;

  async function ensure() {
    if (browser && browser.isConnected()) return;
    const connect = () => chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 5000 });
    try { browser = await connect(); }
    catch {
      if (!(await portFree(port))) throw new Error(`端口 ${port} 被占用，无法启动浏览器`);
      fs.mkdirSync(profile, { recursive: true });
      spawn(b.path, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { detached: true, stdio: 'ignore' }).unref();
      let err;
      for (let i = 0; i < 40; i++) {
        await new Promise(r => setTimeout(r, 500));
        try { browser = await connect(); err = null; break; } catch (e) { err = e; }
      }
      if (err) throw new Error(`无法连接到 ${b.path}：${err.message}`);
    }
    ctx = browser.contexts()[0] || await browser.newContext();
    browser.on('disconnected', () => { browser = null; ctx = null; pages.clear(); });
  }

  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

  return {
    kind: 'chromium', label: b.name || b.path,
    async exec(task, code, arg, timeout = 170000) {
      await ensure();
      let p = pages.get(task);
      if (!p || p.isClosed()) { p = await ctx.newPage(); pages.set(task, p); }
      const fn = new AsyncFunction('page', 'context', 'ARG', code);
      let timer;
      return Promise.race([
        fn(p, ctx, arg),
        new Promise((_, rej) => (timer = setTimeout(() => rej(new Error('浏览器操作超时')), timeout))),
      ]).finally(() => clearTimeout(timer));
    },
    async finish(task) {
      const p = pages.get(task); pages.delete(task);
      if (p) await p.close().catch(() => {});
    },
    async openForLogin(url) {
      await ensure();
      const p = await ctx.newPage();
      await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
      await p.bringToFront().catch(() => {});
    },
    loginHint: site => `${site} 在下载用的浏览器（${b.name || b.path}）中未登录。已在该浏览器窗口打开站点，请登录后再点“开始下载”。这个浏览器窗口使用独立配置，登录一次即可长期使用。`,
  };
}

const cache = new Map();
function getDriver(opts) {
  const b = resolve(opts);
  const key = b.id + '|' + b.path;
  if (!cache.has(key)) cache.set(key, b.id === 'tabbit' ? tabbitDriver() : chromiumDriver(b));
  return cache.get(key);
}

module.exports = { detect, getDriver };
