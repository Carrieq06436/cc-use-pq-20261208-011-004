import {chromium} from 'playwright-core';
import {access,readFile} from 'node:fs/promises';
import {strict as assert} from 'node:assert';
import {boundStage,collectPage,interactiveEvidence,observePage,sharedEvidence} from './trace.js';
import {startMarket} from '../market/http.js';

export async function openChromium() {
  const executablePath = process.env.HARVEST_CHROMIUM ?? '/ms-playwright/chromium-1194/chrome-linux/chrome';
  await access(executablePath);
  return chromium.launch({headless:true,executablePath,timeout:15000,
    args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking']});
}

export async function view(browser, url, performanceClass, errors = []) {
  const narrow = performanceClass === 'slow-mobile';
  const context = await browser.newContext({
    viewport:narrow ? {width:390,height:844} : {width:1280,height:900},
    serviceWorkers:'block',acceptDownloads:true,
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror',error => errors.push(error.message));
    await page.addInitScript(observePage);
    const session = await context.newCDPSession(page);
    await session.send('Network.enable');
    await session.send('Network.setCacheDisabled',{cacheDisabled:true});
    await session.send('Network.emulateNetworkConditions',{
      offline:false,latency:narrow ? 120 : 20,
      downloadThroughput:narrow ? 100000 : 625000,uploadThroughput:narrow ? 45000 : 400000,
    });
    await session.send('Emulation.setCPUThrottlingRate',{rate:narrow ? 4 : 1});
    const navigation = await page.goto(url);
    assert.equal(navigation.status(),200);
    await page.locator('body[data-ready="true"] [data-sku="corn"]').waitFor();
    return {page,context,release:await navigation.headerValue('x-release')};
  } catch (error) {
    await context.close();
    throw error;
  }
}

async function detail(page) {
  await page.locator('[data-detail="corn"]').click();
  await page.locator('#batch-detail[data-ready="true"]').waitFor();
  assert.match(await page.locator('#batch-detail').textContent(),/corn-early.*corn-late/);
  await page.locator('#close-panel').click();
}

async function fill(page,qty,location) {
  await page.locator('[data-add="corn"]').click();
  await page.locator('#cart-open').click();
  await page.locator('#quote:not([disabled])').waitFor();
  const quantity = page.locator('[data-quantity="corn"]');
  await quantity.fill(String(qty));
  await quantity.press('Tab');
  await page.locator('#destination').selectOption(location);
  await page.locator('#delivery-day').selectOption('1');
  await page.locator('#quote').click();
}

async function waitProposal(page, ready) {
  const item = page.locator('#quote-result[data-feasible="'+ready+'"]');
  await item.waitFor();
  return item.textContent();
}

async function openShared(page) {
  await page.locator('#shared-open').click();
  await page.locator('#shared-panel [id="shared-key"]').waitFor();
}

// Cross-device recovery is an explicit, on-demand path: the first normal
// catalogue visit must not load it, and a repeated open must hit no network.
async function sharedDraft(page) {
  const openedAt = await page.evaluate(() => performance.now());
  await openShared(page);
  await page.locator('#shared-actor').fill('手机');
  await page.locator('#shared-actor').dispatchEvent('change');
  await page.locator('#shared-create').click();
  await page.waitForFunction(() => document.querySelector('#shared-key')?.value.startsWith('draft-'));
  await page.locator('#shared-editor [data-shared-quantity]').first().waitFor();
  const key = await page.locator('#shared-key').inputValue();
  const opened = await page.evaluate(start => {
    const marks = Object.fromEntries(performance.getEntriesByType('mark').map(entry => [entry.name,entry.startTime]));
    const resources = performance.getEntriesByType('resource').map(entry => ({
      path:new URL(entry.name).pathname,network:entry.transferSize,start:entry.startTime,
    }));
    marks['observed-open'] = start;
    return {marks,resources};
  },openedAt);
  const again = await page.evaluate(async () => {
    const before = performance.getEntriesByType('resource').length;
    document.querySelector('#shared-close').click();
    document.querySelector('#shared-open').click();
    await new Promise(done => setTimeout(done,120));
    const resources = performance.getEntriesByType('resource');
    return {
      extra:resources.slice(before).map(entry => new URL(entry.name).pathname),
      drafts:resources.filter(entry => entry.name.includes('/api/drafts'))
        .map(entry => ({path:new URL(entry.name).pathname,network:entry.transferSize})),
    };
  });
  return {key,draft:sharedEvidence({marks:opened.marks,assets:opened.resources},
    {reopened:again,requests:again.drafts})};
}

export async function exercise(browser,directory,workload) {
  const extra = workload === 'slow-mobile' ? 100 : 0;
  const server = await startMarket(directory,{extra});
  const contexts = [];
  const errors = [];
  try {
    const buyer = await view(browser,server.url,workload,errors);
    contexts.push(buyer.context);
    assert.equal(buyer.release,server.manifest.id);
    const {page} = buyer;
    const cards = await page.locator('[data-sku]').count();
    assert.equal(cards,extra+6);
    await page.locator('#group').selectOption('fresh');
    await page.locator('#search-form button').click();
    await page.locator('[data-sku="oat"]').waitFor({state:'hidden'});
    await detail(page);
    await fill(page,6,'expo');
    assert.match(await waitProposal(page,true),/corn-early × 6/);
    const second = await view(browser,server.url,workload,errors);
    contexts.push(second.context);
    await detail(second.page);
    await fill(second.page,6,'expo');
    assert.match(await waitProposal(second.page,true),/corn-early × 6/);
    const started = performance.now();
    await second.page.locator('#confirm').click();
    await second.page.locator('#receipt[data-number="order-1"]').waitFor();
    await page.locator('#confirm').click();
    await page.getByText('报价已变化，请核算后再次确认').waitFor();
    assert.match(await waitProposal(page,true),/corn-late × 6/);
    assert.equal(await page.locator('#confirm').isDisabled(),true);
    await page.locator('#quote').click();
    await page.locator('#confirm:not([disabled])').waitFor();
    await page.locator('#confirm').click();
    await page.locator('#receipt[data-number="order-2"]').waitFor();
    const commitMs = performance.now()-started;
    const key = await page.locator('#order-key').inputValue();
    await page.locator('#close-panel').click();
    await page.reload();
    await page.locator('body[data-ready="true"]').waitFor();
    await page.locator('#cart-open').click();
    await page.locator('#order-key').fill(key);
    await page.locator('#recover').click();
    await page.locator('#receipt[data-number="order-2"]').waitFor();
    const attachment = page.waitForEvent('download');
    await page.locator('#packing-download').click();
    const file = await attachment;
    assert.equal(file.suggestedFilename(),'order-2.csv');
    const downloaded = await readFile(await file.path(),'utf8');
    assert.match(downloaded,/corn-late/);
    assert.doesNotMatch(downloaded,/corn-early/);
    const activeTrace = await second.page.evaluate(collectPage);
    const metrics = boundStage(activeTrace,server.manifest);
    const phases = interactiveEvidence(activeTrace,server.manifest);
    const previewMetrics = await page.evaluate(collectPage);
    const original = await second.page.locator('#receipt').textContent();
    const recovered = await page.locator('#receipt').textContent();
    const api = server.requests.filter(item => item.path.startsWith('/api/'));
    const recovery = api.find(item => item.path.startsWith('/api/order/'));
    assert.equal(recovery?.status,200);
    assert.equal(api.filter(item => item.path === '/api/orders' && item.status === 409).length,1);
    assert.deepEqual(errors,[]);
    const share = await sharedDraft(second.page);
    const shareRequests = server.requests.filter(item => item.path.startsWith('/api/drafts'));
    return {workload,cards,mode:server.manifest.mode,browser:browser.version(),commitMs,metrics,phases,
      recovery:{path:recovery.path,modal:previewMetrics.marks['purchase-ready'],original,recovered},
      shared:{key:share.key,draft:share.draft,requests:shareRequests.length,
        firstViewLoaded:Boolean(metrics.startupJavaScript.some(name => name.includes('shared'))),
        files:Object.entries(server.manifest.assets).filter(([,item]) => item.feature?.includes('shared.js'))
          .map(([name]) => name)},
      api,observed:'公开目录、旧报价409、晚批次重新确认、找回单据与跨设备共享草稿均正确'};
  } finally {
    for (const context of contexts) await context.close();
    await server.close();
  }
}
