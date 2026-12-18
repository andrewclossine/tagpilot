import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { requireSupplier } from "@/lib/auth";
import { getI18n } from "@/lib/i18n";
import { signOut } from "@/app/session-actions";
import { LanguagePicker } from "@/components/LanguagePicker";
import { Logo } from "@/components/Logo";
import { NavLinks } from "@/components/NavLinks";
import { LegalFooter } from "@/components/LegalFooter";
import { IdleSignOut } from "@/components/IdleSignOut";

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireSupplier();
  const { t, lang } = await getI18n();
  const db = await getDb();
  const [partner] = await db.select({ name: schema.partners.name }).from(schema.partners).where(eq(schema.partners.id, ctx.partnerId));
  return (
    <div className="shell">
      <aside className="side">
        <div style={{ padding: "0 6px" }}><Logo size={30} onDark /></div>
        <div style={{ padding: "0 8px", fontWeight: 600, color: "#fff" }}>{ctx.company.name}</div>
        <NavLinks items={[{ group: t("portal_title") }, { href: "/portal", label: t("portal_tenders") }, { href: "/portal/contracts", label: t("nav_contracts") }, { href: "/portal/profile", label: t("reg_my_profile") }]} />
        <div className="foot">
          <div>{partner?.name}<div className="small" style={{ opacity: .7 }}>@{ctx.user.username} · {ctx.user.name}</div></div>
          <LanguagePicker lang={lang} dark />
          <form action={signOut}><button type="submit" className="btn sm">{t("sign_out")}</button></form>
        </div>
      </aside>
      <main className="main">{children}<LegalFooter /></main>
      <IdleSignOut action={signOut} loginPath="/login" labels={{ title: t("idle_title"), body: t("idle_body"), stay: t("idle_stay"), signOut: t("sign_out") }} />
    </div>
  );
}
