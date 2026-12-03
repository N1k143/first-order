'use client';
import { categories, companies } from '@/data/demo';
import { useResource } from './resources';
import { apiRequest } from './client';
import { getCachedCatalogFilters } from './catalog-cache';
import { DEMO } from '@/lib/state/store';

export interface CatalogFilters {
  cities: { city: string; total: number }[];
  categories: { id: string; name: string; total: number }[];
  website_statuses: { website_status: string; total: number }[];
  attribution: string | null;
  license_url: string | null;
}
async function loadFilters(path: string, signal: AbortSignal): Promise<CatalogFilters> {
  const value = await apiRequest<CatalogFilters>(path, { signal });
  if (
    !value ||
    !Array.isArray(value.categories) ||
    !Array.isArray(value.cities) ||
    value.categories.some(
      (item) =>
        !item ||
        typeof item.id !== 'string' ||
        typeof item.name !== 'string' ||
        !Number.isFinite(item.total),
    ) ||
    value.cities.some(
      (item) => !item || typeof item.city !== 'string' || !Number.isFinite(item.total),
    )
  ) {
    throw new Error('Не удалось прочитать справочник каталога. Попробуйте ещё раз.');
  }
  return {
    ...value,
    categories: value.categories.filter((item) => item.total > 0),
    cities: value.cities.filter((item) => item.total > 0),
  };
}
export function useCatalogFilters() {
  const resource = useResource<CatalogFilters>(
    '/v1/catalog/filters',
    {
      cities: [
        ...new Set(companies.filter((c) => c.websiteStatus !== 'found').map((c) => c.city)),
      ].map((city) => ({
        city,
        total: companies.filter((c) => c.websiteStatus !== 'found' && c.city === city).length,
      })),
      categories: categories
        .map((c) => ({
          ...c,
          total: companies.filter(
            (item) => item.websiteStatus !== 'found' && item.category === c.name,
          ).length,
        }))
        .filter((c) => c.total > 0),
      website_statuses: [],
      attribution: null,
      license_url: null,
    },
    loadFilters,
  );
  const cached = !DEMO && !resource.error ? getCachedCatalogFilters() : undefined;
  return {
    ...resource,
    data: resource.data ?? cached,
    loading: resource.loading && !cached,
  };
}
