import type { MetadataRoute } from "next";
import { siteUrl } from "./_site/address";

/** Signed-in pages guard themselves. This only keeps crawlers off the APIs. */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", allow: "/", disallow: "/api/" }, sitemap: `${siteUrl()}/sitemap.xml` };
}
