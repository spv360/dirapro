"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { PasswordInput } from "./AuthForms";
import { postJson } from "./api";

type Proof =
  | { kind: "recovery_session" }
  | { kind: "token_hash"; token: string }
  | { kind: "code"; code: string; flowId?: string }
  | { kind: "session"; access_token: string; refresh_token: string };

const storageKey = "dira-recovery-proof";
const invalidLink = "This recovery link is invalid, expired or has already been used. Request a new link.";

export function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    const result = await postJson<{ message: string }>("/api/auth/forgot-password", "POST", { email });
    setBusy(false);
    if (result.ok) setMessage(result.data.message);
    else setError(result.message);
  }

  return (
    <form className="acct-form" onSubmit={submit}>
      <p className="acct-hint">Enter the email address associated with your account.</p>
      <div className="journey-field">
        <label htmlFor="email">Email</label>
        <input id="email" name="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
      </div>
      {message ? <div className="journey-notice" role="status"><p>{message}</p></div> : null}
      {error ? <p className="journey-error" role="alert">{error}</p> : null}
      <button className="button button-primary" type="submit" disabled={busy}>
        {busy ? "Sending…" : "Send recovery link"}
      </button>
      <p className="acct-alt"><Link href="/login">Back to sign in</Link></p>
    </form>
  );
}

export function ResetPasswordForm({ hasRecoverySession = false }: { hasRecoverySession?: boolean }) {
  const proofRef = useRef<Proof | null>(null);
  const [ready, setReady] = useState(false);
  const [valid, setValid] = useState(false);
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const token = query.get("token_hash");
    const code = query.get("code");
    const access = fragment.get("access_token");
    const refresh = fragment.get("refresh_token");
    const hasCallback = Boolean(window.location.search || window.location.hash);
    let proof: Proof | null = null;
    if (!query.has("error") && !fragment.has("error")) {
      if (token && query.get("type") === "recovery") proof = { kind: "token_hash", token };
      else if (code) proof = { kind: "code", code, ...(query.get("sb_flow_id") ? { flowId: query.get("sb_flow_id")! } : {}) };
      else if (access && refresh && fragment.get("type") === "recovery") {
        proof = { kind: "session", access_token: access, refresh_token: refresh };
      }
    }
    window.history.replaceState(null, "", window.location.pathname);
    try {
      if (hasCallback) {
        sessionStorage.removeItem(storageKey);
        if (proof) sessionStorage.setItem(storageKey, JSON.stringify(proof));
      } else {
        const saved = sessionStorage.getItem(storageKey);
        if (hasRecoverySession) proof = { kind: "recovery_session" };
        else if (saved) proof = JSON.parse(saved) as Proof;
        else proof = proofRef.current;
      }
    } catch {
      // Recovery still works in this tab when browser storage is unavailable.
      if (!hasCallback) proof = hasRecoverySession ? { kind: "recovery_session" } : proofRef.current;
    }
    proofRef.current = proof;
    setValid(Boolean(proof));
    setReady(true);
  }, [hasRecoverySession]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !proofRef.current) return;
    if (password !== confirmation) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    setError("");
    const result = await postJson<{ message: string }>("/api/auth/reset-password", "POST", {
      password, proof: proofRef.current,
    });
    setBusy(false);
    if (result.ok || result.code === "INVALID_RECOVERY_LINK" || result.code === "RECOVERY_CONSUMED") {
      proofRef.current = null;
      try { sessionStorage.removeItem(storageKey); } catch { /* Storage may be disabled. */ }
    }
    if (result.ok) {
      setPassword("");
      setConfirmation("");
      setSuccess(true);
    } else {
      if (result.code === "INVALID_RECOVERY_LINK" || result.code === "RECOVERY_CONSUMED") setValid(false);
      setError(result.message);
    }
  }

  if (!ready) return <p className="acct-hint" role="status">Preparing your recovery link…</p>;
  if (success) return (
    <div className="acct-form">
      <div className="journey-notice" role="status"><p>Your password has been updated. You can now continue to your dashboard.</p></div>
      <p className="acct-alt"><Link href="/dashboard">Go to dashboard</Link></p>
    </div>
  );
  if (!valid) return (
    <div className="acct-form">
      <p className="journey-error" role="alert">{error || invalidLink}</p>
      <p className="acct-alt"><Link href="/forgot-password">Request a new link</Link></p>
    </div>
  );
  return (
    <form className="acct-form" onSubmit={submit}>
      <div className="journey-field">
        <label htmlFor="password">New password</label>
        <PasswordInput id="password" value={password} onChange={setPassword} autoComplete="new-password" describedBy="password-hint" />
        <p id="password-hint" className="acct-hint">At least 10 characters, with a letter and a number.</p>
      </div>
      <div className="journey-field">
        <label htmlFor="confirm-password">Confirm new password</label>
        <PasswordInput id="confirm-password" value={confirmation} onChange={setConfirmation} autoComplete="new-password" />
      </div>
      {error ? <p className="journey-error" role="alert">{error}</p> : null}
      <button className="button button-primary" type="submit" disabled={busy}>{busy ? "Updating password…" : "Update password"}</button>
    </form>
  );
}
