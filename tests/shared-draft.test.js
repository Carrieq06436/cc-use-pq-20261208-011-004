import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build} from '../ops/build.js';
import {startMarket} from '../market/http.js';

const lines = (...rows) => rows.map(([sku,quantity]) => ({sku,quantity}));

async function project(t) {
  const root = await mkdtemp(join(tmpdir(),'harvest-draft-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  await build(root);
  const server = await startMarket(root,{});
  t.after(() => server.close());
  return server;
}

async function post(server,path,data) {
  const response = await fetch(server.url+path,{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify(data)});
  return {status:response.status,header:response.headers.get('x-draft-status'),body:await response.json()};
}

async function quote(server,pickup) {
  return (await post(server,'/api/quote',pickup)).body;
}

test('手机建立共享草稿后，展位终端换条件另改一行可合并接受',async t => {
  const server = await project(t);
  const pickup = {destination:'expo',day:1,lines:lines(['corn',6])};
  const evidence = await quote(server,pickup);
  const created = await post(server,'/api/drafts',{
    lines:pickup.lines,conditions:{destination:'expo',day:1},actor:'手机',
    quote:{proof:evidence.proof,pickup:evidence.pickup},
  });
  assert.equal(created.status,201);
  const draft = created.body;
  assert.match(draft.id,/^draft-/);
  assert.equal(draft.revision,1);
  assert.equal(draft.quote.valid,true);
  assert.deepEqual(draft.lines,lines(['corn',6]));
  const fetched = await (await fetch(server.url+'/api/drafts/'+draft.id)).json();
  assert.equal(fetched.state,draft.state);

  const boothPickup = {destination:'expo',day:2,lines:lines(['corn',6])};
  const boothQuote = await quote(server,boothPickup);
  const merged = await post(server,'/api/drafts/'+draft.id+'/sync',{
    revision:1,lines:boothPickup.lines,conditions:{destination:'expo',day:2},actor:'展位',
    quote:{proof:boothQuote.proof,pickup:boothQuote.pickup},
  });
  assert.equal(merged.status,200);
  assert.equal(merged.header,'accepted');
  assert.equal(merged.body.revision,2);
  assert.deepEqual(merged.body.conditions,{destination:'expo',day:2});
  assert.equal(merged.body.quote.valid,true);
  assert.deepEqual(merged.body.owners.map(owner => owner.actor).sort(),['展位','手机'].sort());
});

test('两终端修改不同行与不同条件时按行合并，不误报冲突',async t => {
  const server = await project(t);
  const created = await post(server,'/api/drafts',{
    lines:lines(['corn',5],['oat',5]),conditions:{destination:'expo',day:1},actor:'手机',
  });
  const draft = created.body;
  const booth = await post(server,'/api/drafts/'+draft.id+'/sync',{
    revision:1,lines:lines(['corn',7],['oat',5]),conditions:{destination:'expo',day:1},actor:'展位',
  });
  assert.equal(booth.header,'accepted');
  const phone = await post(server,'/api/drafts/'+draft.id+'/sync',{
    revision:1,lines:lines(['corn',5],['oat',8]),conditions:{destination:'expo',day:2},actor:'手机',
  });
  assert.equal(phone.header,'accepted');
  assert.deepEqual(phone.body.lines,lines(['corn',7],['oat',8]));
  assert.deepEqual(phone.body.conditions,{destination:'expo',day:2});
  assert.equal(phone.body.conflict,null);
});

test('两终端改同一行给出可核对依据，买手选定后草稿回到一份条件',async t => {
  const server = await project(t);
  const created = await post(server,'/api/drafts',{
    lines:lines(['corn',6],['oat',7]),conditions:{destination:'expo',day:1},actor:'手机',
  });
  const id = created.body.id;
  const booth = await post(server,'/api/drafts/'+id+'/sync',{
    revision:1,lines:lines(['corn',8],['oat',7]),conditions:{destination:'expo',day:1},actor:'展位',
  });
  assert.equal(booth.header,'accepted');
  const conflict = await post(server,'/api/drafts/'+id+'/sync',{
    revision:1,lines:lines(['corn',5],['oat',7]),conditions:{destination:'expo',day:1},actor:'手机',
  });
  assert.equal(conflict.header,'conflict');
  assert.equal(conflict.body.revision,2);
  assert.equal(conflict.body.conflict.reason,'SAME_LINE');
  assert.deepEqual(conflict.body.conflict.rows,[{sku:'corn',base:6,shared:8,incoming:5}]);
  assert.deepEqual(conflict.body.conflict.base.lines,lines(['corn',6],['oat',7]));
  assert.deepEqual(conflict.body.conflict.shared.lines,lines(['corn',8],['oat',7]));
  assert.deepEqual(conflict.body.conflict.incoming.lines,lines(['corn',5],['oat',7]));
  assert.match(conflict.body.conflict.summary,/corn/);
  // The unselected shared draft still holds the previously accepted row.
  assert.deepEqual(conflict.body.lines,lines(['corn',8],['oat',7]));
  const chosen = await post(server,'/api/drafts/'+id+'/choose',{choice:'incoming',actor:'手机'});
  assert.equal(chosen.header,'resolved');
  assert.deepEqual(chosen.body.lines,lines(['corn',5],['oat',7]));
  assert.equal(chosen.body.conflict,null);
  assert.ok(chosen.body.revision>conflict.body.revision);
});

test('同步时原报价失效须保留两份报价依据并拒绝静默接受',async t => {
  const server = await project(t);
  const phonePickup = {destination:'expo',day:1,lines:lines(['corn',4])};
  const evidence = await quote(server,phonePickup);
  const created = await post(server,'/api/drafts',{
    lines:phonePickup.lines,conditions:{destination:'expo',day:1},actor:'手机',
    quote:{proof:evidence.proof,pickup:evidence.pickup},
  });
  const id = created.body.id;
  // A warehouse terminal consumes corn-early before the booth syncs.
  const pending = (await quote(server,{destination:'expo',day:1,lines:lines(['corn',6])})).proof;
  const snack = await post(server,'/api/orders',{requestId:'warehouse-first',
    proof:pending,pickup:{destination:'expo',day:1,lines:lines(['corn',6])}});
  assert.equal(snack.status,201);
  const rejected = await post(server,'/api/drafts/'+id+'/sync',{
    revision:1,lines:phonePickup.lines,conditions:{destination:'expo',day:2},actor:'展位',
    quote:{proof:evidence.proof,pickup:evidence.pickup},
  });
  assert.equal(rejected.header,'conflict');
  assert.equal(rejected.body.conflict.reason,'QUOTE_INVALIDATED');
  assert.equal(rejected.body.conflict.rows[0].quote.proof,evidence.proof);
  assert.equal(rejected.body.conflict.rows[0].current.ready,true);
  assert.notEqual(rejected.body.conflict.rows[0].current.proof,evidence.proof);
  assert.match(rejected.body.conflict.summary,/报价/);
  assert.equal(rejected.body.quote,null);
  // The draft keeps both line edits so a buyer can re-price from them.
  assert.deepEqual(rejected.body.lines,phonePickup.lines);
});

test('草稿确认成交后另一终端恢复得到原确认结果，不能再按未成交同步',async t => {
  const server = await project(t);
  const pickup = {destination:'expo',day:1,lines:lines(['corn',6])};
  const quoteBody = await quote(server,pickup);
  const created = await post(server,'/api/drafts',{
    lines:pickup.lines,conditions:{destination:'expo',day:1},actor:'手机',
    quote:{proof:quoteBody.proof,pickup:quoteBody.pickup},
  });
  const id = created.body.id;
  const receipt = await post(server,'/api/orders',{requestId:'req-shared',pickup,proof:quoteBody.proof});
  assert.equal(receipt.status,201);
  const bound = await post(server,'/api/drafts/'+id+'/order',{requestId:'req-shared',actor:'手机'});
  assert.equal(bound.status,200);
  assert.equal(bound.body.order.number,'order-1');
  assert.equal(bound.body.order.requestId,'req-shared');
  const resynced = await post(server,'/api/drafts/'+id+'/sync',{
    revision:bound.body.revision,lines:lines(['corn',6]),conditions:{destination:'expo',day:2},actor:'展位',
  });
  assert.equal(resynced.header,'ordered');
  assert.equal(resynced.body.order.requestId,'req-shared');
  assert.equal(resynced.body.order.number,'order-1');
  assert.equal(resynced.body.conflict.reason,'ORDERED');
  assert.equal(resynced.body.quote,null);
  const lookup = await (await fetch(server.url+'/api/order/req-shared')).json();
  assert.equal(lookup.number,'order-1');
});

test('共享草稿关联成交内容不一致或重复编号时报出可核对冲突',async t => {
  const server = await project(t);
  const created = await post(server,'/api/drafts',{
    lines:lines(['corn',3]),conditions:{destination:'expo',day:1},actor:'手机',
  });
  const quoteBody = await quote(server,{destination:'expo',day:1,lines:lines(['corn',6])});
  const receipt = await post(server,'/api/orders',{requestId:'other-buyer',
    pickup:{destination:'expo',day:1,lines:lines(['corn',6])},proof:quoteBody.proof});
  assert.equal(receipt.status,201);
  const mismatch = await post(server,'/api/drafts/'+created.body.id+'/order',
    {requestId:'other-buyer',actor:'展位'});
  assert.equal(mismatch.status,409);
  assert.equal(mismatch.body.code,'DRAFT_ORDER_MISMATCH');
  assert.equal(mismatch.body.detail.revision,1);
  assert.equal((await fetch(server.url+'/api/drafts/draft-missing000000')).status,404);
  assert.equal((await post(server,'/api/drafts/draft-missing000000/sync',{
    revision:1,lines:lines(['corn',2]),conditions:{destination:'expo',day:1},actor:'手机',
  })).status,404);
});

test('无效输入被拒绝，草稿容量与接口边界保持可核验',async t => {
  const server = await project(t);
  const created = await post(server,'/api/drafts',{
    lines:lines(['corn',3]),conditions:{destination:'expo',day:1},actor:'手机',
  });
  assert.equal(created.status,201);
  for (const body of [
    {lines:[],conditions:{destination:'expo',day:1},actor:'手机'},
    {lines:lines(['corn',3]),conditions:{destination:'expo',day:9},actor:'手机'},
    {lines:lines(['corn',3]),conditions:{destination:null,day:1},actor:'手机'},
    {lines:lines(['corn',3]),conditions:{destination:'expo',day:1},actor:' '},
    {lines:lines(['corn',3]),conditions:{destination:'expo',day:1},actor:'手机',extra:1},
  ]) {
    assert.equal((await post(server,'/api/drafts',body)).status,400);
  }
  const good = await (await fetch(server.url+'/api/drafts/'+created.body.id)).json();
  const sync = await post(server,'/api/drafts/'+created.body.id+'/sync',{
    revision:good.revision,lines:lines(['corn',3]),conditions:{destination:'expo',day:1},actor:'手机',
  });
  assert.equal(sync.header,'unchanged');
  const choice = await post(server,'/api/drafts/'+created.body.id+'/choose',{choice:'other',actor:'手机'});
  assert.equal(choice.status,400);
  assert.equal((await post(server,'/api/drafts/'+created.body.id+'/choose',{choice:'shared',actor:'手机'})).status,409);
  assert.equal((await fetch(server.url+'/api/drafts/'+created.body.id+'/sync')).status,405);
  assert.equal((await fetch(server.url+'/api/drafts/'+created.body.id,{method:'PUT'})).status,405);
});

test('采购单刚加入不读取共享草稿，只有显式建立或恢复才开口',async t => {
  const server = await project(t);
  const before = server.requests.length;
  await fetch(server.url+'/');
  await fetch(server.url+'/api/catalog');
  await fetch(server.url+'/api/delivery');
  const catalog = await (await fetch(server.url+'/api/catalog')).json();
  assert.ok(catalog.records.some(row => row.sku==='corn'));
  const drafted = server.requests.slice(before).filter(item => item.path.startsWith('/api/draft'));
  assert.deepEqual(drafted,[]);
  assert.deepEqual(server.drafts.state(),{drafts:0,ordered:0});
});
