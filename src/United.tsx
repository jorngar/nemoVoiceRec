import React from "react";
import { ArrowUpRight } from "lucide-react";
import logo from "./united-logo.png";

// United Consulting Asia makes Voices. Links go to its public site and nowhere else: the
// desktop app opens only that address (electron/united.cjs), in the person's own browser.
const SITE = "https://www.unitedconsulting.asia";
export const UNITED = {
  home: `${SITE}/`,
  ai: `${SITE}/our-services/ai-services/`,
  contact: `${SITE}/contact-us/`,
};

// noreferrer: the site isn't told which Voices server someone comes from.
export function UnitedLink({
  to,
  children,
  arrow = true,
  ...rest
}: {
  to: keyof typeof UNITED;
  arrow?: boolean;
} & Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href">) {
  return (
    <a href={UNITED[to]} target="_blank" rel="noopener noreferrer" {...rest}>
      {children}
      {arrow && <ArrowUpRight size={12} aria-hidden />}
    </a>
  );
}

// The letters of the logo alone, for small sizes. Drawn from the official logo
// (united-logo.png), which is used as it is where there is room for it.
export function UnitedMark({ height = 13 }: { height?: number }) {
  return (
    <svg
      className="united-mark"
      viewBox="0 0 401.7 128.2"
      height={height}
      width={(height * 401.7) / 128.2}
      role="img"
      aria-label="United Consulting Asia"
    >
      <path fill="#004aad" d="M0 0V64.2a64 64 0 0 0 128 0V0H98.5V64.2a34.5 34.5 0 0 1-69 0V0z" />
      <path fill="#98989a" d="M264.7 0H200.6a64.1 64.1 0 0 0 0 128.2H264.7V98.7H200.6a34.6 34.6 0 0 1 0-69.2H264.7z" />
      <path fill="#2f8043" d="M273.7 128.2V64a64 64 0 0 1 128 0V128.2H372.2V64a34.5 34.5 0 0 0-69 0V101H359.5V128.2z" />
    </svg>
  );
}

const Logo = ({ width }: { width: number }) => (
  <UnitedLink to="home" arrow={false} className="united-logo">
    <img src={logo} width={width} height={Math.round((width * 200) / 421)} alt="United Consulting Asia" />
  </UnitedLink>
);

// In Settings.
export function MadeByUnited() {
  return (
    <section className="united-card" aria-label="About United Consulting Asia">
      <Logo width={118} />
      <div>
        <p>
          Voices is made by United Consulting Asia. We build AI agents and tools
          for businesses, and train teams to use them.
        </p>
        <div className="united-links">
          <UnitedLink to="ai">More AI tools</UnitedLink>
          <UnitedLink to="contact">Talk to a consultant</UnitedLink>
        </div>
      </div>
    </section>
  );
}

// Under the web version's sign-in.
export function UnitedFooter() {
  return (
    <footer className="united-footer">
      <Logo width={104} />
      <UnitedLink to="ai">More AI tools &amp; consulting</UnitedLink>
    </footer>
  );
}
