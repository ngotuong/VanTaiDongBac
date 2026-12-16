'use client';

import { useEffect, useRef, useState } from 'react';
import { createClientApiClient } from '../../lib/platform/client-api-client';
import type { EntryCatalogs } from '../../lib/platform/entry-types';
import { useVisibleRevalidation } from './useVisibleRevalidation';

const api = createClientApiClient();

/** Refresh only option data; callers retain ownership of drafts and filters. */
export function useEntryCatalogs(initialCatalogs: EntryCatalogs, year: string, enabled = true, revalidate = true) {
  const seedRef = useRef(initialCatalogs);
  seedRef.current = initialCatalogs;
  const [state, setState] = useState({ year, catalogs: initialCatalogs, loading: !Object.keys(initialCatalogs).length, error: '' });
  const refreshRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let pending = false;
    const controller = new AbortController();
    const seed = seedRef.current;
    const refresh = async () => {
      if (!active || pending) return;
      pending = true;
      setState(current => current.year === year ? current : {
        year, catalogs: seed, loading: !Object.keys(seed).length, error: ''
      });
      try {
        const response = await api.get<EntryCatalogs & { catalogs?: EntryCatalogs }>('getCatalogs', {
          params: { formType: '', year }, signal: controller.signal
        });
        if (active) setState({ year, catalogs: response.catalogs || response, loading: false, error: '' });
      } catch (error) {
        if (active) setState(current => ({ ...current, loading: false,
          error: Object.keys(current.catalogs).length ? '' : error instanceof Error ? error.message : String(error)
        }));
      } finally {
        pending = false;
      }
    };
    refreshRef.current = refresh;
    void refresh();
    return () => {
      active = false;
      controller.abort();
    };
  }, [enabled, year]);

  useVisibleRevalidation(() => refreshRef.current(), enabled && revalidate);
  // Never expose a response from the previous workbook while effects catch up.
  return state.year === year ? { ...state, loading: enabled && state.loading } : {
    year, catalogs: initialCatalogs, loading: enabled && !Object.keys(initialCatalogs).length, error: ''
  };
}
