import { launch } from '../../../../design/review/bidi.mjs';
export async function openUi(url, opts = {}) {
  const page = await launch({ port: 9471, ...opts });
  const h = {
    page,
    wait: (ms = 500) => page.eval(`new Promise(r=>setTimeout(r,${ms}))`),
    ev: (js) => page.eval(js),
    setValue: (sel, v) => page.eval(`(document.querySelector(${JSON.stringify(sel)}).value=${JSON.stringify(v)},1)`),
    async byText(scope, text) {
      const ok = await page.eval(`(()=>{const b=[...document.querySelectorAll('${scope} button')].find(b=>b.textContent.trim()===${JSON.stringify(text)});if(!b)return false;b.id='rv-target';return true})()`);
      if (!ok) throw new Error(`no button ${text}`);
      await page.click('#rv-target');
      await page.eval(`(document.querySelector('#rv-target')?.removeAttribute('id'),1)`);
    },
    async loadFen(fen) { await page.click('#fen'); await h.setValue('.dialog input', fen); await h.byText('.dialog', 'Load'); await h.wait(300); },
    async loadPgn(text) { await page.click('#open'); await h.setValue('.dialog textarea', text); await h.byText('.dialog', 'Load'); await h.wait(300); },
    state: () => page.eval(`({score:document.querySelector('#score').textContent,status:document.querySelector('#status').textContent,
      bar:document.querySelector('#evalbar').lastElementChild.textContent, barH:document.querySelector('#evalbar').firstElementChild.style.height,
      barBlack:document.querySelector('#evalbar').classList.contains('black-better'),
      lines:[...document.querySelectorAll('#lines .pv')].map(e=>e.innerText.replace(/\\s+/g,' ').trim()),
      toggle:document.querySelector('#engine-toggle').textContent, toggleDisabled:document.querySelector('#engine-toggle').disabled,
      cur:document.querySelector('#moves [aria-current=true]')?.textContent??null,
      restart:!document.querySelector('#restart').hidden, details:document.querySelector('#details pre').textContent,
      dialog:document.querySelector('.dialog')?.innerText.replace(/\\n+/g,' | ').slice(0,300)??null})`),
  };
  await page.goto(url);
  return h;
}
