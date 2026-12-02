/* Copyright(c) 2016-2020 Philip Mulcahy. */

'use strict';

import * as azad_order from './order';
import * as azad_table from './table';
import * as banner from './banner';
import {dateToDateIsoString} from './date';
import { orderHeadersFromPage } from './order_list_page';
import * as notice from './notice';
import * as periods from './periods';
import { isOrderPage } from './url';
import * as ports from './ports';
import * as request_scheduler from './request_scheduler';
import { ScrapeSnapshot, ScrapeState } from './scrape';
import * as stats from './statistics';

let scheduler: request_scheduler.IRequestScheduler | null = null;
let stats_timeout: NodeJS.Timeout | null = null;
let activeScrapeId: string | null = null;

const _stats = new stats.Statistics();

function isCurrentScrape(scrapeId: string | undefined): boolean {
  if (!scrapeId) {
    return true;
  }
  return activeScrapeId === scrapeId;
}

function handleScrapeState(scrape: ScrapeSnapshot): void {
  const statusText = scrape.progress.phase
    ? `${scrape.label}: ${scrape.progress.phase}`
    : scrape.label;

  switch (scrape.state) {
    case ScrapeState.STARTING:
      activeScrapeId = scrape.id;
      azad_table.prepareForScrape(statusText, scrape.kind === 'orders');
      break;
    case ScrapeState.RUNNING:
      if (activeScrapeId !== scrape.id) {
        activeScrapeId = scrape.id;
        azad_table.prepareForScrape(statusText, scrape.kind === 'orders');
      } else {
        banner.updateBannerStatus(statusText);
      }
      break;
    case ScrapeState.COMPLETED:
      if (activeScrapeId === scrape.id) {
        activeScrapeId = null;
      }
      break;
    case ScrapeState.ABORTED:
      if (activeScrapeId === scrape.id) {
        activeScrapeId = null;
        banner.updateBannerStatus(`${scrape.label}: cancelled`);
      }
      break;
    case ScrapeState.FAILED:
      if (activeScrapeId === scrape.id) {
        activeScrapeId = null;
        banner.updateBannerStatus(
          scrape.error
            ? `${scrape.label}: failed (${scrape.error})`
            : `${scrape.label}: failed`
        );
      }
      break;
  }
}

function getScheduler(): request_scheduler.IRequestScheduler {
  if (!scheduler) {
    resetScheduler('unknown');
  }

  return scheduler!;
}

function setStatsTimeout() {
  const sendStatsMsg = async () => {
    await _stats.publish(ports.getBackgroundPort, getScheduler().purpose());
    azad_table.updateProgressBar(_stats);
  };

  if (stats_timeout) {
    clearTimeout(stats_timeout);
  }

  stats_timeout = setTimeout(
    () => {
      setStatsTimeout();
      void sendStatsMsg();
    },
    2000
  );
}

function resetScheduler(purpose: string): void {
  if (scheduler) {
    scheduler.abort();
  }

  _stats.clear();
  scheduler = request_scheduler.create(purpose, ports.getBackgroundPort, _stats);
  setStatsTimeout();
}

async function showExport(
  tableType: string,
  purpose: string,
  scrapeId: string,
  getOrders: (scheduler: request_scheduler.IRequestScheduler) =>
    Promise<azad_order.IOrder[]>,
): Promise<void> {
  const port = await ports.getBackgroundPort();
  let failure: string | undefined;
  try {
    if (document.visibilityState !== 'visible') {
      failure = 'Keep the Your Orders tab active while exporting.';
      return;
    }

    resetScheduler(purpose);
    const currentScheduler = getScheduler();
    const orders = await getOrders(currentScheduler);
    if (!isCurrentScrape(scrapeId)) {
      return;
    }
    if (!orders.length) {
      failure = purpose === 'This page'
        ? 'No order cards were found. Wait for Your Orders to finish loading.'
        : 'No orders could be read for this range. Select it on Amazon and try Export this page.';
      return;
    }

    const table = await azad_table.display(
      Promise.resolve(orders), tableType, true, () => isCurrentScrape(scrapeId),
    );
    if (!table) {
      failure = 'No item rows could be read. Try the Orders export for this selection.';
      return;
    }
    if (purpose === 'This page' ||
        currentScheduler.stats().get(stats.OStatsKey.LIST_PAGE_FAILURE_COUNT) > 0) {
      const warning = document.createElement('p');
      warning.textContent = purpose === 'This page'
        ? 'This export contains only the orders on the Amazon page you opened.'
        : 'Some Amazon order pages could not be read. This export may be incomplete.';
      table.before(warning);
    }
  } catch {
    failure = 'Amazon order data could not be read.';
  } finally {
    if (isCurrentScrape(scrapeId)) {
      port?.postMessage({ action: 'scrape_complete', scrape_id: scrapeId, failure });
    }
  }
}

function handleMessageFromBackgroundToRootContentPage(msg: Record<string, unknown>): void {
  const action = msg.action as string;
  switch(action) {
    case 'scrape_page':
    case 'scrape_years':
    case 'scrape_range': {
      const tableType = msg.table_type === 'items' ? 'items' : 'orders';
      const scrapeId = msg.scrape_id as string;
      if (action === 'scrape_page') {
        void showExport(tableType, 'This page', scrapeId, async scheduler => {
          const headers = orderHeadersFromPage(document, document.URL);
          return headers.flatMap(header => {
            const order = azad_order.create(header, scheduler, () => true);
            return order ? [order] : [];
          });
        });
      } else if (action === 'scrape_years') {
        const years = msg.years as number[];
        void showExport(tableType, years.join(', '), scrapeId, scheduler =>
          azad_order.getOrdersByYear(years, scheduler, () => true));
      } else {
        const start = new Date(msg.start_date as string);
        const end = new Date(msg.end_date as string);
        const purpose = `${dateToDateIsoString(start)} to ${dateToDateIsoString(end)}`;
        void showExport(tableType, purpose, scrapeId, scheduler =>
          azad_order.getOrdersByRange(start, end, scheduler,
            date => date !== null && date >= start && date <= end));
      }
      break;
    }
    case 'get_periods':
      void ports.getBackgroundPort().then(port => {
        port?.postMessage({ action: 'periods', periods: availablePeriods });
      });
      break;
    case 'clear_cache':
      getScheduler().cache().clear();
      notice.showNotificationBar(
        'Amazon Order History Reporter Chrome' +
          ' Extension\n\n' +
          'Cache cleared',
        document
      );
      break;
    case 'scrape_state':
      if (msg.scrape) {
        handleScrapeState(msg.scrape as ScrapeSnapshot);
      }
      break;
    case 'abort':
      activeScrapeId = null;
      resetScheduler('aborted');
      break;
    default:
      console.debug('inject.ts ignoring msg.action: ' + action);
  }
}

let availablePeriods: number[] = [];
if (window.top === window && isOrderPage(location.href)) {
  availablePeriods = periods.periodsFromDoc(document);
  ports.addMessageListener(msg =>
    handleMessageFromBackgroundToRootContentPage(msg as Record<string, unknown>)
  );
  void ports.getBackgroundPort();
}
