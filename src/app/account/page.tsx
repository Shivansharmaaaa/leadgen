import Link from "next/link";
import { redirect } from "next/navigation";
import { MIN_PASSWORD } from "@/server/auth/accounts";
import { businessesFor, getViewer } from "@/server/auth/viewer";
import { Section } from "../_app/parts";
import s from "../_app/app.module.css";
import { AccountBar } from "./AccountBar";
import { PasswordForm } from "./PasswordForm";

export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const viewer = await getViewer();
  if (!viewer) redirect("/login?next=%2Faccount");
  if (viewer.kind === "operator") redirect("/dashboard");
  const businesses = await businessesFor(viewer);
  return (
    <main className={s.page}>
      <AccountBar viewer={viewer} />
      <header className={s.head}><div><h1>Your account</h1><p>{viewer.email}</p></div>{businesses.length > 0 && <Link href="/dashboard" className={s.quiet}>Back to the dashboard</Link>}</header>
      <Section title="Businesses">
      {businesses.length === 0 ? (
        <p style={{ fontSize: 15 }}>You can&apos;t see any business at the moment. Ask its owner to invite {viewer.email}.</p>
      ) : (
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 15, overflowWrap: "anywhere" }}>
          {businesses.map(({ tenant: t, role }) => <li key={t.id}>{t.settings?.businessName ?? t.name}: {role === "owner" ? "owner" : "staff"}</li>)}
        </ul>
      )}
      </Section>
      <Section title="Password"><PasswordForm email={viewer.email} min={MIN_PASSWORD} /></Section>
    </main>
  );
}
