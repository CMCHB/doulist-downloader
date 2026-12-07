// 豆列下载器：本地网页服务（仅监听 127.0.0.1）
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFile } = require('child_process');
const { Job } = require('./lib/job');
const { detect, getDriver } = require('./lib/browser');

const PORT = +process.env.PORT || 8765;
const PUB = path.join(__dirname, 'public');
const DEFAULT_DIR = path.join(os.homedir(), 'Downloads', '豆列下载');

let job = null, lastReport = null;
const logs = [];
const clients = new Set();

function broadcast(type, data) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) c.write(msg);
}

function body(req) {
  return new Promise(r => { let s = ''; req.on('data', d => (s += d)); req.on('end', () => { try { r(JSON.parse(s || '{}')); } catch { r({}); } }); });
}

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function pickFolder(initial) {
  return new Promise(resolve => {
    const ps = `Add-Type -AssemblyName System.Windows.Forms; [Console]::OutputEncoding=[Text.Encoding]::UTF8;
$o=New-Object System.Windows.Forms.Form -Property @{TopMost=$true}; $f=New-Object System.Windows.Forms.FolderBrowserDialog;
$f.Description='选择下载保存位置'; $f.SelectedPath=$env:INIT_DIR; if($f.ShowDialog($o) -eq 'OK'){ $f.SelectedPath }`;
    execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], { env: { ...process.env, INIT_DIR: initial || DEFAULT_DIR }, windowsHide: false }, (e, out) => resolve((out || '').trim()));
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  try {
    if (u.pathname === '/' || u.pathname === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(fs.readFileSync(path.join(PUB, 'index.html')));
    }
    if (u.pathname === '/api/state') {
      return json(res, 200, { running: !!job, state: job?.state || null, logs: logs.slice(-300), defaultDir: DEFAULT_DIR, hasReport: !!lastReport, report: lastReport && { stats: lastReport.stats, dir: lastReport.dir } });
    }
    if (u.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write('retry: 3000\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (u.pathname === '/api/start' && req.method === 'POST') {
      if (job) return json(res, 409, { error: '已有任务在运行' });
      const o = await body(req);
      if (!/douban\.com\/doulist\/\d+/.test(o.url || '')) return json(res, 400, { error: '请填写豆瓣豆列网址，例如 https://www.douban.com/doulist/24588/' });
      o.outDir = (o.outDir || '').trim() || DEFAULT_DIR;
      try { o.driver = getDriver(o); } catch (e) { return json(res, 400, { error: e.message }); }
      lastReport = null;
      logs.length = 0;
      job = new Job(o);
      job.on('log', m => { logs.push(m); if (logs.length > 2000) logs.shift(); broadcast('log', m); });
      job.on('progress', s => broadcast('progress', s));
      json(res, 200, { ok: true });
      job.run().then(rep => {
        lastReport = rep;
        broadcast('done', { stats: rep.stats, dir: rep.dir });
      }).catch(e => {
        const m = `[${new Date().toLocaleTimeString()}] 出错：${e.message}`;
        logs.push(m); broadcast('log', m); broadcast('failed', { error: e.message });
      }).finally(() => { job = null; });
      return;
    }
    if (u.pathname === '/api/stop' && req.method === 'POST') {
      if (job) job.cancel();
      return json(res, 200, { ok: true });
    }
    if (u.pathname === '/api/browsers') {
      return json(res, 200, detect());
    }
    if (u.pathname === '/api/open-login' && req.method === 'POST') {
      const o = await body(req);
      const site = (o.site || 'https://z-lib.sk').trim().replace(/\/+$/, '').replace(/^(?!https?:\/\/)/, 'https://');
      try { await getDriver(o).openForLogin(site + '/'); return json(res, 200, { ok: true }); }
      catch (e) { return json(res, 400, { error: e.message }); }
    }
    if (u.pathname === '/api/pick-folder') {
      return json(res, 200, { path: await pickFolder(u.searchParams.get('init')) });
    }
    if (u.pathname === '/api/open-folder') {
      if (lastReport) spawn('explorer.exe', [lastReport.dir], { detached: true });
      return json(res, 200, { ok: true });
    }
    if (u.pathname === '/report') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(lastReport ? lastReport.html : '<p style="font-family:sans-serif;color:#888">还没有报告</p>');
    }
    res.writeHead(404); res.end('not found');
  } catch (e) {
    json(res, 500, { error: e.message });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${PORT}/`;
  console.log('豆列下载器已启动：' + url + '\n关闭此窗口即可退出。');
  if (!process.env.NO_OPEN) spawn('cmd', ['/c', 'start', '', url], { detached: true, windowsHide: true });
});
