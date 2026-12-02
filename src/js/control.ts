/* Copyright(c) 2019 Philip Mulcahy. */

'use strict';

import $ from 'jquery';
import * as settings from './settings';
import * as util from './util';
import { ScrapeSnapshot, ScrapeState } from './scrape';

// Keep library callback exceptions out of the browser console.
$.Deferred.exceptionHook = undefined;

interface BackgroundMessage {
  action: string;
  statistics?: {
    QUEUED_COUNT: number;
    RUNNING_COUNT: number;
    [key: string]: number;
  };
  purpose?: string;
  periods?: number[];
  active_label?: string;
  scrape?: ScrapeSnapshot;
}

function updateStateText(state_string: string) {
  console.log('updateStateText', state_string);
  $('#azad_state').text(state_string);
}

function activateIdle(): void {
  console.log('activateIdle');
  actionsShowOnly(['azad_clear_cache', 'azad_hide_controls']);
}

function activateScrapingUI(years: number[] | string | undefined): void {
  console.log('activateScrapingUI');
  actionsShowOnly(['azad_stop', 'azad_hide_controls']);
  try {
    const yearsText = typeof years !== 'undefined'
      ? (Array.isArray(years) ? years.join(',') : years)
      : '';
    updateStateText('scraping ' + yearsText);
  } catch (ex) {
    console.log('control.activateScrapingUI blew up with: ', ex);
  }
}

function activateDone(purpose: string | undefined): void {
  console.log('activateDone');
  actionsShowOnly([
    'azad_clear_cache', 'azad_hide_controls'
  ]);
  updateStateText(purpose || '');
}

function actionsShowOnly(button_ids: string[]): void {
  $('.azad_action').addClass('hidden');
  button_ids.forEach( id => $('#' + id).removeClass('hidden') );
}

function handleScrapeState(scrape: ScrapeSnapshot): void {
  switch (scrape.state) {
    case ScrapeState.STARTING:
    case ScrapeState.RUNNING:
      activateScrapingUI(scrape.label);
      if (scrape.progress.phase) {
        updateStateText(`${scrape.label}: ${scrape.progress.phase}`);
      }
      break;
    case ScrapeState.COMPLETED:
      activateDone(scrape.label);
      break;
    case ScrapeState.ABORTED:
      activateIdle();
      updateStateText('Scrape cancelled');
      break;
    case ScrapeState.FAILED:
      activateIdle();
      updateStateText(
        scrape.error ? `Scrape failed: ${scrape.error}` : 'Scrape failed'
      );
      break;
  }
}

let background_port: chrome.runtime.Port|null = null;
function connectToBackground() {
  console.log('connectToBackground');

  background_port = chrome.runtime.connect({ name: 'azad_control' });

  background_port.onDisconnect.addListener(() => {
    console.warn('AZAD_DIAGNOSTICS: control.ts background_port disconnected');
  });

  background_port.onMessage.addListener( (msg: BackgroundMessage) => {
    switch(msg.action) {
      case 'statistics_update':
        console.info('control got statistics update');
        if (msg.statistics) {
          const text = Object.entries(msg.statistics)
          .map(([k,v]) => {return k + ':' + v;})
          .join('; ');
          $('#azad_statistics').text(text);
        }
        break;
      case 'periods':
        renderPeriods(msg.periods ?? []);
        break;
      case 'export_unavailable':
        activateIdle();
        updateStateText('Select Orders or Items');
        break;
      case 'scrape_state':
        if (msg.scrape) {
          console.info('control got scrape_state message:', msg.scrape.state);
          handleScrapeState(msg.scrape);
        }
        break;
      case 'scrape_refused':
        {
          const activeLabel = msg.active_label || 'another scrape';
          console.info('control got scrape_refused message:', activeLabel);
          activateScrapingUI(activeLabel);
          updateStateText(`Already scraping ${activeLabel} — click Stop to cancel`);
        }
        break;
      default:
        console.warn('unknown action: ' + msg.action);
    }
  });

  background_port.postMessage({ action: 'get_periods' });
}

function renderPeriods(periods: number[]): void {
  showMonthsButtons(periods.filter(p => p <= 12));
  showYearButtons(periods.filter(p => p >= 2000));
  $('#azad_export_page').prop('disabled', periods.length === 0);
}

function registerActionButtons() {
  $('#azad_export_page').on('click', async () => {
    const tableType = await settings.getString('azad_table_type');
    background_port?.postMessage({ action: 'scrape_page', table_type: tableType });
  });

  try {
    $('#azad_clear_cache').on('click', () => {
      if (background_port) {
        console.log('clear cache clicked');
        background_port.postMessage({action: 'clear_cache'});
      } else {
        console.warn('clear cache clicked, but I have no background port');
      }
    });

    $('#azad_stop').on('click', () => {
      console.log('stop clicked');
      handleStopClick();
    });

    $('#azad_hide_controls').on('click', () => {
      console.log('closing popup');
      window.close();
    });

  } catch(ex) {
    console.warn('registerActionButtons caught: ' + ex);
  }
}

function showYearButtons(years: number[]) {
  console.log('show year buttons', years);
  const got_some_years: boolean = years.length > 0;
  $('.azad_year_button').remove();
  maybeShowMissingYearsMessage(got_some_years);
  years.sort().reverse().forEach( year => {
    $('#azad_year_list').append(
      '<button class="azad_year_button" value="' + year + '">' + year + '</button>'
    );
  });
  $('.azad_year_button').on('click', handleYearClick);
}

function maybeShowMissingYearsMessage(gotSomeYears: boolean) {
  document.getElementById('azad_year_missing_message')!.textContent =
    gotSomeYears ? '' : 'Open Your Orders on Amazon US to select a date range.';
}

function showMonthsButtons(month_counts: number[]): void {
  console.log('show month buttons', month_counts);
  $('.azad_months_button').remove();
  const classes = 'azad_months_button';
  console.log('showMonthButtons(...) classes = ' + classes);
  month_counts.sort().forEach( month_count => {
    $('#azad_year_list').append(
      '<button class="' + classes + '" value="' + month_count + '" >' +
      month_count + 'm</button>'
    );
  });
  console.log('showMonthButtons(...) buttons placed');
  $('.azad_months_button').on('click', handleMonthsClick);
  console.log('showMonthButtons(...) buttons wired up');
}

async function handleYearClick(evt: JQuery.TriggeredEvent<HTMLElement, undefined, HTMLElement, HTMLElement>) {
  const button = evt.target as HTMLButtonElement;
  const year: number = parseInt(button.value);
  const years: number[] = [year];
  activateScrapingUI(years);
  const tableType = await settings.getString('azad_table_type');
  if (background_port) {
    console.log('sending scrape_years', year, 'message');
    try {
      background_port.postMessage({
        action: 'scrape_years',
        years: years,
        table_type: tableType,
      });
    } catch (ex) {
      console.log(ex);
    }
  } else {
    console.warn('background_port not set');
  }
}

function setVersion() {
  const elem = document.getElementById('azad_version');
  if (!elem) {
    return;
  }

  const text = chrome.runtime.getManifest().version;
  elem.textContent = text;
}

async function handleMonthsClick(evt: JQuery.TriggeredEvent<HTMLElement, undefined, HTMLElement, HTMLElement>) {
  const button = evt.target as HTMLButtonElement;
  const month_count = Number(button.value);
  const end_date = new Date();
  const start_date = util.subtract_months(end_date, month_count);
  activateScrapingUI([month_count]);
  const tableType = await settings.getString('azad_table_type');
  if (background_port) {
    console.log('sending scrape_range', start_date, end_date, 'message');
    background_port.postMessage({
      action: 'scrape_range',
      start_date: start_date,
      end_date: end_date,
      table_type: tableType,
    });
  } else {
    console.warn('background_port not set');
  }
}

function handleStopClick() {
  if (background_port) {
    background_port.postMessage({action: 'abort'});
  }
  activateIdle();
  updateStateText('Scrape cancelled');
}

function init() {
  settings.initialiseUi();
  settings.registerTableTypeRadioButtons();
  console.log('init');
  setVersion();
  activateIdle();
  connectToBackground();
  registerActionButtons();
}

$(document).ready( () => init() );
