'use client';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { companies } from '@/data/demo';
import { useCatalogFilters } from '@/lib/api/categories';
import { preloadCatalog, usePreloadedCompanies } from '@/lib/api/catalog-cache';
import { safeHref, useResource } from '@/lib/api/resources';
import { pageWindow } from '@/lib/pagination';
import { DEMO, useAppState } from '@/lib/state/store';
import type { Company } from '@/types/domain';
import { CompanyCard, statusLabels } from './company-card';
import { filterCompanies } from './filter';
import { catalogParams } from './params';
import { EmptyState, PageHeading, ResourceState } from '@/components/ui/primitives';
import styles from './catalog.module.css';

interface CompaniesPage {
  items: Company[];
  total: number;
  page: number;
  pageSize: number;
}

const publicStatuses = Object.entries(statusLabels).filter(([value]) => value !== 'found');

export function CatalogPage() {
  const urlParams = useSearchParams(),
    dialog = useRef<HTMLDialogElement>(null);
  const params = catalogParams(urlParams.toString());
  const state = useAppState();
  const facets = useCatalogFilters();
  const preloaded = usePreloadedCompanies();
  useEffect(() => {
    if (!DEMO) void preloadCatalog();
  }, []);
  const directory = { ...facets, data: facets.data?.categories };
  const cities = facets.data?.cities || [];
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1),
    size = 3;
  const queryText = (params.get('q') || '').trim();
  const demoFiltered = filterCompanies(
    companies
      .map((c) => (c.id === state.company.id ? state.company : c))
      .filter((c) => !state.hiddenCompanies.includes(c.id)),
    new URLSearchParams(params.toString()),
  );
  const paramsKey = params.toString();
  const useInstantCache =
    !DEMO && preloaded.complete && !queryText && preloaded.items !== undefined;
  let localCachePage: CompaniesPage | undefined;
  if (!DEMO && preloaded.items) {
    const matched = filterCompanies(preloaded.items, new URLSearchParams(paramsKey));
    localCachePage = {
      items: matched.slice((page - 1) * size, page * size),
      total: matched.length,
      page,
      pageSize: size,
    };
  }
  const requestParams = new URLSearchParams(params.toString());
  requestParams.set('pageSize', String(size));
  if (!requestParams.has('city')) requestParams.set('city', 'Астана');
  const shouldFetchRemote = !DEMO && !useInstantCache && (!preloaded.loading || Boolean(queryText));
  const remote = useResource<CompaniesPage>(
    shouldFetchRemote ? '/companies?' + requestParams.toString() : null,
    {
      items: demoFiltered.slice((page - 1) * size, page * size),
      total: demoFiltered.length,
      page,
      pageSize: size,
    },
  );
  const remoteData = remote.data
    ? {
        ...remote.data,
        items: remote.data.items.filter((company) => company.websiteStatus !== 'found'),
      }
    : undefined;
  const data = DEMO
    ? {
        data: remote.data,
        error: undefined,
        loading: false,
        reload: remote.reload,
      }
    : useInstantCache
      ? {
          data: localCachePage,
          error: preloaded.error,
          loading: false,
          reload: preloaded.reload,
        }
      : {
          data: remoteData || (preloaded.complete ? localCachePage : undefined),
          error: remote.error || (!shouldFetchRemote ? preloaded.error : undefined),
          loading: shouldFetchRemote ? remote.loading : preloaded.loading,
          reload: shouldFetchRemote ? remote.reload : preloaded.reload,
        };
  function change(values: Record<string, string>) {
    const p = catalogParams(window.location.search);
    p.delete('page');
    for (const [k, v] of Object.entries(values)) p.set(k, v);
    navigate(p);
  }
  function navigate(p: URLSearchParams) {
    window.history.replaceState(null, '', window.location.pathname + '?' + p.toString());
  }
  const sortOptions = (
    <>
      {params.get('q')?.trim() && <option value="relevance">По совпадению с запросом</option>}
      <option value="updated">Сначала недавно проверенные</option>
      <option value="name">По названию</option>
    </>
  );
  const sort = params.get('sort') || (params.get('q')?.trim() ? 'relevance' : 'updated');
  const filters = (
    <div className={`card ${styles.filters}`}>
      <h3>Фильтры</h3>
      <p className="small">Сфера бизнеса</p>
      {!directory.data && <ResourceState error={directory.error} reload={directory.reload} />}
      {[{ id: '', name: 'Все сферы' }, ...(directory.data || [])].map((c) => (
        <button
          key={c.id}
          aria-pressed={
            params.get('category_id')
              ? params.get('category_id') === c.id
              : params.get('category')
                ? params.get('category') === c.name
                : c.id === ''
          }
          onClick={() => change({ category_id: c.id, category: '' })}
        >
          {c.name}
        </button>
      ))}
      <hr />
      <p className="small">Статус сайта</p>
      <button aria-pressed={!params.get('status')} onClick={() => change({ status: '' })}>
        Все статусы
      </button>
      {publicStatuses.map(([v, label]) => (
        <button
          key={v}
          className={params.get('status') === v ? styles.statusSelected : ''}
          aria-pressed={params.get('status') === v}
          onClick={() => change({ status: v })}
        >
          {label}
        </button>
      ))}
      <hr />
      <button onClick={() => navigate(new URLSearchParams('city=&status='))}>
        Сбросить фильтры
      </button>
    </div>
  );
  return (
    <section className="container page">
      <PageHeading
        title="Компании для вашего первого проекта"
        description="Найдите бизнес, которому можете предложить разработку сайта."
        mobileTitle="Компании"
        mobileDescription="Найдите бизнес для первого проекта."
      />
      <form
        className={styles.search}
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          change({ q: String(f.get('q') || ''), city: String(f.get('city') || '') });
        }}
      >
        <input
          className="field"
          key={params.get('q')}
          name="q"
          aria-label="Название компании или сфера"
          placeholder="Название компании или сфера"
          defaultValue={params.get('q') || ''}
        />
        <select
          className="field"
          name="city"
          aria-label="Город"
          key={`${params.get('city')}:${cities.map(({ city }) => city).join('|')}`}
          defaultValue={params.get('city') ?? 'Астана'}
        >
          <option value="">Все города</option>
          {cities.map(({ city }) => (
            <option key={city}>{city}</option>
          ))}
        </select>
        <button className="button" type="submit">
          Найти
        </button>
        <button
          type="button"
          className={`button secondary mobile-only ${styles.filterToggle}`}
          onClick={() => dialog.current?.showModal()}
        >
          Фильтры · {params.get('city') === '' ? 'Все города' : params.get('city') || 'Астана'}
        </button>
      </form>
      <div className={styles.layout}>
        <aside className={styles.sidebar}>{filters}</aside>
        <div className={styles.results} aria-busy={data.loading}>
          {data.data ? (
            <>
              <div className="spread">
                <p>Найдено {data.data.total} компаний</p>
                <select
                  className={styles.sort}
                  aria-label="Сортировка"
                  value={sort}
                  onChange={(e) => change({ sort: e.target.value })}
                >
                  {sortOptions}
                </select>
              </div>
              {data.data.items.length ? (
                data.data.items.map((c) => <CompanyCard key={c.id} company={c} />)
              ) : (
                <EmptyState
                  title="Компании не найдены"
                  description="Попробуйте другую сферу или сбросьте фильтры."
                  href="/companies?city=&status="
                  label="Сбросить фильтры"
                />
              )}
              <nav className={styles.pagination} aria-label="Страницы каталога">
                {page > 1 && (
                  <button
                    className="button secondary"
                    onClick={() => change({ page: String(page - 1) })}
                  >
                    ← Назад
                  </button>
                )}
                {pageWindow(page, Math.ceil(data.data.total / size)).map((number) => (
                  <button
                    key={number}
                    className={`button ${page === number ? '' : 'secondary'}`}
                    aria-current={page === number ? 'page' : undefined}
                    onClick={() => change({ page: String(number) })}
                  >
                    {number}
                  </button>
                ))}
                {page * size < data.data.total && (
                  <button
                    className="button secondary"
                    onClick={() => change({ page: String(page + 1) })}
                  >
                    Далее →
                  </button>
                )}
              </nav>
              <p className={`caption muted ${styles.pageNote}`}>
                Статус «сайт не найден» отражает результат проверки, а не подтверждённую потребность
                компании.{' '}
                {facets.data?.attribution && safeHref(facets.data.license_url || '') && (
                  <a
                    href={safeHref(facets.data.license_url || '')}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    © OpenStreetMap contributors · ODbL 1.0
                  </a>
                )}
              </p>
            </>
          ) : (
            <ResourceState error={data.error} reload={data.reload} />
          )}
        </div>
      </div>
      <dialog ref={dialog} className={styles.filtersDialog}>
        <div className="stack-lg">
          <div className="spread">
            <h2>Фильтры</h2>
            <button
              className="text-button"
              onClick={() => dialog.current?.close()}
              aria-label="Закрыть фильтры"
            >
              Закрыть
            </button>
          </div>
          <label className="form-field">
            Город
            <select
              className="field"
              value={params.get('city') ?? 'Астана'}
              onChange={(e) => change({ city: e.target.value })}
            >
              <option value="">Все города</option>
              {cities.map(({ city }) => (
                <option key={city}>{city}</option>
              ))}
            </select>
          </label>
          <label className="form-field">
            Сортировка
            <select
              className="field"
              value={sort}
              onChange={(event) => change({ sort: event.target.value })}
            >
              {sortOptions}
            </select>
          </label>
          {filters}
          <button className="button" onClick={() => dialog.current?.close()}>
            Показать компании
          </button>
        </div>
      </dialog>
    </section>
  );
}
