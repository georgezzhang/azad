/* Copyright(c) 2026 Azad contributors. */

import type { AzadResponseEvent } from './request';
import { amazonRequestUrl } from './url';

const LOAD_TIMEOUT_MS = 20_000;
const POLL_INTERVAL_MS = 250;

export async function loadRenderedOrderList(
  url: string,
  isLive: () => boolean,
  isReady: (doc: Document) => boolean,
): Promise<AzadResponseEvent> {
  const requestType = 'get_page_of_headers';
  const initialUrl = amazonRequestUrl(url, requestType);
  if (!isLive()) {
    throw 'Order export stopped';
  }

  const frame = document.createElement('iframe');
  frame.tabIndex = -1;
  frame.setAttribute('aria-hidden', 'true');
  // Keep a viewport for Amazon's responsive layout while avoiding input or
  // focus in the embedded page.
  frame.style.cssText =
    'position:fixed;inset:0;width:100%;height:100%;opacity:0;pointer-events:none';
  frame.referrerPolicy = 'no-referrer';
  frame.src = initialUrl;

  let loaded = false;
  frame.addEventListener('load', () => { loaded = true; });
  const deadline = performance.now() + LOAD_TIMEOUT_MS;
  try {
    document.body.appendChild(frame);
    while (isLive()) {
      const doc = frame.contentDocument;
      const expired = performance.now() >= deadline;
      if (doc && doc.URL !== 'about:blank' && doc.documentElement) {
        let finalUrl: string;
        try {
          finalUrl = amazonRequestUrl(doc.URL, requestType);
        } catch {
          throw 'Amazon navigated away from the order list';
        }

        // At the deadline hand a recognized empty list to the pagination
        // parser. Amazon may omit an explicit empty state at the end.
        if (isReady(doc) || (loaded && expired)) {
          return {
            target: {
              responseText: doc.documentElement.outerHTML,
              responseURL: finalUrl,
            },
          };
        }
      } else if (loaded && !doc) {
        throw 'Amazon order list frame is inaccessible';
      }

      if (expired) {
        throw 'Timed out loading Amazon order list';
      }
      await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
    }
    throw 'Order export stopped';
  } finally {
    frame.remove();
  }
}
