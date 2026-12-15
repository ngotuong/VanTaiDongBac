var ManualReportRefreshQueueService = (function () {
  var PROPERTY_KEY = 'SUPABASE_PENDING_TRANSPORT_REPORT_SYNC';
  var DEFAULT_DEBOUNCE_MS = 15000;
  var DEFAULT_RETRY_DELAY_MS = 30000;
  // Outlive the Apps Script six-minute execution limit, including forced exits.
  var DEFAULT_LEASE_MS = 7 * 60 * 1000;

  function enqueue(options, context) {
    var input = options || {};
    return context.withLock(function () {
      var now = context.nowMillis();
      var current = read_(context);
      var eventAt = normalizeEventAt_(input.eventAtMillis, now);
      var delayMs = Number(input.delayMs === undefined ? context.debounceMs || DEFAULT_DEBOUNCE_MS : input.delayMs);
      // Human-edit quiet time starts at the last event, not when a minute worker
      // eventually drains that signal. Explicit operational delays still start now.
      var quietWindowBase = input.delayMs === undefined && eventAt ? eventAt : now;
      var incomingMonths = normalizeMonths_(input.months, context.normalizeYearMonthKey);
      var full = Boolean(input.full || current.full);
      var latestGenerationAt = Math.max(Number(current.generationAt || 0), eventAt);
      var pending = {
        full: full,
        includeAll: input.includeAll !== false || current.includeAll === true,
        months: full ? [] : mergeUnique_(current.months, incomingMonths).sort(),
        priorityMonths: mergeUnique_(current.priorityMonths, isPrioritySource_(input.source) ? incomingMonths : []).sort(),
        priority: current.priority === true || isPrioritySource_(input.source),
        refreshDashboard: current.refreshDashboard === true || input.refreshDashboard === true,
        sheets: mergeUnique_(current.sheets, input.sheets),
        catalogs: mergeUnique_(current.catalogs, input.catalogs),
        verificationPasses: Math.max(
          Number(current.verificationPasses || 0),
          Number(input.verificationPasses || 0)
        ),
        notBefore: Math.max(
          Number(current.notBefore || 0),
          quietWindowBase + delayMs
        ),
        generationAt: latestGenerationAt,
        generationId: eventAt >= Number(current.generationAt || 0) && input.generationId
          ? String(input.generationId) : String(current.generationId || ''),
        publicationAcks: mergePublicationAcks_(current.publicationAcks, input.publicationAcks),
        updatedAt: context.nowISOString(),
        sources: mergeUnique_(current.sources, input.source ? [String(input.source)] : []),
        attempts: Math.max(Number(current.attempts || 0), Number(input.attempts || 0))
      };
      if (input.loansOnly === true && input.source === 'signal:fund-event:data' &&
          (!hasWork_(current) || current.loansOnly === true)) pending.loansOnly = true;
      // Only a contiguous batch of confirmed Fund writes can use the extra turn.
      if (context.committedFund === true && input.source === 'signal:fund-event:data' &&
          (!hasWork_(current) || current.committedFund === true)) pending.committedFund = true;
      context.setProperty(propertyKey_(context), JSON.stringify(pending));
      return summarize_(pending, now);
    });
  }

  function committedFundRequest_(item) {
    return item.committedFund === true && item.full === true && item.generationId &&
      item.sources.length === 1 && item.sources[0] === 'signal:fund-event:data' &&
      !item.attempts && !item.tasks;
  }

  function eligibleFund_(item, lease) {
    return committedFundRequest_(item) && !lease.id && !hasWork_(lease.item);
  }

  function paymentCanCoverStage_(item) {
    // A verified full refresh rebuilds these yielded read-only steps. Never
    // interrupt a capture or a partially published transaction page here.
    return item.background === true || (Array.isArray(item.tasks) && item.tasks[0] &&
      /^(fundOverview|fundLoans|background)$/.test(item.tasks[0][0]));
  }

  function canResumePayment_(pending, lease, context, now) {
    var previous = lease.item;
    // Only the verified receipt can replace a yielded, fully covered read plan.
    // Recheck ownership and deadlines inside the same lock as claimCheckpoint_.
    return context.verifiedPaymentGeneration === pending.generationId &&
      /^payment_/.test(pending.generationId) && committedFundRequest_(pending) &&
      pending.priority === true && lease.id && lease.checkpoint === true &&
      Number(lease.expiresAt) <= now && previous && paymentCanCoverStage_(previous) &&
      previous.full === true && !previous.attempts && Number(previous.priorityRestarts || 0) < 3 &&
      previous.sources && previous.sources.length === 1 && previous.sources[0] === 'signal:fund-event:data' &&
      Number(previous.generationAt) < Number(pending.generationAt);
  }

  function committedFundCandidate(context) {
    return context.withLock(function () {
      var item = read_(context);
      return eligibleFund_(item, readLease_(context)) ? summarize_(item, context.nowMillis()) : null;
    });
  }

  function claimDue(context, expectedFundGeneration) {
    return context.withLock(function () {
      var now = context.nowMillis();
      var pending = read_(context);
      var lease = readLease_(context);
      if (context.directEditGeneration) {
        // The edit trigger can only claim its own fresh request. Never resume
        // a foreign lease, retry or delayed administrative job on this path.
        if (expectedFundGeneration !== context.directEditGeneration || pending.generationId !== expectedFundGeneration ||
            !pending.full || !pending.priority || pending.attempts || pending.tasks ||
            pending.sources.length !== 1 || pending.sources[0] !== 'signal:fund-event:data' ||
            (lease.id && (!lease.checkpoint || !lease.item || !interruptible_(lease.item, context, pending) ||
              Number(lease.item.priorityRestarts || 0) >= 3 || lease.item.attempts))) {
          return { due: false, skipped: true };
        }
      } else if (expectedFundGeneration !== undefined &&
          (expectedFundGeneration !== pending.generationId ||
            (!eligibleFund_(pending, lease) && !canResumePayment_(pending, lease, context, now)))) {
        return { due: false, skipped: true };
      }
      if (hasWork_(lease.item) && Number(lease.expiresAt || 0) > now) {
        return {
          due: false,
          pending: true,
          leased: true,
          waitMs: Number(lease.expiresAt) - now,
          item: withLease_(lease.item, lease.id)
        };
      }
      if (hasWork_(lease.item)) return claimCheckpoint_(pending, lease, now, context);
      if (!hasWork_(pending)) {
        if (lease.id) context.deleteProperty(leasePropertyKey_(context));
        return { due: false, pending: false };
      }
      if (Number(pending.notBefore || 0) > now) {
        return { due: false, pending: true, waitMs: Number(pending.notBefore) - now, item: pending };
      }
      delete pending.committedFund;
      var claimed = createLease_(pending, now, context);
      context.deleteProperty(propertyKey_(context));
      return claimed;
    });
  }

  // The current worker may rotate only its own yielded checkpoint. This lets a
  // late signal join the same invocation without preempting another live/crashed
  // owner. A changed token fails closed and the caller yields.
  function claimOwnedCheckpoint(item, context) {
    return context.withLock(function () {
      var now = context.nowMillis();
      var pending = read_(context);
      var lease = readLease_(context);
      if (!lease.id || !item || String(item.leaseId || '') !== String(lease.id)) {
        return { due: false, pending: hasWork_(pending) || hasWork_(lease.item), ownershipChanged: true };
      }
      if (!lease.checkpoint || Number(lease.expiresAt || 0) > now) {
        return { due: false, pending: hasWork_(pending) || hasWork_(lease.item), leased: true,
          waitMs: Math.max(0, Number(lease.expiresAt || 0) - now), item: withLease_(lease.item, lease.id) };
      }
      return claimCheckpoint_(pending, lease, now, context);
    });
  }

  function interruptible_(item, context, pending) {
    if (context.verifiedPaymentGeneration && context.verifiedPaymentGeneration === pending.generationId &&
        paymentCanCoverStage_(item)) return true;
    // A yield can leave the background marker itself as the next task.
    // A fresh full Fund plan covers these remaining read-only steps, but
    // never interrupt retries, admin work or a non-yielded lease.
    if (context.directEditGeneration && pending.generationId === context.directEditGeneration &&
        item.full && !item.attempts && item.sources && item.sources.length === 1 &&
        item.sources[0] === 'signal:fund-event:data' && Array.isArray(item.tasks) && item.tasks[0] &&
        /^(background|fundTransactions|fundOverview|fundLoans)$/.test(item.tasks[0][0])) return true;
    return context.allowCheckpointPriorityReplan === true || item.background === true || (Array.isArray(item.tasks) &&
      item.tasks[0] && /^(fundCapture|fundTransactionsScan|fundTransactionsPublish)$/.test(item.tasks[0][0]));
  }

  function claimCheckpoint_(pending, lease, now, context) {
    var canPriorityReplan = lease.checkpoint && interruptible_(lease.item, context, pending) && pending.priority === true &&
      hasWork_(pending) && Number(lease.item.priorityRestarts || 0) < 3;
    if (canPriorityReplan && Number(pending.notBefore || 0) > now) {
      return { due: false, pending: true, waitMs: Number(pending.notBefore) - now, item: withLease_(lease.item, lease.id) };
    }
    if (canPriorityReplan && Number(pending.notBefore || 0) <= now) {
      var refreshed = mergePending_(lease.item, pending, now, context, false);
      refreshed.months = mergeUnique_(lease.item.months, pending.months).sort();
      if (lease.item.loansOnly === true && pending.loansOnly === true) refreshed.loansOnly = true;
      refreshed.priorityRestarts = Number(lease.item.priorityRestarts || 0) + 1;
      // Rotate only the scheduling hint. Never inherit proof of publication
      // across generations, even when the previous month was just published.
      if ((context.directEditGeneration || context.verifiedPaymentGeneration) && lease.item.lastHistoryMonth) {
        refreshed.lastHistoryMonth = lease.item.lastHistoryMonth;
      }
      refreshed.planVersion = lease.item.planVersion;
      var prioritized = createLease_(refreshed, now, context);
      context.deleteProperty(propertyKey_(context));
      return prioritized;
    }
    // Resume the interrupted read-only stage before new events. New pending
    // work stays separate, so an edit arriving during a stage is never ACKed.
    var resumed = lease.item;
    resumed.attempts = Number(resumed.attempts || 0) + (lease.checkpoint ? 0 : 1);
    return createLease_(resumed, now, context);
  }

  function claimNextDue(candidates, preferredKey) {
    var queues = (Array.isArray(candidates) ? candidates : []).filter(function (candidate) {
      return candidate && candidate.key && candidate.context;
    });
    if (!queues.length) {
      return { due: false, claims: {}, nextPreferredKey: '' };
    }

    var preferredIndex = queues.map(function (candidate) {
      return String(candidate.key);
    }).indexOf(String(preferredKey || ''));
    if (preferredIndex < 0) preferredIndex = 0;
    var ordered = queues.slice(preferredIndex).concat(queues.slice(0, preferredIndex));
    var claims = {};

    for (var index = 0; index < ordered.length; index++) {
      var candidate = ordered[index];
      var key = String(candidate.key);
      var claimed = claimDue(candidate.context);
      claims[key] = claimed;
      if (!claimed.due) continue;

      ordered.forEach(function (remaining) {
        var remainingKey = String(remaining.key);
        if (claims[remainingKey]) return;
        claims[remainingKey] = {
          due: false,
          pending: getPending(remaining.context) !== null
        };
      });
      var baseIndex = queues.indexOf(candidate);
      return {
        due: true,
        key: key,
        item: claimed.item,
        claims: claims,
        nextPreferredKey: String(queues[(baseIndex + 1) % queues.length].key)
      };
    }

    return {
      due: false,
      claims: claims,
      nextPreferredKey: String(queues[preferredIndex].key)
    };
  }

  function requeue(item, context) {
    if (item && Array.isArray(item.tasks)) {
      item.attempts = Number(item.attempts || 0) + 1;
      return saveProgress(item, context, Number(context.retryDelayMs || DEFAULT_RETRY_DELAY_MS));
    }
    return context.withLock(function () {
      var lease = readLease_(context);
      if (!lease.id || !item || String(item.leaseId || '') !== String(lease.id)) {
        throw new Error('Refresh lease ownership changed; refusing stale retry.');
      }
      var now = context.nowMillis();
      var pending = mergePending_(item || {}, read_(context), now, context, false);
      pending.notBefore = now + Number(context.retryDelayMs || DEFAULT_RETRY_DELAY_MS);
      pending.updatedAt = context.nowISOString();
      pending.sources = mergeUnique_(pending.sources, ['retry']);
      pending.attempts = Number(item && item.attempts || 0) + 1;
      context.setProperty(propertyKey_(context), JSON.stringify(pending));
      releaseLease_(item, context);
      return summarize_(pending, now);
    });
  }

  function createLease_(item, now, context) {
    var sequenceKey = leasePropertyKey_(context) + '_SEQUENCE';
    var sequence = Number(context.getProperty(sequenceKey) || 0) + 1;
    context.setProperty(sequenceKey, String(sequence));
    var id = String(now) + ':' + sequence;
    context.setProperty(leasePropertyKey_(context), JSON.stringify({
      id: id, claimedAt: context.nowISOString(),
      expiresAt: now + Number(context.leaseMs || DEFAULT_LEASE_MS), item: item
    }));
    return { due: true, pending: true, leased: true, item: withLease_(item, id) };
  }

  // Persist a plan before execution (no delay), or yield its remaining stages
  // to the next tick. Ownership prevents an expired worker changing a new lease.
  function saveProgress(item, context, delayMs) {
    return context.withLock(function () {
      var lease = readLease_(context);
      if (!lease.id || !item || String(item.leaseId || '') !== String(lease.id)) {
        throw new Error('Refresh lease ownership changed; refusing stale progress.');
      }
      var stored = withLease_(item, lease.id);
      delete stored.leaseId;
      lease.item = stored;
      if (delayMs !== undefined) {
        lease.expiresAt = context.nowMillis() + Math.max(0, Number(delayMs));
        lease.checkpoint = true;
      }
      context.setProperty(leasePropertyKey_(context), JSON.stringify(lease));
      return { queued: true, remaining: (stored.tasks || []).length, attempts: Number(stored.attempts || 0) };
    });
  }

  function acknowledge(item, context) {
    return context.withLock(function () {
      var lease = readLease_(context);
      if (!lease.id || !item || String(item.leaseId || '') !== String(lease.id)) {
        return { acknowledged: false, pending: hasWork_(read_(context)) || hasWork_(lease.item) };
      }
      context.deleteProperty(leasePropertyKey_(context));
      return { acknowledged: true, pending: hasWork_(read_(context)) };
    });
  }

  // Only short property writes belong inside this lock, never Sheet/network RPCs.
  function withOwnedLease(item, context, fn) {
    return context.withLock(function () {
      var lease = readLease_(context);
      if (!lease.id || String(item.leaseId || '') !== String(lease.id) || Number(lease.expiresAt || 0) <= context.nowMillis()) {
        throw new Error('Refresh lease ownership changed before committing source fingerprints.');
      }
      return fn();
    });
  }

  function getPending(context) {
    return context.withLock(function () {
      var pending = read_(context);
      if (hasWork_(pending)) return summarize_(pending, context.nowMillis());
      var lease = readLease_(context);
      if (!hasWork_(lease.item)) return null;
      var summary = summarize_(lease.item, context.nowMillis());
      summary.leased = true;
      summary.leaseExpiresAt = Number(lease.expiresAt || 0);
      return summary;
    });
  }

  // Owner-only rollout adapter; callers must pause/drain and durably back up
  // the exact snapshot before invoking apply. Never exposed as a browser RPC.
  function prepareLegacyRollback(context, options) {
    var input = options || {};
    return context.withLock(function () {
      var pendingRaw = context.getProperty(propertyKey_(context)) || '';
      var leaseRaw = context.getProperty(leasePropertyKey_(context)) || '';
      var lease = readLease_(context);
      if (lease.id && Number(lease.expiresAt || 0) > context.nowMillis()) {
        throw new Error('Refresh lease still active; drain before rollback.');
      }
      var items = [read_(context), lease.item || {}];
      var sheets = [];
      var catalogs = [];
      items.forEach(function (item) {
        sheets = mergeUnique_(sheets, item.sheets);
        catalogs = mergeUnique_(catalogs, item.catalogs);
        (item.tasks || []).forEach(function (task) {
          if (['manage', 'manageMonth', 'discoverManage'].indexOf(task[0]) !== -1) sheets = mergeUnique_(sheets, [task[1]]);
          if (task[0] === 'catalog') catalogs = mergeUnique_(catalogs, [task[1]]);
        });
      });
      var pending = null;
      if (items.some(hasWork_)) {
        pending = mergePending_(items[0], items[1], context.nowMillis(), context, true);
        pending.full = true;
        pending.includeAll = true;
        pending.months = [];
        if (input.targetRuntime === 'staged401') {
          pending.sheets = sheets.slice();
          pending.catalogs = catalogs.slice();
        } else {
          delete pending.sheets;
          delete pending.catalogs;
        }
      }
      var snapshot = { pendingRaw: pendingRaw, leaseRaw: leaseRaw };
      var plan = { snapshot: snapshot, pending: pending, manageSheetsToRefresh: sheets, catalogsToRefresh: catalogs };
      if (input.apply !== true) return plan;
      if (input.expectedPendingRaw !== pendingRaw || input.expectedLeaseRaw !== leaseRaw) throw new Error('Refresh rollback snapshot drift.');
      if (!context.isRuntimePaused || !context.isRuntimePaused()) throw new Error('Pause runtime before refresh rollback.');
      if (!context.backup) throw new Error('Durable refresh rollback backup is required.');
      context.backup(plan);
      if (pending) context.setProperty(propertyKey_(context), JSON.stringify(pending));
      else context.deleteProperty(propertyKey_(context));
      context.deleteProperty(leasePropertyKey_(context));
      return plan;
    });
  }

  function read_(context) {
    return parse_(context.getProperty(propertyKey_(context)));
  }

  function readLease_(context) {
    var value = parse_(context.getProperty(leasePropertyKey_(context)));
    return value && typeof value === 'object' ? value : {};
  }

  function propertyKey_(context) {
    return context && context.propertyKey ? String(context.propertyKey) : PROPERTY_KEY;
  }

  function leasePropertyKey_(context) {
    return context && context.leasePropertyKey
      ? String(context.leasePropertyKey)
      : propertyKey_(context) + '_LEASE';
  }

  function withLease_(item, leaseId) {
    var result = {};
    Object.keys(item || {}).forEach(function (key) { result[key] = item[key]; });
    result.leaseId = leaseId;
    return result;
  }

  function releaseLease_(item, context) {
    var lease = readLease_(context);
    if (lease.id && item && String(item.leaseId || '') === String(lease.id)) {
      context.deleteProperty(leasePropertyKey_(context));
    }
  }

  function mergePending_(left, right, now, context, reclaimingExpiredLease) {
    var first = left || {};
    var second = right || {};
    var full = first.full === true || second.full === true;
    return {
      full: full,
      includeAll: first.includeAll !== false || second.includeAll === true,
      months: full ? [] : mergeUnique_(first.months, second.months).sort(),
      priorityMonths: mergeUnique_(first.priorityMonths, second.priorityMonths),
      priority: first.priority === true || second.priority === true,
      refreshDashboard: first.refreshDashboard === true || second.refreshDashboard === true,
      sheets: mergeUnique_(first.sheets, second.sheets),
      catalogs: mergeUnique_(first.catalogs, second.catalogs),
      verificationPasses: Math.max(Number(first.verificationPasses || 0), Number(second.verificationPasses || 0)),
      notBefore: reclaimingExpiredLease ? now : Math.max(Number(first.notBefore || 0), Number(second.notBefore || 0)),
      generationAt: Math.max(Number(first.generationAt || 0), Number(second.generationAt || 0)),
      generationId: latestGenerationId_(first, second),
      publicationAcks: mergePublicationAcks_(first.publicationAcks, second.publicationAcks),
      updatedAt: context.nowISOString(),
      sources: mergeUnique_(first.sources, second.sources),
      attempts: Math.max(Number(first.attempts || 0), Number(second.attempts || 0)) + (reclaimingExpiredLease ? 1 : 0)
    };
  }

  function parse_(raw) {
    if (!raw) return {};
    if (typeof raw === 'object') return raw;
    try {
      var value = JSON.parse(raw);
      return value && typeof value === 'object' ? value : {};
    } catch (err) {
      return {};
    }
  }

  function normalizeMonths_(months, normalize) {
    var values = [];
    (Array.isArray(months) ? months : []).forEach(function (month) {
      var normalized = normalize(month);
      if (normalized && values.indexOf(normalized) === -1) values.push(normalized);
    });
    return values.sort();
  }

  function mergeUnique_(left, right) {
    var values = [];
    (Array.isArray(left) ? left : []).concat(Array.isArray(right) ? right : []).forEach(function (value) {
      if (value !== undefined && value !== null && values.indexOf(value) === -1) values.push(value);
    });
    return values;
  }

  function normalizeEventAt_(value, now) {
    var eventAt = Number(value || 0);
    if (!(eventAt > 0) || !isFinite(eventAt)) return 0;
    return Math.min(eventAt, now);
  }

  function latestGenerationId_(first, second) {
    var firstAt = Number(first && first.generationAt || 0);
    var secondAt = Number(second && second.generationAt || 0);
    return String(secondAt >= firstAt && second && second.generationId
      ? second.generationId : first && first.generationId || '');
  }

  function mergePublicationAcks_(left, right) {
    var byKey = {};
    (Array.isArray(left) ? left : []).concat(Array.isArray(right) ? right : []).forEach(function (ack) {
      if (!ack || !ack.cacheKey) return;
      var current = byKey[String(ack.cacheKey)];
      if (!current || String(ack.publishedAt || '') >= String(current.publishedAt || '')) byKey[String(ack.cacheKey)] = ack;
    });
    return Object.keys(byKey).map(function (key) { return byKey[key]; }).sort(function (leftAck, rightAck) {
      var byTime = String(leftAck.publishedAt || '').localeCompare(String(rightAck.publishedAt || ''));
      return byTime || String(leftAck.cacheKey).localeCompare(String(rightAck.cacheKey));
    }).slice(-12);
  }

  function hasWork_(pending) {
    return Boolean(pending && (pending.full === true || (pending.months && pending.months.length) ||
      pending.refreshDashboard === true || (pending.sheets && pending.sheets.length) ||
      (pending.catalogs && pending.catalogs.length) || Array.isArray(pending.tasks)));
  }

  function isPrioritySource_(source) {
    return /^(signal:|sheet:|fund-sheet|poll:|payroll-explanation-stale)/.test(String(source || ''));
  }

  function summarize_(pending, now) {
    return {
      full: pending.full === true,
      includeAll: pending.includeAll !== false,
      months: (pending.months || []).slice(),
      priorityMonths: (pending.priorityMonths || []).slice(),
      priority: pending.priority === true,
      refreshDashboard: pending.refreshDashboard === true,
      sheets: (pending.sheets || []).slice(),
      catalogs: (pending.catalogs || []).slice(),
      remainingStages: Array.isArray(pending.tasks) ? pending.tasks.length : null,
      notBefore: Number(pending.notBefore || 0),
      waitMs: Math.max(0, Number(pending.notBefore || 0) - now),
      generationAt: Number(pending.generationAt || 0),
      generationId: pending.generationId || '',
      publicationAcks: mergePublicationAcks_(pending.publicationAcks, []),
      updatedAt: pending.updatedAt || '',
      sources: (pending.sources || []).slice(),
      attempts: Number(pending.attempts || 0),
      verificationPasses: Number(pending.verificationPasses || 0)
    };
  }

  return {
    enqueue: enqueue,
    claimDue: claimDue,
    committedFundCandidate: committedFundCandidate,
    claimOwnedCheckpoint: claimOwnedCheckpoint,
    claimNextDue: claimNextDue,
    requeue: requeue,
    saveProgress: saveProgress,
    acknowledge: acknowledge,
    withOwnedLease: withOwnedLease,
    getPending: getPending,
    prepareLegacyRollback: prepareLegacyRollback
  };
})();
