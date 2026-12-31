"use client";

import { useEffect, useRef, useState } from "react";

export type ProfileNavSection = {
  id: string;
  label: string;
};

/** Mobile-only (see CSS) sticky anchor bar that follows the reader's position. */
export default function ProfileSectionNav({ sections }: { sections: ProfileNavSection[] }) {
  const navRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [activeId, setActiveId] = useState<string | undefined>(sections[0]?.id);
  const ids = sections.map((section) => section.id).join(" ");

  useEffect(() => {
    let frame = 0;

    const update = () => {
      frame = 0;
      const nav = navRef.current;
      if (!nav || !nav.offsetHeight) return;

      const line = Math.max(nav.offsetHeight + 120, window.innerHeight * 0.35);
      const targets = ids.split(" ").flatMap((id) => document.getElementById(id) ?? []);
      let current: string | undefined = targets[0]?.id;

      for (const target of targets) {
        if (target.getBoundingClientRect().top <= line) current = target.id;
      }

      // The last sections of a short profile may never reach the line.
      const { scrollHeight } = document.documentElement;
      if (window.scrollY > 0 && window.scrollY + window.innerHeight >= scrollHeight - 2) {
        const hashTarget = targets.find((target) => `#${target.id}` === window.location.hash);
        current = (hashTarget ?? targets.at(-1))?.id;
      }

      setActiveId(current);
    };

    const schedule = () => {
      frame ||= window.requestAnimationFrame(update);
    };

    schedule();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [ids]);

  useEffect(() => {
    const list = listRef.current;
    const link = list?.querySelector<HTMLElement>('[aria-current="location"]');
    if (!list || !link) return;

    // Scrolls only the bar; scrollIntoView would also move the page.
    list.scrollTo({ left: link.offsetLeft - (list.clientWidth - link.offsetWidth) / 2 });
  }, [activeId]);

  return (
    <nav ref={navRef} className="profile-section-nav" aria-label="Profile sections">
      <ul ref={listRef}>
        {sections.map((section) => (
          <li key={section.id}>
            <a href={`#${section.id}`} aria-current={section.id === activeId ? "location" : undefined}>
              {section.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
