import { ogImage } from '@/lib/og';

// The card for the home page, and the default for pages without their own.
// A route with a .png path, so it is served as image/png.
export const dynamic = 'force-static';

export function GET() {
  return ogImage({
    title: 'The database client that keeps up with your keyboard',
    titleSize: 54,
    description: 'PostgreSQL and SQLite. A million rows, every action on a key, every change reviewed.',
  });
}
