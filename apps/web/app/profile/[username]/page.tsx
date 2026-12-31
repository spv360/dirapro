import type { Metadata } from "next";
import { notFound } from "next/navigation";
import PublicProfileView from "../../components/profile/PublicProfileView";
import { demoProfile } from "../../data/profile";
import { withJourneyMoments } from "../../lib/current-moment";
import { listPublic } from "../../lib/journey-store";
import { isProfileOwner } from "../../lib/owner-auth";
import { profiles } from "../../lib/platform";
import { currentUser } from "../../lib/platform/session";
import { toDiraProfile } from "../../lib/platform/to-profile";
import { profileMetadata, publicProfileUrl } from "../../lib/share";

type ProfilePageProps = {
  params: Promise<{
    username: string;
  }>;
};

export async function generateMetadata({ params }: ProfilePageProps): Promise<Metadata> {
  const { username } = await params;
  if (username === demoProfile.username) return profileMetadata(demoProfile.username, demoProfile.identity);
  // Always looked up as an anonymous visitor, so drafts never leak into metadata.
  const agg = await profiles.getByUsernameForViewer(username, null);
  if (!agg || agg.profile.status !== "published") return { robots: { index: false } };
  return profileMetadata(agg.profile.username, toDiraProfile(agg).identity);
}

export default async function ProfilePage({
  params,
}: ProfilePageProps) {
  const { username } = await params;

  if (username === demoProfile.username) {
    const journeyItems = await listPublic(demoProfile.username);
    return (
      <main>
        <PublicProfileView
          profile={demoProfile}
          journeyItems={journeyItems}
          isOwner={await isProfileOwner(demoProfile.username)}
          manageHref={`/profile/${demoProfile.username}/share`}
          shareUrl={publicProfileUrl(demoProfile.username)}
          currentMoment={withJourneyMoments(demoProfile.currentMoment, journeyItems)}
        />
      </main>
    );
  }

  const viewer = await currentUser();
  // Drafts resolve only for their owner; everyone else gets a 404.
  const agg = await profiles.getByUsernameForViewer(username, viewer?.id ?? null);
  if (!agg) notFound();

  const profile = toDiraProfile(agg);
  const isOwner = viewer?.id === agg.profile.ownerId;
  const journeyItems = await listPublic(agg.profile.id);
  const isDraft = agg.profile.status !== "published";

  return (
    <main>
      {isDraft ? (
        <p className="acct-draft-banner" role="status">
          This profile is a draft and visible only to you. <a href="/dashboard">Back to dashboard</a>
        </p>
      ) : null}
      <PublicProfileView
        profile={profile}
        journeyItems={journeyItems}
        isOwner={isOwner}
        manageHref={isOwner ? `/profile/${username}/share` : "/login"}
        shareUrl={isDraft ? undefined : publicProfileUrl(agg.profile.username)}
        currentMoment={withJourneyMoments(profile.currentMoment, journeyItems)}
      />
    </main>
  );
}
