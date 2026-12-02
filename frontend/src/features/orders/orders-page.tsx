'use client';

import { useSearchParams } from 'next/navigation';
import { useAppState } from '@/lib/state/store';
import { useResource } from '@/lib/api/resources';
import { apiRequest } from '@/lib/api/client';
import { workspaceOrder, type CompanyOrderRow } from '@/features/workspace/workspace-data';
import type { Paged, Order } from '@/types/domain';
import { PageHeading, Select, Field, ResourceState, EmptyState } from '@/components/ui/primitives';
import { isPublicOrder } from '@/lib/orders';
import { OrderCard } from './order-card';
import styles from '@/features/catalog/catalog.module.css';

async function loadOrders(path: string, signal: AbortSignal): Promise<Paged<Order>> {
  const response = await apiRequest<{
    items: CompanyOrderRow[];
    total: number;
    page: number;
    limit: number;
  }>(path, { signal });
  return {
    items: response.items.map(workspaceOrder),
    total: response.total,
    page: response.page,
    pageSize: response.limit,
  };
}

export function OrdersPage() {
  const state = useAppState();
  const p = useSearchParams();

  function change(values: Record<string, string>) {
    const q = new URLSearchParams(window.location.search);

    q.delete('page');
    for (const [key, value] of Object.entries(values)) {
      q.set(key, value);
    }

    window.history.replaceState(null, '', '/orders?' + q.toString());
  }

  const rows = state.orders.filter(
    (order) =>
      isPublicOrder(order) &&
      (!p.get('q') ||
        `${order.title} ${order.description}`.toLowerCase().includes(p.get('q')!.toLowerCase())) &&
      (!p.get('city') || p.get('city') === order.city) &&
      (!p.get('min') ||
        (order.budgetMax !== null
          ? order.budgetMax >= Number(p.get('min'))
          : order.budgetMin !== null)) &&
      (!p.get('max') ||
        (order.budgetMin !== null
          ? order.budgetMin <= Number(p.get('max'))
          : order.budgetMax !== null)) &&
      (!p.get('status') || order.status === p.get('status')),
  );

  const page = Math.max(1, Math.floor(Number(p.get('page'))) || 1),
    limit = 20;
  const query = new URLSearchParams(p.toString());
  query.set('page', String(page));
  query.set('limit', String(limit));
  for (const [oldKey, newKey] of [
    ['min', 'budget_from'],
    ['max', 'budget_to'],
  ]) {
    if (query.has(oldKey)) {
      query.set(newKey, query.get(oldKey)!);
      query.delete(oldKey);
    }
  }
  if (query.get('status') === 'in_progress') query.set('status', 'contractor_selected');
  const resource = useResource<Paged<Order>>(
    '/v1/orders?' + query.toString(),
    {
      items: rows.slice((page - 1) * limit, page * limit),
      total: rows.length,
      page,
      pageSize: limit,
    },
    loadOrders,
  );
  const visibleOrders = resource.data?.items.filter(isPublicOrder);

  const filters = (
    <form
      key={p.toString()}
      className="card stack"
      onSubmit={(event) => {
        event.preventDefault();

        const formData = new FormData(event.currentTarget);
        const values = Object.fromEntries(
          [...formData].map(([key, value]) => [key, String(value)]),
        );

        change(values);
      }}
    >
      <h3>Фильтры</h3>

      <Select name="city" label="Город" defaultValue={p.get('city') || ''}>
        <option value="">Все города</option>
        <option>Астана</option>
        <option>Алматы</option>
      </Select>

      <Field
        label="Бюджет от, ₸"
        name="min"
        type="number"
        min={0}
        placeholder="От 50 000"
        defaultValue={p.get('min') || ''}
      />

      <Field
        label="Бюджет до, ₸"
        name="max"
        type="number"
        min={0}
        placeholder="До 300 000"
        defaultValue={p.get('max') || ''}
      />

      <Select label="Статус заказа" name="status" defaultValue={p.get('status') || ''}>
        <option value="">Все опубликованные</option>
        <option value="open">Приём откликов</option>
        <option value="in_progress">В работе</option>
        <option value="completed">Завершён</option>
      </Select>

      <button type="submit" className="button">
        Применить
      </button>

      <button
        type="button"
        className="text-button small"
        onClick={() => window.history.replaceState(null, '', '/orders')}
      >
        Сбросить фильтры
      </button>
    </form>
  );

  return (
    <section className="container page">
      <PageHeading
        title="Заказы от бизнеса"
        description="Задачи с понятным бюджетом. Выберите проект и отправьте своё предложение."
        mobileTitle="Заказы"
        mobileDescription="Выберите задачу для первого проекта."
      />

      <form
        className="order-search"
        role="search"
        aria-label="Поиск заказов"
        onSubmit={(event) => {
          event.preventDefault();

          const formData = new FormData(event.currentTarget);
          change({ q: String(formData.get('q') || '') });
        }}
      >
        <input
          className="field"
          name="q"
          enterKeyHint="search"
          key={p.get('q')}
          aria-label="Поиск заказов"
          placeholder="Название или описание задачи"
          defaultValue={p.get('q') || ''}
        />

        <button type="submit" className="button">
          Найти
        </button>
      </form>

      <details className={`mobile-only ${styles.filterToggle}`} style={{ marginBottom: 24 }}>
        <summary className="button secondary">Фильтры заказов</summary>
        {filters}
      </details>

      <div className={styles.layout}>
        <aside className={styles.sidebar}>{filters}</aside>

        <div className={styles.results}>
          {resource.data ? (
            <>
              <p className="small muted">Найдено {resource.data.total} заказов</p>

              {visibleOrders!.length ? (
                visibleOrders!.map((order) => <OrderCard key={order.id} order={order} />)
              ) : (
                <EmptyState
                  title="Заказы не найдены"
                  description="Измените запрос или сбросьте фильтры."
                  href="/orders"
                  label="Сбросить фильтры"
                />
              )}
              {(page > 1 || page * limit < resource.data.total) && (
                <nav className="button-row" aria-label="Страницы заказов">
                  <button
                    className="button secondary"
                    disabled={page === 1}
                    onClick={() => change({ page: String(page - 1) })}
                  >
                    Назад
                  </button>
                  <span>
                    Страница {page} из {Math.max(1, Math.ceil(resource.data.total / limit))}
                  </span>
                  <button
                    className="button secondary"
                    disabled={page * limit >= resource.data.total}
                    onClick={() => change({ page: String(page + 1) })}
                  >
                    Далее
                  </button>
                </nav>
              )}
            </>
          ) : (
            <ResourceState error={resource.error} reload={resource.reload} />
          )}
        </div>
      </div>
    </section>
  );
}
