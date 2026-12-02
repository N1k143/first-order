import type { MetadataRoute } from 'next';
export default function sitemap(): MetadataRoute.Sitemap {
  return ['', '/companies', '/orders', '/about', '/support', '/privacy', '/terms'].map((path) => ({
    url: `https://e1.iq-home.kz${path}`,
    changeFrequency: path === '/companies' || path === '/orders' ? 'daily' : 'monthly',
    priority: path === '' ? 1 : 0.7,
  }));
}
