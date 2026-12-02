/* Copyright(c) 2024 Philip Mulcahy. */

export function addBanner(statusText?: string): void {
  removeBanner();
  const parent = document.body;
  console.log('Adding azad_banner');
  const a = document.createElement('div');
  a.setAttribute('class', 'azad_banner');
  a.setAttribute('title', 'show that we are doing stuff');
  a.innerHTML = `
<h2>Scraping Amazon order history</h2>
<div class="azad_banner_status"></div>
<table>
  <tr>
    <td>
      Your results table should appear on this tab, and this message should
      disappear when all the scraped data has been filled in.
      <br/>
      Until then, you can follow progress by...
      <ul>
        <li>observing the orange and blue progress_bar bar above.</li>
        <li>
          opening the control popup and looking at the task state counts.
          The counts are shown on the right hand side of the pane, next to the
          orange status box.
        </li>
    </td>
  </tr>
</table>
  `;

  parent.insertBefore(
    a,
    parent.firstChild
  );
  parent.insertBefore(
    document.createElement('br'),
    parent.firstChild
  );
  if (statusText) {
    updateBannerStatus(statusText);
  }
}

export function updateBannerStatus(statusText: string): void {
  const statusElem = document.body.querySelector('.azad_banner_status');
  if (statusElem !== null) {
    statusElem.textContent = statusText;
  }
}

export function removeBanner(): void {
  const parent = document.body;
  const elem = parent.querySelector('[class="azad_banner"]');
  if ( elem !== null ) {
      console.log('removing existing azad_banner');
      elem.parentNode!.removeChild(elem);
  }
}
