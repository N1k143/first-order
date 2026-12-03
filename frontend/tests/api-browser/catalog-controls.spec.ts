import { test, expect } from '@playwright/test';

test('mobile catalog preloads companies for instant switching and hides companies with websites', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const requests: URL[] = [];
  const allCompanies = [
    {
      id: 'c1',
      name: 'Кофейня 1',
      initials: 'К1',
      categoryId: 'category-cafe',
      category: 'Кафе',
      city: 'Астана',
      address: 'Адрес 1',
      websiteStatus: 'not_found',
      checkedAt: '2026-12-03',
    },
    {
      id: 'c2',
      name: 'Кофейня 2',
      initials: 'К2',
      categoryId: 'category-cafe',
      category: 'Кафе',
      city: 'Астана',
      address: 'Адрес 2',
      websiteStatus: 'not_found',
      checkedAt: '2026-12-02',
    },
    {
      id: 'c3',
      name: 'Кофейня 3',
      initials: 'К3',
      categoryId: 'category-cafe',
      category: 'Кафе',
      city: 'Астана',
      address: 'Адрес 3',
      websiteStatus: 'needs_review',
      checkedAt: '2026-12-01',
    },
    {
      id: 'c4',
      name: 'Кофейня 4',
      initials: 'К4',
      categoryId: 'category-cafe',
      category: 'Кафе',
      city: 'Астана',
      address: 'Адрес 4',
      websiteStatus: 'not_found',
      checkedAt: '2026-11-30',
    },
    {
      id: 'c5',
      name: 'Компания с сайтом',
      initials: 'КС',
      categoryId: 'category-cafe',
      category: 'Кафе',
      city: 'Астана',
      address: 'Адрес 5',
      websiteStatus: 'found',
      checkedAt: '2026-12-03',
    },
    {
      id: 'c6',
      name: 'Алматы Кафе',
      initials: 'АК',
      categoryId: 'category-cafe',
      category: 'Кафе',
      city: 'Алматы',
      address: 'Адрес 6',
      websiteStatus: 'not_found',
      checkedAt: '2026-12-03',
    },
  ];
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/v1/catalog/filters')
      return route.fulfill({
        json: {
          cities: [
            { city: 'Астана', total: 4 },
            { city: 'Алматы', total: 1 },
          ],
          categories: [{ id: 'category-cafe', name: 'Кафе', total: 5 }],
          website_statuses: [],
          attribution: 'OpenStreetMap contributors',
          license_url: 'https://www.openstreetmap.org/copyright',
        },
      });
    if (url.pathname === '/api/me' || url.pathname.startsWith('/api/auth/'))
      return route.fulfill({ status: 401, json: {} });
    if (url.pathname === '/api/companies') {
      requests.push(url);
      return route.fulfill({
        json: {
          items: allCompanies,
          total: allCompanies.length,
          page: 1,
          pageSize: 100,
        },
      });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto('/companies');
  await expect(page.getByText('Кофейня 1', { exact: true })).toBeVisible();
  await expect(page.getByText('Компания с сайтом', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Сохранить', exact: true }).first()).toBeVisible();
  const requestsAfterPreload = requests.length;
  expect(requestsAfterPreload).toBe(1);
  // Switching pages and cities uses preloaded data instantaneously without extra network calls.
  await page.getByRole('button', { name: 'Далее →', exact: true }).click();
  await expect(page.getByText('Кофейня 4', { exact: true })).toBeVisible();
  expect(requests.length).toBe(requestsAfterPreload);
  await page.getByRole('button', { name: 'Фильтры', exact: false }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Сайт найден', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Все статусы', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(dialog.getByRole('button', { name: 'Сайт не найден', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await dialog.getByRole('combobox', { name: 'Город', exact: true }).selectOption('Алматы');
  await page.keyboard.press('Escape');
  await expect(page.getByText('Алматы Кафе', { exact: true })).toBeVisible();
  expect(requests.length).toBe(requestsAfterPreload);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('combined filters survive quick changes, canonical links and reloads', async ({ page }) => {
  const requests: URL[] = [];
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/v1/catalog/filters')
      return route.fulfill({
        json: {
          cities: [
            { city: 'Астана', total: 2 },
            { city: 'Алматы', total: 2 },
          ],
          categories: [{ id: 'category-cafe', name: 'Кафе', total: 4 }],
          website_statuses: [],
          attribution: 'OpenStreetMap contributors',
          license_url: 'https://www.openstreetmap.org/copyright',
        },
      });
    if (url.pathname === '/api/me' || url.pathname.startsWith('/api/auth/'))
      return route.fulfill({ status: 401, json: {} });
    if (url.pathname === '/api/categories')
      return route.fulfill({ json: [{ id: 'category-cafe', name: 'Кафе' }] });
    if (url.pathname === '/api/companies') {
      requests.push(url);
      return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 3 } });
    }
    return route.fulfill({ json: [] });
  });
  await page.route('**/companies?**', async (route) => {
    if (new URL(route.request().url()).pathname === '/companies')
      await new Promise((resolve) => setTimeout(resolve, 120));
    await route.fallback();
  });
  await page.goto('/companies?q=кофеня&page=5&website_status=needs_review');
  await expect(page.getByRole('button', { name: 'Нужна проверка', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByLabel('Сортировка', { exact: true }).first()).toHaveValue('relevance');
  await page.getByRole('button', { name: 'Кафе', exact: true }).click({ noWaitAfter: true });
  await page
    .getByRole('button', { name: 'Сайт не найден', exact: true })
    .click({ noWaitAfter: true });
  await page.getByLabel('Сортировка', { exact: true }).first().selectOption('name');
  await expect
    .poll(() => {
      const params = new URL(page.url()).searchParams;
      return [
        params.get('q'),
        params.get('category_id'),
        params.get('status'),
        params.get('sort'),
        params.get('page'),
      ];
    })
    .toEqual(['кофеня', 'category-cafe', 'not_found', 'name', null]);
  await expect.poll(() => requests.at(-1)?.searchParams.get('status')).toBe('not_found');
  expect(requests.at(-1)?.searchParams.get('category_id')).toBe('category-cafe');
  expect(requests.at(-1)?.searchParams.has('website_status')).toBe(false);
  await expect(page.locator('main [aria-busy]')).toHaveAttribute('aria-busy', 'false');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Кафе', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByRole('button', { name: 'Сайт не найден', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('button', { name: 'Сбросить фильтры', exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('city')).toBe('');
  await expect.poll(() => new URL(page.url()).searchParams.has('q')).toBe(false);
});
