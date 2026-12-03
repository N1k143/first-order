'use client';

import { useSyncExternalStore } from 'react';
import { apiRequest } from './client';
import { onResourceInvalidated } from './resources';
import { DEMO } from '@/lib/state/store';
import type { Company } from '@/types/domain';
import type { CatalogFilters } from './catalog-filters';

interface CompaniesResponse {
  items: Company[];
  total: number;
  page: number;
  pageSize?: number;
  limit?: number;
}

export interface CatalogCacheSnapshot {
  items?: Company[];
  complete: boolean;
  loading: boolean;
  error?: string;
}

const PRELOAD_PAGE_SIZE = 100;
const MAX_PRELOAD_PAGES = 10;

const emptySnapshot: CatalogCacheSnapshot = {
  items: undefined,
  complete: false,
  loading: false,
  error: undefined,
};

let snapshot: CatalogCacheSnapshot = emptySnapshot;
let filtersCache: CatalogFilters | undefined;
let filtersPromise: Promise<CatalogFilters | undefined> | null = null;
let loadPromise: Promise<void> | null = null;
let version = 0;
let loadedVersion = -1;
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((listener) => listener());
}

function setSnapshot(next: CatalogCacheSnapshot) {
  snapshot = next;
  notify();
}

function normalizeItems(items: Company[]) {
  return items.filter((company) => company && company.websiteStatus !== 'found');
}

async function fetchAllCompanies(targetVersion: number) {
  const collected: Company[] = [];
  let complete = false;
  for (let page = 1; page <= MAX_PRELOAD_PAGES; page++) {
    const response = await apiRequest<CompaniesResponse>(
      `/companies?city=&pageSize=${PRELOAD_PAGE_SIZE}&page=${page}`,
    );
    if (targetVersion !== version) return;
    if (!response || !Array.isArray(response.items) || !Number.isFinite(response.total)) {
      throw new Error('Не удалось загрузить каталог компаний.');
    }
    collected.push(...normalizeItems(response.items));
    if (response.items.length === 0 || page * PRELOAD_PAGE_SIZE >= response.total) {
      complete = true;
      break;
    }
    if (response.items.length < PRELOAD_PAGE_SIZE && collected.length < response.total) {
      // Server returned smaller pages than requested; fall back to per-query fetching.
      complete = false;
      break;
    }
  }
  if (targetVersion !== version) return;
  loadedVersion = targetVersion;
  setSnapshot({
    items: collected,
    complete,
    loading: false,
    error: undefined,
  });
}

export function preloadCatalogFilters(): Promise<CatalogFilters | undefined> {
  if (DEMO || typeof window === 'undefined') return Promise.resolve(undefined);
  if (filtersCache) return Promise.resolve(filtersCache);
  if (!filtersPromise) {
    const targetVersion = version;
    filtersPromise = apiRequest<CatalogFilters>('/v1/catalog/filters')
      .then((value) => {
        if (targetVersion !== version) return undefined;
        if (value && Array.isArray(value.categories) && Array.isArray(value.cities)) {
          filtersCache = {
            ...value,
            categories: value.categories.filter((item) => item.total > 0),
            cities: value.cities.filter((item) => item.total > 0),
          };
          notify();
          return filtersCache;
        }
        return undefined;
      })
      .catch(() => undefined)
      .finally(() => {
        filtersPromise = null;
      });
  }
  return filtersPromise;
}

export function getCachedCatalogFilters(): CatalogFilters | undefined {
  return filtersCache;
}

export function preloadCatalog(force = false): Promise<void> {
  if (DEMO || typeof window === 'undefined') return Promise.resolve();
  void preloadCatalogFilters();
  if (!force && (loadPromise || (loadedVersion === version && snapshot.items !== undefined))) {
    return loadPromise || Promise.resolve();
  }
  const targetVersion = version;
  if (!snapshot.loading) {
    setSnapshot({ ...snapshot, loading: true, error: undefined });
  }
  loadPromise = fetchAllCompanies(targetVersion)
    .catch((cause) => {
      if (targetVersion !== version) return;
      setSnapshot({
        items: snapshot.items,
        complete: snapshot.complete,
        loading: false,
        error: cause instanceof Error ? cause.message : 'Не удалось загрузить каталог компаний.',
      });
    })
    .finally(() => {
      loadPromise = null;
    });
  return loadPromise;
}

export function invalidateCatalogCache() {
  version += 1;
  loadedVersion = -1;
  filtersCache = undefined;
  filtersPromise = null;
  loadPromise = null;
  if (listeners.size > 0 && !DEMO && typeof window !== 'undefined') {
    void preloadCatalog(true);
  }
}

onResourceInvalidated(invalidateCatalogCache);

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePreloadedCompanies() {
  const current = useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => emptySnapshot,
  );
  return {
    ...current,
    reload: () => {
      void preloadCatalog(true);
    },
  };
}

export function getCachedCompany(id: string): Company | undefined {
  if (DEMO || !snapshot.items) return undefined;
  return snapshot.items.find((company) => company.id === id);
}
