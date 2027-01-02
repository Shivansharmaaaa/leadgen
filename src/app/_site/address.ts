/** The site's public address. Vercel gives its own when APP_URL isn't set. */
export function siteUrl(): string {
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  return (process.env.APP_URL || (vercel ? `https://${vercel}` : "http://localhost:3100")).replace(/\/$/, "");
}
