"use client";

import { useId, useRef, useState, useSyncExternalStore } from "react";
import { shareTargets } from "../../lib/share";

type ProfileShareProps = {
  url: string;
  name: string;
  headline: string;
};

const noSubscription = () => () => {};
const hasNativeShare = () => typeof navigator.share === "function";

export default function ProfileShare({ url, name, headline }: ProfileShareProps) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("");
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // False on the server so the markup matches before the browser is inspected.
  const nativeShare = useSyncExternalStore(noSubscription, hasNativeShare, () => false);

  async function copy(success = "Profile link copied.") {
    setStatus("");
    try {
      await navigator.clipboard.writeText(url);
      setStatus(success);
    } catch {
      input.current?.select();
      setStatus("Could not copy automatically. The link is selected, so you can copy it manually.");
    }
  }

  async function shareFromDevice() {
    setStatus("");
    try {
      await navigator.share({ title: name, text: headline || name, url });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      setStatus("Device sharing isn't available. Copy the link instead.");
    }
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="profile-share-trigger"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          setOpen(!open);
          setStatus("");
        }}
      >
        Share profile
      </button>

      {open ? (
        <div
          id={panelId}
          className="profile-share-panel"
          role="group"
          aria-label="Share this profile"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            setOpen(false);
            trigger.current?.focus();
          }}
        >
          <div className="profile-share-link">
            <input ref={input} type="text" readOnly value={url} aria-label="Profile link" onFocus={(e) => e.target.select()} />
            <button type="button" onClick={() => copy()}>Copy link</button>
          </div>

          <ul className="profile-share-options">
            {shareTargets({ url, name, headline }).map((target) => (
              <li key={target.label}>
                <a
                  href={target.href}
                  {...(target.href.startsWith("mailto:") ? {} : { target: "_blank", rel: "noopener noreferrer" })}
                >
                  {target.label}
                </a>
              </li>
            ))}
            <li>
              <button type="button" onClick={() => copy("Link copied. Paste it into your Instagram bio, story or message.")}>
                Copy for Instagram
              </button>
            </li>
            {nativeShare ? (
              <li>
                <button type="button" onClick={shareFromDevice}>More options…</button>
              </li>
            ) : null}
          </ul>

          <p className="profile-share-status" role="status">{status}</p>
        </div>
      ) : null}
    </>
  );
}
