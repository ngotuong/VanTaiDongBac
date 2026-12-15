'use client';

import { useEffect, useRef } from 'react';

const DEFAULT_INTERVAL_MS = 30_000;
const MIN_VISIBLE_RETRY_MS = 15_000;

export function useVisibleRevalidation(revalidate: () => void | Promise<void | boolean>, enabled = true, intervalMs = DEFAULT_INTERVAL_MS, revisionUrl?: string) {
  const callbackRef = useRef(revalidate);
  const runningRef = useRef(false);
  const lastRunAtRef = useRef(0);

  useEffect(() => {
    callbackRef.current = revalidate;
  }, [revalidate]);

  useEffect(() => {
    lastRunAtRef.current = Date.now();
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let acknowledged = '';
    let lastRead = Date.now();
    let failedRevision = '';
    let failures = 0;
    let controller: AbortController | undefined;
    const cadence = revisionUrl ? 4000 : Math.max(MIN_VISIBLE_RETRY_MS, intervalMs);

    const probe = async (url: string) => {
      controller = new AbortController();
      const headers: Record<string, string> = {};
      if (acknowledged) headers['X-Fund-Revision'] = acknowledged;
      const timer = window.setTimeout(() => controller?.abort(), acknowledged ? 15_000 : 2500);
      try {
        const response = await fetch(url, { cache: 'no-store', headers, signal: controller.signal });
        if (response.status === 401 || response.status === 403) return null;
        if (!response.ok) return '';
        const { revision } = await response.json();
        return typeof revision === 'string' && /^[a-f0-9]{64}$/.test(revision) ? revision : '';
      } catch {
        return '';
      } finally {
        window.clearTimeout(timer);
      }
    };

    const run = async () => {
      if (!active || document.visibilityState !== 'visible' || runningRef.current) return;
      runningRef.current = true;
      lastRunAtRef.current = Date.now();
      try {
        const revision = revisionUrl ? await probe(revisionUrl) : '';
        if (!active || document.visibilityState !== 'visible') return;
        // First probe must refresh: the initial render may predate publication.
        // On metadata failure fall back to the original full-read interval.
        if (revision === null) {
          // Surface access loss through the regular authenticated read and discard the old marker.
          acknowledged = '';
          if (failures && Date.now() - lastRead < intervalMs) return;
          lastRead = Date.now();
          failures++;
          await callbackRef.current();
          return;
        }
        const age = Date.now() - lastRead;
        if (revisionUrl) {
          if (!revision && age < intervalMs) return;
          // Reconcile periodically even if a replica served old data or a page was repaired in place.
          if (revision && revision === acknowledged && age < 120_000) return;
          if (revision && revision === failedRevision && failures >= 2 && age < intervalMs) return;
        }
        lastRead = Date.now();
        const applied = await callbackRef.current();
        if (!active || !revisionUrl) return;
        acknowledged = applied === true ? revision : '';
        failures = applied === true ? 0 : failedRevision === revision ? failures + 1 : 1;
        failedRevision = applied === true ? '' : revision;
      } catch {
        // Revalidation is best-effort. Existing data stays visible and the next tick retries.
      } finally {
        runningRef.current = false;
      }
    };

    const timer = window.setInterval(() => void run(), cadence);
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') controller?.abort();
      else if (Date.now() - lastRunAtRef.current >= (revisionUrl ? cadence : MIN_VISIBLE_RETRY_MS)) void run();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      active = false;
      controller?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [enabled, intervalMs, revisionUrl]);
}
