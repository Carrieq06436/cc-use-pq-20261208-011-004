import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build} from '../ops/build.js';
import {interactiveEvidence} from '../ops/trace.js';
import {openChromium,view} from '../ops/browser.js';
import {startMarket} from '../market/http.js';

async function scenario(t) {
  const root = await mkdtemp(join(tmpdir(),'harvest-pair-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  await build(root);
  const server = await startMarket(root,{});
  t.after(() => server.close());
  const browser = await openChromium();
  t.after(() => browser.close());
  return {server,browser};
}

async function open(browser,server,performanceClass='desk') {
  const {page,context} = await view(browser,server.url,performanceClass,[]);
  await page.locator('[data-add="corn"]').click();
  await page.locator('#cart-open').click();
  await page.locator('#quote:not([disabled])').waitFor();
  await page.locator('#destination').selectOption('expo');
  await page.locator('#delivery-day').selectOption('1');
  return {page,context};
}

async function quoteItem(page,quantity=6) {
  const field = page.locator('[data-quantity="corn"]');
  await field.fill(String(quantity));
  await field.press('Tab');
  await page.locator('#quote').click();
  await page.locator('#quote-result').waitFor();
}

async function shared(page) {
  await page.locator('#shared-open').click();
  await page.locator('#shared-panel [id="shared-create"]').waitFor();
}

async function createDraft(page,actor) {
  await page.locator('#shared-actor').fill(actor);
  await page.locator('#shared-actor').dispatchEvent('change');
  const started = performance.now();
  await page.locator('#shared-create').click();
  await page.waitForFunction(() => document.querySelector('#shared-key')?.value.startsWith('draft-'));
  const key = await page.locator('#shared-key').inputValue();
  assert.match(key,/^draft-/);
  return {key,started};
}

function draftStatus(page) {
  return page.evaluate(() => {
    const entries = performance.getEntriesByType('resource')
      .filter(entry => entry.name.includes('/api/drafts'));
    return {
      requests:entries.map(entry => ({name:new URL(entry.name).pathname,
        transfer:entry.transferSize,start:entry.startTime,mark:performance.getEntriesByName('draft-ready')[0]?.startTime})),
      text:document.querySelector('#shared-state')?.textContent ?? '',
    };
  });
}

test('两台 Chromium 终端继续同一草稿并核对冲突取舍',async t => {
  const {server,browser} = await scenario(t);
  const first = await open(browser,server);
  t.after(() => first.context.close());
  await quoteItem(first.page);
  await shared(first.page);
  const created = await createDraft(first.page,'手机');
  const phoneStatus = await draftStatus(first.page);
  assert.match(phoneStatus.text,/已建立共享草稿/,'建立后提示可见');

  const second = await open(browser,server);
  t.after(() => second.context.close());
  await shared(second.page);
  await second.page.locator('#shared-key').fill(created.key);
  await second.page.locator('#shared-actor').fill('展位');
  await second.page.locator('#shared-actor').dispatchEvent('change');
  await second.page.locator('#shared-restore').click();
  await second.page.locator('#shared-editor').waitFor();
  const restored = await second.page.evaluate(() => ({
    status:document.querySelector('#shared-state').textContent,
    cart:document.querySelector('[data-quantity="corn"]').value,
    destination:document.querySelector('#destination').value,
    day:document.querySelector('#delivery-day').value,
  }));
  assert.match(restored.status,/版本/);
  assert.equal(restored.cart,'6');
  assert.equal(restored.destination,'expo');

  await second.page.locator('[data-quantity="corn"]').fill('7');
  await second.page.locator('[data-quantity="corn"]').press('Tab');
  await second.page.locator('#quote').click();
  await second.page.locator('#quote-result').waitFor();
  await second.page.locator('#shared-sync').click();
  await second.page.locator('#shared-version').filter({hasText:/版本记录/}).waitFor();
  await second.page.waitForFunction(() => document.querySelector('#shared-state')?.textContent.includes('同步'));
  assert.match(await second.page.locator('#shared-version').textContent(),/展位 v2/);

  await first.page.locator('[data-quantity="corn"]').fill('5');
  await first.page.locator('[data-quantity="corn"]').press('Tab');
  assert.equal(await first.page.locator('[data-quantity="corn"]').inputValue(),'5');
  await first.page.locator('#shared-sync').click();
  await first.page.locator('#shared-conflict-box').waitFor();
  assert.match(await first.page.locator('#shared-conflict-box').textContent(),/同一/);
  assert.equal(await first.page.locator('#shared-conflict-base').textContent(),'保留上次报价依据 · corn × 6 盒');
  assert.equal(await first.page.locator('#shared-conflict-incoming').textContent(),'本机修改 · 展馆自提 · 11月16日 · corn × 5 盒');
  await first.page.locator('#shared-choose-incoming').click();
  await first.page.locator('#shared-conflict-box').waitFor({state:'detached'});
  const codes = await (await fetch(server.url+'/api/drafts/'+created.key)).json();
  assert.deepEqual(codes.lines,[{sku:'corn',quantity:5}]);
  assert.equal(codes.conflict,null);
  const api = server.requests.filter(item => item.path.startsWith('/api/drafts'));
  assert.ok(api.some(item => item.path.endsWith('/choose')));
  assert.ok(api.filter(item => item.path.endsWith('/sync')).length >= 3);
});

test('确认成交后另一终端恢复仍拿到原确认，不按未成交提交',async t => {
  const {server,browser} = await scenario(t);
  const first = await open(browser,server);
  t.after(() => first.context.close());
  await quoteItem(first.page);
  await shared(first.page);
  const created = await createDraft(first.page,'手机');
  await quoteItem(first.page);
  await first.page.locator('#confirm').click();
  await first.page.locator('#receipt[data-number="order-1"]').waitFor();
  await first.page.locator('#shared-receipt [data-number="order-1"]').waitFor();
  const key = await first.page.locator('#shared-order-key').inputValue();
  assert.equal(key,'');
  const second = await open(browser,server);
  t.after(() => second.context.close());
  await shared(second.page);
  await second.page.locator('#shared-key').fill(created.key);
  await second.page.locator('#shared-actor').fill('展位');
  await second.page.locator('#shared-actor').dispatchEvent('change');
  await second.page.locator('#shared-restore').click();
  await second.page.locator('#shared-order[data-number="order-1"]').waitFor();
  assert.match(await second.page.locator('#shared-state').textContent(),/已确认成交/);
  await second.page.locator('#quote:not([disabled])').waitFor();
  assert.equal(await second.page.locator('#confirm').isDisabled(),true,
    '恢复后不得把已确认草稿当成可再次提交的未成交单');
  const order = await (await fetch(server.url+'/api/drafts/'+created.key)).json();
  assert.equal(order.order.number,'order-1');
  assert.equal(order.order.requestId,'req-'+order.order.requestId.split('req-')[1]);
  const archive = await (await fetch(server.url+'/api/order/'+order.order.requestId)).json();
  assert.equal(archive.number,'order-1');
  assert.deepEqual(archive.lines,order.order.lines);
});

test('恢复前库存变化后再核算显示当前报价，原报价指纹保留可查',async t => {
  const {server,browser} = await scenario(t);
  const first = await open(browser,server);
  t.after(() => first.context.close());
  await quoteItem(first.page);
  await shared(first.page);
  const created = await createDraft(first.page,'手机');
  const evidence = (await first.page.evaluate(() => performance.getEntriesByType('mark')
    .some(mark => mark.name==='quote-result')));
  assert.equal(evidence,true);
  const pickup = {destination:'expo',day:1,lines:[{sku:'corn',quantity:6}]};
  const competing = await (await fetch(server.url+'/api/quote',{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify(pickup)})).json();
  const order = await fetch(server.url+'/api/orders',{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify({requestId:'warehouse',
    pickup,proof:competing.proof})});
  assert.equal(order.status,201);
  const draft = await (await fetch(server.url+'/api/drafts/'+created.key)).json();
  assert.equal(draft.quote.valid,false);
  assert.ok(draft.quote.current);
  const second = await open(browser,server);
  t.after(() => second.context.close());
  await shared(second.page);
  await second.page.locator('#shared-key').fill(created.key);
  await second.page.locator('#shared-actor').fill('展位');
  await second.page.locator('#shared-actor').dispatchEvent('change');
  await second.page.locator('#shared-restore').click();
  await second.page.waitForFunction(() => document.querySelector('#shared-quote'));
  assert.match(await second.page.locator('#shared-quote').textContent(),/原报价已失效/);
  await second.page.locator('[data-quantity="corn"]').fill('4');
  await second.page.locator('[data-quantity="corn"]').press('Tab');
  await second.page.locator('#quote').click();
  await second.page.locator('#quote-result[data-feasible="true"]').waitFor();
  assert.match(await second.page.locator('#quote-result').textContent(),/corn-late/);
  const traces = await second.page.evaluate(() => {
    const marks = Object.fromEntries(performance.getEntriesByType('mark').map(entry => [entry.name,entry.startTime]));
    return {marks,resources:performance.getEntriesByType('resource').map(entry => ({
      path:new URL(entry.name).pathname,transfer:entry.transferSize,start:entry.startTime}))};
  });
  const sharedAssets = traces.resources.filter(item => item.path.startsWith('/assets/') &&
    item.path.includes('shared'));
  const submit = (await server.requests.filter(item => item.path.startsWith('/api/drafts'))).length;
  assert.ok(submit>=1);
  assert.ok(sharedAssets.length>=1,'按需入口已真实加载');
});
