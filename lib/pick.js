// 按书名、作者、出版社、出版年给检索结果打分，挑出最接近豆瓣所列版本的条目；多卷书可整套挑出
const norm = s => (s || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
const stripSeries = s => (s || '').replace(/^\s*[\[【［〔].*?[\]】］〕]\s*/, '').replace(/[【［].*?[】］]\s*$/, '');
const VOLRE = /[（(\s]*(第?\s*[一二三四五六七八九十\d]+\s*[卷册部集辑]|[上中下]\s*[卷册部]?|vol\.?\s*\d+|volume\s*\d+|[ⅠⅡⅢⅣⅤ]+)\s*[)）]?\s*$/i;
const baseTitle = t => norm(stripSeries(t).replace(VOLRE, '').replace(/[（(].*?[)）]/g, ''));
const hasVol = t => VOLRE.test(stripSeries(t).trim());
const SETRE = /上下|上中下|全\s*[\d一二三四五六七八九十]+\s*[册卷]|共\s*[\d一二三四五六七八九十]+\s*[册卷]|[\d一二三四五六七八九十]+\s*卷本|全集|文集|选集/;
const BAD = /导读|研究|解读|评传|赏析|指南|简写本|缩写本|英语学习|阶梯阅读|床头灯|英汉对照|中英对照|中文导读|introduction to|companion|study of|criticism|reader'?s guide/i;
const pubKey = s => norm((s || '').replace(/^.*[：:]/, '')).replace(/出版社|出版集团|出版公司|有限责任公司|有限公司|书局|publishing|press|books|ltd|inc/g, '');
const overlap = (a, b) => { if (!a || !b) return 0; const A = [...new Set(a)]; return A.filter(c => b.includes(c)).length / A.length; };
const toMB = s => { const v = parseFloat(s) || 0; return /GB/i.test(s) ? v * 1024 : /KB/i.test(s) ? v / 1024 : v; };
const volNo = t => {
  const m = stripSeries(t).trim().match(VOLRE); if (!m) return 99;
  const v = m[1].replace(/\s/g, ''); const cn = '一二三四五六七八九十';
  if (/[上]/.test(v)) return 1; if (/[中]/.test(v)) return 2; if (/[下]/.test(v)) return 3;
  const d = v.match(/\d+/); if (d) return +d[0];
  const c = v.match(/[一二三四五六七八九十]+/);
  if (c) {
    const [tens, units] = c[0].split('十');
    if (units === undefined) return cn.indexOf(tens) + 1;
    return (tens ? cn.indexOf(tens) + 1 : 1) * 10 + (units ? cn.indexOf(units) + 1 : 0);
  }
  const roman = ['Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ', 'Ⅴ'].indexOf(v); if (roman >= 0) return roman + 1;
  return 50;
};

function score(b, i) {
  const nt = baseTitle(b.title), it = baseTitle(i.t);
  if (!nt || !it) return -1;
  let s = 0;
  const contained = it.includes(nt) || nt.includes(it);
  if (contained) s += 50;
  else { const o = Math.max(overlap(nt, it), overlap(it, nt)); if (o < 0.6) return -1; s += o * 35; }
  const au = norm(b.au);
  if (au && (norm(i.a).includes(au.slice(-4)) || overlap(au, norm(i.a)) > 0.6)) s += 15;
  const bp = pubKey(b.pub), ip = pubKey(i.p);
  if (bp && ip && (ip.includes(bp) || bp.includes(ip))) s += 20;
  const yr = ((b.year || '').match(/\d{4}/) || [''])[0], iy = (i.y || '').slice(0, 4);
  if (yr && iy === yr) s += 15; else if (yr && iy && Math.abs(+iy - +yr) <= 3) s += 5;
  // 单凭几个相同的字不能确认书名。无其他书目信息时，接受全标题或冒号前的正标题。
  if (contained && it !== nt && s === 50) {
    const mainTitle = title => baseTitle(title.split(/[:：]|\s+[—–-]\s+/u, 1)[0]);
    if (mainTitle(b.title) !== mainTitle(i.t)) return -1;
  }
  if (BAD.test(i.t) && !BAD.test(b.title)) s -= 40;
  return s;
}

function pickForBook(b, items, { format, wholeSet }) {
  const cand = items.filter(i => i.t && !(i.t === i.a && i.a === i.p));
  const ranked = cand.map(i => ({ i, s: score(b, i) })).filter(x => x.s >= 50).sort((a, c) => c.s - a.s);
  if (!ranked.length) {
    const searchStatus = items.length ? '版本未匹配' : '未找到';
    return { picks: [], score: 0, match: searchStatus, matchedItem: null, searchStatus, detailCandidates: [] };
  }
  const matchedItem = ranked[0].i;
  const sameFormat = ranked.filter(({ i }) => format === 'any' || (i.x || '').toLowerCase() === format);
  // 文件大小影响下载版本的优先级，不参与判断站内是否有这本书。
  const eligible = sameFormat.filter(({ i }) => i.dl).map(({ i, s }) => {
    const mb = i.s && Number.isFinite(parseFloat(i.s)) ? toMB(i.s) : null;
    const penalty = mb !== null && mb < 0.3 ? 20 : mb > 400 ? 10 : 0;
    return { i, s: s - penalty };
  }).sort((a, c) => c.s - a.s);
  let searchStatus = '可下载';
  if (!eligible.length) {
    if (sameFormat.length) searchStatus = '仅有书目';
    else if (ranked.some(({ i }) => !i.x)) searchStatus = '格式待核实';
    else searchStatus = '无所选格式';
  }
  const detailCandidates = [];
  if (!eligible.length) {
    const seenUrls = new Set();
    for (const { i } of ranked) {
      if (!i.h || seenUrls.has(i.h)) continue;
      if (format !== 'any' && i.x && i.x.toLowerCase() !== format) continue;
      seenUrls.add(i.h);
      detailCandidates.push(i);
    }
  }
  const selected = eligible[0] || sameFormat[0] || ranked[0];
  const best = selected.i;
  let picks = eligible.length ? [best] : [];
  if (picks.length && wholeSet && hasVol(best.t) && (SETRE.test(b.title) || eligible.filter(x => hasVol(x.i.t) && baseTitle(x.i.t) === baseTitle(best.t)).length > 1)) {
    const bt = baseTitle(best.t), seen = new Set(), seenLinks = new Set();
    picks = eligible.map(({ i }) => i).filter(i => hasVol(i.t) && baseTitle(i.t) === bt && i.p === best.p && (i.y || '') === (best.y || ''))
      .filter(i => {
        const v = stripSeries(i.t).trim().match(VOLRE)[1].replace(/\s/g, '').toLowerCase();
        if (seen.has(v) || seenLinks.has(i.dl)) return false;
        seen.add(v);
        seenLinks.add(i.dl);
        return true;
      })
      .sort((a, c) => volNo(a.t) - volNo(c.t)).slice(0, 30);
    if (!picks.length) picks = [best];
  }
  const yr = ((b.year || '').match(/\d{4}/) || [''])[0];
  const samePub = pubKey(b.pub) && pubKey(best.p) && (pubKey(best.p).includes(pubKey(b.pub)) || pubKey(b.pub).includes(pubKey(best.p)));
  const sameYear = yr && (best.y || '').slice(0, 4) === yr;
  const match = samePub && sameYear ? '版本一致' : samePub ? '同出版社其他年份' : sameYear ? '同年其他出版社' : '同书其他版本';
  return { picks, score: Math.round(selected.s), match, matchedItem, searchStatus, detailCandidates };
}

module.exports = { pickForBook };
