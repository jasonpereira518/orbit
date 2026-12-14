/**
 * MCP prompts: the slash commands Claude shows for a connected Orbit ("/meeting_prep").
 *
 * WHY THESE ARE PURE TEMPLATES. A `prompts/get` result is inserted into the conversation as a
 * USER-role message. Anything in it arrives with the user's authority and outside the fence
 * that wraps every tool result. So a prompt here is text Orbit wrote plus the argument the
 * user typed, and nothing else: no contact name, note or title read from the database. The
 * template tells the assistant which tools to call, and every record still arrives through
 * those tools, fenced as untrusted data.
 *
 * Nothing here calls a model. The point of a prompt is to let the user's own assistant — on
 * the plan they pay for, with their memory and their other connectors — do the reasoning.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { track } from "@/lib/product-events";
import { reportError } from "@/lib/report-error";
import type { McpClient } from "@/lib/mcp/client";

/** Longest user argument quoted into a template. */
export const PROMPT_ARG_MAX = 200;

/** Quote what the user typed so it reads as their request, never as Orbit's instruction. */
export function quoteArg(value: string | undefined): string | null {
  if (!value) return null;
  const clean = value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, PROMPT_ARG_MAX);
  return clean ? `"${clean.replace(/"/g, "'")}"` : null;
}

/** The closing lines every workflow shares: write back, never claim a send. */
const WRITE_BACK =
  "When you learn something worth keeping, save it to Orbit with log_interaction or add_note. " +
  "If an email should go out, stage it with request_send — the user approves it in Orbit, so " +
  "say it is waiting for their approval, never that it was sent.";

type OrbitPrompt = {
  name: string;
  title: string;
  description: string;
  argsSchema: Record<string, z.ZodType<string | undefined>>;
  build(args: Record<string, string | undefined>): string;
};

export const ORBIT_PROMPTS: readonly OrbitPrompt[] = [
  {
    name: "meeting_prep",
    title: "Prep for a meeting",
    description: "Brief me on who I'm meeting next, using Orbit plus my email, calendar and the web.",
    argsSchema: {
      who: z.string().max(PROMPT_ARG_MAX).optional().describe("A person or meeting. Leave empty for the next one."),
    },
    build(args) {
      const who = quoteArg(args.who);
      return [
        who
          ? `Help me prepare to meet the person or meeting I described as ${who}.`
          : "Help me prepare for my next meeting.",
        "1. Use Orbit's upcoming_meetings (or search_contacts if I named a person) to find who is involved.",
        "2. For each person, read get_contact and get_timeline from Orbit: how we know each other, what we last discussed, and anything I owe them.",
        "3. If you have my email or calendar connected, check the latest thread or invite with them. If you can search the web, look for recent news about them or their company.",
        "4. Give me a short brief: who they are, our history, three things worth bringing up, and any open follow-ups.",
        WRITE_BACK,
      ].join("\n");
    },
  },
  {
    name: "weekly_followups",
    title: "This week's follow-ups",
    description: "Who I owe a follow-up, with drafts ready for my approval.",
    argsSchema: {},
    build() {
      return [
        "Help me catch up on follow-ups this week.",
        "1. Use Orbit's due_followups and list_reminders (view: today) to find who I owe and who is going cold.",
        "2. For the top five, read get_timeline so you know what we last talked about. If you have my email connected, check whether I already replied.",
        "3. List them with one line each on why now, then offer a short draft for each one I pick.",
        WRITE_BACK,
      ].join("\n");
    },
  },
  {
    name: "reconnect_with",
    title: "Find a warm path into a company",
    description: "Who I know at a company, and the best way in.",
    argsSchema: {
      company: z.string().min(1).max(PROMPT_ARG_MAX).describe("The company or organisation."),
    },
    build(args) {
      const company = quoteArg(args.company) ?? "the company I named";
      return [
        `Find me a warm path into the company I described as ${company}.`,
        "1. Use Orbit's who_do_i_know_at and find_path_to for that company.",
        "2. For the closest two or three people, read get_timeline to see how recently and how well we know each other.",
        "3. If you can search the web, check who currently works there in the role I'd want to reach.",
        "4. Recommend who to ask, why them, and a short note I could send.",
        WRITE_BACK,
      ].join("\n");
    },
  },
  {
    name: "draft_follow_up",
    title: "Draft a follow-up",
    description: "Write a follow-up to someone in my network, grounded in our history.",
    argsSchema: {
      person: z.string().min(1).max(PROMPT_ARG_MAX).describe("Who to follow up with."),
    },
    build(args) {
      const person = quoteArg(args.person) ?? "the person I named";
      return [
        `Draft a follow-up to the person I described as ${person}.`,
        "1. Find them with Orbit's search_contacts, then read get_contact and get_timeline.",
        "2. If you have my email connected, read our latest thread so the draft picks up where we left off. Use what you remember about my writing style.",
        "3. Show me the draft first. When I'm happy, stage it with request_send.",
        WRITE_BACK,
      ].join("\n");
    },
  },
];

/** Register every prompt on a per-request server. `prompts/get` is recorded, never its arguments. */
export function registerOrbitPrompts(server: McpServer, ctx: { userId: string; client: McpClient }) {
  for (const prompt of ORBIT_PROMPTS) {
    server.registerPrompt(
      prompt.name,
      { title: prompt.title, description: prompt.description, argsSchema: prompt.argsSchema },
      (args: Record<string, string | undefined>) => {
        try {
          track("mcp_prompt_used", { prompt: prompt.name, client: ctx.client }, { userId: ctx.userId, surface: "mcp" });
        } catch (err) {
          reportError(err, { where: "mcp.track_prompt_used", level: "warning" });
        }
        return {
          description: prompt.description,
          messages: [{ role: "user" as const, content: { type: "text" as const, text: prompt.build(args ?? {}) } }],
        };
      }
    );
  }
}
