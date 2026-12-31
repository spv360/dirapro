import Link from "next/link";
import { cookies } from "next/headers";
import { ResetPasswordForm } from "../components/account/RecoveryForms";
import { platformBackend } from "../lib/platform";
import { ACCOUNTS_DISABLED_MESSAGE, accountsDisabled } from "../lib/platform/session";
import { RECOVERY_GRANT_COOKIE } from "../lib/platform/supabase/recovery-grant";

export const metadata = {
  title: "Reset your password · DiraPro",
  robots: { index: false },
  referrer: "no-referrer",
};
export const dynamic = "force-dynamic";

export default async function ResetPasswordPage() {
  const unavailable = accountsDisabled() || platformBackend !== "supabase";
  const hasRecoverySession = !unavailable && (await cookies()).has(RECOVERY_GRANT_COOKIE);
  return (
    <main className="profile-page acct-page">
      <nav className="profile-nav">
        <Link href="/" className="brand">Dira<span>Pro</span></Link>
        <Link href="/login" className="profile-nav-back">Sign in ↗</Link>
      </nav>
      <section className="acct-card">
        <p className="section-eyebrow">ACCOUNT RECOVERY</p>
        <h1>Choose a new password.</h1>
        {unavailable ? <div className="journey-notice" role="status"><p>{accountsDisabled() ? ACCOUNTS_DISABLED_MESSAGE : "Password recovery is not available in this environment."}</p></div> : <ResetPasswordForm hasRecoverySession={hasRecoverySession} />}
      </section>
    </main>
  );
}
