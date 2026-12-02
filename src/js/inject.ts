/* Copyright(c) 2016-2020 Philip Mulcahy. */

'use strict';

import * as azad_order from './order';
import * as azad_table from './table';
import * as banner from './banner';
import {dateToDateIsoString} from './date';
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

async function reportScrapeComplete(scrapeId: string | undefined): Promise<void> {
  if (!scrapeId) {
    return;
  }

  try {
    const bgPort = await ports.getBackgroundPort();
    bgPort?.postMessage({ action: 'scrape_complete', scrape_id: scrapeId });
  } catch (ex) {
    console.warn('failed to report scrape_complete', ex);
  }
}

async function fetchAndShowOrdersByYears(
  years: number[],
  tableType: string,
  scrapeId?: string,
): Promise<HTMLTableElement|undefined> {
  try {
    if ( document.visibilityState != 'visible' ) {
      console.log(
        'fetchAndShowOrdersByYears() returning without doing anything: ' +
        'tab is not visible'
      );
      return;
    }

    if (scrapeId && activeScrapeId !== scrapeId) {
      activeScrapeId = scrapeId;
    }

    const purpose: string = years.join(', ');
    resetScheduler(purpose);

    const orderPromises = azad_order.getOrdersByYear(
      years,
      getScheduler(),
      () => true,
    );

    const table = await azad_table.display(
      orderPromises,
      tableType,
      true,
      () => isCurrentScrape(scrapeId),
    );
    if (table && _stats.get(stats.OStatsKey.LIST_PAGE_FAILURE_COUNT) > 0) {
      const warning = document.createElement('p');
      warning.textContent =
        'Some Amazon order pages could not be read. This export may be incomplete.';
      table.before(warning);
    }
    return table;
  } finally {
    await reportScrapeComplete(scrapeId);
  }
}

async function fetchAndShowOrdersByRange(
  start_date: Date, end_date: Date,
  beautifulTable: boolean,
  tableType: string,
  scrapeId?: string,
): Promise<HTMLTableElement|undefined> {
  try {
    console.info(`fetchAndShowOrdersByRange(${start_date}, ${end_date})`);

    if ( document.visibilityState != 'visible' ) {
      console.log(
        'fetchAndShowOrdersByRange() returning without doing anything: ' +
        'tab is not visible'
      );
      return;
    }

    if (scrapeId && activeScrapeId !== scrapeId) {
      activeScrapeId = scrapeId;
    }

    const purpose: string
      = dateToDateIsoString(start_date)
      + ' -> '
      + dateToDateIsoString(end_date);

    resetScheduler(purpose);

    const orders = azad_order.getOrdersByRange(
      start_date,
      end_date,
      getScheduler(),
      function (d: Date|null): boolean {
        if (!d) {
          return false;
        }
        return d >= start_date && d <= end_date;
      },
    );

    const table = await azad_table.display(
      orders,
      tableType,
      beautifulTable,
      () => isCurrentScrape(scrapeId),
    );
    if (table && _stats.get(stats.OStatsKey.LIST_PAGE_FAILURE_COUNT) > 0) {
      const warning = document.createElement('p');
      warning.textContent =
        'Some Amazon order pages could not be read. This export may be incomplete.';
      table.before(warning);
    }
    return table;
  } finally {
    await reportScrapeComplete(scrapeId);
  }
}

function handleMessageFromBackgroundToRootContentPage(msg: Record<string, unknown>): void {
  const action = msg.action as string;
  switch(action) {
    case 'scrape_years':
      {
        const years = msg.years as number[] | undefined;
        const tableType = (msg.table_type as string) || 'orders';
        const scrapeId = msg.scrape_id as string | undefined;
        if (years) {
          void fetchAndShowOrdersByYears(years, tableType, scrapeId);
        } else {
          void reportScrapeComplete(scrapeId);
        }
      }
      break;
    case 'scrape_range':
      {
        const start_date: Date = new Date(msg.start_date as string);
        const end_date: Date = new Date(msg.end_date as string);
        const tableType = (msg.table_type as string) || 'orders';
        const scrapeId = msg.scrape_id as string | undefined;
        void fetchAndShowOrdersByRange(
          start_date,
          end_date,
          true,
          tableType,
          scrapeId,
        );
      }
      break;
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
