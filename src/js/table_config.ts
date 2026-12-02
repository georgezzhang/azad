/* Copyright(c) 2024,2025 Philip Mulcahy. */

import * as azad_entity from './entity';
import * as azad_item from './item';
import * as azad_order from './order';
import * as colspec from './colspec';
import * as datatable_wrap from './datatable_wrap';
import {dateToDateIsoString} from './date';
import * as settings from './settings';
import * as urls from './url';


export function getCols(table_type: string): Promise<colspec.ColSpec[]> {
  const waits: Promise<boolean>[] = [];
  const results: colspec.ColSpec[] = [];

  // TODO: this should be a(n) map/object and lookup func.
  const cols = table_type === 'items' ? ITEM_COLS : ORDER_COLS;

  cols.forEach( col => {
    if (col?.sites?.test(urls.getSite()) ?? true) {
      const visible_promise = col.visibility ?
        col.visibility() :
        Promise.resolve(true);
      waits.push(visible_promise);
      visible_promise.then( visible => {
        if ( visible ) {
          results.push( col );
        }
      });
    }
  });

  /* eslint-disable */
  return Promise.all(waits).then( _ => results );
  /* eslint-enable */
}

const TAX_HELP = 'Caution: tax is often missing when not supplied by Amazon, cancelled, or pre-order.';

async function category_enabled(): Promise<boolean> {
  let show_category_in_items_view = true;
  try {
    show_category_in_items_view = await settings.getBoolean(
      'show_category_in_items_view');
  } catch(ex) {
    console.log(
      'category_enabled() caught', ex, ' - maybe it has never been set?');
  }
  return show_category_in_items_view;
}

const ORDER_COLS: colspec.ColSpec[] = [
  {
    field_name: 'order id',
    render_func:
      async function (order: azad_entity.IEntity, td: HTMLElement) {
        const o = (order as azad_order.IOrder);
        const id = await o.id();
        td.textContent = id;
      },
    is_numeric: false,
  },
  {
    field_name: 'order url',
    value_promise_func_name: 'detail_url',
    is_numeric: false,
    hide_in_browser: true,
  },
  {
    field_name: 'items',
    render_func:
      async function(order: azad_entity.IEntity, td: HTMLElement) {
        const o = (order as azad_order.IOrder);
        const items = await azad_order.get_legacy_items(o);
        const ul = td.ownerDocument!.createElement('ul');
        for(const title in items) {
          if (Object.prototype.hasOwnProperty.call(items, title)) {
            const li = td.ownerDocument!.createElement('li');
            ul.appendChild(li);
            li.textContent = title + '; ';
          }
        }
        td.textContent = '';
        td.appendChild(ul);
        return null;
      },
    is_numeric: false,
  },
  {
    field_name: 'to',
    value_promise_func_name: 'who',
    is_numeric: false,
  }, {
    field_name: 'date',
    render_func:
      async function(
        entity: azad_entity.IEntity,
        td: HTMLElement
      ): Promise<null> {
        const order = entity as azad_order.IOrder;
        const d: Date|null = await order.date();
        td.textContent = d ? dateToDateIsoString(d): '?';
        return null;
      },
    is_numeric: false,
  }, {
    field_name: 'total',
    value_promise_func_name: 'total',
    is_numeric: true,
  }, {
    field_name: 'shipping',
    value_promise_func_name: 'postage',
    is_numeric: true,
    help: 'If there are only N/A values in this column, your login session' +
      ' may have partially expired, meaning you (and the extension) cannot' +
      ' fetch order details. Try clicking on one of the order links in the' +
      ' left hand column and then retrying the extension button you' +
      ' clicked to get here.',
  }, {
    field_name: 'shipping_refund',
    value_promise_func_name: 'postage_refund',
    is_numeric: true,
    help: 'If there are only N/A values in this column, your login session' +
      ' may have partially expired, meaning you (and the extension) cannot' +
      ' fetch order details. Try clicking on one of the order links in the' +
      ' left hand column and then retrying the extension button you' +
      ' clicked to get here.',
  }, {
    field_name: 'gift',
    value_promise_func_name: 'gift',
    is_numeric: true,
  }, {
    field_name: 'tax',
    value_promise_func_name: 'us_tax',
    is_numeric: true,
    help: TAX_HELP,
  }, {
    field_name: 'subscribe & save',
    value_promise_func_name: 'subscribe_and_save',
    is_numeric: true,
  }, {
    field_name: 'refund',
    value_promise_func_name: 'refund',
    is_numeric: true,
  }, {
    field_name: 'payments',
    render_func: (order: azad_entity.IEntity, td: HTMLElement) => {
      // TODO replace then with await
      return (order as azad_order.IOrder).payments().then( payments => {
        const ul = td.ownerDocument!.createElement('ul');
        td.textContent = '';

        payments.forEach(payment => {
          const li = document.createElement('li');
          li.textContent = (payment ? String(payment) : '-') + '; ';
          ul.appendChild(li);
        });
        datatable_wrap.invalidate();
        td.appendChild(ul);
        return null;
      });
    },
    is_numeric: false,
  }, {
    field_name: 'invoice',
    render_func: (order: azad_entity.IEntity, td: HTMLElement) => {
      return (order as azad_order.IOrder).invoice_url().then( url => {
        if ( url ) {
          td.textContent = url;
        } else {
          td.textContent = '';
        }
        return null;
      });
    },
    is_numeric: false,
    visibility: () => settings.getBoolean('show_invoice_links'),
  }
];

const ITEM_COLS: colspec.ColSpec[] = [
  {
    field_name: 'order id',
    render_func: async function(
      entity: azad_entity.IEntity,
      td: HTMLElement
    ): Promise<null> {
      const item = entity as azad_item.IItem;
      const order_id = item.order_header.id;
      td.textContent = order_id;
      return Promise.resolve(null);
    },
    is_numeric: false,
  }, {
    field_name: 'order url',
    render_func: async function(
      entity: azad_entity.IEntity,
      td: HTMLElement
    ): Promise<null> {
      const item = entity as azad_item.IItem;
      const order_detail_url = item.order_header.detail_url;
      td.textContent = order_detail_url;
      return Promise.resolve(null);
    },
    is_numeric: false,
    hide_in_browser: true,
  }, {
    field_name: 'order date',
    render_func: async function(
      entity: azad_entity.IEntity,
      td: HTMLElement
    ): Promise<null> {
      const item = entity as azad_item.IItem;
      const date = item.order_header.date;
      td.textContent = date ? dateToDateIsoString(date): '?';
      return Promise.resolve(null);
    },
    is_numeric: false,
  }, {
    field_name: 'quantity',
    value_promise_func_name: 'quantity',
    is_numeric: false,
  }, {
    field_name: 'description',
    render_func:
      function (entity: azad_entity.IEntity, td: HTMLElement): Promise<null> {
        const item = entity as azad_item.IItem;
        td.textContent = item.description;
        return Promise.resolve(null);
      },
    is_numeric: false,
  }, {
    field_name: 'item url',
    value_promise_func_name: 'url',
    is_numeric: false,
    hide_in_browser: true,
  }, {
    field_name: 'unit price',
    value_promise_func_name: 'unit_price',
    is_numeric: false,
  }, {
    field_name: 'total price',
    value_promise_func_name: 'total_price',
    is_numeric: false,
  }, {
    field_name: 'subscribe & save',
    value_promise_func_name: 'subscribe_and_save',
    is_numeric: true
  }, {
    field_name: 'ASIN',
    value_promise_func_name: 'asin',
    is_numeric: false,
  }, {
    field_name: 'category',
    value_promise_func_name: 'category',
    is_numeric: false,
    visibility: category_enabled,
  },
];
