import { Fragment, type ReactNode } from "react";
import Link from "next/link";
import { SoundToggle } from "./Shoreline";

// One hover underline for text and icons alike: a 1px line just below the item.
// Muted by default (set on <nav>); each item brightens to full white on hover.
const link =
  "relative cursor-pointer transition-colors hover:text-white after:absolute after:inset-x-0 after:-bottom-1 after:h-px after:bg-current after:opacity-0 hover:after:opacity-100";
// Text boxes include extra line spacing below the letters; leading-none trims it so the
// line sits as close under the words as it does under the icons.
const text = `${link} leading-none`;

/** A row of items with a "/" between each one (none after the last). */
function Group({ items, className = "" }: { items: ReactNode[]; className?: string }) {
  return (
    <div className={`flex items-center gap-2 ${className}`}>
      {items.map((item, i) => (
        <Fragment key={i}>
          {i > 0 && <span aria-hidden="true">/</span>}
          {item}
        </Fragment>
      ))}
    </div>
  );
}

export default function Navbar() {
  return (
    <nav className="grid grid-cols-3 items-center text-[0.90625rem] uppercase tracking-[0.1em] text-white/65">
      <Link href="/" className={`${text} justify-self-start`}>
        Juan Alvarez
      </Link>

        <Group
        className="justify-self-center"
        items={[
          <Link key="work" href="/work" className={text}>
            Work
          </Link>,
          <Link key="about" href="/about" className={text}>
            About
          </Link>,
        ]}
      />

      <Group
        className="justify-self-end"
        items={[
          <a
            key="linkedin"
            href="https://www.linkedin.com/in/YOUR-HANDLE"
            target="_blank"
            rel="noreferrer"
            aria-label="LinkedIn"
            title="LinkedIn"
            className={link}
          >
            <LinkedInIcon />
          </a>,
          <a key="email" href="mailto:YOU@EXAMPLE.COM" aria-label="Email" title="Email" className={link}>
            <EmailIcon />
          </a>,
          <SoundToggle key="sound" className={`${link} [&_svg]:size-[21px]`} />,
        ]}
      />
    </nav>
  );
}

/* Solid icons with barely rounded corners. The letters and the envelope flap are
   cut out of the shape, so whatever is behind the navbar shows through. */

function LinkedInIcon() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true" className="block">
      <mask id="nav-linkedin-cut">
        <rect x="2" y="2" width="20" height="20" rx="1.5" fill="white" />
        <path
          d="M7.5 10.5v6.5M7.5 7v.01M11.5 17v-6.5M11.5 13.5c0-1.8 1.1-3 2.7-3s2.6 1.2 2.6 3V17"
          fill="none"
          stroke="black"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
      </mask>
      <rect x="2" y="2" width="20" height="20" rx="1.5" fill="currentColor" mask="url(#nav-linkedin-cut)" />
    </svg>
  );
}

function EmailIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" className="block">
      <mask id="nav-email-cut">
        <rect x="2" y="4.5" width="20" height="15" rx="1" fill="white" />
        <path d="M3 6.5l9 6.5 9-6.5" fill="none" stroke="black" strokeWidth="1.8" strokeLinejoin="round" />
      </mask>
      <rect x="2" y="4.5" width="20" height="15" rx="1" fill="currentColor" mask="url(#nav-email-cut)" />
    </svg>
  );
}