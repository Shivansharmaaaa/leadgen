import Link from "next/link";
import { businessesFor, type Viewer } from "@/server/auth/viewer";
import { Switcher } from "./Switcher";

/** Top of every owner page: whose sign-in this is, which business, and the way out. */
export async function AccountBar({ viewer, current }: { viewer: Viewer; current?: string }) {
  const businesses = (await businessesFor(viewer)).map(({ tenant: t }) => ({ slug: t.slug, name: t.settings?.businessName ?? t.name }));
  const shown = businesses.some((b) => b.slug === current) || !current ? businesses : [{ slug: current, name: current }, ...businesses];
  const signedIn = viewer.kind === "account" || Boolean(process.env.ADMIN_PASSWORD);
  if (!signedIn && shown.length < 2) return null;
  return (
    <div className="no-print" style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", justifyContent: "flex-end", marginBottom: 16, fontSize: 13, color: "var(--muted)" }}>
      {shown.length > 1 && <Switcher current={current ?? ""} businesses={shown} />}
      {viewer.kind === "account"
        ? <Link href="/account" style={{ color: "var(--muted)", overflowWrap: "anywhere" }}>{viewer.email}</Link>
        : <span>Operator</span>}
      {signedIn && (
        <form action="/api/auth/logout" method="post">
          <button style={{ background: "none", border: 0, color: "var(--accent)", cursor: "pointer", fontSize: 13, padding: 0 }}>Sign out</button>
        </form>
      )}
    </div>
  );
}
