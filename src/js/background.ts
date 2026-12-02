/* Copyright(c) 2018-2023 Philip Mulcahy. */

'use strict';

import { isOrderPage } from './url';
import * as cachestuff from './cachestuff';
import * as msg from './message_types';
import { ClearedScrapeResult, ScrapeManager, ScrapeSnapshot } from './scrape';

export interface ScrapeMessage {
  action: 'scrape_years' | 'scrape_range' | 'scrape_page';
  table_type?: string;
  years?: number[];
  start_date?: string;
  end_date?: string;
  scrape_id?: string;
}

export interface ScrapeCompleteMessage {
  action: 'scrape_complete';
  scrape_id?: string;
  failure?: string;
}

export interface StatisticsUpdateMessage {
  action: 'statistics_update';
  statistics: Record<string, number>;
}

type BackgroundMessage = ScrapeMessage | ScrapeCompleteMessage |
  StatisticsUpdateMessage | { action: 'periods'; periods: number[] } | { action: 'abort' | 'clear_cache' | 'keepalive' | 'get_periods' };

const content_ports: Record<string, chrome.runtime.Port> = {};
let control_port: msg.ControlPort | null = null;

const scrapes = new ScrapeManager(() => crypto.randomUUID());
const SCRAPE_WATCHDOG_INTERVAL_MS = 10_000;
let scrapeWatchdogTimer: ReturnType<typeof setInterval> | null = null;

function stopScrapeWatchdog(): void {
  if (scrapeWatchdogTimer !== null) {
    clearInterval(scrapeWatchdogTimer);
    scrapeWatchdogTimer = null;
  }
}

function handleExpiredScrape(expired: ClearedScrapeResult): void {
  console.warn(
    `scrape ${expired.snapshot.id} (${expired.snapshot.label}) timed out waiting for progress`
  );
  publishScrapeState(expired.snapshot, expired.ownerPortKey);
}

function ensureScrapeWatchdog(): void {
  if (scrapeWatchdogTimer !== null) {
    return;
  }

  scrapeWatchdogTimer = setInterval(() => {
    if (!scrapes.active()) {
      stopScrapeWatchdog();
      return;
    }

    const expired = scrapes.expireIfStale();
    if (expired) {
      stopScrapeWatchdog();
      handleExpiredScrape(expired);
    }
  }, SCRAPE_WATCHDOG_INTERVAL_MS);
}

function postControlMessage(message: msg.ControlPortMessage): void {
  if (!control_port) {
    return;
  }

  try {
    control_port.postMessage(message);
  } catch (ex) {
    console.debug('cannot post message to control port', ex);
  }
}

function publishScrapeState(
  snapshot: ScrapeSnapshot,
  ownerPortKey?: string | null,
): void {
  const message = {
    action: 'scrape_state' as const,
    scrape: snapshot,
  };

  postControlMessage(message);

  const portKey =
    ownerPortKey !== undefined
      ? ownerPortKey
      : (scrapes.getActive(snapshot.id)?.portKey() ?? null);

  if (portKey && content_ports[portKey]) {
    try {
      content_ports[portKey].postMessage(message);
    } catch (ex) {
      console.debug('cannot post scrape_state to content port', ex);
    }
  }
}

function describeScrape(scrapeMsg: ScrapeMessage): string {
  if (scrapeMsg.action === 'scrape_page') {
    return 'This page';
  }
  if (scrapeMsg.years && scrapeMsg.years.length > 0) {
    return scrapeMsg.years.join(', ');
  }

  if (scrapeMsg.start_date && scrapeMsg.end_date) {
    return `${String(scrapeMsg.start_date).slice(0, 10)} -> ${String(scrapeMsg.end_date).slice(0, 10)}`;
  }

  return scrapeMsg.table_type ?? 'scrape';
}

async function getBestContentPortWithKey(): Promise<{
  key: string;
  port: chrome.runtime.Port;
} | null> {
  const [activeTab] = await chrome.tabs.query({
    active: true, lastFocusedWindow: true
  });

  // sorted for consistency
  const keys = Object.keys(content_ports)
    .filter(k => k.startsWith('azad_inject:'))
    .sort((a,b) => {
      if (a>b) { return 1; }
      else if (b>a) { return -1; }
      else { return 0; }
    });

  console.log('getBestContentPort() keys:', keys);

  for (const key of keys) {
    const port = content_ports[key];
    const sender: chrome.runtime.MessageSender = port.sender!;
    const tab: chrome.tabs.Tab = sender.tab!;

    try {
      if (activeTab && tab.id == activeTab.id ) {
        return { key, port };
      }
    } catch (ex) {
      console.warn(ex);
    }
  }

  return null;
}

function broadcastToRootContentPages(msg: BackgroundMessage): void {
  const rootKeys = Object.keys(content_ports).filter(
    k => k.startsWith('azad_inject'));

  const rootPorts = rootKeys.map(rk => content_ports[rk]);

  for (const port of rootPorts) {
    try {
      port.postMessage(msg);
    } catch (ex) {
      console.warn('error when sending msg to content port', ex);
    }
  }
}

function handleMessageFromContentScript(msg: BackgroundMessage) {
  try {
    console.log('handleMessageFromContentScript handling', msg.action);
    switch (msg.action) {
      case 'periods':
        postControlMessage(msg);
        break;
      case 'statistics_update':
        if (control_port) {
          try {
            // Evaluated implicitly now because of structural StatisticsUpdateMessage definition
            control_port.postMessage(msg);
          } catch (ex) {
            console.debug(
              'cannot post stats msg to non-existent control port');
          }
        }

        {
          const active = scrapes.active();
          const statsMap = msg.statistics as Record<string, number> | undefined;
          if (active && statsMap) {
              const completed =
                (statsMap.COMPLETED_COUNT ?? 0) + (statsMap.CACHE_HIT_COUNT ?? 0);
              const total =
                completed +
                (statsMap.QUEUED_COUNT ?? 0) +
                (statsMap.RUNNING_COUNT ?? 0);
              if (
                total > 0 &&
                active.updateProgress({
                  phase: `fetching ${active.tableType} (${completed}/${total} requests complete)`,
                  completed,
                  total,
                })
              ) {
                publishScrapeState(active.snapshot());
              }
          }
        }

        break;
      case 'keepalive':
        console.debug('got keepalive');
        break;
      case 'scrape_complete':
        if (msg.scrape_id) {
          const ownerPortKey = scrapes.getActive(msg.scrape_id)?.portKey() ?? null;
          const completed = msg.failure
            ? scrapes.fail(msg.scrape_id, msg.failure)
            : scrapes.complete(msg.scrape_id);
          console.log(
            `scrape_complete for ${msg.scrape_id}: ${completed ? 'COMPLETED' : 'ignored (not active)'}`
          );
          if (completed) {
            stopScrapeWatchdog();
            publishScrapeState(completed, ownerPortKey);
          }
        }
        break;
      default:
        console.debug('unknown action: ' + (msg as BackgroundMessage).action);
        break;
    }
  } catch(e) {
    console.error(
      'handleMessageFromContentScript caught', e, 'while handling', msg);
  }
}

async function handleMessageFromControl(msg: BackgroundMessage) {
  try {
    console.log('handleMessageFromControl handling', msg);
    switch (msg.action) {
      case 'scrape_years':
      case 'scrape_range':
      case 'scrape_page':
        {
          const table_type = msg.table_type || 'orders';
          if (table_type !== 'orders' && table_type !== 'items') {
            postControlMessage({ action: 'export_unavailable', periods: [] });
            break;
          }
          const label = describeScrape(msg);
          const started = scrapes.tryStart(
            label,
            'orders',
            undefined,
            table_type,
          );

          if (started.ok === false) {
            console.warn(
              `Refusing scrape (${label}): scrape ${started.active.id} (${started.active.label}) is already running`
            );
            postControlMessage({
              action: 'scrape_refused',
              active_label: started.active.label,
              scrape: started.active,
            });
            break;
          }

          if (started.expired) {
            handleExpiredScrape(started.expired);
          }

          const scrape = started.scrape;
          const scrapeId = scrape.id;
          ensureScrapeWatchdog();
          publishScrapeState(scrape.snapshot());

          const target = await getBestContentPortWithKey();

          if (!target) {
            console.warn(
              `AZAD_DIAGNOSTICS: no appropriate content page port found for scrape ${scrapeId}; failing scrape`
            );
            const failed = scrapes.fail(scrapeId, 'no Amazon tab found');
            stopScrapeWatchdog();
            if (failed) {
              publishScrapeState(failed);
            }
            break;
          }

          if (!scrapes.getActive(scrapeId) || !scrape.bindPort(target.key)) {
            console.log(
              `scrape ${scrapeId} was cleared before dispatch; not starting`
            );
            break;
          }

          publishScrapeState(scrape.snapshot(), target.key);

          try {
            target.port.postMessage({ ...msg, scrape_id: scrapeId });
            scrape.markRunning(`fetching ${scrape.tableType}`);
            publishScrapeState(scrape.snapshot(), target.key);
          } catch (ex) {
            console.warn(
              'handleMessageFromControl caught', ex, 'when dispatching scrape; failing scrape'
            );
            const failed = scrapes.fail(scrapeId, 'dispatch failed');
            stopScrapeWatchdog();
            if (failed) {
              publishScrapeState(failed, target.key);
            }
          }
        }

        break;
      case 'get_periods': {
        const target = await getBestContentPortWithKey();
        if (target) {
          target.port.postMessage({ action: 'get_periods' });
        } else {
          postControlMessage({ action: 'periods', periods: [] });
        }
        break;
      }
      case 'clear_cache':
        broadcastToRootContentPages(msg);
        break;
      case 'abort':
        {
          const aborted = scrapes.abort();
          stopScrapeWatchdog();
          console.log(
            'abort received: scrape aborted',
            aborted ? `(was ${aborted.snapshot.id}: ${aborted.snapshot.label})` : '(was idle)'
          );
          broadcastToRootContentPages(msg);
          if (aborted) {
            publishScrapeState(aborted.snapshot, aborted.ownerPortKey);
          }
        }
        break;
      default:
        console.warn('unknown action: ' + (msg as BackgroundMessage).action);
        break;
    }
  } catch(e) {
    console.error('handleMessageFromControl caught', e, 'while handling', msg);
  }
}

function registerConnectionListener() {
  chrome.runtime.onConnect.addListener((port) => {
    console.log('new connection from ' + port.name);
    const portNamePrefix = port.name.split(':')[0];

    function getContentPortKey(port: chrome.runtime.Port): string {
      const name = port?.name;
      const tabId = port?.sender?.tab?.id?.toString() ?? '?';
      const key = `${name}#${tabId}`;
      return key;
    }

    switch (portNamePrefix) {
      case 'azad_inject':
        {
          if (port.sender?.frameId !== 0 || !isOrderPage(port.sender.url)) {
            port.disconnect();
            return;
          }
          const portKey = getContentPortKey(port);
          console.log('adding content port', portKey);
          content_ports[portKey] = port;

          port.onDisconnect.addListener(() => {
            const key = getContentPortKey(port);

            if (key != null && typeof(key) != 'undefined') {
              console.log('removing disconnected port', key);
              delete content_ports[key];
              const failed = scrapes.failForPort(key, 'tab disconnected');
              if (failed) {
                stopScrapeWatchdog();
                console.log(
                  `failed scrape ${failed.snapshot.id} (${failed.snapshot.label}) on port disconnect`
                );
                publishScrapeState(failed.snapshot);
              }
            }
          });

          port.onMessage.addListener((msg) => {
            handleMessageFromContentScript(msg as BackgroundMessage);
          });
        }

        break;
      case 'azad_control':
        if (port.sender?.url !== chrome.runtime.getURL('popup.html')) {
          port.disconnect();
          return;
        }
        control_port = port;

        port.onDisconnect.addListener(() => {
          if (control_port === port) {
            control_port = null;
          }
        });

        {
          const active = scrapes.active();
          if (active) {
            postControlMessage({
              action: 'scrape_state',
              scrape: active.snapshot(),
            });
          }
        }

        port.onMessage.addListener(async (msg) => {
          handleMessageFromControl(msg as BackgroundMessage);
        });

        break;

      default:
        port.disconnect();
    }
  });
}

function registerVersionUpdateListener() {
  chrome.runtime.onInstalled.addListener((details) => {
    console.log(
      `Chrome onInstalled (${details.reason}): clearing AZAD cache entries` +
        ' directly from background storage so existing cached data cannot' +
        ' conflict with the new version.'
    );

    void Promise.all([
      cachestuff.clearAllCachesInBackground(),
      chrome.storage.local.remove('Azad_StrategyStats_global'),
    ]);
  });
}

registerVersionUpdateListener();
registerConnectionListener();
