// Helpers to run a review in the UI and harvest everything visible.
export const INTERCEPT = `(()=>{if(window.__saved)return 1;window.__saved=[];const o=URL.createObjectURL.bind(URL);URL.createObjectURL=(b)=>{b.text().then(t=>window.__saved.push(t));return o(b)};HTMLAnchorElement.prototype.click=function(){window.__lastDownload=this.download};return 1})()`;
export const HARVEST = `(()=>({
  status: document.querySelector('#status').textContent,
  moves: [...document.querySelectorAll('#review-moves .mv')].map(b=>({text:b.textContent, glyph:b.querySelector('span')?.className??null})),
  summary: [...document.querySelectorAll('#summary span')].map(s=>s.textContent),
  graph: document.querySelector('#graph path')?.getAttribute('d')??null,
  dots: [...document.querySelectorAll('#graph circle')].map(c=>[+c.getAttribute('cx'),+c.getAttribute('cy'),c.style.fill]),
  blank: document.querySelector('#graph rect') ? [document.querySelector('#graph rect').getAttribute('x'), document.querySelector('#graph rect').getAttribute('width')] : null,
  compare: document.querySelector('#compare-title').textContent,
  runText: document.querySelector('#review-run').textContent,
}))()`;
export async function runReview(ui, { strength = '250000', timeout = 600000 } = {}) {
  const { page } = ui;
  await page.eval(INTERCEPT);
  if (await page.eval(`document.querySelector('#tab-review').getAttribute('aria-selected')`) !== 'true') await page.click('#tab-review');
  await ui.wait(200);
  if (await page.eval(`!document.querySelector('#review-again').hidden`)) { await page.click('#review-again'); await ui.wait(100); }
  await ui.setValue('#strength', strength);
  const t0 = Date.now();
  await page.click('#review-run');
  await ui.wait(300);
  while (Date.now() - t0 < timeout) {
    const running = await page.eval(`!document.querySelector('#review-progress').hidden`);
    if (!running) break;
    await ui.wait(500);
  }
  return { ms: Date.now() - t0, ...(await page.eval(HARVEST)) };
}
export async function savePgn(ui) {
  await ui.page.eval(INTERCEPT);
  await ui.page.eval('(document.activeElement.blur(),1)');
  await ui.page.press('Control+s');
  await ui.wait(400);
  return ui.page.eval('({text: window.__saved.at(-1) ?? null, name: window.__lastDownload ?? null})');
}
