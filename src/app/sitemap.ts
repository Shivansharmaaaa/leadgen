import type { MetadataRoute } from "next";
import { siteUrl } from "./_site/address";
import { KINDS } from "./_site/kinds";

export default function sitemap(): MetadataRoute.Sitemap {
  return ["/", ...KINDS.map((k) => `/for/${k.slug}`)].map((path) => ({ url: siteUrl() + path }));
}
