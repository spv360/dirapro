import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import DashboardControls from "../components/account/DashboardControls";
import { isPublic, listAll } from "../lib/journey-store";
import { currentProfile } from "../lib/platform/session";
import { mediaUrl } from "../lib/platform/to-profile";
import { profileAreas, profileCompletion } from "../lib/platform/validation";
import CompletionWorkspace from "./CompletionWorkspace";

export const metadata = { title: "Dashboard · DiraPro", robots: { index: false } };

export default async function DashboardPage() {
  const account = await currentProfile();
  if (!account) redirect("/login");

  const agg = account.aggregate;
  const p = agg.profile;
  const published = p.status === "published";
  const photo = mediaUrl(p.id, p.profileImage);
  const journey = await listAll(p.id);
  const recent = journey.slice(0, 3);
  const { percent } = profileCompletion(agg);
  const areas = profileAreas(agg, { published: journey.filter(isPublic).length, total: journey.length });

  return (
    <main className="profile-page acct-page">
      <nav className="profile-nav">
        <Link href="/" className="brand">Dira<span>Pro</span></Link>
        <span className="acct-nav-user">{account.user.email}</span>
      </nav>

      <section className="acct-dashboard">
        <header className="acct-identity">
          <div className="acct-avatar">
            {photo ? <Image src={photo} alt="" width={88} height={88} unoptimized /> : <span>{p.fullName.slice(0, 1).toUpperCase()}</span>}
          </div>
          <div>
            <p className="section-eyebrow">WELCOME TO YOUR DIRA</p>
            <h1>{p.fullName}</h1>
            <p className="acct-headline">{p.headline || "Add a professional headline"}</p>
            <p className="acct-handle">@{p.username} · <span className={`acct-status acct-status--${p.status}`}>{published ? "Published" : "Draft"}</span></p>
          </div>
        </header>

        <DashboardControls username={p.username} published={published} />

        <CompletionWorkspace areas={areas} percent={percent} username={p.username} />
        {p.onboardingStep < 8 ? <p className="acct-hint"><Link href="/onboarding">Continue guided setup →</Link></p> : null}

        <h2 className="acct-h2">Professional Journey</h2>
        <div className="acct-journey">
          {recent.length ? (
            <ul>
              {recent.map((item) => (
                <li key={item.id}><strong>{item.title}</strong><span>{item.status} · {item.type}</span></li>
              ))}
            </ul>
          ) : (
            <p>Share what you&apos;re working on to build a living record of your work.</p>
          )}
          <Link href={`/profile/${p.username}/share`} className="button button-primary">Share what you&apos;re working on</Link>
        </div>
      </section>
    </main>
  );
}
