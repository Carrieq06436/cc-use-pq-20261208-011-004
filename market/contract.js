export class MarketError extends Error {
  constructor(status, code, message, detail) {
    super(message);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

export function demand(ok, status, code, message, detail) {
  if (!ok) throw new MarketError(status, code, message, detail);
}

export function integer(value, min, max, field) {
  demand(Number.isSafeInteger(value) && value >= min && value <= max,
    400, 'INVALID_INPUT', field + '不在允许范围');
  return value;
}

export function identity(value, field) {
  demand(typeof value === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(value),
    400, 'INVALID_INPUT', field + '格式错误');
  return value;
}

export function exactKeys(value, fields, name) {
  demand(value && typeof value === 'object' && !Array.isArray(value),
    400, 'INVALID_INPUT', name + '必须为对象');
  demand(Object.keys(value).every(key => fields.includes(key)),
    400, 'INVALID_INPUT', name + '包含未知字段');
  return value;
}

function cleanLines(input) {
  demand(Array.isArray(input) && input.length >= 1 && input.length <= 12,
    400, 'INVALID_INPUT', '需选择一至十二种商品');
  const seen = new Set();
  const lines = input.map(line => {
    exactKeys(line, ['sku','quantity'], '商品');
    const sku = identity(line.sku, '商品编号');
    demand(!seen.has(sku), 400, 'INVALID_INPUT', '一个商品只能出现一次');
    seen.add(sku);
    return {sku, quantity:integer(line.quantity, 1, 300, '数量')};
  });
  lines.sort((a,b) => a.sku.localeCompare(b.sku));
  return lines;
}

export function cleanPickup(input) {
  exactKeys(input, ['destination','day','lines'], '询价');
  const destination = identity(input.destination, '配送地');
  const day = integer(input.day, 0, 6, '配送日');
  return {destination, day, lines:cleanLines(input.lines)};
}

export function cleanDraftId(value, field='共享草稿编号') {
  demand(typeof value === 'string' && /^draft-[a-z0-9]{6,40}$/.test(value),
    400, 'INVALID_INPUT', field+'格式错误');
  return value;
}

export function cleanConditions(input, name='配送条件') {
  exactKeys(input, ['destination','day'], name);
  if (input.destination === null || input.day === null) {
    demand(input.destination === null && input.day === null,
      400, 'INVALID_INPUT', '配送地与配送日需同时留空');
    return {destination:null, day:null};
  }
  return {destination:identity(input.destination, '配送地'), day:integer(input.day, 0, 6, '配送日')};
}

export function cleanActor(value, field='终端标识') {
  demand(typeof value === 'string' && value.trim().length >= 1 && value.trim().length <= 24 &&
    !/[\u0000-\u001f\u007f]/.test(value), 400, 'INVALID_INPUT', field+'格式错误');
  return value.trim();
}

function cleanQuoteEvidence(input) {
  exactKeys(input, ['proof','pickup'], '报价依据');
  demand(typeof input.proof === 'string' && /^[0-9a-f]{64}$/.test(input.proof),
    400, 'INVALID_INPUT', '报价指纹无效');
  return {proof:input.proof, pickup:cleanPickup(input.pickup)};
}

export function cleanDraftCreate(input) {
  exactKeys(input, ['lines','conditions','quote','actor'], '共享草稿');
  return {
    lines:cleanLines(input.lines),
    conditions:cleanConditions(input.conditions),
    quote:input.quote === undefined || input.quote === null ? null : cleanQuoteEvidence(input.quote),
    actor:cleanActor(input.actor ?? '终端'),
  };
}

export function cleanDraftSync(input) {
  exactKeys(input, ['revision','lines','conditions','quote','actor','resolve'], '草稿同步');
  demand(['incoming','shared'].includes(input.resolve) || input.resolve === undefined || input.resolve === null,
    400, 'INVALID_INPUT', '冲突取舍方式无效');
  return {
    revision:integer(input.revision, 1, 2000, '草稿版本'),
    lines:cleanLines(input.lines),
    conditions:cleanConditions(input.conditions),
    quote:input.quote === undefined || input.quote === null ? null : cleanQuoteEvidence(input.quote),
    actor:cleanActor(input.actor ?? '终端'),
    resolve:input.resolve ?? null,
  };
}

export function cleanDraftChoice(input) {
  exactKeys(input, ['choice','actor'], '冲突取舍');
  demand(['incoming','shared'].includes(input.choice), 400, 'INVALID_INPUT', '需要选择保留哪份条件');
  return {choice:input.choice, actor:cleanActor(input.actor ?? '终端')};
}

export function cleanDraftOrder(input) {
  exactKeys(input, ['revision','requestId'], '草稿成交');
  return {
    revision:integer(input.revision, 1, 2000, '草稿版本'),
    requestId:identity(input.requestId, '确认编号'),
  };
}

export function cleanPurchase(input) {
  exactKeys(input,['requestId','proof','pickup'],'确认');
  const requestId = identity(input.requestId,'确认编号');
  demand(typeof input.proof === 'string' && /^[0-9a-f]{64}$/.test(input.proof),
    400,'INVALID_INPUT','报价指纹无效');
  return {requestId,proof:input.proof,pickup:cleanPickup(input.pickup)};
}

export const catalogueGroups = Object.freeze([
  {id:'grain',label:'高原杂粮'},
  {id:'fresh',label:'鲜食玉米'},
  {id:'roots',label:'薯类产品'},
]);

export function money(minor) {
  return '¥' + (minor / 100).toFixed(2);
}

export function businessDay(day) {
  return new Intl.DateTimeFormat('zh-CN',{
    timeZone:'Asia/Shanghai', month:'long', day:'numeric',
  }).format(new Date(Date.UTC(2026, 10, 15 + day)));
}
