import type { Metadata } from "next";

export const FALLBACK_SHARE_IMAGE = "/og-profile";

type Env = Record<string, string | undefined>;

/** Public origin for canonical links. Never derived from request headers. */
export function siteOrigin(env: Env = process.env): string {
  if (env.VERCEL_ENV === "preview" && env.VERCEL_URL) return `https://${env.VERCEL_URL}`;
  if (env.NODE_ENV === "development") return `http://localhost:${env.PORT || 3000}`;
  return "https://www.dira.world";
}

export const publicProfileUrl = (username: string, origin = siteOrigin()) =>
  `${origin}/profile/${encodeURIComponent(username)}`;

export function shareTargets({ url, name, headline }: { url: string; name: string; headline: string }) {
  const title = headline ? `${name} — ${headline}` : name;
  const u = encodeURIComponent(url);
  const t = encodeURIComponent(title);
  return [
    { label: "WhatsApp", href: `https://wa.me/?text=${encodeURIComponent(`${title} ${url}`)}` },
    { label: "LinkedIn", href: `https://www.linkedin.com/sharing/share-offsite/?url=${u}` },
    { label: "Facebook", href: `https://www.facebook.com/sharer/sharer.php?u=${u}` },
    { label: "X", href: `https://x.com/intent/tweet?text=${t}&url=${u}` },
    { label: "Telegram", href: `https://t.me/share/url?url=${u}&text=${t}` },
    { label: "Email", href: `mailto:?subject=${t}&body=${encodeURIComponent(`${title}\n\n${url}`)}` },
  ];
}

function excerpt(value: string, max = 200): string {
  const characters = Array.from(value.replace(/\s+/g, " ").trim());
  if (characters.length <= max) return characters.join("");
  const cut = characters.slice(0, max - 1).join("");
  const space = cut.lastIndexOf(" ");
  return `${(space > 0 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

type ShareIdentity = {
  name: string;
  headline: string;
  knownFor: string;
  shortSummary: string;
  image?: string;
};

/** Call only for publicly visible profiles. Reads nothing beyond the fields above. */
export function profileMetadata(username: string, identity: ShareIdentity, origin = siteOrigin()): Metadata {
  const { name, headline, image } = identity;
  const url = publicProfileUrl(username, origin);
  const title = headline ? `${name} — ${headline}` : name;
  const description =
    excerpt(identity.knownFor || identity.shortSummary || headline) || `${name}'s professional identity on DiraPro.`;
  const images = [
    image
      ? { url: new URL(image, origin).href, alt: `Portrait of ${name}` }
      : { url: `${origin}${FALLBACK_SHARE_IMAGE}`, width: 1200, height: 630, alt: "DiraPro professional identity" },
  ];

  return {
    title: `${name} · DiraPro`,
    description,
    alternates: { canonical: url },
    openGraph: { type: "profile", siteName: "DiraPro", title, description, url, images },
    twitter: { card: image ? "summary" : "summary_large_image", title, description, images },
  };
}
