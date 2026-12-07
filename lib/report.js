// 生成下载统计报告（HTML + CSV），保存在豆列文件夹中
const fs = require('fs');
const path = require('path');

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtSize = b => b >= 1073741824 ? (b / 1073741824).toFixed(2) + ' GB' : (b / 1048576).toFixed(1) + ' MB';
const fmtTime = s => s >= 3600 ? `${Math.floor(s / 3600)} 小时 ${Math.floor(s % 3600 / 60)} 分` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`;

const matchedStatuses = new Set(['可下载', '仅有书目', '无所选格式', '格式待核实']);
const searchStatus = b => b.searchStatus || (b.files.length ? '可下载' : '未检索');
function downloadStatus(b) {
  if (!b.files.length) return '未下载';
  if (b.files.every(f => f.status === '成功')) return '成功';
  if (b.files.some(f => f.status === '成功')) return '部分成功';
  if (b.files.some(f => f.status === '失败')) return '失败';
  if (b.files.some(f => f.status === '已取消')) return '已取消';
  return '未下载';
}

function webUrl(value) {
  try {
    const u = new URL(value);
    return ['http:', 'https:'].includes(u.protocol) ? u.href : '';
  } catch { return ''; }
}

function writeReport({ dir, title, url, site, format, books, deleted, files, seconds, cancelled }) {
  const bySearch = {};
  const byDownload = {};
  const byMatch = {};
  for (const b of books) {
    const search = searchStatus(b);
    const download = downloadStatus(b);
    bySearch[search] = (bySearch[search] || 0) + 1;
    byDownload[download] = (byDownload[download] || 0) + 1;
    if (b.files.length && b.match) byMatch[b.match] = (byMatch[b.match] || 0) + 1;
  }
  const stats = {
    items: books.length + deleted.length, books: books.length, deleted: deleted.length,
    found: books.filter(b => matchedStatuses.has(searchStatus(b))).length,
    downloadable: bySearch['可下载'] || 0, notFound: bySearch['未找到'] || 0,
    okBooks: byDownload['成功'] || 0, partBooks: byDownload['部分成功'] || 0, failBooks: byDownload['失败'] || 0,
    okFiles: files.filter(f => f.status === '成功').length, failFiles: files.filter(f => f.status === '失败').length,
    bytes: files.filter(f => f.status === '成功').reduce((a, f) => a + f.bytes, 0), seconds, byMatch, bySearch
  };

  const rows = books.map(b => {
    const st = downloadStatus(b);
    const search = searchStatus(b);
    const cls = { 成功: 'ok', 部分成功: 'warn', 失败: 'bad' }[st] || 'none';
    const detail = webUrl(b.detailUrl);
    const douban = webUrl(b.url);
    const pk = b.picks || [];
    const m = pk.length ? `${esc(pk[0].t)}<div class="sub">${esc(pk[0].p || '—')} · ${esc(pk[0].y || '—')}${pk.length > 1 ? ` · 共 ${pk.length} 卷` : ''}</div>` : '';
    const fl = b.files.map(f => `<div class="${f.status === '成功' ? '' : 'err'}">${esc(f.name)}${f.status !== '成功' ? ` —— ${esc(f.status)}：${esc(f.note || '')}` : ''}</div>`).join('');
    const result = `${esc(search)}${b.searchNote ? `<div class="sub">${esc(b.searchNote)}</div>` : ''}${detail ? `<div><a href="${esc(detail)}" target="_blank" rel="noopener">查看书目详情</a></div>` : ''}`;
    return `<tr data-search="${esc(search)}" data-download="${esc(st)}"><td>${b.no}</td><td>${douban ? `<a href="${esc(douban)}" target="_blank" rel="noopener">${esc(b.title)}</a>` : esc(b.title)}<div class="sub">${esc([b.au, b.pub, b.year].filter(Boolean).join(' · '))}</div></td><td>${result}</td><td>${m}</td><td>${esc(b.files.length ? b.match : '')}</td><td class="files">${fl}</td><td><span class="tag ${cls}">${st}</span></td></tr>`;
  }).join('\n');

  const card = (n, l, c = '') => `<div class="card ${c}"><div class="n">${n}</div><div class="l">${l}</div></div>`;
  const filters = (group, counts) => Object.keys(counts).map(s => `<button data-group="${group}" data-f="${esc(s)}">${esc(s)}</button>`).join('');
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>下载报告 - ${esc(title)}</title><style>
:root{--bg:#f7f7f5;--fg:#1f2328;--muted:#6b7280;--card:#fff;--line:#e5e7eb;--ok:#15803d;--warn:#b45309;--bad:#b91c1c;--none:#6b7280}
@media (prefers-color-scheme:dark){:root{--bg:#16181d;--fg:#e6e6e6;--muted:#9aa0a6;--card:#1f232a;--line:#30353d;--ok:#4ade80;--warn:#fbbf24;--bad:#f87171;--none:#9aa0a6}}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.6 system-ui,"Microsoft YaHei",sans-serif}
.wrap{max-width:1200px;margin:0 auto;padding:24px 16px}h1{font-size:22px;margin:0 0 4px}.meta{color:var(--muted);margin-bottom:18px;word-break:break-all}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px;margin-bottom:18px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 14px}.card .n{font-size:24px;font-weight:600}.card .l{color:var(--muted);font-size:12px}
.card.ok .n{color:var(--ok)}.card.bad .n{color:var(--bad)}.card.warn .n{color:var(--warn)}
h2{font-size:16px;margin:22px 0 8px}.filter{margin:8px 0}.filter button{border:1px solid var(--line);background:var(--card);color:var(--fg);border-radius:6px;padding:3px 10px;margin-right:6px;cursor:pointer}
.filter button.on{border-color:var(--fg)}
.tbl{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:10px}table{border-collapse:collapse;width:100%;min-width:900px}
th,td{border-bottom:1px solid var(--line);padding:8px 10px;text-align:left;vertical-align:top}th{font-weight:600;font-size:13px;color:var(--muted)}
.sub{color:var(--muted);font-size:12px}.files{font-size:12px;word-break:break-all;max-width:360px}.err{color:var(--bad)}a{color:inherit}
.tag{font-size:12px;padding:1px 8px;border-radius:99px;border:1px solid currentColor;white-space:nowrap}.tag.ok{color:var(--ok)}.tag.warn{color:var(--warn)}.tag.bad{color:var(--bad)}.tag.none{color:var(--none)}
ul{margin:4px 0;padding-left:20px}</style></head><body><div class="wrap">
<h1>${esc(title)}</h1>
<div class="meta">豆列：<a href="${esc(url)}" target="_blank">${esc(url)}</a><br>站点：${esc(site)} · 格式：${esc(format.toUpperCase())} · 生成时间：${new Date().toLocaleString('zh-CN')} · 用时：${fmtTime(seconds)}${cancelled ? ' · <b>任务被中途停止</b>' : ''}<br>保存位置：${esc(dir)}</div>
<div class="cards">
${card(stats.items, '豆列条目')}${card(stats.books, '有效图书')}${card(stats.found, '匹配到书目', 'ok')}${card(stats.downloadable, '有下载链接的匹配书目', 'ok')}${card(stats.notFound, '检索无结果')}
${['检索失败', '版本未匹配', '未检索'].filter(s => bySearch[s]).map(s => card(bySearch[s], s, 'warn')).join('')}
${card(stats.okBooks, '整本下载成功', 'ok')}${card(stats.partBooks, '部分卷成功', stats.partBooks ? 'warn' : '')}${card(stats.failBooks, '下载失败', stats.failBooks ? 'bad' : '')}
${card(stats.okFiles, '成功文件数', 'ok')}${card(fmtSize(stats.bytes), '总大小')}${card(stats.deleted, '豆列已删除条目')}
</div>
<h2>版本匹配情况</h2><ul>${Object.entries(byMatch).map(([k, v]) => `<li>${esc(k)}：${v} 本</li>`).join('') || '<li>无</li>'}</ul>
${deleted.length ? `<h2>豆列中已删除 / 不可见的条目</h2><ul>${deleted.map(d => `<li>第 ${d.no} 条${d.note ? '：' + esc(d.note) : ''}</li>`).join('')}</ul>` : ''}
<h2>逐本明细</h2>
<div class="filter"><button class="on" data-f="">全部</button>${filters('search', bySearch)}${filters('download', byDownload)}</div>
<div class="tbl"><table><thead><tr><th>序号</th><th>豆列书目（作者 · 出版社 · 年份）</th><th>检索结果</th><th>选用的条目</th><th>版本匹配</th><th>文件</th><th>下载状态</th></tr></thead><tbody>
${rows}
</tbody></table></div></div>
<script>document.querySelectorAll('.filter button').forEach(b=>b.onclick=()=>{document.querySelectorAll('.filter button').forEach(x=>x.classList.toggle('on',x===b));const f=b.dataset.f;document.querySelectorAll('tbody tr').forEach(r=>r.style.display=!f||r.dataset[b.dataset.group]===f?'':'none')});</script>
</body></html>`;

  const csvCell = s => `"${String(s ?? '').replace(/"/g, '""')}"`;
  const csv = '﻿' + [['序号', '豆列书名', '作者', '出版社', '出版年', '选用条目', '条目出版社', '条目年份', '版本匹配', '文件名', '下载状态', '下载说明', '检索结果', '详情页', '检索说明']]
    .concat(books.flatMap(b => (b.files.length ? b.files : [null]).map(f => [
      b.no, b.title, b.au, b.pub, b.year, f?.it.t, f?.it.p, f?.it.y, f ? b.match : '', f?.name,
      f?.status || '未下载', f?.note, searchStatus(b), webUrl(b.detailUrl), b.searchNote
    ])))
    .map(r => r.map(csvCell).join(',')).join('\r\n');

  const htmlPath = path.join(dir, '下载报告.html');
  fs.writeFileSync(htmlPath, html, 'utf8');
  fs.writeFileSync(path.join(dir, '下载报告.csv'), csv, 'utf8');
  return { htmlPath, html, stats, dir };
}

module.exports = { writeReport };
