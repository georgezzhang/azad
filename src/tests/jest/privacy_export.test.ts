/* Copyright(c) 2026 Azad contributors. */

import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';

import { make_csv_string } from '../../js/csv';
import { orderHeadersFromPage } from '../../js/order_list_page';
import { loadRenderedOrderList } from '../../js/rendered_order_list';
import { makeAsyncStaticRequest } from '../../js/request';
import { create } from '../../js/request_scheduler';
import { Statistics } from '../../js/statistics';
import { amazonRequestUrl, isOrderPage } from '../../js/url';
import { parseStringToDOM } from '../../js/util';

const manifest = JSON.parse(readFileSync('src/manifest.json', 'utf8'));

test('manifest restricts access to Amazon US order pages in top frames', () => {
  expect(manifest.permissions).toEqual(['storage']);
  expect(manifest.host_permissions).toEqual([]);
  expect(manifest.content_scripts).toHaveLength(1);
  const script = manifest.content_scripts[0];
  expect(script.all_frames).toBe(false);
  expect(script.matches).toEqual(['https://www.amazon.com/your-orders/orders*']);
  expect(isOrderPage('https://www.amazon.com/your-orders/orders?timeFilter=year-2025'))
    .toBe(true);
  expect(isOrderPage('https://www.amazon.com/your-orders/orders-other')).toBe(false);
  expect(isOrderPage('https://www.amazon.com/ap/signin')).toBe(false);
  expect(manifest.content_security_policy.extension_pages).toContain("connect-src 'none'");
  expect(manifest.content_security_policy.extension_pages).toContain("form-action 'none'");
});

test.each([
  'https://www.amazon.com.evil.invalid/your-orders/orders',
  'https://www.amazon.com@evil.invalid/your-orders/orders',
  'https://user@www.amazon.com/your-orders/orders',
  '//evil.invalid/your-orders/orders',
  'https://www.amazon.co.uk/your-orders/orders',
  'http://www.amazon.com/your-orders/orders',
  'https://www.amazon.com:444/your-orders/orders',
  'https://www.amazon.com/ap/signin?next=/your-orders/orders',
  '/your-orders/../gp/flex/sign-out.html',
])('rejects unapproved destinations and paths (%s)', url => {
  expect(() => amazonRequestUrl(url, 'get_page_of_headers')).toThrow();
});

test('an Amazon redirect is rejected without fetching its target', async () => {
  const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(null, { status: 302, headers: { Location: 'https://evil.invalid' } }),
  );
  const scheduler = create('synthetic', async () => null, new Statistics());
  try {
    const converter = jest.fn();
    await expect(makeAsyncStaticRequest(
      '/your-orders/orders', 'get_page_of_headers',
      converter, scheduler, '0', true, 'synthetic',
    )).rejects.toMatch(/redirected/);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(
      'https://www.amazon.com/your-orders/orders',
      expect.objectContaining({
        mode: 'same-origin', redirect: 'manual', credentials: 'same-origin',
        cache: 'no-store', referrerPolicy: 'no-referrer',
      }),
    );
    expect(converter).not.toHaveBeenCalled();
  } finally {
    scheduler.abort();
    await new Promise(resolve => setTimeout(resolve, 0));
    fetch.mockRestore();
  }
});

test('fetched markup stays in a detached, inert document', () => {
  const live = new JSDOM('').window;
  Object.assign(globalThis, { document: live.document, DOMParser: live.DOMParser });
  try {
    const parsed = parseStringToDOM(
      '<iframe src="https://evil.invalid"></iframe><div id="order">synthetic</div>',
    );
    expect(parsed.defaultView).toBeNull();
    expect(parsed.getElementById('order')?.textContent).toBe('synthetic');
    expect(live.document.querySelector('iframe')).toBeNull();
  } finally {
    Reflect.deleteProperty(globalThis, 'document');
    Reflect.deleteProperty(globalThis, 'DOMParser');
    live.close();
  }
});

test('CSV escapes delimiters and formulas while preserving plain negative numbers', () => {
  const { document } = new JSDOM('').window;
  const table = document.createElement('table');
  const header = table.insertRow();
  ['Description', 'Amount'].forEach(label => { header.insertCell().textContent = label; });

  const entries = ['=1+1', '\t=2', ' \u200b+1', '＠SUM(1)', 'a,"b"\rc', '-3'];
  for (const value of entries) {
    const row = table.insertRow();
    row.insertCell().textContent = value;
    const amount = row.insertCell();
    amount.className = 'azad_numeric_yes';
    amount.textContent = value === '-3' ? '-2.50' : '=$1';
  }

  const csv = make_csv_string(table, true);
  expect(csv).toContain("\r\n'=1+1,'=$1");
  expect(csv).toContain("\r\n'\t=2,'=$1");
  expect(csv).toContain("\r\n' \u200b+1,'=$1");
  expect(csv).toContain("\r\n'＠SUM(1),'=$1");
  expect(csv).toContain('\r\n"a,""b""\rc",\'=$1');
  expect(csv).toContain("\r\n'-3,-2.50\r\nTotals,-2.50");
  expect(make_csv_string(document.createElement('table'), true)).toBe('\ufeff');
});


test('rendered order cards work with nested date labels and lowercase order IDs', () => {
  const url = 'https://www.amazon.com/your-orders/orders';
  const { window } = new JSDOM('<main id="ordersContainer"></main>', { url });
  try {
    expect(orderHeadersFromPage(window.document, url)).toEqual([]);
    const id = '4a000000-f000-4000-8000-000000000001';
    const card = `<article class="order-card">
      <li class="order-header__header-list-item">
        <span>Order placed</span><span><time datetime="2025-01-02">January 2, 2025</time></span>
      </li>
      <a href="/your-orders/order-details?orderID=${id}">Order details</a>
    </article>`;
    window.document.querySelector('main')!.innerHTML = card.repeat(2);
    const headers = orderHeadersFromPage(window.document, url);
    expect(headers).toHaveLength(1);
    expect(headers[0]).toMatchObject({
      id, detail_url: `https://www.amazon.com/your-orders/order-details?orderID=${id}`,
    });
    expect(headers[0].date?.getFullYear()).toBe(2025);
  } finally {
    window.close();
  }
});


test('rendered loading only starts on approved order-list URLs', async () => {
  const { window } = new JSDOM('');
  Object.assign(globalThis, { document: window.document });
  try {
    for (const url of [
      'https://evil.invalid/your-orders/orders',
      'https://www.amazon.com/your-orders/order-details',
    ]) {
      await expect(loadRenderedOrderList(url, () => true, () => true))
        .rejects.toThrow();
    }
    expect(window.document.querySelector('iframe')).toBeNull();
  } finally {
    Reflect.deleteProperty(globalThis, 'document');
    window.close();
  }
});

test('stopping an export removes its order-list frame', async () => {
  const { window } = new JSDOM('');
  Object.assign(globalThis, { document: window.document });
  let live = true;
  try {
    const pending = loadRenderedOrderList(
      'https://www.amazon.com/your-orders/orders', () => live, () => false,
    );
    expect(window.document.querySelector('iframe')).not.toBeNull();
    live = false;
    await expect(pending).rejects.toBe('Order export stopped');
    expect(window.document.querySelector('iframe')).toBeNull();
  } finally {
    Reflect.deleteProperty(globalThis, 'document');
    window.close();
  }
});
