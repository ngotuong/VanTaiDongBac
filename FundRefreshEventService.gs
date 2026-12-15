/** Metadata-only Fund outbox. Unique keys avoid a producer read/modify/write race. */
var FundRefreshEventService = (function () {
  var PREFIX = 'FUND_REFRESH_EVENT_V1_';
  function prefix_(context) {
    if (!/^20\d{2}$/.test(String(context.year))) throw new Error('Invalid Fund event year.');
    return PREFIX + context.year + '_';
  }
  function months_(values, context) {
    return (values || []).map(String).filter(function (m, i, all) {
      return new RegExp('^' + context.year + '-(0[1-9]|1[0-2])$').test(m) && all.indexOf(m) === i;
    }).sort();
  }
  function record(input, context) {
    var id = String(input.id || context.uuid());
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new Error('Invalid Fund event identity.');
    var event = { id: id, year: String(context.year), at: Number(input.at || context.nowMillis()),
      source: String(input.source || 'unknown').slice(0, 80),
      kind: input.kind === 'catalog' ? 'catalog' : 'data',
      months: months_(input.months, context), downstream: input.downstream !== false,
      gridId: input.gridId === undefined ? null : Number(input.gridId),
      startRow: Math.max(0, Number(input.startRow || 0)), numRows: Math.min(1000000, Math.max(0, Number(input.numRows || 0))) };
    if (!(event.at > 0) || !isFinite(event.at) || (event.gridId !== null && !(event.gridId >= 0))) throw new Error('Invalid Fund event metadata.');
    if (input.cell && /^\d+:[1-9]\d*:(6|14|22)$/.test(input.cell)) event.cell = String(input.cell);
    var key = prefix_(context) + id, raw = JSON.stringify(event), previous = context.getProperty(key);
    if (previous && previous !== raw) throw new Error('Fund event identity conflict.');
    if (!previous) context.setProperty(key, raw);
    return { ok: true, recorded: true, eventId: id, key: key };
  }
  function entries(context) {
    var prefix = prefix_(context), values = context.getProperties();
    return Object.keys(values).filter(function (key) { return key.indexOf(prefix) === 0; }).sort().map(function (key) {
      var event;
      try { event = JSON.parse(values[key]); } catch (error) { throw new Error('Malformed Fund refresh event.'); }
      if (!event || event.year !== String(context.year) || key !== prefix + event.id) throw new Error('Fund refresh event namespace mismatch.');
      return { key: key, raw: values[key], event: event };
    });
  }
  // Copy verified revisions to the existing durable outbox before moving the
  // local cursor. If admission fails, retries only replay refresh metadata.
  function importPayments(context) {
    if (!context.payments) return;
    var snapshot = context.payments();
    if (!snapshot || snapshot.unavailable) return;
    var state = snapshot.state;
    if (state.year && state.year !== String(context.year)) throw Error('FUND_GATE_YEAR');
    var key = 'FUND_PAYMENT_CURSOR_V1_' + context.year + '_' + context.hash(snapshot.book);
    var previous = context.getProperty(key);
    var cursor = JSON.parse(previous || '{}');
    Object.keys(state.latest).forEach(function (slot) {
      var item = state.latest[slot];
      var debt = /:22$/.test(item.cell);
      if (!months_([item.month], context).length || slot !== item.month + (debt ? ':debt' : ':loan') ||
          !item.at || !item.id) throw Error('FUND_GATE_REVISION');
      if (cursor[slot] === item.id) return;
      record({ id: 'payment_' + item.id, at: item.at, source: 'bound:verified',
        months: [item.month], downstream: debt, cell: item.cell }, context);
      cursor[slot] = item.id;
    });
    var encoded = JSON.stringify(cursor);
    if (encoded !== previous) context.setProperty(key, encoded);
  }
  function drain(context, independent) {
    importPayments(context);
    var pending = entries(context);
    // A timer must not consume the exact raw edit while its trigger is
    // waiting for this worker. Keep the original keys for crash recovery.
    if (!independent && !context.directEdit && pending.length && pending.length <= 20 &&
        context.yieldToDirectEdit && context.yieldToDirectEdit(pending)) {
      return { admitted: 0, deferred: true, fundEditHandoff: true };
    }
    // A late trigger cannot prove which click produced an earlier receipt.
    // Admit only the verified revision; keep the edit intact for the timer.
    if (independent) {
      var edit = pending.find(function (entry) { return entry.raw === independent.raw; });
      var receipt = pending.find(function (entry) { return entry.event.id === independent.generation; });
      if (pending.length !== 2 || !edit || !receipt ||
          edit.event.source !== 'sheet:EDIT' || edit.event.numRows !== 1 ||
          receipt.event.source !== 'bound:verified' || !/:14$/.test(receipt.event.cell) ||
          receipt.event.cell !== edit.event.cell || receipt.event.at >= edit.event.at ||
          edit.event.at - receipt.event.at > 3000) return { admitted: 0, deferred: true };
      pending = [receipt];
    }
    var direct = context.directEdit;
    if (direct) {
      // Never accelerate an unrelated grid, a newer burst, or a partial batch.
      var own = pending.find(function (entry) { return entry.event.id === direct.id; });
      if (!own || independent || pending.length > 20 || own.event.at + direct.quietMs > context.nowMillis() ||
          pending.some(function (entry) {
            var event = entry.event;
            return event.at > own.event.at || event.gridId !== direct.gridId || event.cell ||
              event.source !== 'sheet:EDIT' || event.kind !== 'data' || event.startRow < 2 || !event.numRows;
          })) return { admitted: 0, deferred: true };
    }
    var selected = pending.slice(0, 100);
    if (!selected.length) return { admitted: 0 };
    var months = [], downstream = false, catalog = false, latest = 0, loansOnly = true;
    var confirmations = Object.create(null), edits = Object.create(null);
    selected.forEach(function (entry) {
      var e = entry.event;
      if (!e.cell) return;
      if (e.source === 'bound:verified') confirmations[e.cell] = e.at;
      if (e.source === 'sheet:EDIT') edits[e.cell] = (edits[e.cell] || 0) + 1;
    });
    function matchedCheckbox(event) {
      return event.source === 'sheet:EDIT' && event.kind === 'data' && event.numRows === 1 &&
        event.cell && event.cell.indexOf(event.gridId + ':' + event.startRow + ':') === 0 &&
        edits[event.cell] === 1 && confirmations[event.cell] >= event.at;
    }
    selected.forEach(function (entry) {
      var event = entry.event;
      // A matched checkbox belongs to the bound report, never to a raw
      // input sheet. The verified receipt already supplies month and domain.
      if (matchedCheckbox(event)) return;
      months = months.concat(event.months, context.resolveMonths ? context.resolveMonths(event) : []);
      // A paired checkbox inherits the domain of its verified receipt.
      loansOnly = loansOnly && event.kind === 'data' && Boolean(
        (event.source === 'bound:verified' && event.cell && /:(6|14)$/.test(event.cell)) ||
        (event.source === 'sheet:EDIT' && context.isLoanGrid && context.isLoanGrid(event)) ||
        /^job:(addFundLoan|addFundLoanPayment)$/.test(event.source));
      downstream = downstream || (context.needsDownstream ? context.needsDownstream(event) : event.downstream);
      catalog = catalog || (context.needsCatalog ? context.needsCatalog(event) : event.kind === 'catalog'); latest = Math.max(latest, event.at);
    });
    var options = { full: true, months: months_(months, context), includeAll: true,
      source: 'signal:fund-event:' + (catalog ? 'catalog' : 'data'), eventAtMillis: latest,
      generationId: direct ? direct.id : selected[selected.length - 1].event.id };
    if (loansOnly && !catalog && !downstream) options.loansOnly = true;
    context.setProperty('FUND_REFRESH_EVENT_REVISION_' + context.year,
      context.hash(selected.map(function (entry) { return entry.raw; }).join('|')));
    // Only completed financial writes can shorten the wait. A Sheet trigger
    // may still be racing the bound form, so mixed or partial batches wait.
    var committedOnly = !catalog && pending.length === selected.length && selected.every(function (entry) {
      var e = entry.event;
      if (e.source === 'bound:verified') return e.gridId === null && !!e.cell;
      if (matchedCheckbox(e)) return true;
      return e.gridId === null && e.kind === 'data' &&
        /^(web:fund-write|job:(addFundTransactions|updateFundTransaction|deleteFundTransaction|addFundDebtPayment|addFundLoan|addFundLoanPayment))$/.test(e.source);
    });
    // Only one verified receipt paired with its exact edit may skip debounce.
    // A retained edit, other input or late receipt stays on the normal path.
    var verifiedPair = committedOnly && options.loansOnly === true && !independent &&
      selected.length === 2 && selected.some(function (entry) { return matchedCheckbox(entry.event); }) &&
      selected.some(function (entry) {
        var e = entry.event;
        return e.source === 'bound:verified' && e.id === options.generationId &&
          /^payment_/.test(e.id) && /:14$/.test(e.cell) && e.at <= context.nowMillis();
      });
    var fund = context.enqueueFund(options, committedOnly, verifiedPair);
    if (!fund || fund.queued === false || fund.deferred) return { admitted: 0, deferred: true };
    if (downstream) {
      var transport = context.enqueueDownstream(options);
      if (!transport || transport.queued === false || transport.deferred) return { admitted: 0, deferred: true };
    }
    // Queue admission is durable. A crash before deletion replays metadata only;
    // a producer arriving during admission has a different key and is retained.
    selected.forEach(function (entry) {
      if (context.getProperty(entry.key) !== entry.raw) throw new Error('Fund event changed before ACK.');
      context.deleteProperty(entry.key);
    });
    return { admitted: selected.length, queued: true };
  }
  function stamp(context) {
    var snapshot = context.payments && context.payments();
    if (snapshot && (snapshot.unavailable || snapshot.state.pending || (snapshot.state.year && snapshot.state.year !== String(context.year)))) {
      var error = new Error('FUND_PAYMENT_UNVERIFIED');
      error.refreshDeferred = true;
      error.fundPaymentPending = true;
      throw error;
    }
    var revision = snapshot ? JSON.stringify(snapshot) + '|' : '';
    return context.hash(revision + (context.getProperty('FUND_REFRESH_EVENT_REVISION_' + context.year) || '') + '|' + entries(context).map(function (entry) { return entry.raw; }).join('|'));
  }
  return { record: record, drain: drain, stamp: stamp, entries: entries };
})();
