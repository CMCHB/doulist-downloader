// 详情页只认当前书目实际显示的站内下载入口。
function readDetail({ origin, id, format, final }) {
  const empty = (note, x = '') => ({ dl: '', x, note });
  const bookId = path => path.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?book\/([^/]+)(?:\/|$)/i)?.[1];
  if (location.origin !== origin || bookId(location.pathname) !== id) {
    return empty(/login|signin/i.test(location.pathname) ? '详情页要求登录' : '详情页跳转到了其他页面');
  }
  if (/just a moment|checking your browser|verify you are human|人机验证|安全验证/i.test(document.title) ||
      document.querySelector('#challenge-running, #challenge-form')) {
    return empty('详情页要求浏览器验证');
  }
  function fileFormat(text) {
    return String(text || '').match(/\b(pdf|epub|mobi|azw3?|djvu|fb2|txt|cbz|cbr|rtf|docx?)\b/i)?.[1].toLowerCase() || '';
  }
  function visible(el) {
    if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
    if (el.checkVisibility) return el.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true });
    return !!el.getClientRects().length && getComputedStyle(el).visibility === 'visible';
  }
  const pageFormatEl = document.querySelector('.bookProperty.property__file .property_value, .bookProperty.property__extension .property_value, [itemprop="fileFormat"]');
  const pageFormat = pageFormatEl && fileFormat(pageFormatEl.getAttribute('content') || pageFormatEl.textContent) || '';
  const links = [];
  for (const anchor of document.querySelectorAll('a[href]')) {
    let address;
    try { address = new URL(anchor.href, location.href); } catch { continue; }
    const linkId = address.pathname.match(/^\/dl\/([^/]+)(?:\/|$)/i)?.[1];
    if (address.origin !== origin || address.username || address.password || linkId !== id || !visible(anchor) ||
        anchor.closest('[aria-disabled="true"], .disabled, aside, nav, footer, [class*="recommend" i], [class*="related" i]')) continue;
    const text = [anchor.innerText, anchor.getAttribute('aria-label'), anchor.title].join(' ');
    links.push({ dl: address.pathname + address.search, x: fileFormat(text) || pageFormat, note: '' });
  }
  if (links.length) return links.find(link => link.x === format) || links[0];
  return final ? empty('详情页未显示这本书的下载链接', pageFormat) : false;
}

async function getDetail(page, { site, item, format }, inspect) {
  const empty = note => ({ dl: '', x: '', note });
  try {
    if (!item?.h) return empty('缺少书目详情页地址');
    const origin = new URL(site).origin;
    const url = new URL(item.h, origin);
    const id = url.pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?book\/([^/]+)(?:\/|$)/i)?.[1];
    if (url.origin !== origin || url.username || url.password || !id) return empty('未识别到本站的书目详情页');
    const response = await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 12000 });
    if (response && !response.ok()) return empty('详情页返回 HTTP ' + response.status());
    const args = { origin, id, format: String(format === 'any' || !format ? item.x || '' : format).toLowerCase(), final: false };
    const first = await page.evaluate(inspect, args);
    if (first) return first;
    try {
      const handle = await page.waitForFunction(inspect, args, { timeout: 2500, polling: 250 });
      try { return await handle.jsonValue(); } finally { await handle.dispose(); }
    } catch (e) {
      if (e.name !== 'TimeoutError') throw e;
    }
    return await page.evaluate(inspect, { ...args, final: true });
  } catch (e) {
    return empty('详情页读取失败：' + String(e.message || e).split('\n')[0].slice(0, 180));
  }
}

const DETAIL_CODE = `return await (${getDetail.toString()})(page, ARG, (${readDetail.toString()}));`;
module.exports = { DETAIL_CODE };
