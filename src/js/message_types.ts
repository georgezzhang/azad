/* Copyright(c) 2023 Philip Mulcahy. */

import { ScrapeSnapshot } from './scrape';

type ControlPortMessagePeriods = {
    action: 'periods' | 'export_unavailable';
    periods: number[];
}

type ControlPortMessageScrapeState = {
    action: 'scrape_state';
    scrape: ScrapeSnapshot;
}

type ControlPortMessageScrapeRefused = {
    action: 'scrape_refused';
    active_label: string;
    scrape: ScrapeSnapshot;
}

export type ControlPortMessage =
    | { action: 'statistics_update'; statistics: Record<string, number> }
    | ControlPortMessagePeriods

    | ControlPortMessageScrapeState
    | ControlPortMessageScrapeRefused;

export interface ControlPort {
    postMessage: (msg: ControlPortMessage) => void;
}
