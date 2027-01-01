"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import {
  createCampaign,
  generateOutreachDrafts,
  getCampaign,
  getOutreachBrightDataStatus,
  runCampaignDeepSearchAction,
  searchProspects,
  updateCampaign,
} from "@/actions/outreach";
import { AudienceFiltersEditor, MATCH_FILTERS, type MatchFilter } from "@/components/outreach/audience-filters-editor";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DEFAULT_SEQUENCE_STEPS,
  OUTREACH_REPLY_CTAS,
  REPLY_CTA_LABELS,
  type AudienceFilters,
  type OutreachChannel,
  type OutreachReplyCta,
  type SequenceStep,
} from "@/lib/outreach-types";
import { friendlyError } from "@/lib/errors";
import {
  ArrowLeft,
  ArrowRight,
  Briefcase,
  Check,
  Clock,
  Code2,
  Coffee,
  Compass,
  ExternalLink,
  GraduationCap,
  Search,
  Sparkles,
  TrendingUp,
} from "lucide-react";

const STEPS = ["Audience", "People", "Message"] as const;

type TrackId = "all" | "tech" | "business" | "alumni";

const TRACKS: { id: TrackId; label: string }[] = [
  { id: "all", label: "All goals" },
  { id: "tech", label: "Tech and software" },
  { id: "business", label: "Business and finance" },
  { id: "alumni", label: "Alumni and recruiting" },
];

type StudentPreset = {
  id: string;
  track: "tech" | "business" | "alumni";
  badge: string;
  icon: typeof Sparkles;
  title: string;
  subtitle: string;
  name: string;
  audience: string;
  intent: string;
  replyCta: OutreachReplyCta;
  tone: string;
  channel: OutreachChannel;
  templateSeed: string;
};

const STUDENT_PRESETS: StudentPreset[] = [
  {
    id: "swe_internship",
    track: "tech",
    badge: "Tech / SWE",
    icon: Code2,
    title: "SWE Internship & Full-time",
    subtitle: "Software engineers, systems & tech leads",
    name: "Summer 2027 SWE Internship Outreach",
    audience: "Software Engineers and Tech Leads at tech companies like Google, Stripe, Meta, or Microsoft",
    intent: "Ask for a 15-minute coffee chat about their engineering team culture and advice on the summer SWE intern recruiting process",
    replyCta: "ask_referral",
    tone: "friendly",
    channel: "linkedin",
    templateSeed: "Hi {{name}}, I'm a student passionate about software engineering. Saw your work at {{company}} and would love to ask 2-3 quick questions about your team's tech stack and engineering culture if you have 15 minutes for a virtual coffee chat!",
  },
  {
    id: "ai_ml",
    track: "tech",
    badge: "Tech / AI & ML",
    icon: Sparkles,
    title: "AI, ML & Data Science",
    subtitle: "Applied ML, research & data platforms",
    name: "AI & Machine Learning Career Outreach",
    audience: "Data Scientists and Machine Learning Engineers at AI and tech companies",
    intent: "Inquire about applied AI project workflows, model deployment challenges, and advice for students breaking into ML",
    replyCta: "book_intro",
    tone: "friendly",
    channel: "email",
    templateSeed: "Hi {{name}}, I've been following {{company}}'s recent developments in AI. As a student building machine learning projects, I'd love to learn how your team approaches model evaluation in production if you have a brief moment.",
  },
  {
    id: "finance_ib",
    track: "business",
    badge: "Finance / Banking",
    icon: TrendingUp,
    title: "Investment Banking & Finance",
    subtitle: "M&A, coverage & capital markets analysts",
    name: "Investment Banking & Finance Networking",
    audience: "Investment Banking Analysts and Associates at Goldman Sachs, Morgan Stanley, or J.P. Morgan",
    intent: "Conduct a 15-minute informational interview about deal flow, analyst experience, and recruiting timeline advice",
    replyCta: "book_intro",
    tone: "professional",
    channel: "email",
    templateSeed: "Hi {{name}}, I'm a student studying finance and economics, closely following {{company}}'s advisory work. If your schedule permits, I would be grateful for a brief 15-minute conversation to hear about your analyst experience.",
  },
  {
    id: "consulting",
    track: "business",
    badge: "Strategy / Consulting",
    icon: Briefcase,
    title: "Management Consulting",
    subtitle: "Strategy, business analysts & associates",
    name: "Management Consulting Networking",
    audience: "Business Analysts, Consultants, and Strategy Associates at McKinsey, BCG, or Bain",
    intent: "Learn about their client engagement experiences and case interview preparation guidance",
    replyCta: "book_intro",
    tone: "professional",
    channel: "email",
    templateSeed: "Hi {{name}}, I am a student interested in management consulting and strategic advisory. I saw your journey to {{company}} and would love to hear how you transitioned from university and what case problem types you enjoy most.",
  },
  {
    id: "product_mgmt",
    track: "business",
    badge: "Business & Tech",
    icon: Compass,
    title: "Product Management (APM)",
    subtitle: "Associate PMs & product strategists",
    name: "Associate Product Manager (APM) Outreach",
    audience: "Associate Product Managers (APM) and Product Managers at technology companies",
    intent: "Ask about product prioritization, day-to-day cross-functional collaboration, and APM recruiting advice",
    replyCta: "book_intro",
    tone: "friendly",
    channel: "linkedin",
    templateSeed: "Hi {{name}}, I'm an aspiring product manager studying tech and business. I admire the user experience of {{company}}'s products and would love to ask how you break down user problems and what skills helped you most when starting out.",
  },
  {
    id: "alumni_chat",
    track: "alumni",
    badge: "Alumni / All Majors",
    icon: Coffee,
    title: "University Alumni Network",
    subtitle: "Alumni across all industries & majors",
    name: "University Alumni Coffee Chats",
    audience: "Alumni from my university working in tech, finance, consulting, or marketing",
    intent: "Connect as a fellow student/alumnus to learn about their career path post-graduation and ask for general advice",
    replyCta: "book_intro",
    tone: "friendly",
    channel: "email",
    templateSeed: "Hi {{name}}, I noticed you also attended our university! As a current student exploring career paths in {{company}}'s field, I'd love to hear about your transition after graduation over a quick 15-minute virtual chat.",
  },
  {
    id: "campus_recruiters",
    track: "alumni",
    badge: "Recruiter Direct",
    icon: GraduationCap,
    title: "Campus & Early Talent Recruiters",
    subtitle: "University recruiters & talent acquisition",
    name: "Campus Recruiter Inquiries",
    audience: "University Campus Recruiters and Early Talent Leads at top firms",
    intent: "Inquire about upcoming university application deadlines, internship programs, and recruiter next steps",
    replyCta: "ask_referral",
    tone: "professional",
    channel: "email",
    templateSeed: "Hi {{name}}, I'm a student applying for upcoming internship opportunities at {{company}}. I'm reaching out to confirm the best way to submit my application for consideration.",
  },
];

type DiscoveredProspect = {
  id: string;
  fullName: string;
  title: string | null;
  company: string | null;
  email: string | null;
  linkedinUrl: string | null;
  location: string | null;
  enrichment?: Record<string, unknown> | null;
};

const REPLY_CTA_OPTIONS = OUTREACH_REPLY_CTAS.map((cta) => ({
  value: cta,
  label: REPLY_CTA_LABELS[cta],
}));

const CHANNEL_OPTIONS: { value: OutreachChannel; label: string }[] = [
  { value: "email", label: "Email" },
  { value: "linkedin", label: "LinkedIn" },
  { value: "sms", label: "SMS" },
];

const TONE_OPTIONS = [
  { value: "friendly", label: "Friendly and respectful" },
  { value: "professional", label: "Professional and structured" },
  { value: "direct", label: "Direct and short" },
  { value: "casual", label: "Casual and warm" },
];

/** A word the draft fills in for each person. */
function Filled({ children }: { children: string }) {
  return <span className="rounded-md bg-primary/10 px-1.5 font-medium text-primary">{children}</span>;
}

export function OutreachWizard({ campaignId: initialCampaignId }: { campaignId?: string }) {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [campaignId, setCampaignId] = useState(initialCampaignId || "");
  const [selectedPreset, setSelectedPreset] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [audienceQuery, setAudienceQuery] = useState("");
  const [filters, setFilters] = useState<AudienceFilters>({});
  const [isLiveScraper, setIsLiveScraper] = useState<boolean | null>(null);
  const [selectedTrack, setSelectedTrack] = useState<TrackId>("all");
  const [matchPriorityFilter, setMatchPriorityFilter] = useState<MatchFilter>("all");
  const [selectedProspectIds, setSelectedProspectIds] = useState<Set<string>>(new Set());
  const [messageIntent, setMessageIntent] = useState("");
  const [replyCta, setReplyCta] = useState<OutreachReplyCta>("book_intro");
  const [tone, setTone] = useState("friendly");
  const [channel, setChannel] = useState<OutreachChannel>("email");
  const [templateSeed, setTemplateSeed] = useState("");
  const [enableSequence, setEnableSequence] = useState(true);
  const [sequenceSteps, _setSequenceSteps] = useState<SequenceStep[]>(
    DEFAULT_SEQUENCE_STEPS
  );
  const [_searchTotal, setSearchTotal] = useState<number | null>(null);
  const [lastSearchSource, setLastSearchSource] = useState<string | null>(null);
  const [discoveredProspects, setDiscoveredProspects] = useState<DiscoveredProspect[]>([]);
  const [pending, start] = useTransition();

  useEffect(() => {
    getOutreachBrightDataStatus()
      .then((s) => setIsLiveScraper(s.isConfigured))
      .catch(() => setIsLiveScraper(false));
  }, []);

  async function loadCampaignData(id: string) {
    try {
      const camp = await getCampaign(id);
      if (camp) {
        if (camp.prospects && camp.prospects.length > 0) {
          setDiscoveredProspects(camp.prospects);
          setSelectedProspectIds(new Set(camp.prospects.map((p) => p.id)));
          setSearchTotal(camp.prospects.length);
        }
        if (camp.lastSearchSource) {
          setLastSearchSource(camp.lastSearchSource);
        }
      }
    } catch {
      // Non-blocking
    }
  }

  const filteredProspects = useMemo(() => {
    let list = discoveredProspects;
    if (matchPriorityFilter === "high") {
      list = list.filter((p) => {
        const score = ((p.enrichment || {})).effectivenessScore;
        return typeof score === "number" && score >= 80;
      });
    } else if (matchPriorityFilter === "strong") {
      list = list.filter((p) => {
        const score = ((p.enrichment || {})).effectivenessScore;
        return typeof score === "number" && score >= 60;
      });
    }
    return list;
  }, [discoveredProspects, matchPriorityFilter]);

  function toggleProspectSelection(id: string) {
    setSelectedProspectIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAllProspects() {
    if (selectedProspectIds.size === filteredProspects.length) {
      setSelectedProspectIds(new Set());
    } else {
      setSelectedProspectIds(new Set(filteredProspects.map((p) => p.id)));
    }
  }

  function insertVariable(token: string) {
    setTemplateSeed((prev) => (prev ? `${prev} ${token}` : token));
  }

  function handleDeepSearch() {
    if (!campaignId) return;
    start(async () => {
      try {
        toast.message("Searching the web and company news");
        const result = await runCampaignDeepSearchAction(campaignId);
        await loadCampaignData(campaignId);
        toast.success(result.message);
      } catch (err) {
        toast.error(friendlyError(err, "Deep search didn’t finish"));
      }
    });
  }

  function applyPreset(preset: StudentPreset) {
    setSelectedPreset(preset.id);
    setName(preset.name);
    setAudienceQuery(preset.audience);
    setMessageIntent(preset.intent);
    setReplyCta(preset.replyCta);
    setTone(preset.tone);
    setChannel(preset.channel);
    setTemplateSeed(preset.templateSeed);
  }

  function goToCampaign(id: string) {
    router.push(`/outreach/${id}`);
    router.refresh();
  }

  function handleAudienceNext() {
    start(async () => {
      try {
        if (!campaignId) {
          const campaign = await createCampaign({
            name: name.trim() || "Untitled campaign",
            audienceQuery,
            replyCta,
            sequenceSteps: enableSequence ? sequenceSteps : [],
          });
          setCampaignId(campaign.id);
          setFilters((campaign.audienceFilters as AudienceFilters) || {});
          await loadCampaignData(campaign.id);
          setStep(1);
        } else {
          const updated = await updateCampaign(campaignId, {
            name: name.trim() || "Untitled campaign",
            audienceQuery,
            replyCta,
            sequenceSteps: enableSequence ? sequenceSteps : [],
          });
          setFilters((updated.audienceFilters as AudienceFilters) || {});
          await loadCampaignData(campaignId);
          setStep(1);
        }
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t save audience"));
      }
    });
  }

  function handleSearch() {
    if (!campaignId) return;
    start(async () => {
      try {
        await updateCampaign(campaignId, {
          audienceFilters: filters,
          reparseAudience: false,
        });
        const res = await searchProspects(campaignId);
        if (!res.ok) {
          toast.failure(res);
          return;
        }
        const result = res.value;
        setSearchTotal(result.total);
        if (result.total === 0) {
          const message = result.message ?? "No matching people found";
          if (result.ref) toast.failure({ error: message, ref: result.ref });
          else toast.message(message);
          return;
        }
        setLastSearchSource(result.source);
        await loadCampaignData(campaignId);
        toast.success(`Found ${result.matched} people matching criteria`);
      } catch (err) {
        toast.error(friendlyError(err, "Search didn’t finish"));
      }
    });
  }

  function handleMessageNext() {
    if (!campaignId) return;
    start(async () => {
      try {
        await updateCampaign(campaignId, {
          messageIntent,
          replyCta,
          tone,
          defaultChannel: channel,
          sequenceSteps: enableSequence ? sequenceSteps : [],
        });
        await generateOutreachDrafts({
          campaignId,
          channel,
          templateSeed: templateSeed || undefined,
          excludeLowSignal: true,
        });
        goToCampaign(campaignId);
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t write drafts"));
      }
    });
  }

  const example = discoveredProspects[0];

  const stepProgress = STEPS.map((_, i) => {
    if (i < step) return 1;
    if (i > step) return 0;
    if (i === 0) {
      const filled = (name.trim() ? 0.4 : 0) + (audienceQuery.trim() ? 0.6 : 0);
      return Math.min(1, Math.max(0.15, filled));
    }
    if (i === 1) {
      return discoveredProspects.length > 0 ? 1 : pending ? 0.6 : 0.2;
    }
    if (i === 2) {
      return messageIntent.trim() ? 1 : 0.3;
    }
    return 0.1;
  });

  return (
    <div className="space-y-6">
      {/* Minimal Step Indicator */}
      <div
        className="grid gap-3"
        style={{ gridTemplateColumns: `repeat(${STEPS.length}, minmax(0, 1fr))` }}
        role="list"
        aria-label="Campaign setup progress"
      >
        {STEPS.map((label, i) => {
          const value = stepProgress[i] ?? 0;
          const isCurrent = i === step;
          const isDone = i < step;
          return (
            <div key={label} role="listitem" className="min-w-0 space-y-1.5">
              <div className="flex items-baseline justify-between text-xs">
                <span
                  className={`font-medium ${
                    isCurrent
                      ? "text-primary font-semibold"
                      : isDone
                        ? "text-foreground"
                        : "text-muted-foreground"
                  }`}
                >
                  {i + 1}. {label}
                </span>
                <span className="text-3xs tabular-nums text-muted-foreground">
                  {Math.round(value * 100)}%
                </span>
              </div>
              <div
                className="h-1.5 overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(value * 100)}
              >
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    isCurrent || isDone ? "bg-primary" : "bg-muted-foreground/30"
                  }`}
                  style={{ width: `${Math.round(value * 100)}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>

      {/* Step 0: Audience */}
      {step === 0 && (
        <section className="space-y-5 panel p-6">
          {/* Quick Presets with Goal Tracks */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label className="text-xs font-medium text-muted-foreground block">
                Starter campaign templates
              </Label>
              <div className="flex items-center gap-1">
                {TRACKS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setSelectedTrack(t.id)}
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition ${
                      selectedTrack === t.id
                        ? "bg-primary text-primary-foreground shadow-2xs"
                        : "bg-muted/40 text-muted-foreground hover:bg-muted hover:text-ink"
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {STUDENT_PRESETS.filter((p) => selectedTrack === "all" || p.track === selectedTrack).map((preset) => {
                const Icon = preset.icon;
                const isSelected = selectedPreset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => applyPreset(preset)}
                    className={`flex flex-col text-left rounded-xl border p-3 transition-all text-xs ${
                      isSelected
                        ? "border-primary bg-primary/5 ring-1 ring-primary shadow-xs"
                        : "border-border/60 bg-muted/20 hover:border-border hover:bg-muted/40"
                    }`}
                  >
                    <div className="flex items-center justify-between w-full mb-1.5">
                      <div className="flex items-center gap-1.5">
                        <Icon className="h-3.5 w-3.5 text-primary" />
                        <span className="eyebrow text-3xs text-muted-foreground">
                          {preset.badge}
                        </span>
                      </div>
                      {isSelected && <Check className="h-3.5 w-3.5 text-primary" />}
                    </div>
                    <span className="font-semibold text-ink text-xs">{preset.title}</span>
                    <span className="text-2xs text-muted-foreground line-clamp-1 mt-0.5">
                      {preset.subtitle}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-3.5 pt-1">
            <div className="space-y-1">
              <Label htmlFor="campaign-name" className="text-xs font-medium text-ink">
                Campaign name
              </Label>
              <Input
                id="campaign-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Summer 2027 SWE Internships or Goldman Sachs Networking"
                className="h-10 text-xs rounded-xl"
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="audience" className="text-xs font-medium text-ink">
                Who do you want to reach?
              </Label>
              <Textarea
                id="audience"
                value={audienceQuery}
                onChange={(e) => setAudienceQuery(e.target.value)}
                rows={2}
                placeholder="e.g. Software engineers at Stripe, or Investment banking analysts at Goldman Sachs"
                className="text-xs rounded-xl"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label id="reply-cta-label" className="text-xs font-medium text-ink">
                  What you want from them
                </Label>
                <Select
                  value={replyCta}
                  onValueChange={(v) => {
                    if (v) setReplyCta(v);
                  }}
                  items={REPLY_CTA_OPTIONS}
                >
                  <SelectTrigger aria-labelledby="reply-cta-label" className="h-10 w-full rounded-xl border border-input bg-transparent px-3 py-1 text-xs shadow-2xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false} className="p-1 rounded-xl">
                    {REPLY_CTA_OPTIONS.map((cta) => (
                      <SelectItem key={cta.value} value={cta.value} className="py-1.5 pl-2 rounded-lg text-xs">
                        {cta.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <Label id="channel-step0-label" className="text-xs font-medium text-ink">
                  Channel
                </Label>
                <Select
                  value={channel}
                  onValueChange={(v) => {
                    if (v) setChannel(v);
                  }}
                  items={CHANNEL_OPTIONS}
                >
                  <SelectTrigger aria-labelledby="channel-step0-label" className="h-10 w-full rounded-xl border border-input bg-transparent px-3 py-1 text-xs shadow-2xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false} className="p-1 rounded-xl">
                    {CHANNEL_OPTIONS.map((c) => (
                      <SelectItem key={c.value} value={c.value} className="py-1.5 pl-2 rounded-lg text-xs">
                        {c.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-3 pt-1">
              <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                <input
                  type="checkbox"
                  checked={enableSequence}
                  onChange={(e) => setEnableSequence(e.target.checked)}
                  className="rounded-md border-border text-primary h-3.5 w-3.5"
                />
                <span className="font-medium text-ink">Enable automated follow-up sequence</span>
              </label>

              {enableSequence && (
                <div className="rounded-xl border border-border/70 bg-muted/20 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-ink flex items-center gap-1.5">
                      <Clock className="h-3.5 w-3.5 text-primary" />
                      Follow-up schedule
                    </span>
                    <span className="text-2xs text-muted-foreground">Stops when they reply</span>
                  </div>

                  <div className="grid gap-2 sm:grid-cols-3">
                    <div className="rounded-xl border border-border/60 bg-card p-2.5 text-xs space-y-1">
                      <div className="flex items-center justify-between text-2xs text-muted-foreground">
                        <span className="font-semibold text-ink">Step 1 · Initial</span>
                        <span className="font-mono text-3xs text-primary">Day 0</span>
                      </div>
                      <p className="text-2xs text-muted-foreground leading-snug">
                        An intro written for their role and company.
                      </p>
                    </div>

                    <div className="rounded-xl border border-border/60 bg-card p-2.5 text-xs space-y-1">
                      <div className="flex items-center justify-between text-2xs text-muted-foreground">
                        <span className="font-semibold text-ink">Step 2 · Nudge</span>
                        <span className="font-mono text-3xs text-primary">+{sequenceSteps[0]?.delayDays || 3} days</span>
                      </div>
                      <p className="text-2xs text-muted-foreground leading-snug">
                        A short check-in that refers back to your first note.
                      </p>
                    </div>

                    <div className="rounded-xl border border-border/60 bg-card p-2.5 text-xs space-y-1">
                      <div className="flex items-center justify-between text-2xs text-muted-foreground">
                        <span className="font-semibold text-ink">Step 3 · Wrap-up</span>
                        <span className="font-mono text-3xs text-primary">+{sequenceSteps[1]?.delayDays || 7} days</span>
                      </div>
                      <p className="text-2xs text-muted-foreground leading-snug">
                        A polite close that keeps the door open.
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="flex justify-end pt-3 border-t border-border/40">
            <Button
              onClick={handleAudienceNext}
              disabled={pending || !audienceQuery.trim()}
            >
              Next: find people
              <ArrowRight aria-hidden />
            </Button>
          </div>
        </section>
      )}

      {/* Step 1: People */}
      {step === 1 && (
        <section className="space-y-5 panel p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/40 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-ink">
                Find people
              </h2>
              <p className="text-xs text-muted-foreground">
                Public profiles, with recent company news where there is any
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={handleDeepSearch}
                disabled={pending || !campaignId}
                size="sm"
              >
                <Compass className="text-primary" aria-hidden />
                {pending ? "Searching…" : "Search web and news"}
              </Button>
              <Button
                onClick={handleSearch}
                disabled={pending}
                size="sm"
              >
                <Search aria-hidden />
                {pending ? "Searching…" : "Search people"}
              </Button>
            </div>
          </div>

          <AudienceFiltersEditor
            filters={filters}
            onChange={setFilters}
            notice={
              isLiveScraper === false
                ? "Bright Data isn’t connected, so this search uses AI web research, which finds fewer people. Connect Bright Data in Settings to search LinkedIn."
                : undefined
            }
          />

          {/* People Found Preview */}
          {discoveredProspects.length > 0 ? (
            <div className="space-y-3 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-ink">
                    {discoveredProspects.length} {discoveredProspects.length === 1 ? "person" : "people"} found
                  </span>
                  <span className="text-muted-foreground">·</span>
                  <button
                    type="button"
                    onClick={toggleSelectAllProspects}
                    className="text-primary hover:underline font-medium text-xs"
                  >
                    {selectedProspectIds.size === filteredProspects.length ? "Deselect all" : "Select all"} ({selectedProspectIds.size} included)
                  </button>
                  {lastSearchSource && (
                    <>
                      <span className="text-muted-foreground">·</span>
                      <span className="text-muted-foreground capitalize">
                        Source: {lastSearchSource.replaceAll("_", " ")}
                      </span>
                    </>
                  )}
                </div>

                {/* Match Filter Pills */}
                <div className="flex items-center gap-1 rounded-full border border-border/60 bg-muted/30 p-0.5">
                  {MATCH_FILTERS.map(({ value, label }) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={matchPriorityFilter === value}
                      onClick={() => setMatchPriorityFilter(value)}
                      className={`rounded-full px-2.5 py-0.5 text-xs font-medium transition ${
                        matchPriorityFilter === value
                          ? "bg-primary text-primary-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-ink"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {filteredProspects.map((prospect) => {
                  const isSelected = selectedProspectIds.has(prospect.id);
                  const enrichment = (prospect.enrichment || {});
                  const avatarUrl = (enrichment.avatarUrl as string) || null;
                  const score = typeof enrichment.effectivenessScore === "number" ? enrichment.effectivenessScore : null;
                  const reasons = (enrichment.scoreReasons as string[]) || [];
                  const matchReason = (enrichment.matchReason as string) || reasons[0] || null;
                  const summary = (enrichment.summary as string) || (enrichment.headline as string) || null;
                  const news = (enrichment.newsContext as string) || (enrichment.recentNews as string) || null;
                  const signals = Array.isArray(enrichment.signals) ? (enrichment.signals as string[]) : [];
                  const education = (enrichment.education as string) || (enrichment.almaMater as string) || null;

                  return (
                    <div
                      key={prospect.id}
                      onClick={() => toggleProspectSelection(prospect.id)}
                      className={`flex flex-col justify-between rounded-2xl border p-4 text-xs shadow-2xs hover:border-border transition-all gap-3 cursor-pointer ${
                        isSelected
                          ? "border-primary bg-primary/[0.02] ring-1 ring-primary"
                          : "border-border/60 bg-card opacity-70 hover:opacity-100"
                      }`}
                    >
                      <div className="space-y-2.5">
                        <div className="flex items-start gap-3">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => {}}
                            aria-label={`Include ${prospect.fullName}`}
                            className="mt-1 h-3.5 w-3.5 rounded border-border text-primary focus:ring-primary shrink-0"
                          />
                          <ContactAvatar fullName={prospect.fullName} profileImageUrl={avatarUrl} className="shrink-0" />

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="font-semibold text-ink truncate text-sm">{prospect.fullName}</span>
                              {score !== null && (
                                <span
                                  title={reasons.join(" · ") || "Match score"}
                                  className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums border ${
                                    score >= 80
                                      ? "border-success/30 bg-success/10 text-success"
                                      : score >= 60
                                      ? "border-primary/30 bg-primary/10 text-primary"
                                      : "border-border/60 bg-muted/40 text-muted-foreground"
                                  }`}
                                >
                                  <Sparkles className="h-2.5 w-2.5 inline mr-1" />
                                  {score}% match
                                </span>
                              )}
                            </div>
                            {prospect.title && (
                              <p className="text-xs text-ink/80 font-medium truncate mt-0.5">{prospect.title}</p>
                            )}
                            <p className="text-2xs text-muted-foreground truncate">
                              <span className="font-medium text-ink">{prospect.company || "Company not known"}</span>
                              {prospect.location && (
                                <>
                                  <span className="mx-1 text-border">·</span>
                                  <span>{prospect.location}</span>
                                </>
                              )}
                            </p>
                          </div>
                        </div>

                        {/* Bio / Summary context */}
                        {summary && (
                          <p className="text-2xs text-muted-foreground line-clamp-2 leading-relaxed">
                            {summary}
                          </p>
                        )}

                        {/* Match Reason and Growth Signals */}
                        {(matchReason || signals.length > 0 || education) && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            {matchReason && (
                              <span className="rounded-full border border-primary/20 bg-primary/5 px-2 py-0.5 text-3xs font-medium text-primary">
                                {matchReason}
                              </span>
                            )}
                            {education && (
                              <span className="rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 text-3xs font-medium text-muted-foreground inline-flex items-center gap-1">
                                <GraduationCap className="h-2.5 w-2.5 shrink-0" />
                                <span className="truncate">{education}</span>
                              </span>
                            )}
                            {signals.slice(0, 2).map((sig) => (
                              <span key={sig} className="rounded-full border border-border/40 bg-muted/50 px-2 py-0.5 text-3xs text-muted-foreground">
                                {sig}
                              </span>
                            ))}
                          </div>
                        )}

                        {/* Recent News Catalyst */}
                        {news && (
                          <div className="rounded-xl border border-border/60 bg-muted/40 px-2.5 py-1.5 text-2xs font-medium text-muted-foreground flex items-center gap-1.5">
                            <TrendingUp className="h-3 w-3 shrink-0" />
                            <span className="truncate">{news}</span>
                          </div>
                        )}
                      </div>

                      {/* Footer: Details & LinkedIn links */}
                      <div className="flex items-center justify-between pt-2 border-t border-border/40 text-2xs text-muted-foreground" onClick={(e) => e.stopPropagation()}>
                        <span className="truncate max-w-[180px]">
                          {prospect.email ? (
                            <span className="text-ink font-mono text-3xs">{prospect.email}</span>
                          ) : (
                            <span>Public profile</span>
                          )}
                        </span>
                        {prospect.linkedinUrl && (
                          <a
                            href={prospect.linkedinUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-primary hover:underline font-medium shrink-0"
                          >
                            LinkedIn
                            <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <EmptyState art="telescope" artSize={48} description="Choose Search people to see who matches." />
          )}

          <div className="flex justify-between items-center pt-3 border-t border-border/40">
            <Button
              variant="outline"
              onClick={() => setStep(0)}
              disabled={pending}
            >
              <ArrowLeft aria-hidden />
              Back
            </Button>
            <Button
              onClick={() => setStep(2)}
              disabled={pending}
            >
              Next: write the message ({selectedProspectIds.size})
              <ArrowRight aria-hidden />
            </Button>
          </div>
        </section>
      )}

      {/* Step 2: Message */}
      {step === 2 && (
        <section className="space-y-5 panel p-6">
          <div className="border-b border-border/40 pb-2.5">
            <h2 className="text-sm font-semibold text-ink">
              Your message
            </h2>
            <p className="text-xs text-muted-foreground">
              Orbit writes a note to each person from this
            </p>
          </div>

          <div className="space-y-3.5">
            <div className="space-y-1">
              <Label htmlFor="intent" className="text-xs font-medium text-ink">
                What do you want to ask?
              </Label>
              <Textarea
                id="intent"
                value={messageIntent}
                onChange={(e) => setMessageIntent(e.target.value)}
                rows={2}
                placeholder="e.g. Ask for a 15-minute coffee chat about their team and recruiting advice"
                className="text-xs rounded-xl"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label id="tone-step2-label" className="text-xs font-medium text-ink">
                  Tone
                </Label>
                <Select
                  value={tone}
                  onValueChange={(v) => {
                    if (v) setTone(v);
                  }}
                  items={TONE_OPTIONS}
                >
                  <SelectTrigger aria-labelledby="tone-step2-label" className="h-10 w-full rounded-xl border border-input bg-transparent px-3 py-1 text-xs shadow-2xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false} className="p-1 rounded-xl">
                    {TONE_OPTIONS.map((t) => (
                      <SelectItem key={t.value} value={t.value} className="py-1.5 pl-2 rounded-lg text-xs">
                        {t.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <Label id="channel-step2-label" className="text-xs font-medium text-ink">
                  Channel
                </Label>
                <Select
                  value={channel}
                  onValueChange={(v) => {
                    if (v) setChannel(v);
                  }}
                  items={CHANNEL_OPTIONS}
                >
                  <SelectTrigger aria-labelledby="channel-step2-label" className="h-10 w-full rounded-xl border border-input bg-transparent px-3 py-1 text-xs shadow-2xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false} className="p-1 rounded-xl">
                    {CHANNEL_OPTIONS.map((c) => (
                      <SelectItem key={c.value} value={c.value} className="py-1.5 pl-2 rounded-lg text-xs">
                        {c.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-2 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <Label htmlFor="seed" className="text-xs font-medium text-ink">
                  Outline (optional)
                </Label>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setTemplateSeed(
                        "Hi {{name}}, I'm a student interested in {{company}}'s work. If you have 15 minutes, I'd love to ask a couple of quick questions about your team over a virtual coffee chat!"
                      )
                    }
                    className="rounded-full bg-muted/60 px-2.5 py-0.5 text-2xs text-foreground hover:bg-muted font-medium transition-colors"
                  >
                    Coffee chat
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setTemplateSeed(
                        "Hi {{name}}, I'm applying for upcoming internship roles at {{company}} and saw your work on the team. I would be grateful for any advice on the interview process if your schedule allows."
                      )
                    }
                    className="rounded-full bg-muted/60 px-2.5 py-0.5 text-2xs text-foreground hover:bg-muted font-medium transition-colors"
                  >
                    Internship advice
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setTemplateSeed(
                        "Hi {{name}}, I noticed we share an alumni connection! As a student exploring careers in your field, I would love to hear what surprised you most about joining {{company}}."
                      )
                    }
                    className="rounded-full bg-muted/60 px-2.5 py-0.5 text-2xs text-foreground hover:bg-muted font-medium transition-colors"
                  >
                    Alumni connection
                  </button>
                </div>
              </div>

              <Textarea
                id="seed"
                value={templateSeed}
                onChange={(e) => setTemplateSeed(e.target.value)}
                rows={2}
                placeholder="Leave blank and Orbit writes it, or give an outline…"
                className="text-xs rounded-xl"
              />

              {/* Variable Tokens Toolbar */}
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span className="text-2xs text-muted-foreground mr-1">Insert:</span>
                {[
                  { token: "{{name}}", label: "First name" },
                  { token: "{{company}}", label: "Company" },
                  { token: "{{title}}", label: "Job title" },
                  { token: "{{newsContext}}", label: "Recent news" },
                  { token: "{{matchReason}}", label: "Match reason" },
                ].map((v) => (
                  <button
                    key={v.token}
                    type="button"
                    onClick={() => insertVariable(v.token)}
                    className="rounded-full border border-border/70 bg-muted/40 px-2 py-0.5 text-3xs font-mono text-ink/80 hover:bg-muted hover:text-ink transition"
                    title={`Insert ${v.token}`}
                  >
                    +{v.token}
                  </button>
                ))}
              </div>
            </div>

            {/* An example of what a draft opens with. An unknown role or company reads as a blank to fill. */}
            <div className="space-y-2 rounded-xl border border-primary/20 bg-primary/5 p-4 text-xs">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-semibold text-ink">
                  <Sparkles className="size-3.5 text-primary" aria-hidden />
                  Example draft
                </span>
                {example && <span className="text-2xs text-muted-foreground">For {example.fullName}</span>}
              </div>
              <div className="space-y-1.5 rounded-xl border border-border/60 bg-card p-3 leading-relaxed text-ink">
                <p>
                  Hi <Filled>{example?.fullName.split(" ")[0] || "first name"}</Filled>,
                </p>
                <p>
                  I saw your work as <Filled>{example?.title || "their role"}</Filled> at{" "}
                  <Filled>{example?.company || "their company"}</Filled>.
                </p>
                <p>{messageIntent.trim() || "Your ask goes here."}</p>
              </div>
            </div>
          </div>

          <div className="flex justify-between items-center pt-3 border-t border-border/40">
            <Button
              variant="outline"
              onClick={() => setStep(1)}
              disabled={pending}
            >
              <ArrowLeft aria-hidden />
              Back
            </Button>
            <Button
              onClick={handleMessageNext}
              disabled={pending || !messageIntent.trim()}
            >
              {pending ? "Writing drafts…" : "Write drafts"}
              <Sparkles aria-hidden />
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
