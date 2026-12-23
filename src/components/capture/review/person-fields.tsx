"use client";

/**
 * The editable parts of a person's card. `PersonCoreFields` are the five a person checks every
 * time (role, company, where you met, email, LinkedIn); `PersonMoreFields` is everything else
 * the note may have filled, behind one disclosure that says how much of it is filled.
 *
 * Each row says where its value came from, and only when that is known: "From your notes" means
 * the words are in the note (`inNote`), not that the model produced them.
 */
import { Plus, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

export type PersonFieldValues = {
  name: string;
  company: string;
  role: string;
  metAt: string;
  /** Comma-separated, as typed. Split at save time by `parseTagNames`. */
  tags: string;
  /** One bullet per entry. Blank entries are dropped at save time. */
  takeaways: string[];
  personalDetails: string[];
  work: {
    team: string;
    building: string;
    priorities: string[];
    hiring: string;
    lookingFor: string;
  };
  phone: string;
  xHandle: string;
  website: string;
  school: string;
  industry: string;
  email: string;
  linkedinUrl: string;
  location: string;
};

/** Where a field's value came from. `check` is the model guessing. */
export type FieldSource = "profile" | "notes" | "web" | "check" | null;

/** Someone this person is linked to in the note — shown, not edited. */
export type PersonConnectionView = { name: string; relation: string | null };

/** The filled pill every row of the card is drawn on; focus shows on the row, not the input. */
export const PILL_ROW =
  "rounded-[1.25rem] bg-muted/70 transition-[background-color,box-shadow] duration-fast focus-within:bg-card focus-within:ring-2 focus-within:ring-ring/50";
/** An input with no box of its own, sitting on a `PILL_ROW`. */
export const BARE_INPUT =
  "min-w-0 rounded-none border-0 bg-transparent p-0 text-base text-foreground shadow-none outline-none placeholder:font-normal placeholder:text-muted-foreground focus-visible:border-0 focus-visible:ring-0 dark:bg-transparent";

const SOURCE_LABEL: Record<NonNullable<FieldSource>, string> = {
  profile: "On the profile",
  notes: "From your notes",
  web: "From the web",
  check: "Not sure, check it",
};

function SourceTag({ id, source }: { id: string; source: NonNullable<FieldSource> }) {
  return (
    <span
      id={id}
      className={cn(
        "shrink-0 text-xs",
        source === "notes" ? "rounded-full bg-accent px-2.5 py-1 text-accent-foreground" : source === "check" ? "font-medium text-warning" : "text-muted-foreground"
      )}
    >
      {SOURCE_LABEL[source]}
    </span>
  );
}

function PillField({
  id,
  label,
  value,
  onChange,
  source = null,
  type,
  placeholder = "Add",
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  source?: FieldSource;
  type?: React.HTMLInputTypeAttribute;
  placeholder?: string;
}) {
  const shown = value.trim() ? source : null;
  return (
    <div className={cn(PILL_ROW, "flex items-center gap-3 px-4 py-2 @lg:min-h-[2.875rem] @lg:rounded-full @lg:px-5 @lg:py-0")}>
      <div className="min-w-0 flex-1 @lg:flex @lg:items-center @lg:gap-3">
        <label htmlFor={id} className="type-support block shrink-0 @lg:w-28">
          {label}
        </label>
        <input
          id={id}
          type={type}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          autoComplete="off"
          dir="auto"
          aria-describedby={shown ? `${id}-source` : undefined}
          className={cn(BARE_INPUT, "block w-full truncate font-medium @lg:py-2.5")}
        />
      </div>
      {shown && <SourceTag id={`${id}-source`} source={shown} />}
    </div>
  );
}

type FieldsProps = {
  value: PersonFieldValues;
  onChange: (patch: Partial<PersonFieldValues>) => void;
  /** By `ParsedNote` field name, for `sourceOf`. */
  sourceOf: (field: string, value: string) => FieldSource;
  idPrefix: string;
};

export function PersonCoreFields({ value, onChange, sourceOf, idPrefix }: FieldsProps) {
  return (
    <div className="space-y-2">
      <PillField id={`${idPrefix}-role`} label="Role" value={value.role} onChange={(role) => onChange({ role })} source={sourceOf("role", value.role)} />
      <PillField id={`${idPrefix}-company`} label="Company" value={value.company} onChange={(company) => onChange({ company })} source={sourceOf("company", value.company)} />
      <PillField id={`${idPrefix}-met`} label="Where you met" value={value.metAt} onChange={(metAt) => onChange({ metAt })} source={sourceOf("met_at", value.metAt)} />
      <PillField id={`${idPrefix}-email`} label="Email" type="email" value={value.email} onChange={(email) => onChange({ email })} source={sourceOf("email", value.email)} />
      <PillField
        id={`${idPrefix}-linkedin`}
        label="LinkedIn"
        // `text`, not `url`: "linkedin.com/in/…" with no scheme is what people paste.
        value={value.linkedinUrl}
        onChange={(linkedinUrl) => onChange({ linkedinUrl })}
        source={sourceOf("linkedin_url", value.linkedinUrl)}
        placeholder="linkedin.com/in/…"
      />
    </div>
  );
}

/** How many of the tucked-away fields hold something, so the closed disclosure can say so. */
export function moreFieldsFilled(value: PersonFieldValues): number {
  const { work } = value;
  return [
    value.location,
    value.tags,
    work.team,
    work.building,
    work.hiring,
    work.lookingFor,
    work.priorities.join(""),
    value.personalDetails.join(""),
    value.phone,
    value.xHandle,
    value.website,
    value.school,
    value.industry,
  ].filter((v) => v.trim()).length;
}

export function PersonMoreFields({
  value,
  onChange,
  sourceOf,
  idPrefix,
  topics = [],
  sharedNoteTexts = [],
  connections = [],
}: FieldsProps & {
  topics?: string[];
  sharedNoteTexts?: string[];
  connections?: readonly PersonConnectionView[];
}) {
  const work = value.work;
  const setWork = (patch: Partial<PersonFieldValues["work"]>) => onChange({ work: { ...work, ...patch } });
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <PillField id={`${idPrefix}-location`} label="Location" value={value.location} onChange={(location) => onChange({ location })} source={sourceOf("location", value.location)} />
        <PillField id={`${idPrefix}-tags`} label="Tags" value={value.tags} onChange={(tags) => onChange({ tags })} placeholder="founder, ai, demo day" />
        <PillField id={`${idPrefix}-phone`} label="Phone" type="tel" value={value.phone} onChange={(phone) => onChange({ phone })} source={sourceOf("phone", value.phone)} />
        <PillField id={`${idPrefix}-x`} label="X" value={value.xHandle} onChange={(xHandle) => onChange({ xHandle })} source={sourceOf("x_handle", value.xHandle)} />
        <PillField id={`${idPrefix}-website`} label="Website" value={value.website} onChange={(website) => onChange({ website })} source={sourceOf("website", value.website)} />
        <PillField id={`${idPrefix}-school`} label="School" value={value.school} onChange={(school) => onChange({ school })} source={sourceOf("school", value.school)} />
        <PillField id={`${idPrefix}-industry`} label="Industry" value={value.industry} onChange={(industry) => onChange({ industry })} source={sourceOf("industry", value.industry)} />
      </div>

      <div className="space-y-2">
        <h4 className="type-support font-medium text-foreground">Work</h4>
        <PillField id={`${idPrefix}-team`} label="Team" value={work.team} onChange={(team) => setWork({ team })} />
        <PillField id={`${idPrefix}-building`} label="Working on" value={work.building} onChange={(building) => setWork({ building })} />
        <PillField id={`${idPrefix}-hiring`} label="Hiring for" value={work.hiring} onChange={(hiring) => setWork({ hiring })} />
        <PillField id={`${idPrefix}-looking`} label="Looking for" value={work.lookingFor} onChange={(lookingFor) => setWork({ lookingFor })} />
      </div>
      <BulletList
        id={`${idPrefix}-priorities`}
        label="Priorities"
        items={work.priorities}
        onChange={(priorities) => setWork({ priorities })}
        addLabel="Add a priority"
        placeholder="What they’re focused on or stuck on"
      />
      <BulletList
        id={`${idPrefix}-personal`}
        label="Life outside work"
        items={value.personalDetails}
        onChange={(personalDetails) => onChange({ personalDetails })}
        addLabel="Add a detail"
        placeholder="Family, hobbies, hometown, what’s coming up"
      />

      {connections.length > 0 && (
        <div className="space-y-2">
          <h4 className="type-support font-medium text-foreground">Knows</h4>
          <ul className="flex flex-wrap gap-1.5">
            {connections.map((c) => (
              <li key={c.name}>
                <Badge variant="outline" className="font-normal">
                  <span className="font-medium text-foreground">{c.name}</span>
                  {c.relation && <span className="text-muted-foreground">{c.relation}</span>}
                </Badge>
              </li>
            ))}
          </ul>
        </div>
      )}
      {topics.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Topics">
          {topics.map((t) => (
            <li key={t}>
              <Badge variant="secondary">{t}</Badge>
            </li>
          ))}
        </ul>
      )}
      {sharedNoteTexts.length > 0 && (
        <div className="space-y-1.5">
          <h4 className="type-support font-medium text-foreground">Also saved with others in these notes</h4>
          {sharedNoteTexts.map((text) => (
            <p key={text.slice(0, 40)} className="type-support whitespace-pre-wrap">
              {text}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * An editable list of one-line bullets. Enter in a row adds the next one; Backspace in an
 * empty row removes it and returns to the row above — how a bulleted list behaves in any
 * editor, which is the thing this is standing in for.
 */
function BulletList({
  id,
  label,
  items,
  onChange,
  addLabel,
  placeholder,
}: {
  id: string;
  label: string;
  items: string[];
  onChange: (items: string[]) => void;
  addLabel: string;
  placeholder: string;
}) {
  const focusRow = (i: number) => requestAnimationFrame(() => document.getElementById(`${id}-${i}`)?.focus());
  return (
    <div className="space-y-2">
      <Label htmlFor={items.length ? `${id}-0` : `${id}-add`}>{label}</Label>
      {items.length > 0 && (
        <ul className="space-y-2">
          {items.map((item, i) => (
            <li key={i} className={cn(PILL_ROW, "flex items-center gap-2 py-1.5 pr-2 pl-4 @lg:pl-5")}>
              <Textarea
                id={`${id}-${i}`}
                value={item}
                rows={1}
                aria-label={`${label} ${i + 1}`}
                placeholder={placeholder}
                onChange={(e) => onChange(items.map((v, j) => (j === i ? e.target.value.replace(/\n/g, " ") : v)))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    // ⌘↵ is the card's own Keep; the list must not add a row on its way there.
                    if (e.metaKey || e.ctrlKey) return;
                    onChange([...items.slice(0, i + 1), "", ...items.slice(i + 1)]);
                    focusRow(i + 1);
                  } else if (e.key === "Backspace" && !item) {
                    e.preventDefault();
                    onChange(items.filter((_, j) => j !== i));
                    if (i > 0) focusRow(i - 1);
                  }
                }}
                className={cn(BARE_INPUT, "min-h-7 resize-none md:text-base")}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Remove ${label.toLowerCase()} ${i + 1}`}
                className="tap-target shrink-0 rounded-full text-muted-foreground"
                onClick={() => onChange(items.filter((_, j) => j !== i))}
              >
                <X className="size-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Button
        id={`${id}-add`}
        type="button"
        variant="ghost"
        className="rounded-full text-muted-foreground"
        onClick={() => {
          onChange([...items, ""]);
          focusRow(items.length);
        }}
      >
        <Plus /> {addLabel}
      </Button>
    </div>
  );
}
