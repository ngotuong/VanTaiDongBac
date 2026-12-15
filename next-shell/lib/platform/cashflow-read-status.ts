export type CashflowReadScope = 'range' | 'overview' | 'transactions' | 'debts' | 'loans' | 'catalog';
export type CashflowReadInput = { year: string; startDate: string; endDate: string; search?: string; partner?: string; group?: string; page?: number };
export type CashflowReadIdentity = { key: string; context: string };
export type CashflowReadToken = CashflowReadIdentity & { scope: CashflowReadScope; sequence: number };
export type CashflowReadFailure = CashflowReadToken & { message: string };
export type CashflowReadCoverage = { scope: CashflowReadScope; identity: CashflowReadIdentity };
export type CashflowReadView = 'idle' | 'loading' | 'refreshing' | 'ready' | 'error';

export function cashflowReadIdentity(scope: CashflowReadScope, input: CashflowReadInput): CashflowReadIdentity {
  const parts = scope === 'catalog' ? [input.year, input.group || '']
    : scope === 'debts' ? [input.year, input.search || '', input.partner || '']
      : scope === 'transactions' ? [input.year, input.startDate, input.endDate, input.search || '']
        : [input.year, input.startDate, input.endDate];
  const context = JSON.stringify([scope, ...parts]);
  const key = scope === 'range' ? JSON.stringify([context, input.search || '', input.page || 1])
    : scope === 'transactions' || scope === 'debts' ? `${context}|${input.page || 1}` : context;
  return { key, context };
}

/** Read failures are independent of command errors and other read surfaces. */
export function createCashflowReadStatus() {
  let sequence = 0;
  const active = new Map<CashflowReadScope, CashflowReadToken>();
  const failures = new Map<CashflowReadScope, CashflowReadFailure>();
  const pending = new Map<CashflowReadScope, CashflowReadToken>();
  const ready = new Map<CashflowReadScope, CashflowReadIdentity>();
  // A response started before or during an optimistic edit cannot replace that edit.
  const writing = new Set<string>();
  function current(token: CashflowReadToken) {
    return (token.scope === 'catalog' || !writing.size) && active.get(token.scope)?.sequence === token.sequence;
  }
  return {
    reenter(scope: CashflowReadScope) {
      // Background updates only observe the visible tab. An earlier reply
      // cannot certify the next visit. Keep optimistic writes until resolved.
      if (writing.size || scope === 'catalog' || scope === 'range') return;
      active.delete(scope);
      pending.delete(scope);
      ready.delete(scope);
    },
    trackWrite(id: string, status: string) {
      const before = writing.size;
      if (status === 'pending' || status === 'processing') writing.add(id);
      else writing.delete(id);
      if (before !== writing.size) {
        for (const scope of active.keys()) {
          if (scope !== 'catalog') {
            active.delete(scope);
            pending.delete(scope);
          }
        }
      }
    },
    begin(scope: CashflowReadScope, identity: CashflowReadIdentity): CashflowReadToken {
      const token = { ...identity, scope, sequence: ++sequence };
      active.set(scope, token);
      pending.set(scope, token);
      if (failures.get(scope)?.key !== identity.key) failures.delete(scope);
      return token;
    },
    fail(token: CashflowReadToken, message: string) {
      if (current(token)) {
        failures.set(token.scope, { ...token, message });
        pending.delete(token.scope);
      }
    },
    succeed(token: CashflowReadToken, covered: CashflowReadCoverage[] = []) {
      if (!current(token)) return;
      ready.set(token.scope, token);
      pending.delete(token.scope);
      if (failures.get(token.scope)?.key === token.key) failures.delete(token.scope);
      covered.forEach(({ scope, identity }) => {
        const failure = failures.get(scope);
        if (failure && failure.sequence < token.sequence && failure.context === identity.context) failures.delete(scope);
        const request = active.get(scope);
        if (!request || request.sequence < token.sequence) ready.set(scope, identity);
        if (request && request.sequence < token.sequence && request.context === identity.context) active.delete(scope);
        const waiting = pending.get(scope);
        if (waiting && waiting.sequence < token.sequence && waiting.context === identity.context) pending.delete(scope);
      });
    },
    seed(scope: CashflowReadScope, identity: CashflowReadIdentity) { ready.set(scope, identity); },
    end(token: CashflowReadToken) { if (pending.get(token.scope)?.sequence === token.sequence) pending.delete(token.scope); },
    view(scope: CashflowReadScope, identity: CashflowReadIdentity): CashflowReadView {
      if (failures.get(scope)?.key === identity.key) return 'error';
      const hasData = ready.get(scope)?.key === identity.key;
      if (pending.get(scope)?.key === identity.key) return hasData ? 'refreshing' : 'loading';
      return hasData ? 'ready' : 'idle';
    },
    current,
    list(): CashflowReadFailure[] { return [...failures.values()]; }
  };
}
