// Sanity check of the driver against the static mockup: node --experimental-websocket selftest.mjs
import { launch } from './bidi.mjs';
const page = await launch();
try {
  const url = new URL('../mockup/index.html?view=analyse', import.meta.url).href;
  for (const [w, h] of [[1440, 900], [1280, 800], [390, 844]]) {
    await page.viewport(w, h);
    await page.goto(url);
    console.log(JSON.stringify(await page.layout()));
  }
  await page.viewport(390, 844);
  await page.shot(new URL('../shots/analyse-390.png', import.meta.url));
  await page.eval(`(addEventListener('keydown',e=>document.body.dataset.key=e.key),addEventListener('click',()=>document.body.dataset.clicked=1),1)`);
  await page.press('ArrowLeft');
  await page.click('.board-tools button');
  console.log(await page.eval(`[document.body.dataset.key, document.body.dataset.clicked]`), 'errors:', page.errors);
} finally {
  await page.close();
}
