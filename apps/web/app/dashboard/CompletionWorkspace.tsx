import Link from "next/link";
import type { AreaTarget, ProfileArea } from "../lib/platform/validation";
import { SECTION_LINKS } from "./sections";

const target = (action: AreaTarget, username: string) =>
  action === "journey"
    ? { href: `/profile/${username}/share`, name: "Journey" }
    : { href: `/dashboard/profile/${action}`, name: SECTION_LINKS.find((s) => s.id === action)!.title };

const STATE_LABEL = { complete: "Complete", partial: "In progress", empty: "Not started" } as const;

export default function CompletionWorkspace({ areas, percent, username }: { areas: ProfileArea[]; percent: number; username: string }) {
  const core = areas.filter((a) => a.core);
  const pending = core.filter((a) => a.state !== "complete");
  const groups = [
    { id: "attention", title: "Needs your attention", items: pending },
    { id: "optional", title: "Add when relevant", note: "These are optional and do not affect your percentage.", items: areas.filter((a) => !a.core && a.state !== "complete") },
    { id: "complete", title: "Complete", items: areas.filter((a) => a.state === "complete") },
  ].filter((g) => g.items.length);
  const filled = areas.filter((a) => a.state === "complete").length;

  return (
    <div className="acct-workspace">
      <div className="acct-overview">
        <p className="acct-overview__percent" aria-hidden="true">{percent}<span>%</span></p>
        <div>
          <h2>{pending.length ? "Your core identity is taking shape." : "Your core identity is complete."}</h2>
          <p>
            {pending.length ? `${pending.length} of ${core.length} core areas need attention.` : "Enrich it with the sections that reflect your work."}
            {` ${filled} of ${areas.length} areas complete.`}
          </p>
        </div>
        <div className="acct-completion__bar" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label="Core profile completion">
          <span style={{ width: `${percent}%` }} />
        </div>
      </div>

      {groups.map((group) => (
        <section key={group.id} className={`acct-areas acct-areas--${group.id}`} aria-labelledby={`areas-${group.id}`}>
          <h2 id={`areas-${group.id}`} className="acct-h2">{group.title}</h2>
          {group.note ? <p className="acct-hint">{group.note}</p> : null}
          <ul>
            {group.items.map((area) => (
              <li key={area.id} data-area={area.id} data-state={area.state}>
                <div>
                  <h3>{area.title}</h3>
                  <p className="acct-areas__state">{STATE_LABEL[area.state]}</p>
                  <p>{area.summary}</p>
                </div>
                <div className="acct-areas__actions">
                  {area.actions.map((action) => {
                    const { href, name: editor } = target(action, username);
                    // This area spans two editors, so name the field rather than the editor.
                    const name = area.id === "story" ? (action === "identity" ? "Headline" : "Biography") : editor;
                    const verb = area.state === "complete" ? "Edit" : "Add";
                    return (
                      <Link key={action} href={href} aria-label={`${verb} ${name} for ${area.title}`}>
                        {verb} {name.toLowerCase()} →
                      </Link>
                    );
                  })}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
