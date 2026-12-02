/* Copyright(c) 2023 Philip Mulcahy. */

import * as extraction from './extraction';
import * as order_header from './order_header';
import { loadRenderedOrderList } from './rendered_order_list';
import * as request from './request';
import * as request_scheduler from './request_scheduler';
import * as sprintf from 'sprintf-js';
import * as statistics from './statistics';
import * as urls from './url';
import * as util from './util';
import * as xpaths from './xpaths';
export interface AttributedUrl{
  template: string;
  url: string;
}

type headerPageUrlGenerator = (
  site: string,
  year: number,
  startOrderIndex: number,
) => Promise<AttributedUrl>;

// Older years' list pages are cached, but not forever: orders can be archived
// or modified, and Amazon occasionally re-renders its lists.
export const LIST_PAGE_CACHE_MAX_AGE_MILLIS = 7 * 24 * 60 * 60 * 1000;

// Arbitrary New Year's rollover grace window (31 days):
// Order list pagination is NOT static — every new order inserted at the top
// of a year shifts older orders onto later pages (startIndex=10, 20, ...).
// Caching pages 1+ for a year that is still receiving orders causes shifted
// orders to silently vanish when page 0 is fresh and page 1+ is stale.
// We therefore bypass the cache for the current calendar year, AND during the
// first 31 days of a new year (i.e. all of January) we also bypass the cache
// for the previous year so late Dec 31 orders, timezone boundary orders, or
// post-holiday adjustments aren't hidden by a stale December cache.
// The 31-day number itself is totally arbitrary — it has nothing to do with
// the 1/2/3-month UI buttons; it simply means "treat last year as still
// settling throughout January, then switch it to 7-day caching in February".
export const RECENT_YEAR_ROLLOVER_GRACE_MILLIS = 31 * 24 * 60 * 60 * 1000;

export type ListPageCachePolicy = {
  nocache: boolean;
  maxAgeMillis: number;
};

export function listPageCachePolicy(
  year: number,
  startOrderIndex: number,
  now: Date = new Date(),
): ListPageCachePolicy {
  const graceCutoff = new Date(now.getTime() - RECENT_YEAR_ROLLOVER_GRACE_MILLIS);
  const recent = year >= graceCutoff.getFullYear();

  return {
    nocache: startOrderIndex == 0 || recent,
    maxAgeMillis: LIST_PAGE_CACHE_MAX_AGE_MILLIS,
  };
}

async function get_page_of_headers(
  site: string,
  year: number,
  urlGenerator: headerPageUrlGenerator,
  start_order_number: number, // zero based
  scheduler: request_scheduler.IRequestScheduler,
): Promise<OrderHeaderPageData> {
  const aUrl = await urlGenerator(site, year, start_order_number);
  const url = aUrl.url;
  const urlTemplate = aUrl.template;
  const cachePolicy = listPageCachePolicy(year, start_order_number);
  const priority = start_order_number == 0 ? '00000' : '2';

  const pdp = request.makeAsyncRequest(
    url,
    'get_page_of_headers',
    {
      execute: () => loadRenderedOrderList(url, () => scheduler.isLive(),
        doc => orderHeadersFromPage(doc, doc.URL).length > 0 || hasEmptyMessage(doc)),
    },
    (evt) => translateOrdersPage(evt, year.toString()),
    scheduler,
    priority,
    cachePolicy.nocache,
    `order_list_page.get_page_of_headers: ${start_order_number}`,  // context
    {
      maxAgeMillis: cachePolicy.maxAgeMillis,
      // An empty page may be transient. Try again on the next scrape.
      shouldCache: (pageData: OrderHeaderPageData) =>
        pageData.headers.length > 0,
    },
  );

  try {
    const pageData = await pdp;
    const headers = pageData.headers;
    const ids: string[] = headers.map(h => h.id);
    const idCount: number = ids.length;
    if (idCount > 0) {
      statistics.UrlStats.reportSuccess(urlTemplate, idCount);
    } else {
      statistics.UrlStats.reportFailure(urlTemplate);
    }

    console.debug(
      `get_page_of_headers fetched ${url} and discovered these ids: ${ids.join(', ')}`);

    return pageData;
  } catch (err) {
    console.warn(
      `get_page_of_headers blew up while fetching or processing: ${err}`);

    throw err;
  }
}

function dedupeHeaders(
  headers: order_header.IOrderHeader[]
): order_header.IOrderHeader[] {
  const deduped: order_header.IOrderHeader[] = [];
  const seen = new Set<string>();

  for (const h of headers) {
    if (seen.has(h.id)) {
      continue;
    }

    seen.add(h.id);
    deduped.push(h);
  }

  return deduped;
}

export type PageFetcher = (startOrderIndex: number) =>
  Promise<OrderHeaderPageData>;

export type PaginationOptions = {
  batchSize: number;  // pages fetched in parallel
  pageSize: number;  // orders per page
  retryDelayMillis: number;  // wait before a second try
  isLive: () => boolean;  // false once the scrape is aborted
};

export type PaginationResult = {
  headers: order_header.IOrderHeader[];
  failedPageIndices: number[];  // startOrderIndex of each page we couldn't get

  // If we gave up before the list ended (a whole batch failed): the
  // startOrderIndex of the first page we didn't get from there on. null if
  // the list ended normally or was aborted.
  truncatedAt: number | null;
};

const DEFAULT_PAGINATION: PaginationOptions = {
  batchSize: 4,
  pageSize: 10,
  retryDelayMillis: 3000,
  isLive: () => true,
};

/*
 * Fetch an order list page by page until it ends.
 *
 * Without num-orders (previously embedded in HTML by Amazon) to tell us when
 * to stop, we fetch batchSize pages in parallel and stop at the first empty
 * page with no non-empty pages after it. Because a transient failure or slow
 * render can make a page fail or look empty (#360):
 * - a failed page is retried once after retryDelayMillis;
 * - an empty page is re-checked once after retryDelayMillis before trusting it;
 * - if orders follow an empty/failed page in the same batch, we record it in
 *   failedPageIndices and keep going rather than stopping early;
 * - if an entire batch fails, we stop and record truncatedAt.
 */
export async function fetchAllPages(
  fetchPage: PageFetcher,
  options: Partial<PaginationOptions> = {},
): Promise<PaginationResult> {
  const opts: PaginationOptions = { ...DEFAULT_PAGINATION, ...options };
  const headers: order_header.IOrderHeader[] = [];
  const failedPageIndices: number[] = [];
  const seen = new Set<string>();
  let truncatedAt: number | null = null;

  const pause = () => new Promise(r => setTimeout(r, opts.retryDelayMillis));

  async function tryOnce(
    index: number,
  ): Promise<OrderHeaderPageData | undefined> {
    if (!opts.isLive()) {
      return undefined;
    }

    try {
      return await fetchPage(index);
    } catch (ex) {
      console.warn(`order list page from order ${index} failed: ${ex}`);
      return undefined;
    }
  }

  async function tryAgain(
    index: number,
  ): Promise<OrderHeaderPageData | undefined> {
    if (!opts.isLive()) {
      return undefined;
    }

    await pause();

    if (!opts.isLive()) {
      return undefined;
    }

    console.log(`order list page from order ${index}: trying again`);
    return tryOnce(index);
  }

  const hasOrders = (p: OrderHeaderPageData | undefined): boolean =>
    p !== undefined && p.headers.length > 0;

  let nextOrderIndex = 0;

  while (opts.isLive()) {
    const indices: number[] = [];

    for (let i = 0; i < opts.batchSize; i++) {
      console.log(
        `creating header page request for order: ${nextOrderIndex} onwards`
      );

      indices.push(nextOrderIndex);
      nextOrderIndex += opts.pageSize;
    }

    const pages = await Promise.all(
      indices.map(async index => (await tryOnce(index)) ?? tryAgain(index))
    );

    if (!opts.isLive()) {
      break;
    }

    const lastWithOrders = pages.map(hasOrders).lastIndexOf(true);
    const beforeBatch = headers.length;
    let ended = false;

    for (let i = 0; i < pages.length && !ended; i++) {
      if (!opts.isLive()) {
        break;
      }

      const index = indices[i];
      let page = pages[i];

      if (page === undefined) {
        failedPageIndices.push(index);
        continue;
      }

      if (!hasOrders(page)) {
        page = await tryAgain(index);

        if (!opts.isLive()) {
          break;
        }

        if (!hasOrders(page)) {
          if (i < lastWithOrders) {
            // Orders come after it, so it isn't the end: we've lost it.
            failedPageIndices.push(index);
          } else {
            ended = true;
          }

          continue;
        }
      }

      for (const header of page!.headers) {
        if (!seen.has(header.id)) {
          seen.add(header.id);
          headers.push(header);
        }
      }
    }

    if (ended || !opts.isLive()) {
      break;
    }

    if (headers.length === beforeBatch) {
      truncatedAt = indices[0];

      console.warn(
        `giving up on order list at order ${truncatedAt}, after ` +
        `${failedPageIndices.length} failed pages`
      );

      break;
    }
  }

  return { headers, failedPageIndices, truncatedAt };
}

function reportFailedPages(
  year: number,
  results: PaginationResult[],
  scheduler: request_scheduler.IRequestScheduler,
): void {
  const failed = results.flatMap(r => r.failedPageIndices);
  const truncations = results
    .map(r => r.truncatedAt)
    .filter((t): t is number => t !== null);

  if (failed.length === 0 && truncations.length === 0) {
    return;
  }

  for (let i = 0; i < Math.max(failed.length, truncations.length); i++) {
    scheduler.stats().increment(statistics.OStatsKey.LIST_PAGE_FAILURE_COUNT);
  }

  console.warn(
    `order_list_page.getHeaders(${year}): ${failed.length} failed page(s)` +
    ` [${failed.join(', ')}]` +
    (truncations.length > 0 ? `, truncated at [${truncations.join(', ')}]` : '')
  );
}

export async function getHeaders(
  site: string,
  year: number,
  scheduler: request_scheduler.IRequestScheduler,
): Promise<order_header.IOrderHeader[]> {
  async function safelyFetchHeadersForTemplate(
    urlGenerator: headerPageUrlGenerator
  ): Promise<PaginationResult> {
    try {
      return await fetchAllPages(
        (startOrderIndex) => get_page_of_headers(
          site, year, urlGenerator, startOrderIndex, scheduler,
        ),
        { isLive: () => scheduler.isLive() },
      );
    } catch (ex) {
      console.error('[ERROR] fetchHeadersForTemplate threw:', ex);
      return { headers: [], failedPageIndices: [], truncatedAt: null };
    }
  }

  const urlGenerators: headerPageUrlGenerator[] = US_TEMPLATES.map(
    template => async (site, year, index) => ({
      template,
      url: generateQueryString(site, year, index, template),
    }),
  );
  const presults = urlGenerators.map(ug => safelyFetchHeadersForTemplate(ug));
  const results = await util.get_settled_and_discard_rejects(presults);
  reportFailedPages(year, results, scheduler);
  const headers = results.flatMap(r => r.headers);
  const deduped = dedupeHeaders(headers);
  const filtered = deduped.filter(oh => oh.date?.getFullYear() == year);
  return filtered;
}

const BASE_URL_TEMPLATE = 'https://%(site)s/your-orders/orders?' + [
  'timeFilter=year-%(year)s',
  'startIndex=%(startOrderPos)s'
].join('&');

const BASE_DIGITAL_URL_TEMPLATE_0 = 'https://%(site)s/gp/legacy/order-history?' + [
  'opt=ab',
  'orderFilter=year-%(year)s',
  'startIndex=%(startOrderPos)s',
  'unifiedOrders=0',
  'digitalOrders=1',
  '_encoding=UTF8',
  'returnTo=',
].join('&');

const BASE_DIGITAL_URL_TEMPLATE_1 = BASE_URL_TEMPLATE +
  '&orderFilter=digital';

const US_TEMPLATES = [
  BASE_URL_TEMPLATE + '&language=en_US',
  BASE_DIGITAL_URL_TEMPLATE_0 + '&language=en_US',
  BASE_DIGITAL_URL_TEMPLATE_1 + '&language=en_US',
];

function generateQueryString(
  site: string,
  year: number,
  startOrderPos: number,
  template: string,
) {
  return sprintf.sprintf(
    template,
    {
      site: site,
      year: year,
      startOrderPos: startOrderPos,
    }
  );
}

type OrderHeaderPageData = {
  headers: order_header.IOrderHeader[],
};

function translateOrdersPage(
  evt: request.AzadResponseEvent,
  period: string,  // log description of the period we are fetching orders for.
): OrderHeaderPageData {
  try {
    const opd = reallyTranslateOrdersPage(evt, period);
    return opd;
  } catch (ex) {
    console.error('translateOrdersPage caught ', ex);
    throw ex;
  }
}

const ORDER_LIST_CONTAINER =
  '.your-orders-content-container, #ordersContainer, #yourOrderInfoSection';

function hasEmptyMessage(doc: Document): boolean {
  const text = doc.querySelector(ORDER_LIST_CONTAINER)?.textContent ?? '';
  return /(?:you (?:have |placed )?no orders|no orders (?:found|to display)|there are no orders)/i
    .test(text);
}

function reallyTranslateOrdersPage(
  evt: request.AzadResponseEvent,
  period: string,  // log description of the period we are fetching orders for.
): OrderHeaderPageData {
  const response = evt.target;
  const doc = util.parseStringToDOM(response.responseText);
  const headers = orderHeadersFromPage(doc, response.responseURL);
  if (headers.length === 0 && !doc.querySelector(ORDER_LIST_CONTAINER)) {
    throw new Error(`Amazon order list unavailable for ${period}`);
  }
  return { headers };
}

export function orderHeadersFromPage(doc: Document, listUrl: string) {
  const cards = extraction.findMultipleNodeValues(
    xpaths.order_card_xpath, doc.documentElement,
  ) as HTMLElement[];
  return dedupeHeaders(cards
    .map(card => order_header.extractOrderHeader(card, listUrl))
    .filter(header => header.id !== '' && !header.id.includes('?')));
}
