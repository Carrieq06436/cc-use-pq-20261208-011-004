import {randomUUID} from 'node:crypto';
import {cleanActor, cleanDraftId, cleanDraftCreate, cleanDraftSync, cleanDraftOrder,
  cleanDraftChoice, demand} from './contract.js';
import {fingerprint} from './allocation.js';

const MAX_OWNERS = 4;
const MAX_DRAFTS = 2000;
const MAX_SNAPSHOTS = 200;
const CONFLICT_HISTORY = 12;

function sameState(left, right) {
  return fingerprint({lines:left.lines,conditions:left.conditions}) ===
    fingerprint({lines:right.lines,conditions:right.conditions});
}

function lineMap(lines) {
  return new Map(lines.map(line => [line.sku, line.quantity]));
}

function snapshot(state) {
  return {lines:structuredClone(state.lines),conditions:structuredClone(state.conditions)};
}

function mergeLines(theirs, base, mine) {
  const current = lineMap(theirs);
  const before = lineMap(base);
  const after = lineMap(mine);
  const merged = new Map(current);
  const conflicts = [];
  for (const sku of new Set([...before.keys(),...after.keys(),...current.keys()])) {
    const original = before.get(sku) ?? null;
    const shared = current.get(sku) ?? null;
    const incoming = after.get(sku) ?? null;
    if (incoming === original) continue;
    if (shared === original || shared === incoming) merged.set(sku,incoming);
    else if (shared !== null) conflicts.push({sku,base:original,shared,incoming});
    else merged.delete(sku);
  }
  const lines = [...merged.entries()].filter(([,quantity]) => quantity !== null)
    .sort(([left],[right]) => left.localeCompare(right))
    .map(([sku,quantity]) => ({sku,quantity}));
  return {lines,conflicts};
}

function mergeConditions(theirs, base, mine, conflicts) {
  const result = {...theirs};
  for (const field of ['destination','day']) {
    if (mine[field] === base[field]) continue;
    if (theirs[field] !== base[field] && theirs[field] !== mine[field]) {
      conflicts.push({field,base:base[field],shared:theirs[field],incoming:mine[field]});
    } else {
      result[field] = mine[field];
    }
  }
  return result;
}

function conditionKey(value) {
  return value.destination === null || value.day === null ? null : value.destination+'/'+value.day;
}

function summaryOf(conflict, actor) {
  if (conflict.reason === 'ORDERED') {
    return '另一终端已确认成交，草稿不能再作为未成交提交；原确认结果仍可按确认编号找回。';
  }
  if (conflict.reason === 'QUOTE_INVALIDATED') {
    return '原报价对应的批次或库存已变化，报价不再可提交。请按当前草稿条件重新核算。';
  }
  const rows = conflict.rows.filter(row => row.sku).map(row => row.sku);
  const fields = conflict.rows.filter(row => row.field).map(row => row.field);
  const parts = [];
  if (rows.length) parts.push('同一商品 '+rows.join('、'));
  if (fields.length) parts.push('配送条件 '+fields.join('、'));
  return '两台终端改了'+(parts.join('与')||'相同内容')+'，'+actor+' 的修改已记录待确认。';
}

export async function openDrafts(catalog, ledger) {
  const drafts = new Map();
  const snapshots = new Map();

  function remember(draft) {
    snapshots.set(draft.revision,snapshot(draft));
    while (snapshots.size > MAX_SNAPSHOTS) snapshots.delete(snapshots.keys().next().value);
  }

  function initial(input) {
    return cleanDraftCreate(input);
  }

  function pickupOf(state) {
    if (conditionKey(state.conditions) === null || !state.lines.length) return null;
    return {destination:state.conditions.destination,day:state.conditions.day,
      lines:structuredClone(state.lines)};
  }

  function quoteView(draft) {
    if (!draft.quote) return null;
    const pickup = draft.quote.pickup;
    const represents = fingerprint({lines:pickup.lines,conditions:{destination:pickup.destination,
      day:pickup.day}}) === fingerprint({lines:draft.lines,conditions:draft.conditions});
    const current = ledger.price(pickup);
    const valid = represents && current.ready && current.proof === draft.quote.proof;
    return {
      proof:draft.quote.proof,pickup:structuredClone(pickup),
      subtotal:current.subtotal,freight:current.freight,total:current.total,
      valid,current:valid ? null : {
        ready:current.ready,proof:current.proof,subtotal:current.subtotal,
        freight:current.freight,total:current.total,
        lines:current.lines.map(({name,sku,quantity,unit,issue,available,value}) => ({
          sku,name,quantity,unit,issue:issue ?? null,available:available ?? null,value:value ?? null,
        })),
      },
    };
  }

  function conflictView(draft) {
    if (!draft.conflict) return null;
    return {
      id:draft.conflict.id,reason:draft.conflict.reason,
      // The actor recorded last is the terminal whose conditions need a decision.
      actor:draft.conflict.actor,
      summary:summaryOf(draft.conflict,draft.conflict.actor),at:draft.conflict.at,
      rows:structuredClone(draft.conflict.rows),
      base:structuredClone(draft.conflict.base),
      shared:structuredClone(draft.conflict.shared),
      incoming:structuredClone(draft.conflict.incoming),
      chosen:structuredClone(draft.conflict.chosen ?? draft.conflict.shared),
    };
  }

  function view(draft) {
    return {
      id:draft.id,revision:draft.revision,
      lines:structuredClone(draft.lines),conditions:structuredClone(draft.conditions),
      owners:draft.owners.map(owner => ({actor:owner.actor,revision:owner.revision,at:owner.at})),
      quote:quoteView(draft),
      order:draft.order ? structuredClone(draft.order) : null,
      conflict:conflictView(draft),
      history:structuredClone(draft.history),
      state:fingerprint({lines:draft.lines,conditions:draft.conditions}),
    };
  }

  function required(id) {
    cleanDraftId(id);
    const draft = drafts.get(id);
    demand(draft,404,'DRAFT_MISSING','共享草稿已失效或不存在');
    return draft;
  }

  function ownerOf(draft, actor) {
    return draft.owners.find(owner => owner.actor === actor) ?? null;
  }

  function baseFor(draft, owner, revision) {
    if (owner) return {lines:owner.lines,conditions:owner.conditions};
    const known = snapshots.get(Math.min(revision,draft.revision));
    return known ? snapshot(known) : snapshot(draft);
  }

  function trackOwner(draft, actor, at) {
    let owner = ownerOf(draft, actor);
    if (!owner) {
      owner = {actor,lines:[],conditions:{},revision:0,at};
      draft.owners.push(owner);
      while (draft.owners.length > MAX_OWNERS) draft.owners.shift();
    }
    owner.revision = draft.revision;
    owner.lines = structuredClone(draft.lines);
    owner.conditions = structuredClone(draft.conditions);
    owner.at = at;
    return owner;
  }

  function recordConflict(draft, reason, actor, base, keep, accept, rows) {
    // `keep` is the state the shared draft already holds for the buyer; `accept`
    // is the incoming terminal's conditions. Both stay inspectable until chosen.
    const conflict = {
      id:randomUUID(),reason,actor,at:Date.now(),
      rows:structuredClone(rows ?? []),base:structuredClone(base),
      shared:structuredClone(keep),incoming:accept ? structuredClone(accept) : null,
      chosen:structuredClone(keep),
    };
    draft.conflict = conflict;
    draft.owners.forEach(owner => { if (owner.actor !== actor) owner.revision = draft.revision; });
    draft.history.unshift({revision:draft.revision,reason,actor,at:conflict.at});
    draft.history = draft.history.slice(0,CONFLICT_HISTORY);
    return conflict;
  }

  function changeSet(previous, lines, conditions) {
    const before = lineMap(previous.lines);
    const after = lineMap(lines);
    const changes = [];
    for (const [sku, quantity] of after) {
      if (before.get(sku) !== quantity) changes.push({sku,from:before.get(sku) ?? null,to:quantity});
    }
    for (const [sku, quantity] of before) if (!after.has(sku)) changes.push({sku,from:quantity,to:null});
    for (const field of ['destination','day']) {
      if (conditions[field] !== previous.conditions[field]) {
        changes.push({field,from:previous.conditions[field],to:conditions[field]});
      }
    }
    return changes;
  }

  function validQuote(pickup, evidence) {
    if (!pickup || !evidence) return null;
    const current = ledger.price(pickup);
    return current.ready && current.proof === evidence.proof &&
      fingerprint(evidence.pickup) === fingerprint(pickup) ? {
        proof:evidence.proof,pickup:structuredClone(pickup),
      } : null;
  }

  function ordered(draft, actor, input) {
    recordConflict(draft,'ORDERED',actor,
      {lines:input.lines,conditions:input.conditions},view(draft),null,[]);
    return {'X-Draft-Status':'ordered',draft:view(draft),accepted:false};
  }

  function create(input) {
    const value = initial(input);
    demand(drafts.size < MAX_DRAFTS,507,'DRAFT_FULL','共享草稿容量已满');
    const draft = {
      id:'draft-'+randomUUID().replaceAll('-','').slice(0,20),
      revision:1,lines:value.lines,conditions:value.conditions,quote:null,
      owners:[],order:null,conflict:null,history:[],updatedAt:Date.now(),
    };
    const pickup = pickupOf(draft);
    draft.quote = validQuote(pickup,value.quote);
    drafts.set(draft.id,draft);
    trackOwner(draft,value.actor,Date.now());
    remember(draft);
    while (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value);
    return view(draft);
  }

  function sync(id, input) {
    const draft = required(id);
    const value = cleanDraftSync(input);
    if (draft.order) return ordered(draft,value.actor,value);
    if (draft.conflict) {
      // Pending evidence must survive further writes until the buyer chooses.
      trackOwner(draft,value.actor,Date.now());
      return {'X-Draft-Status':'conflict-pending',draft:view(draft),accepted:false};
    }
    const owner = ownerOf(draft,value.actor);
    const base = baseFor(draft,owner,value.revision);
    const rows = [];
    const lines = mergeLines(draft.lines,base.lines,value.lines);
    const conditions = mergeConditions(draft.conditions,base.conditions,value.conditions,rows);
    rows.push(...lines.conflicts);
    const previous = {lines:draft.lines,conditions:draft.conditions};
    const pick = {lines:lines.lines,conditions};
    const incoming = {lines:value.lines,conditions:value.conditions};

    if (!rows.length && sameState(pick,{lines:draft.lines,conditions:draft.conditions}) &&
        !value.quote && !draft.conflict) {
      trackOwner(draft,value.actor,Date.now());
      return {'X-Draft-Status':'unchanged',draft:view(draft),accepted:false};
    }

    if (rows.length) {
      if (value.resolve === 'incoming') {
        const chosen = {lines:value.lines,conditions:value.conditions};
        demand(chosen.lines.length>=1&&chosen.lines.length<=12,400,'INVALID_INPUT','需选择一至十二种商品');
        draft.lines = chosen.lines;
        draft.conditions = chosen.conditions;
        draft.quote = null;
      } else if (value.resolve === 'shared') {
        // Keep the shared draft unchanged; the other terminal may still inspect it.
        draft.quote = null;
      } else {
        recordConflict(draft,'SAME_LINE',value.actor,base,{
          lines:draft.lines,conditions:draft.conditions,
        },incoming,rows);
        draft.quote = null;
        remember(draft);
        trackOwner(draft,value.actor,Date.now());
        return {'X-Draft-Status':'conflict',draft:view(draft),accepted:false};
      }
    } else {
      draft.lines = pick.lines;
      draft.conditions = pick.conditions;
    }

    if (value.quote) {
      const current = ledger.price(value.quote.pickup);
      if (!(current.ready && current.proof === value.quote.proof)) {
        draft.quote = null;
        recordConflict(draft,'QUOTE_INVALIDATED',value.actor,base,
          {lines:value.lines,conditions:value.conditions},
          {lines:draft.lines,conditions:draft.conditions},
          [{quote:{proof:value.quote.proof,pickup:structuredClone(value.quote.pickup)},
            current:{ready:current.ready,proof:current.proof,total:current.total,
              subtotal:current.subtotal,freight:current.freight,lines:current.lines}}]);
        remember(draft);
        trackOwner(draft,value.actor,Date.now());
        return {'X-Draft-Status':'conflict',draft:view(draft),accepted:false};
      }
      draft.quote = {proof:value.quote.proof,pickup:structuredClone(value.quote.pickup)};
    } else {
      draft.quote = null;
    }
    draft.revision++;
    draft.updatedAt = Date.now();
    draft.history.unshift({revision:draft.revision,actor:value.actor,at:Date.now(),
      changed:changeSet(previous,draft.lines,draft.conditions)});
    draft.history = draft.history.slice(0,CONFLICT_HISTORY);
    trackOwner(draft,value.actor,Date.now());
    remember(draft);
    return {'X-Draft-Status':'accepted',draft:view(draft),accepted:true};
  }

  function choose(id, input) {
    const draft = required(id);
    const value = cleanDraftChoice(input);
    demand(!draft.order,409,'ORDERED','草稿已确认成交，不能再改条件');
    demand(draft.conflict,409,'NO_CONFLICT','草稿没有待确认的冲突');
    const chosen = draft.conflict[value.choice];
    demand(chosen,409,'NO_CONFLICT','该条件已不可用');
    const previous = {lines:draft.lines,conditions:draft.conditions};
    draft.lines = structuredClone(chosen.lines);
    draft.conditions = structuredClone(chosen.conditions);
    draft.quote = null;
    draft.conflict = null;
    draft.revision++;
    draft.history.unshift({revision:draft.revision,actor:value.actor,at:Date.now(),
      chose:value.choice,changed:changeSet(previous,draft.lines,draft.conditions)});
    draft.history = draft.history.slice(0,CONFLICT_HISTORY);
    trackOwner(draft,value.actor,Date.now());
    remember(draft);
    return {'X-Draft-Status':'resolved',draft:view(draft)};
  }

  function attach(id, requestId, actor) {
    const draft = required(id);
    const value = cleanDraftOrder({revision:draft.revision,requestId});
    if (draft.order) {
      demand(draft.order.requestId === value.requestId,409,'REQUEST_REUSED','草稿已关联另一笔确认');
      return view(draft);
    }
    const receipt = ledger.lookup(requestId);
    demand(draft.lines.every(row => receipt.lines.some(line => line.sku === row.sku &&
        line.quantity === row.quantity)) &&
      receipt.lines.length === draft.lines.length && receipt.day === draft.conditions.day &&
      (draft.quote === null || draft.quote.proof === receipt.proof),
      409,'DRAFT_ORDER_MISMATCH','当前草稿与这次确认的内容不同，请刷新后再关联',{revision:draft.revision});
    draft.order = {
      requestId,number:receipt.number,proof:receipt.proof,total:receipt.total,
      day:receipt.day,destination:receipt.destination,
      lines:structuredClone(receipt.lines),
      confirmedAt:Date.now(),
    };
    draft.quote = null;
    draft.conflict = null;
    draft.revision++;
    draft.history.unshift({revision:draft.revision,actor:cleanActor(actor ?? '终端'),at:Date.now(),
      ordered:requestId,number:receipt.number});
    draft.history = draft.history.slice(0,CONFLICT_HISTORY);
    trackOwner(draft,cleanActor(actor ?? '终端'),Date.now());
    remember(draft);
    return view(draft);
  }

  return {
    create,
    get(id) {
      return view(required(id));
    },
    sync,
    choose,
    attach,
    state() {
      return {drafts:drafts.size,ordered:[...drafts.values()].filter(item => item.order).length};
    },
  };
}
