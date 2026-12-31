import Link from "next/link";
import { ForgotPasswordForm } from "../components/account/RecoveryForms";
import { platformBackend } from "../lib/platform";
import { ACCOUNTS_DISABLED_MESSAGE, accountsDisabled } from "../lib/platform/session";

export const metadata = { title: "Recover your password · DiraPro", robots: { index: false } };
export const dynamic = "force-dynamic";

export default function ForgotPasswordPage() {
  const unavailable = accountsDisabled() || platformBackend !== "supabase";
  return (
    <main className="profile-page acct-page">
      <nav className="profile-nav">
        <Link href="/" className="brand">Dira<span>Pro</span></Link>
        <Link href="/login" className="profile-nav-back">Sign in ↗</Link>
      </nav>
      <section className="acct-card">
        <p className="section-eyebrow">ACCOUNT RECOVERY</p>
        <h1>Recover access to your account.</h1>
        {unavailable ? <div className="journey-notice" role="status"><p>{accountsDisabled() ? ACCOUNTS_DISABLED_MESSAGE : "Password recovery is not available in this environment."}</p></div> : <ForgotPasswordForm />}
      </section>
    </main>
  );
}
