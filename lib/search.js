// 此函数会原样发送到浏览器中执行，须保持自包含。测试时可以传入本地 HTML 文档。
function readSearchPage(doc = document, pageUrl = doc.URL) {
  const tidy = text => (text || '').replace(/\s+/g, ' ').trim();
  const base = new URL(pageUrl);
  const pathOf = (raw, pattern) => {
    if (!raw) return '';
    try {
      const u = new URL(raw, base);
      if (u.origin === base.origin && pattern.test(u.pathname)) return u.pathname + u.search;
    } catch {}
    return '';
  };
  const bookPath = /^\/book\/[^/]+/i;
  const downloadPath = /^\/dl\/[^/]+/i;
  const pageTitle = tidy(doc.title);
  const body = doc.body;
  if (!body) return { state: 'pending' };
  const heading = tidy(doc.querySelector('h1')?.textContent);
  if (/\b(?:just a moment|checking your browser|access denied|attention required|verify you are human|domain seized|too many requests)\b|人机验证|访问被拒绝|正在验证您是否是真人/i.test(pageTitle + ' ' + heading) ||
      doc.querySelector('form#challenge-form, #cf-challenge-running')) {
    return { state: 'blocked', error: '站点要求人工验证或限制了访问，请在所选浏览器中检查站点。' };
  }
  if (/^\/(?:login|sign-?in)(?:\/|$)/i.test(base.pathname) ||
      (doc.querySelector('input[type="password"]') && /log ?in|sign ?in|登录|登入/i.test(pageTitle + ' ' + heading))) {
    return { state: 'blocked', error: '站点要求登录，请在所选浏览器中登录后重试。' };
  }
  if (!/^\/s(?:\/|$)/.test(base.pathname)) {
    return { state: 'blocked', error: '站点将检索重定向到了其他页面，请核对下载站点地址。' };
  }

  const results = doc.querySelector('#searchResultBox, #search-results, #searchResults, .search-result-list, .search-results, [data-testid="search-results"]');
  const main = doc.querySelector('main, [role="main"], #content');
  const scope = results || main || body;
  const visibleText = tidy(scope.innerText ?? scope.textContent);
  // 零结果页有时在提示下方展示推荐图书，先检查专门的空结果提示。
  const emptyMessage = /\b(?:no (?:exact |search )?(?:results|books|matches)(?: (?:were )?found)?|nothing (?:(?:was|has been) )?found|(?:we )?(?:could not|couldn't|did not|didn't|cannot) find (?:any|anything)|0 (?:results|books) found)\b|(?:未(?:能)?(?:找到|搜到)|没有(?:找到|搜索到|搜到)|找不到)(?:任何|与.{0,45}相关的)?(?:结果|图书|书籍|书目)|(?:无搜索结果|没有搜索结果|没有符合.{0,30}的(?:书籍|图书|结果))/i;
  const notices = scope.querySelectorAll('.notFound, .not-found, .no-results, .empty-results, [data-testid="no-results"], [role="status"], .alert');
  if ([...notices].some(el => !el.closest('[hidden], [aria-hidden="true"]') && emptyMessage.test(tidy(el.innerText ?? el.textContent)))) {
    return { state: 'empty', items: [] };
  }

  const items = new Map();
  function collect(card, fallbackAnchor) {
    if (card.closest('aside, nav, footer, [hidden], [aria-hidden="true"], [class*="recommend" i], [aria-label*="recommend" i], .similar-books, .popular-books')) return;
    const shadow = card.shadowRoot;
    const select = css => card.querySelector(css) || shadow?.querySelector(css);
    const text = css => tidy(select(css)?.textContent);
    const attribute = name => tidy(card.getAttribute(name));
    const bookLink = fallbackAnchor || select('a[href*="/book/"]');
    const h = pathOf(attribute('href'), bookPath) || pathOf(bookLink?.getAttribute('href'), bookPath);
    const dl = pathOf(attribute('download'), downloadPath) || pathOf(select('a[href*="/dl/"]')?.getAttribute('href'), downloadPath);
    const t = text('[slot="title"], [itemprop="name"], .book-title, .bookTitle, .book-item__title, .book-card__title') ||
      attribute('title') || tidy(bookLink?.textContent) || tidy(bookLink?.getAttribute('title')) || tidy(select('img[alt]')?.getAttribute('alt'));
    if (!t || (!h && !dl)) return;
    const file = text('.property__file .property_value, .property_file .property_value, .book-property__extension, [data-field="format"], .book-details');
    const x = attribute('extension') || text('[slot="extension"], .book-property__filetype, .file-extension') || file;
    const format = x.match(/\b(pdf|epub|mobi|azw3?|djvu|fb2|txt|rtf|docx?|cbr|cbz)\b/i);
    const size = file.match(/\b[\d.,]+\s*(?:[kmgt]i?b|bytes?)\b/i);
    const entry = {
      t, h, dl, x: format ? format[1].toLowerCase() : '',
      a: (text('[slot="author"], .authors, [itemprop="author"], .book-item__author') || attribute('author')).slice(0, 200),
      p: attribute('publisher') || text('[slot="publisher"], [itemprop="publisher"], a[title="Publisher"]'),
      y: attribute('year') || text('[slot="year"], .property_year .property_value, [itemprop="datePublished"]'),
      s: attribute('filesize') || text('[slot="filesize"], .file-size') || size?.[0] || ''
    };
    const key = h || dl;
    const prior = items.get(key);
    if (prior) {
      for (const field of Object.keys(entry)) if (!prior[field]) prior[field] = entry[field];
    } else if (items.size < 60) {
      items.set(key, entry);
    }
  }
  const cardSelector = 'z-bookcard, .resItemBox, .resItemBoxBooks, .book-item, .book-card, [data-testid="book-card"], [itemtype$="/Book"]';
  for (const card of scope.querySelectorAll(cardSelector)) {
    if (!card.matches('z-bookcard') && card.querySelector(cardSelector)) continue;
    if (card.matches('.resItemBoxBooks') &&
        new Set([...card.querySelectorAll('a[href*="/book/"]')].map(a => a.href)).size > 1) continue;
    collect(card);
  }
  // 只在检索页的结果区或主内容区识别普通的书名链接，排除导航及推荐栏目。
  if ((results || main) && !items.size) {
    for (const link of scope.querySelectorAll('a[href*="/book/"]')) {
      const row = link.closest('article, li, tr');
      const sameBook = row && [...row.querySelectorAll('a[href*="/book/"]')].every(a => a.href === link.href);
      collect(sameBook ? row : link, link);
    }
  }
  if (items.size) return { state: 'results', items: [...items.values()] };
  if (emptyMessage.test(visibleText)) return { state: 'empty', items: [] };
  return { state: 'pending', title: pageTitle };
}

async function searchBooks(page, args, readPage) {
  const origin = new URL(args.site).origin;
  const out = {};
  for (const book of args.L) {
    const items = new Map();
    let error = '', blocked = false;
    for (const query of new Set(book.qs.filter(Boolean))) {
      let result;
      try {
        // 按全部格式查书，保留版本信息，下载格式由本地匹配器筛选。
        const url = new URL('/s/' + encodeURIComponent(query), origin);
        const response = await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
        const status = response?.status();
        if (status >= 400) {
          error = '检索请求返回 HTTP ' + status + '。';
          blocked = [401, 403, 429].includes(status);
          break;
        }
        if (new URL(page.url()).origin !== origin) {
          error = '检索被重定向到了其他站点，请确认地址并在界面填写实际使用的站点。';
          blocked = true;
          break;
        }
        // 动态列表在 DOMContentLoaded 后才可能写入书卡，不能用初始 HTML 判空。
        const deadline = Date.now() + 8000;
        do {
          result = await page.evaluate(readPage);
          if (result.state !== 'pending' || Date.now() >= deadline) break;
          await page.waitForTimeout(350);
        } while (true);
      } catch (e) {
        const message = (e.message || e).toString().split('\n')[0];
        // Chromium 对无正文的 HTTP 错误有时直接拒绝导航，不会返回 Response。
        blocked = /ERR_HTTP_RESPONSE_CODE_FAILURE/.test(message);
        error = blocked ? '浏览器报告 HTTP 错误，站点未返回可读取的检索页。' : '无法读取检索页：' + message;
        break;
      }
      if (result.state === 'blocked') { error = result.error; blocked = true; break; }
      if (result.state === 'pending') {
        error = '检索页未显示可识别的书目或无结果提示' + (result.title ? '（' + result.title.slice(0, 80) + '）' : '') + '。';
        continue;
      }
      for (const entry of result.items) {
        const key = entry.h || entry.dl;
        const prior = items.get(key);
        if (!prior) items.set(key, entry);
        else for (const field of Object.keys(entry)) if (!prior[field]) prior[field] = entry[field];
      }
    }
    out[book.k] = { items: [...items.values()], error, blocked };
  }
  return out;
}

const SEARCH_CODE = 'return await (' + searchBooks.toString() + ')(page, ARG, ' + readSearchPage.toString() + ');';
module.exports = { SEARCH_CODE, readSearchPage, searchBooks };
