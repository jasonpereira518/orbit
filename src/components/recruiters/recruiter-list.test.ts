import assert from "node:assert/strict";
import { describe, it } from "node:test";
// EmptyState draws with a CSS module.
import "../../../scripts/lib/css-modules-stub";
import { Children, isValidElement, type ComponentProps, type ReactElement, type ReactNode } from "react";
import Link from "next/link";
import { RecruiterList } from "@/components/recruiters/recruiter-list";
import { IntentLink } from "@/components/ui/intent-link";
import type { PublicRecruiter } from "@/lib/recruiters";

const recruiter: PublicRecruiter = {
  id: "r1",
  fullName: "Dana Ruiz",
  firm: null,
  role: null,
  specialty: [],
  avgRating: 0,
  ratingCount: 0,
  logCount: 0,
  email: null,
  linkedinUrl: null,
  phone: null,
  piiUnlocked: false,
  hasEmail: false,
  hasLinkedin: false,
  myLink: null,
};

/** The element that links to `href`, wherever it sits in what the list returned. */
function linkTo(href: string, node: ReactNode): ReactElement | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<{ href?: string; children?: ReactNode; action?: ReactNode }>(child)) continue;
    if (child.props.href === href) return child;
    const inside = linkTo(href, [child.props.children, child.props.action]);
    if (inside) return inside;
  }
}

describe("RecruiterList", () => {
  // `/recruiters/[id]` has a `loading.tsx`: a plain Link would show it for 300 ms on every open.
  it("opens a recruiter from a page prefetched once the pointer rests on the row", () => {
    const list = RecruiterList({ recruiters: [recruiter], emptyMessage: "None yet" });
    const row = linkTo("/recruiters/r1", list);
    assert.equal(row?.type, IntentLink);
    assert.equal((row?.props as ComponentProps<typeof IntentLink>).prefetchOnRest, true);
  });

  it("leaves Clear search a plain link", () => {
    const empty = RecruiterList({ recruiters: [], emptyMessage: "None yet", clearHref: "/recruiters" });
    assert.equal(linkTo("/recruiters", empty)?.type, Link);
  });
});
