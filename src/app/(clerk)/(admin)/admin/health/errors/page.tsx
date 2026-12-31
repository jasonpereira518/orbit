import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { AdminPanel, EmptyState, RelativeTime } from "@/components/admin/primitives";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { requireAdminPage } from "@/lib/admin";
import { reportError } from "@/lib/report-error";
import { isErrorCode } from "@/lib/user-errors/hook";
import { howOften } from "@/lib/user-errors/how-often";
import { PROBLEMS_LISTED, listProblems, type ProblemRow } from "@/lib/user-errors/read";
import { cn } from "@/lib/utils";
import { OpsShell } from "../_ops/ops-shell";

export const metadata = { title: "Admin · Ops · Errors" };

const HERE = "/admin/health/errors";
/** Of one problem. Every one that is listed is sent, also in a closed row, and keeps its own time up to date. */
const PEOPLE_LISTED = 50;

/**
 * Ops › Errors: what went wrong for people, one row per problem, and what was really behind it.
 *
 * For reading only. The search and the switch are one GET form and a row is a `<details>`, so none
 * of it needs code in the browser, and every view has an address. Details on an error links here
 * with `?code=`, which shows what has that code, opened.
 *
 * The page asks for an admin itself, before anything is looked up.
 */
export default async function AdminOpsErrorsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdminPage();
  const { q, unseen, code } = await searchParams;
  const byCode = code !== undefined;
  const search = !byCode && typeof q === "string" ? q.trim() : "";
  const withUnseen = !byCode && unseen === "1";

  // Awaited inside the shell, whose own reads don't have to wait for it.
  const problems =
    byCode && !isErrorCode(code)
      ? Promise.resolve([])
      : listProblems(byCode ? { code } : { search, unseen: withUnseen }).catch((err) => {
          // Without `words`, so it isn't saved: looking at errors must not make one.
          reportError(err, { where: "admin.errors" });
          return null;
        });

  return (
    <OpsShell>
      <form method="GET" action={HERE} className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-3">
        <Input
          key={search}
          type="search"
          name="q"
          defaultValue={search}
          placeholder="Search errors and people…"
          aria-label="Search errors"
          className="min-w-0 flex-1 pointer-coarse:h-11 sm:max-w-sm"
        />
        {/* First, so that Enter presses it: it keeps the switch as it is, and the switch turns it round. */}
        <button type="submit" name={withUnseen ? "unseen" : undefined} value="1" className={cn(buttonVariants({ variant: "outline" }), "pointer-coarse:h-11")}>
          Search
        </button>
        <button
          type="submit"
          role="switch"
          aria-checked={withUnseen}
          name={withUnseen ? undefined : "unseen"}
          value="1"
          className="tap-target relative flex items-center gap-2 rounded-full text-sm text-muted-foreground outline-none transition-colors duration-fast hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 max-sm:w-full sm:ml-2"
        >
          <span
            aria-hidden
            className={cn("inline-flex h-6 w-11 shrink-0 items-center rounded-full border", withUnseen ? "border-primary/40 bg-primary" : "border-border bg-muted")}
          >
            <span className={cn("size-4.5 rounded-full bg-background shadow", withUnseen ? "translate-x-[1.35rem]" : "translate-x-0.5")} />
          </span>
          Include errors nobody saw
        </button>
      </form>

      <AdminPanel
        title="Last 30 days"
        action={
          byCode && (
            <Link href={HERE} className="tap-target relative text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground">
              Show all errors
            </Link>
          )
        }
      >
        <Problems reading={problems} search={search} byCode={byCode} />
      </AdminPanel>
      <p className="mt-4 text-xs text-muted-foreground">
        When the database is down, nothing can be saved here. Those errors are in Sentry.
      </p>
    </OpsShell>
  );
}

async function Problems({ reading, search, byCode }: { reading: Promise<ProblemRow[] | null>; search: string; byCode: boolean }) {
  const problems = await reading;
  if (!problems) return <EmptyState>Couldn’t load the errors</EmptyState>;
  if (problems.length === 0) {
    return (
      <EmptyState>
        {byCode ? (
          "Nothing in the last 30 days has this code."
        ) : search ? (
          <span className="wrap-anywhere">{`Nothing matches “${search}”.`}</span>
        ) : (
          "Nobody has seen an error in the last 30 days."
        )}
      </EmptyState>
    );
  }
  return (
    <>
      <ul className="-my-3 divide-y divide-border/50">
        {problems.map((row) => (
          <li key={row.problem} className="py-1">
            <Problem row={row} open={byCode} />
          </li>
        ))}
      </ul>
      {problems.length === PROBLEMS_LISTED && (
        <p className="mt-6 text-xs text-muted-foreground">
          The newest {PROBLEMS_LISTED} are listed. A search goes through all of them.
        </p>
      )}
    </>
  );
}

/** In the words of Details: what has no known account may be anyone's. */
function whoHadIt({ people, times }: ProblemRow): string {
  const [first, ...others] = people;
  if (!first) return "Not known who";
  if (others.length > 0) return `${first.name} and ${others.length} ${others.length === 1 ? "other" : "others"}`;
  return times > first.times ? `${first.name} and maybe others` : first.name;
}

function Problem({ row, open }: { row: ProblemRow; open: boolean }) {
  const { words, page, place, cause, fixable, people, times, lastAt, codes, told } = row;
  const nobodys = times - people.reduce((sum, p) => sum + p.times, 0);
  return (
    <details open={open} className="group text-sm">
      <summary className="-mx-2 flex cursor-pointer list-none items-start gap-2 rounded-lg px-2 py-2 outline-none transition-colors duration-fast hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        <ChevronDown
          className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform duration-fast group-open:rotate-180 motion-reduce:transition-none"
          aria-hidden
        />
        <span className="grid min-w-0 flex-1 gap-x-6 gap-y-1 wrap-anywhere md:grid-cols-[minmax(0,1fr)_14rem]">
          <span className="grid gap-0.5">
            <span className="flex flex-wrap items-baseline gap-x-2">
              <span className={words ? "font-medium" : "text-muted-foreground"}>{words ?? "No words were shown"}</span>
              {fixable && <span className="rounded-full bg-muted px-1.5 text-xs text-muted-foreground">They can fix this</span>}
            </span>
            <span className="line-clamp-2 group-open:line-clamp-none">{cause}</span>
            <span className="text-xs text-muted-foreground">{page ? `${place} on ${page}` : place}</span>
          </span>
          <span className="grid content-start gap-0.5 text-xs text-muted-foreground md:pt-0.5">
            <span className="text-foreground">{whoHadIt(row)}</span>
            <span>
              {howOften(times)} · <RelativeTime date={lastAt} format="long" />
            </span>
          </span>
        </span>
      </summary>

      <dl className="grid gap-4 py-3 pl-6 wrap-anywhere">
        <div>
          <dt className="text-xs text-muted-foreground">Who had it</dt>
          <dd>
            <ul className="max-w-xl">
              {people.slice(0, PEOPLE_LISTED).map((p) => (
                <li key={p.userId} className="flex flex-wrap items-center justify-between gap-x-4 pointer-coarse:min-h-11">
                  <Link href={`/admin/users/${encodeURIComponent(p.userId)}`} className="tap-target relative py-1 hover:text-primary">
                    {p.name}
                  </Link>
                  <span className="text-xs text-muted-foreground">
                    {howOften(p.times)} · <RelativeTime date={p.lastAt} format="long" />
                  </span>
                </li>
              ))}
              {people.length > PEOPLE_LISTED && <li className="py-1 text-muted-foreground">{`and ${people.length - PEOPLE_LISTED} more`}</li>}
              {nobodys > 0 && <li className="py-1 text-muted-foreground">{`${howOften(nobodys)} without a known account`}</li>}
            </ul>
          </dd>
        </div>
        {codes.length > 0 && (
          <div>
            {/* What a person can fix themselves isn't sent to Sentry. */}
            <dt className="text-xs text-muted-foreground">{fixable ? "Last codes" : "Last codes, for Sentry"}</dt>
            <dd className="flex flex-wrap gap-x-4 py-1 font-mono text-xs">
              {codes.map((c) => (
                <span key={c}>{c}</span>
              ))}
            </dd>
          </div>
        )}
        {told.length > 0 && (
          <div>
            <dt className="text-xs text-muted-foreground">Told Jason</dt>
            <dd>
              <ul className="max-w-xl">
                {told.map((m) => (
                  <li key={m.feedbackId} className="flex flex-wrap items-center justify-between gap-x-4 pointer-coarse:min-h-11">
                    <Link href={`/admin/feedback/${m.feedbackId}`} className="tap-target relative py-1 underline underline-offset-2 hover:text-primary">
                      {m.subject ?? "Report"}
                    </Link>
                    <span className="text-xs text-muted-foreground">
                      <RelativeTime date={m.at} format="long" />
                    </span>
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        )}
      </dl>
    </details>
  );
}
