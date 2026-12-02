import type { MetadataRoute } from 'next';
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: [
        '/api/',
        '/auth/',
        '/dashboard',
        '/applications',
        '/workspace',
        '/profile',
        '/settings',
        '/saved',
        '/contacts',
        '/moderation',
        '/login',
        '/register',
        '/forgot-password',
        '/reset-password',
      ],
    },
    sitemap: 'https://e1.iq-home.kz/sitemap.xml',
  };
}
