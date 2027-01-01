import { Fragment } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { MailModeSwitch, MailPreview } from "@/components/admin/orbit-mail-panel";
import { AdminPanel, AdminTable, AdminTr, Td, Th } from "@/components/admin/primitives";
import { requireAdminPage } from "@/lib/admin";
import { MAIL_CASES, MAIL_IDS, MAILS, type MailGroup, type MailId, type MailState } from "@/lib/orbit-mail/catalogue";
import { getMailModes } from "@/lib/orbit-mail/modes";
import { mailCounts, type MailCounts } from "@/lib/orbit-mail/record";
import { mailConfigured } from "@/lib/orbit-mail/resend";
import { sampleMail } from "@/lib/orbit-mail/samples";
import { cn } from "@/lib/utils";
import { ProductHeader } from "../product-header";

export const metadata = { title: "Admin · Product · Emails" };

const PATH = "/admin/product/emails";

const GROUPS: [MailGroup, string][] = [
  [1, "Brings people back"],
  [2, "Something needs them"],
  [3, "Account and money"],
  [4, "From the owner"],
];

/** What an email without a switch says in its place. */
const NO_SWITCH: Record<Exclude<MailState, "live">, string> = {
  later: "Not built yet",
  "old-sender": "Sent the old way for now",
  clerk: "Sent by Clerk",
};

/**
 * `short` is what fits under a number on a phone. Both name the link: someone who reads the
 * email and opens Orbit another way isn't counted (`noteCameBack`).
 */
const COUNTS: { key: keyof MailCounts; label: string; means?: string; short?: string }[] = [
  { key: "sent", label: "Sent" },
  { key: "delivered", label: "Delivered" },
  { key: "cameBack", label: "Came back", means: "by the email’s link, within a day", short: "by its link within a day" },
  { key: "turnedOff", label: "Turned off" },
  { key: "bounced", label: "Bounced" },
];
const COLUMNS = COUNTS.length + 2;

/** Every case of an email, light and dark. Built here because what writes them can't be loaded in a browser. */
function previewsOf(id: MailId) {
  return (MAIL_CASES[id] ?? []).flatMap(({ id: caseId, label }) => {
    const light = sampleMail(id, caseId, { theme: "light" });
    const dark = sampleMail(id, caseId, { theme: "dark" });
    if (!light || !dark) return [];
    return [{ id: caseId, label, subject: light.subject, text: light.text, light: light.html, dark: dark.html }];
  });
}

/**
 * Every email Orbit sends: when it goes, who it is on for, what became of it, and what it looks
 * like. Only the emails the engine sends have a switch, counts and a preview. The others are
 * listed so that this is the whole of what a person can get from Orbit.
 */
export default async function AdminProductEmailsPage({
  searchParams,
}: {
  searchParams: Promise<{ mail?: string | string[] }>;
}) {
  await requireAdminPage();
  const [{ mail }, modes, counts] = await Promise.all([searchParams, getMailModes(), mailCounts()]);
  const chosen = MAIL_IDS.find((id) => id === mail && MAILS[id].state === "live");

  return (
    <>
      <ProductHeader />
      <p className="mb-4 text-xs text-muted-foreground">
        A switch takes effect at the next send. Nothing already sent is taken back.
      </p>
      <AdminPanel title="Emails" action={<span className="text-xs text-muted-foreground">Counts are for the last 30 days</span>}>
        {/* Below `lg` the columns don't fit, so each row stacks and its counts carry their own labels. */}
        <AdminTable
          label="Emails"
          minWidth="none"
          head={
            <>
              <Th className="hidden align-top lg:table-cell">Email</Th>
              <Th className="hidden align-top lg:table-cell">On for</Th>
              {COUNTS.map(({ key, label, means }) => (
                <Th key={key} numeric className={cn("hidden whitespace-nowrap align-top lg:table-cell", means && "w-28")}>
                  {label}
                  {means && <span className="block whitespace-normal text-2xs font-normal normal-case tracking-normal">{means}</span>}
                </Th>
              ))}
            </>
          }
        >
          {GROUPS.map(([group, title]) => (
            <Fragment key={group}>
              <tr className="block border-b border-border/40 lg:table-row">
                <th
                  scope="colgroup"
                  colSpan={COLUMNS}
                  className="block bg-muted/40 px-3 py-1.5 text-left text-xs font-medium text-muted-foreground lg:table-cell"
                >
                  {title}
                </th>
              </tr>
              {MAIL_IDS.filter((id) => MAILS[id].group === group).map((id) => {
                const { name, sent, state } = MAILS[id];
                const live = state === "live";
                const open = id === chosen;
                return (
                  <Fragment key={id}>
                    <AdminTr className={cn("grid grid-cols-[repeat(5,auto)] gap-2 px-3 py-3 lg:table-row", open && "border-b-0 bg-muted/30")}>
                      <Td className="col-span-5 p-0 lg:px-3 lg:py-2">
                        {live ? (
                          <Link
                            href={open ? PATH : `${PATH}?mail=${id}`}
                            scroll={false}
                            aria-expanded={open}
                            className="group block"
                          >
                            <span className="inline-flex items-center gap-1 font-medium text-ink group-hover:underline">
                              {name}
                              <ChevronRight className={cn("size-3.5 text-muted-foreground", open && "rotate-90")} aria-hidden />
                            </span>
                            <span className="block text-xs text-muted-foreground">{sent}</span>
                          </Link>
                        ) : (
                          <>
                            {name}
                            <span className="block text-xs text-muted-foreground">{sent}</span>
                          </>
                        )}
                      </Td>
                      <Td className={cn("whitespace-nowrap p-0 lg:px-3 lg:py-2", live ? "col-span-5" : "col-span-4 text-xs text-muted-foreground")}>
                        {state === "live" ? <MailModeSwitch id={id} mode={modes[id]} /> : NO_SWITCH[state]}
                      </Td>
                      {COUNTS.map(({ key, label, short }, i) =>
                        live ? (
                          <Td key={key} numeric className={cn("p-0 text-left align-top lg:px-3 lg:py-2 lg:text-right lg:align-middle", counts[id][key] === 0 && "text-muted-foreground")}>
                            {counts[id][key].toLocaleString("en-US")}
                            <span className="block whitespace-nowrap text-2xs text-muted-foreground lg:hidden">
                              {label}
                              {short && <span className="block max-w-16 whitespace-normal">{short}</span>}
                            </span>
                          </Td>
                        ) : (
                          // A dash, not a zero: Orbit doesn't record these. One is enough where they have no columns.
                          <Td key={key} numeric className={cn("p-0 text-xs text-muted-foreground lg:px-3 lg:py-2 lg:text-sm", i > 0 && "hidden lg:table-cell")}>
                            —
                          </Td>
                        )
                      )}
                    </AdminTr>
                    {open && (
                      <AdminTr className="block bg-muted/30 lg:table-row">
                        <td colSpan={COLUMNS} className="block px-3 py-2 lg:table-cell">
                          {/* Takes the width it is given and asks for none, or the frames would widen the table. */}
                          <div className="w-0 min-w-full pb-3">
                            <MailPreview id={id} cases={previewsOf(id)} canSend={mailConfigured()} />
                          </div>
                        </td>
                      </AdminTr>
                    )}
                  </Fragment>
                );
              })}
            </Fragment>
          ))}
        </AdminTable>
      </AdminPanel>
    </>
  );
}
