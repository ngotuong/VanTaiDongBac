/** Ephemeral, chunked source capture. The durable lease restarts on cache loss. */
var FundOverviewSnapshotService = (function () {
  var TTL = 7200;
  function key_(capture, part, index) { return 'fund_capture:' + capture.id + ':' + part + ':' + index; }
  function store_(capture, part, payload, context, batch) {
    var raw = JSON.stringify(payload);
    var pieces = [];
    // At most 64KB even for four-byte UTF-8 code points; Cache limit is 100KB.
    for (var offset = 0; offset < raw.length;) {
      var end = Math.min(raw.length, offset + 16000);
      var last = raw.charCodeAt(end - 1);
      if (end < raw.length && last >= 0xD800 && last <= 0xDBFF) end--;
      pieces.push(raw.slice(offset, end));
      offset = end;
    }
    var index = Number(capture.counts[part] || 0);
    var values = {};
    pieces.forEach(function (piece, i) { values[key_(capture, part, index + i)] = piece; });
    if (batch) Object.assign(batch, values);
    else context.cache.putAll(values, TTL);
    capture.blocks[part].push({ start: index, count: pieces.length, hash: context.hash(raw) });
    capture.counts[part] = index + pieces.length;
  }
  function start(item, context) {
    item.fundCapture = { id: context.uuid(), capturedAt: new Date().toISOString(), stamp: context.stamp(), ready: false,
      counts: { transactions: 0, loans: 0, settings: 0 }, blocks: { transactions: [], loans: [], settings: [] } };
    return ['fundCapture', 'transactions', 2];
  }
  // Only join the first loan page and settings to an already verified list.
  // Commit the descriptor last so a failed read or put can retry the same task.
  function compact_(item, context, transactions) {
    var draft = JSON.parse(JSON.stringify(item.fundCapture));
    var batch = {};
    store_(draft, 'transactions', transactions, context, batch);
    var next = ['fundCapture', 'loans', 2];
    while (next && Object.keys(batch).length <= 128 && context.canContinueCapture()) {
      if (draft.stamp !== context.stamp()) return { result: { ok: true }, added: [start(item, context)] };
      var part = next[1];
      var page = context.read(part, 2, 200);
      store_(draft, part, page.rows, context, batch);
      if (page.nextRow) {
        next = ['fundCapture', part, page.nextRow];
        break;
      }
      next = part === 'loans' ? ['fundCapture', 'settings', 2] : null;
    }
    if (draft.stamp !== context.stamp()) return { result: { ok: true }, added: [start(item, context)] };
    var keys = Object.keys(batch);
    for (var i = 0; i < keys.length; i += 128) {
      var values = {};
      keys.slice(i, i + 128).forEach(function (key) { values[key] = batch[key]; });
      context.cache.putAll(values, TTL);
    }
    draft.ready = !next;
    item.fundCapture = draft;
    return { result: { ok: true }, added: next ? [next] : [] };
  }
  function run(task, item, context) {
    var capture = item.fundCapture;
    if (!capture || capture.stamp !== context.stamp()) {
      return { result: { ok: true }, added: [start(item, context)] };
    }
    var part = task[1];
    var reused = part === 'transactions' && Number(task[2] || 2) === 2 && context.readCapturedTransactions
      ? context.readCapturedTransactions() : null;
    if (reused !== null && context.canContinueCapture && !capture.counts.transactions) {
      return compact_(item, context, reused);
    }
    var page = reused !== null ? { rows: reused, nextRow: 0 }
      : context.read(part, Number(task[2] || 2), 200);
    store_(capture, part, page.rows, context);
    var next = page.nextRow ? ['fundCapture', part, page.nextRow]
      : part === 'transactions' ? ['fundCapture', 'loans', 2]
      : part === 'loans' ? ['fundCapture', 'settings', 2] : null;
    if (!next) capture.ready = true;
    return { result: { ok: true }, added: next ? [next] : [] };
  }
  function load(item, context) {
    var capture = item.fundCapture;
    if (!capture || !capture.ready || capture.stamp !== context.stamp()) return null;
    var memo = context.memo, identity = memo && JSON.stringify(capture);
    function revive(key, value) { return ['dateObj', 'dataStartDate', 'loanStartDate'].indexOf(key) >= 0 && value ? new Date(value) : value; }
    if (memo && memo.identity === identity && typeof memo.raw === 'string') {
      // A fresh copy prevents a consumer mutating another filter's source.
      var cached = JSON.parse(memo.raw, revive);
      return capture.stamp === context.stamp() ? cached : null;
    }
    var result = {}, combined = null;
    if (context.canContinueCapture && capture.counts.transactions + capture.counts.loans + capture.counts.settings <= 128) {
      var allKeys = [];
      Object.keys(capture.counts).forEach(function (name) {
        for (var index = 0; index < capture.counts[name]; index++) allKeys.push(key_(capture, name, index));
      });
      combined = context.cache.getAll(allKeys);
    }
    for (var part in capture.blocks) {
      var rows = [];
      for (var b = 0; b < capture.blocks[part].length; b++) {
        var block = capture.blocks[part][b];
        var keys = [];
        for (var i = 0; i < block.count; i++) keys.push(key_(capture, part, block.start + i));
        var values = combined || context.cache.getAll(keys);
        if (keys.some(function (key) { return typeof values[key] !== 'string'; })) return null;
        var raw = keys.map(function (key) { return values[key]; }).join('');
        if (context.hash(raw) !== block.hash) return null;
        var payload = JSON.parse(raw, revive);
        if (part === 'settings') result.settings = payload;
        else rows = rows.concat(payload);
      }
      if (part !== 'settings') result[part] = rows;
    }
    if (context.sourceVersion) result.fundSourceVersion = context.sourceVersion(capture.stamp);
    if (context.sourceVersion && capture.capturedAt) result.fundCapturedAt = capture.capturedAt;
    if (memo) {
      var serialized = JSON.stringify(result);
      if (serialized.length <= Number(memo.maxChars || 2097152)) { memo.identity = identity; memo.raw = serialized; }
      else { delete memo.identity; delete memo.raw; }
    }
    return capture.stamp === context.stamp() ? result : null;
  }
  return { start: start, run: run, load: load };
})();
