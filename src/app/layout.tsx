import type { Metadata } from "next";
import { siteFonts } from "./_site/fonts";
import { siteUrl } from "./_site/address";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  openGraph: { siteName: "Leadgen", type: "website" },
  twitter: { card: "summary_large_image" },
  title: "Leadgen",
  description: "An AI front desk for businesses that are too busy to pick up",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={siteFonts}>
      <body>{children}</body>
    </html>
  );
}
