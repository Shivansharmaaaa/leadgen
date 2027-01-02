import Link from "next/link";
import { redirect } from "next/navigation";
import { MIN_PASSWORD } from "@/server/auth/accounts";
import { businessesFor, getViewer } from "@/server/auth/viewer";
import { AccountBar } from "./AccountBar";
import { PasswordForm } from "./PasswordForm";

export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const viewer = await getViewer();
  if (!viewer) redirect("/login?next=%2Faccount");
  if (viewer.kind === "operator") redirect("/dashboard");
  const businesses = await businessesFor(viewer);
  return (
    <main style={{ maxWidth: 600, margin: "0 auto", padding: "40px 24px 100px" }}>
      <AccountBar viewer={viewer} />
      {businesses.length > 0 && <Link href="/dashboard" style={{ color: "var(--muted)", fontSize: 13, textDecoration: "none" }}>← dashboard</Link>}
      <h1 style={{ fontSize: 26, margin: "8px 0 24px" }}>Your account</h1>
      <h2 style={{ fontSize: 16, margin: "0 0 8px" }}>Businesses</h2>
      {businesses.length === 0 ? (
        <p style={{ fontSize: 14 }}>You can&apos;t see any business at the moment. Ask its owner to invite {viewer.email}.</p>
      ) : (
        <ul style={{ margin: "0 0 32px", paddingLeft: 18, fontSize: 14, overflowWrap: "anywhere" }}>
          {businesses.map(({ tenant: t, role }) => <li key={t.id}>{t.settings?.businessName ?? t.name}: {role === "owner" ? "owner" : "staff"}</li>)}
        </ul>
      )}
      <h2 style={{ fontSize: 16, margin: "0 0 12px" }}>Password</h2>
      <PasswordForm email={viewer.email} min={MIN_PASSWORD} />
    </main>
  );
}
