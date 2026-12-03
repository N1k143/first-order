import { test, expect, type Page } from '@playwright/test';
const app = {
  id: 'app',
  order_id: 'order',
  developer_id: 'dev',
  developer_name: 'Разработчик',
  order_title: 'Сайт для компании',
  company_name: 'Компания',
  message: 'Сделаю сайт',
  proposed_price: null,
  proposed_deadline: null,
  status: 'accepted',
  order_status: 'contractor_selected',
};
async function base(page: Page) {
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/me')
      return route.fulfill({
        json: {
          id: 'dev',
          name: 'Разработчик',
          role: 'developer',
          email: 'dev@example.test',
          companies: [],
        },
      });
    return route.fulfill({ json: [] });
  });
}
const paged = (items: unknown[], total = items.length) => ({ items, total, page: 1, limit: 100 });

test('dashboard shows workspace totals beyond the first page', async ({ page }) => {
  await base(page);
  await page.route('**/api/v1/me/workspace', (route) =>
    route.fulfill({ json: { applications: { total: 123 }, favorites: 456, contacts: 789 } }),
  );
  await page.goto('/dashboard');
  await expect(page.locator('.stats .stat strong')).toHaveText(['123', '456', '789']);
});

test('applications use account tabs, on-demand contacts and confirmed withdrawal', async ({
  page,
}) => {
  await base(page);
  let withdrawn = false,
    contacts = 0;
  await page.route('**/api/v1/me/applications?**', (route) =>
    route.fulfill({
      json: paged([
        app,
        { ...app, id: 'pending', status: withdrawn ? 'withdrawn' : 'submitted' },
        { ...app, id: 'closed', order_status: 'closed' },
      ]),
    }),
  );
  await page.route('**/api/v1/orders/order/participants', (route) => {
    contacts++;
    return route.fulfill({
      json: {
        order_id: 'order',
        status: 'contractor_selected',
        customer: { user_id: 'owner', name: 'Заказчик', email: 'owner@example.test' },
        company: { id: 'company', name: 'Компания', email: 'business@example.test', phone: null },
        contractor: {
          user_id: 'dev',
          name: 'Разработчик',
          email: 'dev@example.test',
          github_url: null,
        },
      },
    });
  });
  await page.route('**/api/applications/pending/withdraw', (route) => {
    withdrawn = true;
    return route.fulfill({ json: {} });
  });
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/applications');
  await expect(page.getByTestId('my-application')).toHaveCount(3);
  expect(contacts).toBe(0);
  await expect(page.getByRole('button', { name: 'Контакты заказчика' })).toHaveCount(1);
  await page.getByRole('button', { name: 'Контакты заказчика' }).click();
  await expect(page.getByRole('link', { name: 'owner@example.test' })).toHaveAttribute(
    'href',
    'mailto:owner@example.test',
  );
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
  }
  await page.getByRole('button', { name: 'На рассмотрении', exact: true }).click();
  await expect(page.getByTestId('my-application')).toHaveCount(1);
  await page.getByRole('button', { name: 'Отозвать отклик', exact: true }).click();
  expect(withdrawn).toBe(false);
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Отозвать отклик', exact: true })
    .click();
  await expect(page.getByTestId('my-application')).toHaveCount(0);
  expect(withdrawn).toBe(true);
});

test('contact denial displays an error without private details', async ({ page }) => {
  await base(page);
  await page.route('**/api/v1/me/applications?**', (route) =>
    route.fulfill({ json: paged([app]) }),
  );
  await page.route('**/api/v1/orders/order/participants', (route) =>
    route.fulfill({ status: 404, json: { error: { message: 'Контакты недоступны' } } }),
  );
  await page.goto('/applications');
  await page.getByRole('button', { name: 'Контакты заказчика' }).click();
  await expect(page.locator('main').getByRole('alert')).toContainText('Контакты недоступны');
  await expect(page.locator('main a[href^="mailto:"]')).toHaveCount(0);
});

test('order pagination reaches later records and search resets the page retaining filters', async ({
  page,
}) => {
  await base(page);
  const requests: URL[] = [];
  await page.route('**/api/v1/orders?**', (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    const number = Number(url.searchParams.get('page') || 1);
    return route.fulfill({
      json: {
        ...paged(
          [
            {
              id: `order-${number}`,
              company_id: 'company',
              company_name: 'Компания',
              title: `Заказ страницы ${number}`,
              description: 'Описание',
              city: 'Астана',
              status: 'open',
              visibility: true,
              budget_min: null,
              budget_max: null,
              deadline: null,
              created_at: '2026-12-02',
            },
          ],
          21,
        ),
        page: number,
        limit: 20,
      },
    });
  });
  await page.goto('/orders?city=Астана&min=10000');
  await page
    .getByRole('navigation', { name: 'Страницы заказов' })
    .getByRole('button', { name: 'Далее' })
    .click();
  await expect(page.getByRole('heading', { name: 'Заказ страницы 2' })).toBeVisible();
  expect(requests.at(-1)?.searchParams.get('budget_from')).toBe('10000');
  await page.getByRole('textbox', { name: 'Поиск заказов' }).fill('новый');
  await page.locator('form.order-search').getByRole('button', { name: 'Найти' }).click();
  await expect(page.getByRole('heading', { name: 'Заказ страницы 1' })).toBeVisible();
  expect(new URL(page.url()).searchParams.has('page')).toBe(false);
});

test('catalog uses published cities, bounded pages, OSM license and individual telephone links', async ({
  page,
}) => {
  await base(page);
  const company = {
    id: 'company',
    name: 'Компания',
    category: 'Кафе',
    city: 'Караганда',
    initials: 'К',
    address: 'Адрес',
    websiteStatus: 'needs_review',
    checkedAt: null,
    phones: ['+7 777 111 22 33', '+7 777 444 55 66'],
    sourceUrl: 'https://www.openstreetmap.org/node/1',
    sources: [{ source: 'osm_astana', licenseUrl: 'https://www.openstreetmap.org/copyright' }],
  };
  await page.route('**/api/v1/catalog/filters', (route) =>
    route.fulfill({
      json: {
        categories: [{ id: 'cafe', name: 'Кафе', total: 300 }],
        cities: [{ city: 'Караганда', total: 300 }],
        website_statuses: [],
        attribution: 'OpenStreetMap contributors',
        license_url: 'https://www.openstreetmap.org/copyright',
      },
    }),
  );
  await page.route('**/api/companies?**', (route) =>
    route.fulfill({ json: { items: [company], total: 300, page: 50, pageSize: 3 } }),
  );
  await page.route('**/api/companies/company', (route) => route.fulfill({ json: company }));
  await page.goto('/companies?city=&page=50');
  await expect(page.getByLabel('Город', { exact: true }).first().locator('option')).toHaveText([
    'Все города',
    'Караганда',
  ]);
  await expect(
    page.getByRole('navigation', { name: 'Страницы каталога' }).getByRole('button'),
  ).toHaveCount(7);
  await expect(
    page.getByRole('link', { name: '© OpenStreetMap contributors · ODbL 1.0', exact: true }),
  ).toHaveAttribute('href', 'https://www.openstreetmap.org/copyright');
  await page.goto('/companies/company/contacts');
  await expect(page.locator('main a[href^="tel:"]')).toHaveCount(2);
  await expect(page.locator('main a[href^="tel:"]').first()).toHaveAttribute(
    'href',
    'tel:+77771112233',
  );
  await page.goto('/companies/company');
  await expect(page.getByRole('link', { name: /© OpenStreetMap contributors/ })).toHaveAttribute(
    'href',
    'https://www.openstreetmap.org/copyright',
  );
});

test('company order shows the chosen developer contacts in the existing contractor block', async ({
  page,
}) => {
  await base(page);
  await page.route('**/api/me', (route) =>
    route.fulfill({
      json: {
        id: 'owner',
        name: 'Заказчик',
        role: 'company',
        email: 'owner@example.test',
        companies: [{ companyId: 'company', name: 'Компания', memberRole: 'owner' }],
      },
    }),
  );
  await page.route('**/api/companies/company', (route) =>
    route.fulfill({ json: { id: 'company', name: 'Компания' } }),
  );
  await page.route('**/api/orders/order', (route) =>
    route.fulfill({
      json: {
        id: 'order',
        companyId: 'company',
        title: 'Сайт компании',
        description: 'Описание задачи',
        status: 'in_progress',
        budgetMin: null,
        budgetMax: null,
        deadline: null,
        selectedApplicationId: 'app',
      },
    }),
  );
  await page.route('**/api/v1/orders/order/applications?**', (route) =>
    route.fulfill({ json: paged([app]) }),
  );
  await page.route('**/api/v1/orders/order/participants', (route) =>
    route.fulfill({
      json: {
        order_id: 'order',
        status: 'contractor_selected',
        customer: { user_id: 'owner', name: 'Заказчик', email: 'owner@example.test' },
        company: { id: 'company', name: 'Компания', email: null, phone: null },
        contractor: {
          user_id: 'dev',
          name: 'Выбранный разработчик',
          email: 'dev@example.test',
          github_url: 'https://github.com/example',
        },
      },
    }),
  );
  await page.goto('/workspace/orders/order');
  const card = page
    .locator('article')
    .filter({ has: page.getByRole('heading', { name: 'Исполнитель', exact: true }) });
  await expect(card).toContainText('Выбранный разработчик');
  await expect(card.getByRole('link', { name: 'dev@example.test' })).toHaveAttribute(
    'href',
    'mailto:dev@example.test',
  );
  await expect(card.getByRole('link', { name: 'GitHub ↗' })).toHaveAttribute(
    'href',
    'https://github.com/example',
  );
});

test('public metadata and information pages contain working-server text and an explicit support placeholder', async ({
  page,
  request,
}) => {
  await base(page);
  for (const path of ['/privacy', '/terms', '/support', '/register/company']) {
    await page.goto(path);
    await expect(page.locator('main')).toContainText('обратитесь к команде проекта FirstOrder');
    await expect(page.locator('main')).not.toContainText('localStorage');
    await expect(page.locator('main')).not.toContainText('Сервис находится в разработке');
  }
  const robots = await request.get('/robots.txt');
  expect(await robots.text()).toContain('Disallow: /workspace');
  const sitemap = await request.get('/sitemap.xml');
  expect(await sitemap.text()).toContain('https://e1.iq-home.kz/companies');
  expect(await sitemap.text()).not.toContain('/workspace');
  expect((await request.get('/icon.svg')).ok()).toBe(true);
  await page.goto('/');
  await expect(page.locator('meta[property="og:site_name"]')).toHaveAttribute(
    'content',
    'FirstOrder',
  );
});
