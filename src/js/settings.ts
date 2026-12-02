/* Copyright(c) 2019, 2023 Philip Mulcahy. */

const KEYS = ['azad_table_type', 'show_totals_in_csv', 'show_invoice_links',
  'show_category_in_items_view'] as const;

export async function getBoolean(key: string): Promise<boolean> {
  if (!KEYS.includes(key as typeof KEYS[number])) {
    return false;
  }
  const values = await chrome.storage.local.get(key);
  return values[key] === true;
}

export async function getString(key: string): Promise<string> {
  if (key !== 'azad_table_type') {
    return '';
  }
  const values = await chrome.storage.local.get(key);
  return values[key] === 'items' ? 'items' : 'orders';
}

export async function initialiseUi(): Promise<void> {
  for (const key of KEYS) {
    if (key === 'azad_table_type') {
      continue;
    }
    const input = document.getElementById(key) as HTMLInputElement;
    input.checked = await getBoolean(key);
    input.addEventListener('change', () => {
      void chrome.storage.local.set({ [key]: input.checked });
    });
  }
}

export async function registerTableTypeRadioButtons(): Promise<void> {
  const key = 'azad_table_type';
  const current = await getString(key);
  for (const type of ['orders', 'items']) {
    const input = document.getElementById(`azad_show_${type}`) as HTMLInputElement;
    input.checked = current === type;
    input.addEventListener('change', () => {
      if (input.checked) {
        void chrome.storage.local.set({ [key]: type });
      }
    });
  }
}
