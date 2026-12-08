import {e as element,a as action,r as request,b as businessDay,t as table,c as totals,l as labelled,m as money}from'./storefront-8e0b3295.js';const actorKey = 'harvest-actor-v1';
const draftKey = 'harvest-draft-v1';
const destinations = {expo:'展馆自提',hangzhou:'杭州城区',datong:'大同集散点'};
const conditionNames = {destination:'配送地',day:'到货日'};
const reasons = {
  SAME_LINE:'两台终端改了同一内容',QUOTE_INVALIDATED:'原报价已失效',ORDERED:'草稿已确认成交',
};

function safeRead(key) {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeWrite(key,value) {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key,value);
  } catch {
    // The in-memory actor remains valid for this page.
  }
}

function quantityText(lines,units) {
  if (!Array.isArray(lines)) return '—';
  return lines.map(line => line.sku+' × '+line.quantity+' '+(units?.[line.sku] ?? '')).join('，') || '（空）';
}

function conditionText(value) {
  if (!value) return '—';
  const destination = value.destination === null ? '未选配送地' :
    (destinations[value.destination] ?? value.destination);
  const day = value.day === null ? '未选到货日' : businessDay(value.day);
  return destination+' · '+day;
}

function mount(panel, api) {
  let actor = '';
  let draft = null;
  let status = null;
  let busy = false;
  let disposed = false;
  let requestId = 0;

  const input = element('input','',{id:'shared-actor',placeholder:'本机称呼，如“手机”或“展位”',
    maxlength:24,required:''});
  const draftId = element('input','',{id:'shared-key',placeholder:'草稿编号，如 draft-...',maxlength:48});
  const create = action('建立共享草稿',make,{id:'shared-create',class:'primary'});
  const restoreDraft = action('恢复共享草稿',resume,{id:'shared-restore',class:'primary'});
  const sync = action('同步修改',push,{id:'shared-sync',class:'primary'});
  const chooseShared = action('沿用另一终端条件',() => decide('shared'),{id:'shared-choose'});
  const chooseIncoming = action('采用本机条件',() => decide('incoming'),{id:'shared-choose-incoming',
    hidden:''});
  const receiptAction = action('按确认编号找回原确认',orderLookup,{id:'shared-order-lookup'});
  const close = action('收起',() => { panel.hidden = true; },{id:'shared-close'});
  const line = element('p','尚未建立或恢复共享草稿',{id:'shared-state',role:'status'});
  const version = element('p','',{id:'shared-version'});
  const editor = element('div','',{id:'shared-editor'});
  const conflicts = element('div','',{id:'shared-conflict'});
  const receipt = element('div','',{id:'shared-receipt'});
  const quoteBox = element('div','',{id:'shared-quote-wrap'});
  const orderKey = element('input','',{id:'shared-order-key',placeholder:'确认编号',maxlength:48});

  function actorName() {
    if (actor) return actor;
    actor = input.value.trim() || ('终端-'+Math.random().toString(36).slice(2,6));
    input.value = actor;
    safeWrite(actorKey,actor);
    return actor;
  }

  function reveal() {
    panel.hidden = false;
    if (!draft) {
      const saved = safeRead(draftKey);
      if (saved && !draftId.value) draftId.value = saved;
    }
    (draft ? sync : restoreDraft).focus();
  }

  function controls() {
    const ready = Boolean(draft);
    for (const control of [sync]) control.disabled = busy || !ready;
    create.disabled = busy;
    restoreDraft.disabled = busy;
    close.disabled = busy;
    chooseShared.hidden = !(draft?.conflict && draft.conflict.shared);
    chooseIncoming.hidden = !(draft?.conflict && draft.conflict.incoming);
    chooseShared.disabled = busy;
    chooseIncoming.disabled = busy;
    receiptAction.disabled = busy;
  }

  function say(text, kind) {
    status = {text,kind};
    api.notify(text);
    controls();
  }

  function message() {
    return status?.text ?? '';
  }

  function renderEditor() {
    if (!draft) {
      editor.replaceChildren();
      return;
    }
    const rows = draft.lines.map(line => {
      const count = element('input','',{type:'number',value:line.quantity,min:'1',max:'300',
        'aria-label':line.sku+'共享数量','data-shared-quantity':line.sku});
      count.addEventListener('change',() => {
        const next = {revision:draft.revision,
          lines:draft.lines.map(row => row.sku===line.sku ? {sku:row.sku,quantity:count.valueAsNumber} :
            {sku:row.sku,quantity:row.quantity}),
          conditions:api.conditions(),
          actor:actorName()};
        void send((result) => {
          if (!result) count.value = line.quantity;
        },next,'本机共享数量已记录');
      });
      const cell = element('td');
      cell.append(count);
      return [line.sku,cell];
    });
    const rowsTable = table(['展品','共享数量'],rows);
    const destination = element('select','',{id:'shared-destination'});
    destination.append(element('option','（未选）',{value:''}));
    for (const [value,name] of Object.entries(destinations)) {
      destination.append(element('option',name,{value}));
    }
    destination.value = draft.conditions.destination ?? '';
    const day = element('select','',{id:'shared-day'});
    day.append(element('option','（未选）',{value:''}));
    for (let index=0;index<=6;index++) day.append(element('option',businessDay(index),{value:index}));
    day.value = draft.conditions.day === null ? '' : String(draft.conditions.day);
    const apply = action('同步配送条件',() => {
      if (!(destination.value && day.value !== '')) {
        say('共享草稿需同时选择配送地与到货日','conflict');
        return;
      }
      void send(() => {},{
        revision:draft.revision,lines:draft.lines.map(({sku,quantity}) => ({sku,quantity})),
        conditions:{destination:destination.value,day:Number(day.value)},actor:actorName(),
      },'配送条件已同步');
    },{id:'shared-conditions'});
    editor.replaceChildren(element('h4','共享草稿内容'),rowsTable,
      element('p','当前共享条件 · '+conditionText(draft.conditions),{id:'shared-conditions-view'}),
      labelled('配送地',destination),labelled('到货日',day),apply);
    controls();
  }

  function quoteSummary(quote) {
    const box = element('div','',{id:'shared-quote','data-valid':quote?.valid ? 'true' : 'false'});
    if (!quote) {
      box.append(element('p','共享草稿还没有报价依据，请在本机核算后同步。',{id:'shared-quote-empty'}));
      return box;
    }
    if (quote.valid) {
      box.append(element('p','上次报价条件 · '+conditionText({destination:quote.pickup.destination,
        day:quote.pickup.day})+' · '+quantityText(quote.pickup.lines,units()),{id:'shared-quote-condition'}),
      element('p','合计 '+money(quote.total ?? 0)+'（商品 '+money(quote.subtotal ?? 0)+
        ' · 发运 '+money(quote.freight ?? 0)+'）',{id:'shared-quote-total'}));
      return box;
    }
    const current = quote.current;
    box.append(element('p','原报价已失效，当前条件不可直接提交。',{id:'shared-quote-stale'}));
    if (current) {
      const rows = (current.lines ?? []).map(row => [row.sku,row.quantity,row.issue ? reasons[row.issue] ??
        '不可报' : money(row.value)]);
      box.append(table(['展品','数量','状态','金额'],rows),
        element('p','当前合计 '+money(current.total)+'（商品 '+money(current.subtotal)+
          ' · 发运 '+money(current.freight)+'）',{id:'shared-quote-current'}));
    }
    return box;
  }

  function renderConflict() {
    conflicts.replaceChildren();
    const value = draft?.conflict;
    if (!value) return;
    const box = element('section','',{id:'shared-conflict-box','data-reason':value.reason});
    box.append(element('h4','需买手确认 · '+(reasons[value.reason] ?? value.reason)),element('p',value.summary));
    if (value.reason === 'SAME_LINE') {
      box.append(table(['内容','上次报价依据','当前共享草稿','本机修改'],value.rows.map(row => [
        row.sku ? '商品 '+row.sku : conditionNames[row.field] ?? row.field,
        row.sku ? row.base+' '+row.sku : conditionText({...value.base.conditions, [row.field]:row.base}),
        row.sku ? row.shared+' '+row.sku : conditionText({...value.shared.conditions, [row.field]:row.shared}),
        row.sku ? row.incoming+' '+row.sku : conditionText({...value.incoming.conditions, [row.field]:row.incoming}),
      ])));
      box.append(element('p','保留上次报价依据 · '+quantityText(value.base.lines,units()),
        {id:'shared-conflict-base'}),
      element('p','当前共享草稿 · '+conditionText(value.shared.conditions)+' · '+
        quantityText(value.shared.lines,units()),{id:'shared-conflict-shared'}),
      element('p','本机修改 · '+conditionText(value.incoming.conditions)+' · '+
        quantityText(value.incoming.lines,units()),{id:'shared-conflict-incoming'}));
      chooseShared.hidden = false;
      chooseIncoming.hidden = false;
      chooseShared.textContent = '保留当前共享草稿';
      chooseIncoming.textContent = '采用本机修改';
    } else if (value.reason === 'QUOTE_INVALIDATED') {
      const rows = (value.rows ?? []).map(row => [
        row.quote?.proof?.slice(0,16)+'…',row.current?.proof?.slice(0,16)+'…',
        row.quote ? conditionText({destination:row.quote.pickup.destination,day:row.quote.pickup.day}) : '—',
        row.quote ? quantityText(row.quote.pickup.lines,units()) : '—',
        row.current ? money(row.current.total) : '不可报',
      ]);
      box.append(table(['原报价指纹','当前报价指纹','原报价条件','原报价数量','当前合计'],rows),
        element('p','原报价已失效，请按当前条件重新核算后再同步。',{id:'shared-conflict-note'}));
      chooseShared.textContent = '按当前共享草稿继续';
      chooseIncoming.textContent = '按本机条件继续';
      chooseShared.hidden = false;
      chooseIncoming.hidden = false;
    } else {
      chooseShared.hidden = true;
      chooseIncoming.hidden = true;
    }
    conflicts.append(box);
    controls();
  }

  function renderReceipt() {
    receipt.replaceChildren();
    if (!draft?.order) return;
    const value = draft.order;
    const box = element('section','',{id:'shared-order','data-number':value.number});
    box.append(element('h4','已确认 · '+value.number),element('p','确认编号 '+value.requestId));
    if (value.lines) {
      box.append(table(['展品','确认数量','确认批次'],value.lines.map(row => [
        row.name,row.quantity+' '+row.unit,row.lots.map(lot => lot.id+' × '+lot.quantity).join('，'),
      ])));
      box.append(totals(value.subtotal ?? 0,value.freight ?? 0,value.total ?? 0));
    }
    box.append(element('p','本设备不能再把它当作未成交草稿提交。',{id:'shared-order-note'}));
    receipt.append(box);
    api.setStatus?.('草稿已确认成交 · '+value.number);
  }

  function units() {
    return Object.fromEntries(api.cart.selection().map(row => [row.sku,row.unit]));
  }

  // A locally accepted quote only describes the shared draft when both describe
  // the same conditions; otherwise the draft keeps its own evidence.
  function sameQuoteAsDraft(pickup) {
    if (!draft || !pickup) return false;
    const lines = [...pickup.lines].sort((a,b) => a.sku.localeCompare(b.sku));
    return JSON.stringify(lines) === JSON.stringify(draft.lines) &&
      pickup.destination === draft.conditions.destination && pickup.day === draft.conditions.day;
  }

  function render() {
    line.textContent = status ? status.text : draft ?
      '共享草稿 '+draft.id+' · 版本 '+draft.revision+' · '+actors(draft.owners) :
      '尚未建立或恢复共享草稿';
    version.textContent = draft ? '本机称呼 '+(actor || actorName())+' · 版本记录 '+actors(draft.owners) : '';
    draftId.value = draft?.id ?? draftId.value;
    performance.now();
    renderEditor();
    quoteBox.replaceChildren(quoteSummary(draft?.quote ?? null));
    renderConflict();
    renderReceipt();
    if (draft) {
      if (document.body.dataset.draft !== 'ready') {
        document.body.dataset.draft = 'ready';
        performance.mark('draft-ready');
      }
    } else {
      delete document.body.dataset.draft;
    }
    controls();
  }

  function actors(owners) {
    return owners.map(owner => owner.actor+' v'+owner.revision).join('，');
  }

  async function send(onDone, body, success) {
    if (!draft || busy) return null;
    busy = true;
    controls();
    const token = ++requestId;
    try {
      const response = await fetch('/api/drafts/'+encodeURIComponent(draft.id)+'/sync',{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
      });
      const result = await response.json();
      if (disposed || token !== requestId) return null;
      if (!response.ok) {
        say(result.message ?? '同步失败', 'conflict');
        return null;
      }
      const previous = draft;
      draft = result;
      safeWrite(draftKey,draft.id);
      if (previous?.quote?.valid && !draft.quote) {
        say('其他终端已改到同一条件，请重新核算后再提交','conflict');
      } else if (draft.conflict) {
        say(draft.conflict.summary,'conflict');
      } else if (draft.order) {
        say('草稿已确认成交 · '+draft.order.number,'ordered');
      } else {
        say(success ?? '共享草稿已更新','ok');
      }
      onDone?.(draft);
      api.notify(message());
      return draft;
    } catch (error) {
      if (!disposed) say(error.message);
      return null;
    } finally {
      busy = false;
      render();
    }
  }

  async function make() {
    const name = actorName();
    if (!api.cart.count()) {
      say('请先在采购单加入展品','conflict');
      return;
    }
    const conditions = api.conditions();
    if (!(conditions.destination && conditions.day !== null)) {
      say('请先选择配送条件','conflict');
      return;
    }
    busy = true;
    controls();
    const token = ++requestId;
    try {
      const evidence = api.evidence?.();
      const response = await fetch('/api/drafts',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({
          lines:api.cart.selection().map(({sku,quantity}) => ({sku,quantity})),
          conditions,actor:name,quote:evidence,
        }),
      });
      const result = await response.json();
      if (disposed || token !== requestId) return;
      if (!response.ok) {
        say(result.message ?? '建立共享草稿失败','conflict');
        return;
      }
      draft = result;
      safeWrite(actorKey,name);
      safeWrite(draftKey,draft.id);
      say('已建立共享草稿 '+draft.id+'，可在另一终端恢复','ok');
      api.adopt?.(draft);
    } catch (error) {
      if (!disposed) say(error.message);
    } finally {
      busy = false;
      render();
    }
  }

  async function resume() {
    const name = actorName();
    let id = draftId.value.trim();
    if (id && !id.startsWith('draft-')) id = 'draft-'+id;
    if (!id) {
      say('请填写草稿编号或完整的共享链接','conflict');
      return;
    }
    busy = true;
    controls();
    const token = ++requestId;
    try {
      const response = await fetch('/api/drafts/'+encodeURIComponent(id));
      const result = await response.json();
      if (disposed || token !== requestId) return;
      if (!response.ok) {
        say(result.message ?? '没有查到该共享草稿','conflict');
        return;
      }
      draft = result;
      safeWrite(draftKey,draft.id);
      if (!draft.owners.some(owner => owner.actor === name)) {
        draft = await syncOnce(name);
      }
      if (draft?.order) {
        say('已恢复共享草稿 · 该草稿已确认成交 '+draft.order.number,'ordered');
      } else if (draft?.conflict) {
        say(draft.conflict.summary,'conflict');
      } else {
        say('已恢复共享草稿 '+draft.id+' · 版本 '+draft.revision+'，请核对后继续','ok');
      }
      api.adopt?.(draft ?? result);
    } catch (error) {
      if (!disposed) say(error.message);
    } finally {
      busy = false;
      render();
    }
  }

  async function syncOnce(name) {
    const body = {revision:draft.revision,lines:draft.lines.map(({sku,quantity}) => ({sku,quantity})),
      conditions:draft.conditions,actor:name};
    const response = await fetch('/api/drafts/'+encodeURIComponent(draft.id)+'/sync',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    });
    const result = await response.json();
    return response.ok ? result : draft;
  }

  async function push() {
    const name = actorName();
    await send(() => {},{
      revision:draft.revision,lines:api.cart.selection().map(({sku,quantity}) => ({sku,quantity})),
      conditions:api.conditions(),actor:name,quote:api.evidence?.() ?? null,
    },'修改已同步到共享草稿');
  }

  async function decide(choice) {
    if (!draft?.conflict) return;
    busy = true;
    controls();
    const token = ++requestId;
    try {
      const response = await fetch('/api/drafts/'+encodeURIComponent(draft.id)+'/choose',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({choice,actor:actorName()}),
      });
      const result = await response.json();
      if (disposed || token !== requestId) return;
      if (!response.ok) {
        say(result.message ?? '无法保存取舍','conflict');
        return;
      }
      draft = result;
      say(choice==='incoming' ? '已采用本机条件，请重新核算' : '已保留共享草稿条件，请重新核算','ok');
      api.adopt?.(draft);
    } catch (error) {
      if (!disposed) say(error.message);
    } finally {
      busy = false;
      render();
    }
  }

  async function orderLookup() {
    const key = orderKey.value.trim() || (restoreKey());
    if (!key) {
      say('请填写确认编号','conflict');
      return;
    }
    busy = true;
    controls();
    const token = ++requestId;
    try {
      const result = await request('/api/order/'+encodeURIComponent(key));
      if (disposed || token !== requestId) return;
      if (!draft) {
        say('已找回确认 '+result.number+'，本机尚未恢复共享草稿','ok');
        receipt.replaceChildren(receiptSheet(result));
        return;
      }
      const response = await fetch('/api/drafts/'+encodeURIComponent(draft.id)+'/order',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({requestId:key,actor:actorName()}),
      });
      const bound = await response.json();
      if (!response.ok) {
        say(bound.message ?? '无法关联这笔确认','conflict');
        receipt.replaceChildren(receiptSheet(result));
        return;
      }
      draft = bound;
      safeWrite(draftKey,draft.id);
      say('已找回 '+result.number+' 并关联到共享草稿','ordered');
      render();
    } catch (error) {
      if (!disposed) say(error.message);
    } finally {
      busy = false;
      render();
    }
  }

  function receiptSheet(value) {
    const section = element('section','',{id:'shared-order-lookup','data-number':value.number});
    section.append(element('h4','已确认 · '+value.number),
      element('p',value.destination+' · '+businessDay(value.day)),
      element('p','确认编号 '+value.requestId),
      table(['展品','确认数量','确认批次'],value.lines.map(row => [
        row.name,row.quantity+' '+row.unit,row.lots.map(lot => lot.id+' × '+lot.quantity).join('，'),
      ])),
      totals(value.subtotal,value.freight,value.total));
    return section;
  }

  function restoreKey() {
    try {
      return sessionStorage.getItem('harvest-receipt-v1') ?? '';
    } catch {
      return '';
    }
  }

  const controlsBar = element('div','',{class:'row'});
  controlsBar.append(close);
  const createRow = element('div','',{class:'row'});
  createRow.append(create);
  const restoreRow = element('div','',{class:'row'});
  restoreRow.append(restoreDraft);
  const syncRow = element('div','',{class:'row'});
  syncRow.append(sync,chooseShared,chooseIncoming);
  const lookupRow = element('div','',{class:'row'});
  lookupRow.append(receiptAction);
  panel.replaceChildren(
    element('h3','跨设备共享草稿'),
    element('p','手机与展位终端各自用本机称呼，建立或恢复同一份草稿；修改按行合并，冲突需买手确认。',
      {class:'note'}),
    labelled('本机称呼',input),
    createRow,
    element('h3','在另一终端继续'),
    labelled('草稿编号',draftId),restoreRow,
    line,version,editor,quoteBox,conflicts,
    syncRow,
    element('h3','找回已确认单据'),labelled('确认编号',orderKey),
    lookupRow,receipt,controlsBar);

  input.addEventListener('change',() => {
    actor = input.value.trim();
    safeWrite(actorKey,actor);
  });

  const initial = safeRead(actorKey);
  if (initial) {
    actor = initial;
    input.value = initial;
  }

  panel.hidden = false;
  controls();

  return {
    reveal,
    // After a restore the next action is to reconcile the shared copy with this cart.
    ready() {
      sync.focus();
    },
    actor(name) {
      if (!name) return;
      actor = name;
      input.value = name;
    },
    controls(busyNow) {
      if (typeof busyNow === 'boolean') busy = busyNow;
      controls();
    },
    quoted(version, evidence) {
      if (!draft) return;
      if (evidence && sameQuoteAsDraft(evidence.pickup)) {
        draft = {...draft,quote:{...draft.quote,valid:true,proof:evidence.proof,
          pickup:evidence.pickup,current:null,
          subtotal:version.subtotal,freight:version.freight,total:version.total}};
      }
      render();
    },
    async confirmed(receipt, key) {
      if (!draft) return;
      if (draft.conflict?.reason === 'ORDERED') return;
      try {
        const response = await fetch('/api/drafts/'+encodeURIComponent(draft.id)+'/order',{
          method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({requestId:key,actor:actorName()}),
        });
        const result = await response.json();
        if (!response.ok) {
          say(result.message ?? '确认已成交，但无法关联到共享草稿','conflict');
          return;
        }
        draft = result;
        say('共享草稿已记录确认 '+result.order.number,'ordered');
        render();
      } catch (error) {
        say(error.message);
      }
    },
    dispose() {
      disposed = true;
    },
  };
}export{mount};