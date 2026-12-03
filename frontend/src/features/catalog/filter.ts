import type { Company } from '@/types/domain';
export function filterCompanies(items: Company[], params: URLSearchParams) {
  const query = (params.get('q') || '').trim().toLocaleLowerCase('ru');
  const city = params.get('city') ?? 'Астана',
    category = params.get('category_id') || params.get('category') || '',
    status = params.get('status') || '';
  const result = items.filter(
    (c) =>
      c.websiteStatus !== 'found' &&
      (!city || c.city.toLocaleLowerCase('ru') === city.toLocaleLowerCase('ru')) &&
      (!category || c.categoryId === category || c.category === category) &&
      (!status || c.websiteStatus === status) &&
      (!query ||
        `${c.name} ${c.category} ${c.address} ${c.phone || ''} ${c.email || ''}`
          .toLocaleLowerCase('ru')
          .includes(query)),
  );
  return result.sort(
    params.get('sort') === 'name'
      ? (a, b) => a.name.localeCompare(b.name, 'ru')
      : (a, b) => (b.checkedAt || '').localeCompare(a.checkedAt || ''),
  );
}
