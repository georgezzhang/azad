/* Copyright(c) 2020 Philip Mulcahy. */

'use strict';

const AMAZON_ORIGIN = 'https://www.amazon.com';
const REQUEST_PATHS: ReadonlyMap<string, RegExp> = new Map([
  ['get_page_of_headers', /^\/(?:your-orders\/orders|gp\/legacy\/order-history)\/?$/],
  ['extractDetailPromise', /^\/(?:your-orders\/order-details|gp\/(?:your-account|css)\/order-details|gp\/digital\/your-account\/order-summary\.html|gp\/digital\/order-summary)\/?$/],
  ['get_items', /^\/your-orders\/(?:[a-z-]+\/)?item-details\/?$/],
  ['fetch_payments', /^\/gp\/(?:css\/summary\/print\.html|digital\/your-account\/order-summary\.html)(?:\/ref=[^/]*)?$/],
  ['getCategoryForProduct', /^\/(?:[\w%-]+\/)?(?:dp|gp\/product|product)\/[A-Z0-9]{10}(?:\/ref=[^/]*)?$/i],
]);

export function getSite(): string {
  return 'www.amazon.com';
}

export function amazonRequestUrl(value: string, requestType?: string): string {
  const url = new URL(value, AMAZON_ORIGIN);
  if (url.origin !== AMAZON_ORIGIN || url.username || url.password) {
    throw new Error('Only Amazon US URLs are supported');
  }
  if (requestType && !REQUEST_PATHS.get(requestType)?.test(url.pathname)) {
    throw new Error('Unsupported Amazon request path');
  }
  url.hash = '';
  return url.href;
}

export function isOrderPage(value: string | undefined): boolean {
  if (!value) {
    return false;
  }
  try {
    const { pathname } = new URL(amazonRequestUrl(value));
    return pathname === '/your-orders/orders' ||
      pathname.startsWith('/your-orders/orders/');
  } catch {
    return false;
  }
}

function notEmpty<TValue>(value: TValue | null | undefined): value is TValue {
  return value !== null && value !== undefined;
}

export function stripSite(url: string): string {
  const removeRegEx = new RegExp('.*://[^/]*amazon[^/]+');
  const stripped = url.replace(removeRegEx, '');
  return stripped;
}

export function stripHashSuffix(url: string): string {
  const removeRegEx = new RegExp('#[/0-9A-Za-z]+$');
  const trimmed = url.replace(removeRegEx, '');
  return trimmed;
}

export function orderDetailUrlFromListElement(
  elem: HTMLElement,
  orderId: string,
  site: string
): string {
  const patterns: string[] = ['order-detail', 'order-summary'];
  const matching_urls: string[] = Array.from(elem.querySelectorAll('a'))
    .filter( a => a.hasAttribute('href') )
    .map( a => a.getAttribute('href') )
    .filter( notEmpty )
    .filter(
      url => patterns.map(
        pattern => (url && url.includes(pattern))
      ).some( matches => matches )
    );
  if ( matching_urls.length) {
    const url_suffix = matching_urls[0];
    return normalizeUrl(url_suffix, site);
  }
  console.warn(
    'could not find order detail url for ' + orderId +
    ' so we are inventing one');
  return getDefaultOrderDetailUrl(orderId, site);
}

export function getDefaultOrderDetailUrl(orderId: string, site: string) {
  const suffix = '/your-orders/order-details?orderID=' + orderId;
  return normalizeUrl(suffix, site);
}

export function getOrderPaymentUrl(orderId: string, site: string) {
  if ( !orderId ) {return 'N/A';}
  const suffix = orderId.startsWith('D') ?
    '/gp/digital/your-account/order-summary.html' +
      '?ie=UTF8&orderID=' + orderId + '&print=1&' :
    '/gp/css/summary/print.html' +
      '/ref=oh_aui_ajax_pi?ie=UTF8&orderID=' + orderId;
  return normalizeUrl(suffix, site);
}

export function normalizeUrl(url: string, site: string): string {
  if (!url.startsWith('https://')) {
    if(!url.startsWith(site)) {
      url = site + url;
    }
    url = 'https://' + url;
  }
  return url;
}
