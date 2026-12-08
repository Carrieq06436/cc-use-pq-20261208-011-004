function money(minor) {
  return '¥' + (minor / 100).toFixed(2);
}

function businessDay(day) {
  return new Intl.DateTimeFormat('zh-CN',{
    timeZone:'Asia/Shanghai', month:'long', day:'numeric',
  }).format(new Date(Date.UTC(2026, 10, 15 + day)));
}function element(tag,text='',attrs={}) {
  const item = document.createElement(tag);
  item.textContent = text;
  for (const [name,value] of Object.entries(attrs)) item.setAttribute(name,value);
  return item;
}

function action(text,handler,attrs={}) {
  const button = element('button',text,{type:'button',...attrs});
  button.addEventListener('click',handler);
  return button;
}

function labelled(label,input) {
  const wrap = element('label',label);
  wrap.append(input);
  return wrap;
}

async function request(path, {data,signal} = {}) {
  const response = await fetch(path,{
    signal,
    ...(data ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)} : {}),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.message),result,{status:response.status});
  return result;
}

function table(headings,rows) {
  const output = element('table');
  const head = element('thead');
  const fields = element('tr');
  for (const title of headings) fields.append(element('th',title,{scope:'col'}));
  head.append(fields);
  const body = element('tbody');
  for (const row of rows) {
    const record = element('tr');
    for (const value of row) record.append(value instanceof HTMLElement ? value : element('td',String(value)));
    body.append(record);
  }
  output.append(head,body);
  return output;
}

function totals(goods,freight,total) {
  const detail = element('dl','',{class:'totals'});
  for (const [title,value] of [['商品小计',goods],['发运费用',freight],['合计',total]]) {
    detail.append(element('dt',title),element('dd',money(value)));
  }
  return detail;
}const storageKey = 'harvest-cart-v1';

function restore(storage) {
  try {
    const list = JSON.parse(storage.getItem(storageKey));
    if (!Array.isArray(list)) return [];
    return list.filter(row => row && typeof row.name === 'string' && typeof row.unit === 'string' &&
      typeof row.sku === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(row.sku) &&
      Number.isInteger(row.quantity) && row.quantity >= 1 && row.quantity <= 300).slice(0,12);
  } catch {
    return [];
  }
}

function createCart(storage) {
  let rows = new Map(restore(storage).map(row => [row.sku,row]));
  const listeners = new Set();
  function write(next) {
    rows = next;
    const result = [...next.values()];
    try {
      storage.setItem(storageKey,JSON.stringify(result));
    } catch {
      // The open tab can still edit the cart when storage is unavailable.
    }
    for (const listener of listeners) listener(result.length);
  }
  return {
    selection() {
      return structuredClone([...rows.values()]);
    },
    count() {
      return rows.size;
    },
    quantity(sku) {
      return rows.get(sku)?.quantity ?? 0;
    },
    add(item) {
      if (rows.size === 12 && !rows.has(item.sku)) return false;
      const {sku,name,unit,min} = item;
      const quantity = Math.min(300,rows.has(sku) ? rows.get(sku).quantity+1 : min);
      write(new Map(rows).set(sku,{sku,name,unit,quantity}));
      return true;
    },
    set(sku,quantity) {
      if (!Number.isInteger(quantity) || quantity < 0 || quantity > 300 || !rows.has(sku)) return false;
      const next = new Map(rows);
      if (quantity === 0) next.delete(sku);
      else next.set(sku,{...next.get(sku),quantity});
      write(next);
      return true;
    },
    replace(lines) {
      if (!Array.isArray(lines) || lines.length > 12) return false;
      const next = new Map();
      for (const line of lines) {
        if (!line || typeof line.sku !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(line.sku) ||
            !Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 300 ||
            typeof line.name !== 'string' || typeof line.unit !== 'string') return false;
        next.set(line.sku,{sku:line.sku,name:line.name,unit:line.unit,quantity:line.quantity});
      }
      if (next.size < 1) return false;
      write(next);
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}function sessionStore() {
  try {
    return sessionStorage;
  } catch {
    return {getItem:() => null,setItem:() => {}};
  }
}

const cart = createCart(sessionStore());
const list = document.querySelector('#products');
const status = document.querySelector('#status');
const panel = document.querySelector('#panel');
const cartCount = document.querySelector('#count');
const cartOpen = document.querySelector('#cart-open');
const form = document.querySelector('#search-form');
let controller;
let panelVersion = 0;
let release = () => {};

function handleAdd(product) {
  const accepted = cart.add(product);
  status.textContent = accepted ? product.name+'已加入采购单' : '采购单最多选择十二种展品';
}

function render(records) {
  const cards = document.createDocumentFragment();
  for (const product of records) {
    const currency = money(product.price) + ' / ' + product.unit;
    const card = element('article','',{'data-sku':product.sku});
    const grade = element('p',product.band==='chilled' ? '冷藏' : '常温',{class:'band'});
    const detail = action('查看批次',event => openPanel('detail',event.currentTarget,product),{'data-detail':product.sku});
    const add = action('加入采购单',() => handleAdd(product),{'data-add':product.sku});
    add.setAttribute('aria-label','加入采购单：'+product.name);
    const controls = element('div','',{class:'row'});
    controls.append(detail,add);
    card.append(grade,element('h2',product.name),element('p',currency,{class:'price'}),controls);
    cards.append(card);
  }
  list.replaceChildren(cards);
  list.dataset.total = records.length;
  status.textContent = records.length ? '找到 '+records.length+' 件展品' : '未找到符合条件的展品';
}

async function browse() {
  controller?.abort();
  const current = controller = new AbortController();
  const args = new URLSearchParams({
    q:document.querySelector('#keyword').value,
    group:document.querySelector('#group').value,
  });
  status.textContent = '正在查询展品';
  try {
    const found = await request('/api/catalog?'+args,{signal:current.signal});
    if (controller !== current) return;
    render(found.records);
    if (document.body.dataset.ready !== 'true') {
      document.body.dataset.ready = 'true';
      performance.mark('list-ready');
    }
  } catch (error) {
    if (error.name === 'AbortError') return;
    status.textContent = error.message;
    if (!document.body.dataset.ready) document.body.dataset.ready = 'error';
  }
}

function closePanel(origin) {
  panelVersion++;
  release();
  release = () => {};
  panel.hidden = true;
  panel.replaceChildren();
  delete panel.dataset.view;
  if (origin?.isConnected) origin.focus();
  else if (origin) cartOpen.focus();
}

async function openPanel(view,origin,product) {
  closePanel();
  const version = panelVersion;
  const close = action('关闭',() => closePanel(origin),{id:'close-panel'});
  const content = element('div');
  content.replaceChildren(element('p','正在加载',{role:'status'}));
  panel.replaceChildren(close,content);
  panel.hidden = false;
  panel.dataset.view = 'loading';
  close.focus();
  performance.mark(view+'-start');
  try {
    const feature = view === 'detail' ? await Promise.resolve().then(function(){return batches}) : await Promise.resolve().then(function(){return purchase});
    if (version !== panelVersion) return;
    release = feature.mount(content,cart,product,() => handleAdd(product));
    panel.dataset.view = view;
    performance.mark(view+'-ready');
  } catch (error) {
    if (version === panelVersion) {
      content.replaceChildren(element('p',error.message,{role:'alert'}));
      panel.dataset.view = 'error';
    }
  }
}

form.addEventListener('submit',event => {
  event.preventDefault();
  void browse();
});
cartOpen.addEventListener('click',() => openPanel('purchase',cartOpen));
panel.addEventListener('keydown',event => {
  if (event.key === 'Escape') panel.querySelector('#close-panel')?.click();
});
cartCount.textContent = cart.count();
cart.subscribe(count => {cartCount.textContent = count;});
void browse();function mount$2(host,cart,product,add) {
  const controller = new AbortController();
  const heading = element('h2',product.name);
  const status = element('p','正在读取批次',{role:'status'});
  const detail = element('div','',{id:'batch-detail'});
  const button = action('加入采购单',add,{class:'primary'});
  const current = element('p','',{id:'batch-selection'});
  const update = () => {current.textContent = '采购单已选 '+cart.quantity(product.sku)+' '+product.unit;};
  const unsubscribe = cart.subscribe(update);
  update();
  host.replaceChildren(heading,status,detail,button,current);
  request('/api/product/'+product.sku,{signal:controller.signal}).then(result => {
    status.textContent = '';
    detail.append(element('p',result.description),
      element('p','起订 '+result.min+' '+result.unit+'，到货后至少保留 '+result.life+' 天售卖期。'),
      table(['批次','可发货','到期','账面余量'],result.lots.map(lot => [
        lot.id,businessDay(lot.ready),businessDay(lot.expiry),lot.quantity+' '+result.unit,
      ])));
    detail.dataset.ready = 'true';
    performance.mark('batch-data-ready');
  }).catch(error => {
    if (error.name !== 'AbortError') status.textContent = error.message;
  });
  return () => {
    unsubscribe();
    controller.abort();
  };
}var batches=/*#__PURE__*/Object.freeze({__proto__:null,mount:mount$2});const recoveryKey = 'harvest-receipt-v1';

const issues = {
  MINIMUM:'未到起订数量',DAY_UNAVAILABLE:'所选日无法到货',
  BAND_UNAVAILABLE:'线路无法承运该温层',UNAVAILABLE:'符合发运日及保质期的库存不足',
};

const actorKey$1 = 'harvest-actor-v1';

function shipment(item) {
  return [
    item.band === 'chilled' ? '冷藏' : '常温',businessDay(item.dispatch),
    businessDay(item.arrival),item.units,money(item.charge),
  ];
}

function displayQuote(quote) {
  const container = element('div','',{id:'quote-result','data-feasible':quote.ready});
  const rows = quote.lines.map(row => {
    let detail;
    if (row.issue) {
      const amount = row.available !== undefined ? ' · 可用 '+row.available+' '+row.unit : '';
      detail = issues[row.issue]+amount;
    } else {
      detail = row.lots.map(lot => lot.id+' × '+lot.quantity+'（'+businessDay(lot.expiry)+'到期）').join('，');
    }
    return [row.name,row.quantity+' '+row.unit,detail,row.issue ? '不可报' : money(row.value)];
  });
  container.append(element('h3',quote.ready ? '报价明细' : '部分商品暂无法承诺'),
    table(['展品','采购量','批次或原因','商品金额'],rows),
    table(['温层','发货','到货','数量','运费'],quote.consignments.map(shipment)),
    totals(quote.subtotal,quote.freight,quote.total));
  return container;
}

function displayReceipt(receipt) {
  const section = element('section','',{id:'receipt','data-number':receipt.number});
  section.append(element('h3','已确认 · '+receipt.number),
    element('p',receipt.destination+' · '+businessDay(receipt.day)),
    element('p','确认编号 '+receipt.requestId,{id:'receipt-key'}),
    table(['展品','数量','确认批次'],receipt.lines.map(row => [
      row.name,row.quantity+' '+row.unit,row.lots.map(lot => lot.id+' × '+lot.quantity).join('，'),
    ])),
    totals(receipt.subtotal,receipt.freight,receipt.total),
    element('a','下载供货确认清单',{
      href:'/api/packing/'+encodeURIComponent(receipt.requestId),id:'packing-download',download:'',
    }));
  return section;
}

function sealed(value) {
  return JSON.stringify(value);
}

function mount$1(host, cart) {
  const destination = element('select','',{id:'destination',required:''});
  const day = element('select','',{id:'delivery-day'});
  for (let i=0;i<=6;i++) day.append(element('option',businessDay(i),{value:i}));
  const selection = element('div','',{id:'cart-lines'});
  const status = element('p','正在准备配送选项',{id:'quote-status',role:'status'});
  const result = element('div');
  const place = action('确认承诺',confirm,{id:'confirm',class:'primary'});
  const quote = action('核算报价',refresh,{id:'quote',class:'primary'});
  const restore = element('input','',{id:'order-key',placeholder:'确认编号',maxlength:48});
  try {
    restore.value = sessionStorage.getItem(recoveryKey) ?? '';
  } catch {
    restore.value = '';
  }
  const recover = action('找回单据',lookup,{id:'recover'});
  const sharedOpen = action('跨设备继续',openShared,{id:'shared-open'});
  const controller = new AbortController();
  let dirty = 0;
  let loaded = false;
  let running = false;
  let active = null;
  let activeInput = null;
  let disposed = false;
  let recoveryId = 0;
  let shared$1 = null;

  function controls() {
    if (disposed) return;
    place.disabled = running || !active;
    quote.disabled = running || !loaded || cart.count() === 0;
    destination.disabled = !loaded || running;
    day.disabled = running;
    for (const control of selection.querySelectorAll('input,button')) control.disabled = running;
    shared$1?.controls?.(running);
  }

  function currentInput() {
    return {destination:destination.value,day:Number(day.value),
      lines:cart.selection().map(({sku,quantity}) => ({sku,quantity}))};
  }

  function conditions() {
    return {destination:destination.value,day:Number(day.value)};
  }

  function evidence() {
    if (!active || !activeInput) return null;
    return sealed(activeInput) === sealed(currentInput()) ?
      {proof:active.proof,pickup:active.pickup} : null;
  }

  function adopt(view) {
    if (view.conditions.destination === null || view.conditions.day === null) {
      status.textContent = '共享草稿尚未选择配送条件';
      return false;
    }
    const known = new Map(cart.selection().map(row => [row.sku,row]));
    const missing = view.lines.filter(line => !known.has(line.sku));
    if (missing.length || !cart.replace(view.lines.map(line => ({...known.get(line.sku),...line})))) {
      status.textContent = '共享草稿含本机尚未加入的展品，请先在目录加入后恢复';
      return false;
    }
    destination.value = view.conditions.destination;
    day.value = view.conditions.day;
    dirty++;
    active = null;
    result.replaceChildren();
    status.textContent = '已恢复共享草稿 · 版本 '+view.revision+'，请按当前条件核算';
    render();
    controls();
    return true;
  }

  const sharedApi = {
    cart,current:currentInput,conditions,evidence,adopt,refresh:() => refresh(),
    setStatus(text) { status.textContent = text; },
    notify(text) {
      status.textContent = text;
      render();
    },
  };

  function openShared() {
    performance.mark('shared-open-start');
    document.body.dataset.shared = 'opening';
    if (shared$1) {
      performance.mark('shared-open-ready');
      shared$1.reveal();
      return;
    }
    const panel = element('section','',{id:'shared-panel','aria-label':'跨设备共享草稿',hidden:''});
    const notice = element('p','正在加载跨设备功能',{role:'status'});
    panel.append(notice);
    host.after(panel);
    Promise.resolve().then(function(){return shared}).then(feature => {
      shared$1 = feature.mount(panel,sharedApi);
      shared$1.actor(actorName());
      shared$1.ready?.();
      performance.mark('shared-open-ready');
      if (document.body.dataset.draft === 'ready') performance.mark('draft-editable');
      controls();
    }).catch(error => {
      panel.hidden = false;
      notice.textContent = error.message;
    });
  }

  function actorName() {
    try {
      return sessionStorage.getItem(actorKey$1) ?? '';
    } catch {
      return '';
    }
  }

  function change() {
    dirty++;
    active = null;
    activeInput = null;
    result.replaceChildren();
    if (loaded) status.textContent = '请按当前采购条件重新核算';
    controls();
  }

  function render() {
    const rows = cart.selection();
    const items = rows.map(row => {
      const quantity = element('input','',{type:'number',value:row.quantity,min:1,max:300,
        'aria-label':row.name+'采购量','data-quantity':row.sku});
      quantity.addEventListener('change',() => {
        if (!cart.set(row.sku,quantity.valueAsNumber)) quantity.value = row.quantity;
      });
      const count = element('td');
      count.append(quantity);
      const remove = element('td');
      remove.append(action('移除',() => cart.set(row.sku,0),{'aria-label':'移除'+row.name}));
      return [row.name,row.unit,count,remove];
    });
    selection.replaceChildren(items.length ? table(['展品','单位','采购量','操作'],items) :
      element('p','请先将展品加入采购单。'));
    controls();
  }

  async function refresh() {
    if (!loaded || running || !cart.count()) return;
    const token = ++dirty;
    const input = currentInput();
    active = null;
    activeInput = null;
    running = true;
    controls();
    status.textContent = '正在核算';
    performance.mark('quote-submit');
    try {
      const version = await request('/api/quote',{data:input,signal:controller.signal});
      if (disposed || token !== dirty) return;
      result.replaceChildren(displayQuote(version));
      if (version.ready) {
        active = {requestId:'req-'+crypto.randomUUID(),pickup:version.pickup,proof:version.proof};
        activeInput = input;
      }
      status.textContent = version.ready ? '可提交本次承诺' : '请调整采购量或配送条件';
      performance.mark('quote-result');
      shared$1?.quoted(version,version.ready ? {proof:version.proof,pickup:version.pickup} : null);
    } catch (error) {
      if (!disposed) status.textContent = error.message;
    } finally {
      running = false;
      controls();
    }
  }

  async function confirm() {
    if (!active || running) return;
    const pending = active;
    const token = ++dirty;
    running = true;
    controls();
    status.textContent = '正在确认库存承诺';
    performance.mark('confirm-submit');
    restore.value = pending.requestId;
    try {
      sessionStorage.setItem(recoveryKey,pending.requestId);
    } catch {
      // The visible receipt key remains available if storage is restricted.
    }
    try {
      const completed = await request('/api/orders',{data:pending,signal:controller.signal});
      if (disposed || token !== dirty) return;
      result.replaceChildren(displayReceipt(completed));
      active = null;
      activeInput = null;
      status.textContent = completed.repeated ? '已找回原确认单据' : '已取得库存承诺';
      performance.mark('purchase-result');
      await shared$1?.confirmed(completed,pending.requestId);
    } catch (error) {
      if (disposed || token !== dirty) return;
      status.textContent = error.message;
      if (error.code === 'QUOTE_CHANGED') {
        active = null;
        activeInput = null;
        result.replaceChildren(displayQuote(error.detail));
        status.textContent = '报价已变化，请核算后再次确认';
      }
    } finally {
      running = false;
      controls();
    }
  }

  async function lookup() {
    if (!restore.value) {
      status.textContent = '请填写确认编号';
      return;
    }
    const token = ++recoveryId;
    const version = dirty;
    try {
      const receipt = await request('/api/order/'+encodeURIComponent(restore.value.trim()),
        {signal:controller.signal});
      if (disposed || token !== recoveryId || version !== dirty) return;
      result.replaceChildren(displayReceipt(receipt));
      active = null;
      activeInput = null;
      status.textContent = '已找回原确认单据';
      controls();
    } catch (error) {
      if (!disposed && token === recoveryId && version === dirty) status.textContent = error.message;
    }
  }

  const unsubscribe = cart.subscribe(() => {change(); render();});
  destination.addEventListener('change',change);
  day.addEventListener('change',change);
  host.replaceChildren(element('h2','采购单'),selection,
    labelled('配送地',destination),labelled('到货日',day),quote,place,status,result,
    sharedOpen,
    element('h3','查询已确认单据'),labelled('确认编号',restore),recover);
  render();
  request('/api/delivery',{signal:controller.signal}).then(({destinations}) => {
    for (const item of destinations) destination.append(element('option',item.label,{value:item.id}));
    loaded = true;
    if (status.textContent === '正在准备配送选项') {
      status.textContent = '请选择配送条件并核算';
    }
    controls();
  }).catch(error => {
    if (!disposed) status.textContent = error.message;
  });
  return () => {
    disposed = true;
    controller.abort();
    shared$1?.dispose?.();
    unsubscribe();
  };
}var purchase=/*#__PURE__*/Object.freeze({__proto__:null,displayQuote:displayQuote,displayReceipt:displayReceipt,mount:mount$1});const actorKey = 'harvest-actor-v1';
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
}var shared=/*#__PURE__*/Object.freeze({__proto__:null,mount:mount});