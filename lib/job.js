// 一次豆列下载任务：读取豆列 → 在 Z-Library 检索 → 挑选版本 → 下载并校验 → 生成报告
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { EventEmitter } = require('events');
// 浏览器驱动由调用方通过 opts.driver 传入（见 browser.js）
const { pickForBook } = require('./pick');
const { SEARCH_CODE } = require('./search');
const { DETAIL_CODE } = require('./detail');
const { writeReport } = require('./report');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const FORMATS = { pdf: 'PDF', epub: 'EPUB', mobi: 'MOBI', azw3: 'AZW3', djvu: 'DJVU', fb2: 'FB2', txt: 'TXT', any: '' };
const TASK_DOUBAN = '豆列下载器-豆瓣', TASK_SEARCH = '豆列下载器-检索', TASK_DL = k => '豆列下载器-下载' + k;

const safeName = s => (s || '').replace(/[\\/:*?"<>|\r\n\t]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) || '未命名豆列';
const fileSafe = s => (s || '').replace(/[：:]/g, '-').replace(/[\\/*?"<>|\r\n\t]/g, '').replace(/\s+/g, '');
const pubSafe = s => fileSafe((s || '').replace(/^.*[：:]/, '')); // "南京：译林出版社" 只保留出版社名

// ---------- 浏览器端脚本 ----------
async function readDoulist(page, arg) {
  const input = new URL(arg.url);
  const match = input.pathname.match(/^\/doulist\/(\d+)\/?$/);
  if (!/(^|\.)douban\.com$/i.test(input.hostname) || !match) throw new Error('不是有效的豆瓣豆列网址');
  const base = '/doulist/' + match[1] + '/';
  const first = await page.goto(input.origin + base, { waitUntil: 'domcontentloaded', timeout: 60000 });
  if (first && !first.ok()) throw new Error('读取豆列失败，HTTP ' + first.status());
  const title = (await page.title()).trim();
  const items = [];
  for (let start = 0; start < 5000; start += 25) {
    const result = await page.evaluate(async ({ base, start }) => {
      const res = await fetch(base + '?start=' + start + '&sort=seq&playable=0&sub_type=');
      if (!res.ok) throw new Error('读取豆列失败，HTTP ' + res.status());
      if (new URL(res.url).pathname.replace(/\/$/, '') !== base.replace(/\/$/, '')) {
        throw new Error('豆列页面发生跳转，请在所选浏览器中确认豆列可以访问。');
      }
      const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
      const rows = [...doc.querySelectorAll('.doulist-item')].map(el => {
        const link = el.querySelector('.title a');
        const metadata = el.querySelector('.abstract');
        if (metadata) metadata.querySelectorAll('br').forEach(br => br.replaceWith(' '));
        return {
          t: link?.textContent.trim() || null,
          u: link ? new URL(link.getAttribute('href'), res.url).href : null,
          a: (metadata?.textContent || '').replace(/\s+/g, ' ').trim(),
          c: (el.querySelector('.comment')?.textContent || '').trim().slice(0, 120)
        };
      });
      if (!rows.length && !doc.querySelector('.doulist-filter,.doulist-about,.paginator') &&
          !/(?:这个豆列还没有|暂无条目|豆列中还没有)/.test(doc.body?.textContent || '')) {
        throw new Error('没有读到豆列条目，请确认豆列的访问权限或验证提示。');
      }
      return { rows, next: !!doc.querySelector('.paginator .next a, link[rel="next"]'),
        hasPager: !!doc.querySelector('.paginator') };
    }, { base, start });
    items.push(...result.rows);
    if (!result.rows.length || (!result.next && (result.hasPager || result.rows.length < 25))) break;
    await page.waitForTimeout(500);
  }
  return { title, items };
}
const DOUBAN_CODE = 'return (' + readDoulist.toString() + ')(page, ARG);';

// 打开 /dl/ 链接，拦截跳往其他域名的请求，拿到带签名的真实下载地址（不让浏览器自己下载）
const CAPTURE_CODE = `
const host = new URL(ARG.site).host;
const p = await context.newPage();
const cdp = await context.newCDPSession(p);
await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
let resolve; const got = new Promise(r => { resolve = r; setTimeout(() => r(null), 25000); });
cdp.on('Fetch.requestPaused', async e => {
  try {
    const h = new URL(e.request.url).host;
    if (h !== host && e.resourceType === 'Document') { resolve(e.request.url); await cdp.send('Fetch.failRequest', { requestId: e.requestId, errorReason: 'Aborted' }); }
    else await cdp.send('Fetch.continueRequest', { requestId: e.requestId });
  } catch {}
});
p.goto(ARG.site + ARG.dl, { waitUntil: 'commit', timeout: 25000 }).catch(() => {});
const url = await got;
let note = '';
if (!url) { try { note = (await p.evaluate(() => document.body.innerText)).replace(/\\s+/g, ' ').slice(0, 200); } catch {} }
await cdp.detach().catch(() => {}); await p.close().catch(() => {});
return { url, note };`;

// ---------- 下载与校验 ----------
function fetchTo(url, dest, start, redirects = 0) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http;
    const headers = { 'User-Agent': UA };
    if (start > 0) headers.Range = `bytes=${start}-`;
    const req = mod.get(url, { headers, timeout: 90000 }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (redirects > 6) return reject(new Error('重定向过多'));
        return resolve(fetchTo(new URL(res.headers.location, url).href, dest, start, redirects + 1));
      }
      if (res.statusCode === 416) { res.resume(); return resolve({ status: 416 }); }
      if (res.statusCode !== 200 && res.statusCode !== 206) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      let total = null;
      if (res.statusCode === 206) { const m = (res.headers['content-range'] || '').match(/\/(\d+)/); if (m) total = +m[1]; }
      else if (res.headers['content-length']) total = +res.headers['content-length'];
      const ws = fs.createWriteStream(dest, { flags: res.statusCode === 206 && start > 0 ? 'a' : 'w' });
      res.pipe(ws);
      res.on('aborted', () => ws.end());
      res.on('error', () => ws.end());
      ws.on('finish', () => resolve({ status: res.statusCode, total, ctype: res.headers['content-type'] || '' }));
      ws.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('连接超时')));
    req.on('error', reject);
  });
}

function checkMagic(file, ext) {
  const fd = fs.openSync(file, 'r');
  const size = fs.fstatSync(fd).size;
  const head = Buffer.alloc(Math.min(size, 80));
  fs.readSync(fd, head, 0, head.length, 0);
  const tailLen = Math.min(size, 65536);
  const tail = Buffer.alloc(tailLen);
  fs.readSync(fd, tail, 0, tailLen, size - tailLen);
  fs.closeSync(fd);
  const h = head.toString('latin1');
  if (/^\s*<(!doctype|html)/i.test(h)) return { ok: false, reason: '服务器返回的是网页而不是文件（可能已达每日下载上限）' };
  switch (ext) {
    case 'pdf': return h.startsWith('%PDF') ? { ok: true, eof: tail.toString('latin1').includes('%%EOF') } : { ok: false, reason: '不是有效的 PDF' };
    case 'epub': return h.startsWith('PK') ? { ok: true, eof: true } : { ok: false, reason: '不是有效的 EPUB' };
    case 'mobi': case 'azw3': case 'azw': return h.slice(60, 68) === 'BOOKMOBI' ? { ok: true, eof: true } : { ok: false, reason: '不是有效的 MOBI/AZW3' };
    case 'djvu': return h.startsWith('AT&T') ? { ok: true, eof: true } : { ok: false, reason: '不是有效的 DJVU' };
    default: return { ok: size > 0, eof: true, reason: '文件为空' };
  }
}

const sizeMB = s => { const v = parseFloat(s) || 0; return /GB/i.test(s) ? v * 1024 : /KB/i.test(s) ? v / 1024 : v; };

class Job extends EventEmitter {
  constructor(opts) {
    super();
    this.opts = opts;
    this.cancelled = false;
    this.state = { phase: '准备', done: 0, total: 0 };
  }
  log(msg) { this.emit('log', `[${new Date().toLocaleTimeString()}] ${msg}`); }
  progress(phase, done, total) { this.state = { phase, done, total }; this.emit('progress', this.state); }
  cancel() { this.cancelled = true; this.log('正在停止……'); }

  async run() {
    const t0 = Date.now();
    const o = this.opts;
    const site = (o.site || 'https://z-lib.sk').trim().replace(/\/+$/, '').replace(/^(?!https?:\/\/)/, 'https://');
    const fmt = FORMATS.hasOwnProperty(o.format) ? o.format : 'pdf';
    const workers = Math.max(1, Math.min(4, +o.concurrency || 3));
    this.drv = o.driver;
    if (!this.drv) throw new Error('没有可用的浏览器驱动');
    this.log('使用浏览器：' + this.drv.label);

    // 1. 读取豆列
    this.progress('读取豆列', 0, 1);
    this.log('读取豆列：' + o.url);
    let dl;
    try {
      dl = await this.drv.exec(TASK_DOUBAN, DOUBAN_CODE, { url: o.url });
    } finally {
      await this.drv.finish(TASK_DOUBAN);
    }
    const title = dl.title || '未命名豆列';
    const books = [], deleted = [];
    dl.items.forEach((it, i) => {
      if (!it.t) { deleted.push({ no: i + 1, note: it.c }); return; }
      const f = k => ((it.a || '').match(new RegExp(k + ': (.*?)(?= 作者:| 出版社:| 出版年:| 译者:| 原作名:|$)')) || [])[1]?.trim() || '';
      const au = f('作者').split('/')[0].replace(/[\[\(（【〔［].*?[\]\)）】〕］]/g, '').replace(/\s*著$/, '').trim();
      const clean = it.t.replace(/[（(].*?[)）]/g, '').replace(/[《》“”]/g, '').trim() || it.t;
      const cjk = /[一-鿿]/.test(clean);
      const auKey = cjk ? au.slice(0, 8) : (au.split(/[ ,]/).filter(Boolean).slice(-1)[0] || '');
      const qs = [...new Set([(clean + ' ' + auKey).trim(), clean])];
      books.push({ k: 'b' + (i + 1), no: i + 1, title: it.t, url: it.u, au, pub: f('出版社'), year: f('出版年'), qs });
    });
    if (o.limit) books.splice(+o.limit); // 仅供测试：只处理前 N 本
    this.log(`豆列《${title}》共 ${dl.items.length} 条，有效图书 ${books.length} 本，已删除/不可见 ${deleted.length} 条`);

    const dir = path.join(o.outDir, safeName(title));
    fs.mkdirSync(dir, { recursive: true });
    this.log('保存到：' + dir);

    // 搜索页本身可以区分公开书目、登录提示与访问失败。
    let blockReason = '';
    let searched = 0;
    const options = { format: fmt, wholeSet: o.wholeSet !== false };
    try {
      for (const b of books) {
        if (this.cancelled || blockReason) {
          b.picks = [];
          b.searchStatus = '未检索';
          b.searchNote = blockReason || '任务已停止';
          continue;
        }
        this.progress('检索图书', searched, books.length);
        let result;
        try {
          const response = await this.drv.exec(TASK_SEARCH, SEARCH_CODE, {
            site, ext: FORMATS[fmt], L: [{ k: b.k, qs: b.qs }]
          });
          result = response?.[b.k];
          if (!Array.isArray(result?.items)) throw new Error('浏览器未返回可识别的检索结果');
        } catch (e) {
          result = { items: [], error: e.message || String(e) };
        }
        if (result.blocked) {
          blockReason = (result.error || '站点要求登录、验证或稍后重试') + ' 后续书目尚未检索。';
        }
        let selected = pickForBook(b, result.items, options);
        const notes = result.error ? [result.error] : [];
        if (!blockReason) {
          for (const item of selected.detailCandidates.slice(0, 3)) {
            if (this.cancelled) break;
            try {
              const detail = await this.drv.exec(TASK_SEARCH, DETAIL_CODE, { site, item, format: fmt }, 40000);
              if (detail.note && !notes.includes(detail.note)) notes.push(detail.note);
              if (detail.x) item.x = detail.x;
              if (detail.dl) item.dl = detail.dl;
              selected = pickForBook(b, result.items, options);
              if (selected.picks.length) break;
            } catch (e) {
              notes.push('详情页未能读取：' + e.message);
            }
          }
        }
        b.picks = selected.picks;
        b.score = selected.score;
        b.match = selected.match;
        b.searchStatus = selected.searchStatus;
        const item = selected.matchedItem;
        const link = (selected.picks[0] || item)?.h;
        if (link) b.detailUrl = new URL(link, site).href;
        if (result.error && !item) b.searchStatus = '检索失败';
        b.searchNote = notes.join('；');
        searched++;
        this.progress('检索图书', searched, books.length);
        this.log('[' + searched + '/' + books.length + '] 《' + b.title + '》' + b.searchStatus +
          (b.searchNote ? '：' + b.searchNote : ''));
        if (blockReason) this.log(blockReason);
      }
    } finally {
      if (books.length) await this.drv.finish(TASK_SEARCH);
    }

    const files = [], byDl = new Map();
    for (const b of books) {
      b.files = [];
      b.picks.forEach((it, j) => {
        const ext = it.x || (fmt === 'any' ? 'bin' : fmt);
        const name = (String(b.no).padStart(3, '0') + (b.picks.length > 1 ? '-' + (j + 1) : '') + '_' + fileSafe(it.t) + '_' + pubSafe(it.p) + '_' + (it.y || '')).slice(0, 110) + '.' + ext;
        const f = { book: b, it, ext, name, dest: path.join(dir, name), status: '待下载', bytes: 0 };
        b.files.push(f);
        if (byDl.has(it.dl)) byDl.get(it.dl).dups.push(f);
        else { f.dups = []; byDl.set(it.dl, f); files.push(f); }
      });
    }
    const found = books.filter(b => ['可下载', '仅有书目', '无所选格式', '格式待核实'].includes(b.searchStatus)).length;
    const ready = books.filter(b => b.picks.length).length;
    const totalMB = files.reduce((a, f) => a + sizeMB(f.it.s), 0);
    this.log(`匹配到 ${found}/${books.length} 本，可下载 ${ready} 本，需下载 ${files.length} 个文件，约 ${(totalMB / 1024).toFixed(2)} GB`);

    // 5. 下载
    let done = 0;
    const queue = files.slice();
    const worker = async k => {
      const task = TASK_DL(k);
      for (let f; (f = queue.shift());) {
        if (this.cancelled) { f.status = '已取消'; continue; }
        await this.downloadOne(f, site, task);
        for (const d of f.dups) {
          if (f.status === '成功') { fs.copyFileSync(f.dest, d.dest); d.status = '成功'; d.bytes = f.bytes; d.note = '与其他条目为同一文件，已复制'; }
          else { d.status = f.status; d.note = f.note; }
        }
        done++;
        this.progress('下载文件', done, files.length);
      }
      await this.drv.finish(task);
    };
    this.progress('下载文件', 0, files.length);
    await Promise.all(Array.from({ length: workers }, (_, k) => worker(k)));

    // 6. 报告
    const report = writeReport({ dir, title, url: o.url, site, format: fmt, books, deleted, files, seconds: Math.round((Date.now() - t0) / 1000), cancelled: this.cancelled });
    this.progress(this.cancelled ? '已停止' : '完成', files.length, files.length);
    this.log(`完成：成功 ${report.stats.okFiles} 个文件，失败 ${report.stats.failFiles} 个。报告已保存：${report.htmlPath}`);
    return report;
  }

  async downloadOne(f, site, task) {
    if (fs.existsSync(f.dest) && checkMagic(f.dest, f.ext).ok) {
      f.status = '成功'; f.bytes = fs.statSync(f.dest).size; f.note = '文件已存在，跳过';
      this.log('已存在，跳过：' + f.name);
      return;
    }
    const part = f.dest + '.part';
    let last = '';
    for (let attempt = 1; attempt <= 5 && !this.cancelled; attempt++) {
      let cap;
      try { cap = await this.drv.exec(task, CAPTURE_CODE, { site, dl: f.it.dl }, 60000); }
      catch (e) { last = '获取下载链接出错：' + e.message; continue; }
      if (!cap.url) { last = '未获得下载链接' + (cap.note ? '：' + cap.note : '（可能已达每日下载上限）'); if (/limit|上限|次数/i.test(cap.note || '')) break; continue; }
      const start = fs.existsSync(part) ? fs.statSync(part).size : 0;
      let r;
      try { r = await fetchTo(cap.url, part, start); }
      catch (e) { last = '下载中断：' + e.message; continue; }
      const size = fs.existsSync(part) ? fs.statSync(part).size : 0;
      if (r.total && size < r.total) { last = `下载不完整（${size}/${r.total}）`; continue; }
      const mg = checkMagic(part, f.ext);
      if (!mg.ok) { last = mg.reason; fs.rmSync(part, { force: true }); continue; }
      if (!r.total && !mg.eof && r.status !== 416) { last = '无法确认文件完整'; continue; }
      fs.renameSync(part, f.dest);
      f.status = '成功'; f.bytes = size;
      this.log(`✔ ${f.name}（${(size / 1048576).toFixed(1)} MB）`);
      return;
    }
    f.status = this.cancelled ? '已取消' : '失败';
    f.note = last;
    this.log(`✘ ${f.name}：${last}`);
  }
}

module.exports = { Job, FORMATS };
