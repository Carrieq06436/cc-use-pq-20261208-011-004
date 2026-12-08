import {e as element,b as businessDay,m as money,t as table,c as totals,a as action,l as labelled,r as request}from'./storefront-db6d3e51.js';const recoveryKey = 'harvest-receipt-v1';

const issues = {
  MINIMUM:'未到起订数量',DAY_UNAVAILABLE:'所选日无法到货',
  BAND_UNAVAILABLE:'线路无法承运该温层',UNAVAILABLE:'符合发运日及保质期的库存不足',
};

const actorKey = 'harvest-actor-v1';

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

function mount(host, cart) {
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
  let shared = null;

  function controls() {
    if (disposed) return;
    place.disabled = running || !active;
    quote.disabled = running || !loaded || cart.count() === 0;
    destination.disabled = !loaded || running;
    day.disabled = running;
    for (const control of selection.querySelectorAll('input,button')) control.disabled = running;
    shared?.controls?.(running);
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
    if (shared) {
      performance.mark('shared-open-ready');
      shared.reveal();
      return;
    }
    const panel = element('section','',{id:'shared-panel','aria-label':'跨设备共享草稿',hidden:''});
    const notice = element('p','正在加载跨设备功能',{role:'status'});
    panel.append(notice);
    host.after(panel);
    import('./shared-b938e428.js').then(feature => {
      shared = feature.mount(panel,sharedApi);
      shared.actor(actorName());
      shared.ready?.();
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
      return sessionStorage.getItem(actorKey) ?? '';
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
      shared?.quoted(version,version.ready ? {proof:version.proof,pickup:version.pickup} : null);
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
      await shared?.confirmed(completed,pending.requestId);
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
    shared?.dispose?.();
    unsubscribe();
  };
}export{displayQuote,displayReceipt,mount};