/**
 * Quick-add: parse, then commit.
 *
 * Capture friction is what kills trackers, so this route has one job and one
 * promise. The job: turn a line of plain language into a filled form. The promise:
 * **it never writes on a parse.** `action: 'parse'` is read-only and always answers
 * 200 with a draft — model down, key missing, quota spent, JSON mangled, it makes no
 * difference, you get a form. Writing happens only on an explicit `action: 'commit'`
 * of a draft a human has looked at.
 *
 * Both actions are admin-gated. Parsing is gated too, not because a draft is secret
 * but because an ungated parse endpoint is a free model-quota tap for anyone with
 * the URL.
 */

import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { v4 as uuid } from 'uuid';

import { notifyClaudeParseFailure } from '@/lib/career/alerts';
import { adminOnly } from '@/lib/career/auth';
import { askClaudeCli, claudeCliAvailable, isCliMissing } from '@/lib/career/claudeCli';
import { db } from '@/lib/db';
import { goals, milestones, tasks, wins } from '@/lib/db/schema';
import { COMPETENCY_SEED } from '@/lib/career/types';
import { currentHorizonValue, toIsoDate } from '@/lib/career/horizon';
import {
  coerceDraft,
  draftBlocker,
  fallbackDraft,
  type QuickAddDraft,
} from '@/app/career/_components/QuickAdd/draft';
import { coercePlan, normaliseNote, type GeneratedPlan } from '@/app/career/_components/GoalDetail/plan';
import { planRows } from '@/lib/career/writePlan';
import {
  coerceSources,
  suggestContext,
  suggestSystemPrompt,
  suggestUserPrompt,
} from '@/app/career/_components/QuickAdd/suggest';
import { getAttachableGoals } from '@/app/career/_queries';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_TEXT = 400;

/* --------------------------------------------------------------- the parser */

/**
 * The two providers the repo already has keys for, in the order `_ai/provider.ts`
 * tries them, and for the same reason: Gemini's free tier is measured in hundreds of
 * thousands of tokens a minute against Groq's twelve thousand.
 *
 * This is a plain non-streaming call rather than `streamCompletion`, because that
 * function hard-codes the portfolio's system prompt through `buildSystemPrompt`, and
 * its `PromptSurface` union lives in a file this agent does not own. The endpoints,
 * the env var names and the ordering are the same; only the prompt differs.
 */
const PROVIDERS = [
  {
    name: 'gemini',
    envKey: 'GEMINI_AI_API_KEY',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    model: () => process.env.GEMINI_MODEL || 'gemini-flash-latest',
  },
  {
    name: 'groq',
    envKey: 'GROQ_API_KEY',
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
    model: () => process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
  },
] as const;

/**
 * Claude is tried before the two above. It is a better parser for this job — the
 * task is mostly judgement (is this a win or a goal? is there really a why-line in
 * there, or am I inventing one?) rather than extraction — and the other two stay
 * underneath it on purpose.
 *
 * It is reached through the local Claude Code CLI rather than the HTTP API — see
 * `lib/career/claudeCli.ts` for why the subscription token cannot call `/v1/messages`
 * from this app at all. The practical consequence: **Claude parses on a laptop,
 * Gemini parses in production**, because there is no `claude` binary on Vercel.
 *
 * That is a tolerable split here and only here. Quick-add's promise is that a form
 * always opens, and the chain below keeps it whatever happens above. The plan
 * generator has no such chain and simply says so when the CLI is absent.
 */
const CLAUDE = { model: 'claude-sonnet-5' } as const;

/**
 * A wrong guess costs one field. A slow guess costs the whole point of quick-add.
 *
 * Twenty rather than twelve: the Claude leg is now a process spawn rather than an
 * HTTP call, and a cold `claude` takes about six or seven seconds before it has
 * said anything. The budget has to cover that *and* the fall-through to Gemini
 * underneath it, or the fallback never gets its turn. The box opens immediately
 * regardless — this is the wait before the fields fill in, not before anything
 * appears.
 */
const PARSE_TIMEOUT_MS = 20_000;

/**
 * Suggesting is a different animal from parsing and gets its own budget.
 *
 * A search is two round trips to the model with a web fetch between them, and it
 * is opt-in: nobody is waiting on this to capture anything, because the form is
 * already on the screen and already saveable. Ninety seconds was tuned for a
 * single answer; a searched plan wants twice that before it is worth giving up.
 */
const SUGGEST_TIMEOUT_MS = 150_000;

/** A search, a read, an answer — and headroom for a second search. */
const SUGGEST_MAX_TURNS = 6;

/**
 * Why a suggestion did not happen, in words. Every one of these is recoverable by
 * doing nothing: the form underneath is filled in and the goal still saves.
 */
function describeSuggestFailure(error: unknown): [code: string, message: string] {
  if (isCliMissing(error)) {
    return [
      'cli_missing',
      'Suggestions run through the Claude Code CLI, which only exists on the machine ' +
        'you develop on — not on this deployment.',
    ];
  }
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return ['timed_out', 'Claude took too long looking this up. Save the goal and try from its page.'];
  }
  return ['model_failed', 'Claude could not draft a plan just now. The goal still saves without one.'];
}

function systemPrompt(today: string): string {
  const competencyList = COMPETENCY_SEED.map((c) => `${c.id} (${c.name})`).join(', ');

  return [
    'You turn one line of plain language from a career ledger into a JSON object.',
    'Reply with the JSON object and nothing else. No prose, no code fences.',
    '',
    'Fields:',
    '  kind: "goal" | "win" | "milestone" | "task"',
    '    - "win" for something that already happened and was not planned.',
    '    - "goal" for something being aimed at.',
    '    - "milestone" or "task" only when the text clearly names an existing goal.',
    '  title: string, phrased as an outcome, no leading "Done:" or "Learn".',
    `  competencyId: one of ${competencyList}`,
    '  why: string, only if the text gives a reason. Otherwise "".',
    '  goalKind: "skill" | "certification" | "domain" | "role" | "project"',
    '  goalStatus: "active" | "backlog". Use "backlog" when the text says backlog, later or someday.',
    '  horizonType: "none" | "monthly" | "quarterly" | "yearly" | "custom"',
    '  horizonValue: "2026-09" for monthly, "2026-Q3" for quarterly, "2026" for yearly.',
    '    MUST be null when horizonType is "none" or "custom".',
    '  customStart, customEnd, targetDate, happenedOn: "YYYY-MM-DD" or null.',
    '  estHours: number or null. cost: number or null (dollars, no symbol).',
    '  impactNote: for a win, the number where one exists. Otherwise "".',
    '  evidenceUrl: a URL if one appears in the text, otherwise "".',
    '  effort: "S" | "M" | "L". Default "M".',
    '',
    `Today is ${today}. Prefer horizonType "none" when the text names no period —`,
    'a goal with no deadline is normal and is never judged on pace.',
    'Never invent a why-line, a number or a date that is not in the text.',
  ].join('\n');
}

function extractJson(raw: string): unknown {
  const withoutFence = raw.replace(/```(?:json)?/gi, '').trim();
  const start = withoutFence.indexOf('{');
  const end = withoutFence.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(withoutFence.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * Claude, one shot, through the local Claude Code CLI. Returns null on any failure
 * so the caller falls through to the OpenAI-shaped providers below.
 *
 * On a deployed build there is no `claude` binary, so this always returns null and
 * Gemini does the parsing — which is exactly what the provider chain underneath is
 * for, and why quick-add can afford this path when the plan route cannot.
 */
async function askClaude(text: string, today: string, signal: AbortSignal): Promise<unknown> {
  const result = await askClaudeCli({
    model: CLAUDE.model,
    system: systemPrompt(today),
    prompt: text,
    signal,
  });

  return extractJson(result);
}

/** One provider, one shot. Returns null on any failure — the caller falls through. */
async function askProvider(
  provider: (typeof PROVIDERS)[number],
  text: string,
  today: string,
  signal: AbortSignal,
): Promise<unknown> {
  const response = await fetch(provider.endpoint, {
    method: 'POST',
    signal,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${process.env[provider.envKey]}`,
    },
    body: JSON.stringify({
      model: provider.model(),
      // Gemini's flash models spend part of this budget on hidden reasoning that
      // never reaches the response, so a tight cap truncates the JSON mid-object.
      max_tokens: 1200,
      temperature: 0,
      messages: [
        { role: 'system', content: systemPrompt(today) },
        { role: 'user', content: text },
      ],
    }),
  });

  if (!response.ok) return null;
  const body = (await response.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const content = body.choices?.[0]?.message?.content;
  return typeof content === 'string' ? extractJson(content) : null;
}

/**
 * Always resolves. `parsed: false` means the form opened from the text alone, which
 * is a normal outcome and not an error worth showing anyone.
 */
async function parse(text: string, today: string): Promise<{ draft: QuickAddDraft; parsed: boolean }> {
  const fallback = fallbackDraft(text, today);
  // No env var says whether `claude` is on PATH, so the CLI is always attempted —
  // when it is absent the spawn fails with ENOENT immediately, which costs nothing
  // and is the deployed case. The old `isProviderConfigured()` early-return went
  // with it: there is no longer anything knowable up front to short-circuit on, and
  // the provider loop below already skips any provider whose key is unset, so a
  // deployment with no keys at all still lands on the fallback draft.

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PARSE_TIMEOUT_MS);

  /** A parse that produced no title is not a parse. Keep the typed text. */
  const accept = (raw: unknown) => {
    const draft = coerceDraft(raw, today);
    if (!draft.title.trim()) draft.title = fallback.title;
    return { draft, parsed: true as const };
  };

  try {
    try {
      const raw = await askClaude(text, today, controller.signal);
      if (raw) return accept(raw);
    } catch (error) {
      // A missing binary is the expected state of every deployed build, not an
      // incident. Alerting on it would mean an email about Vercel being Vercel,
      // on a throttle, forever — so it drops to Gemini in silence.
      if (!controller.signal.aborted && !isCliMissing(error)) {
        console.error('career/quick-add: claude parse failed', error);
        // `after` runs once the response has been sent, so the owner's alert
        // costs the person typing nothing. The alert is throttled internally;
        // calling it on every failure is the intended usage.
        after(() => notifyClaudeParseFailure(error));
      }
    }

    for (const provider of PROVIDERS) {
      if (!process.env[provider.envKey]) continue;
      try {
        const raw = await askProvider(provider, text, today, controller.signal);
        if (!raw) continue;
        return accept(raw);
      } catch (error) {
        if (controller.signal.aborted) break;
        console.error(`career/quick-add: ${provider.name} parse failed`, error);
      }
    }
  } finally {
    clearTimeout(timeout);
  }

  return { draft: fallback, parsed: false };
}

/* --------------------------------------------------------------- the writer */

async function commit(
  draft: QuickAddDraft,
  plan: GeneratedPlan,
): Promise<{ kind: string; id: string; milestones: number; tasks: number }> {
  const id = uuid();
  const now = new Date();

  if (draft.kind === 'win') {
    await db.insert(wins).values({
      id,
      title: draft.title,
      happenedOn: draft.happenedOn,
      competencyId: draft.competencyId,
      impactNote: draft.impactNote,
      evidenceUrl: draft.evidenceUrl || null,
      createdAt: now,
      updatedAt: now,
    });
    return { kind: 'win', id, milestones: 0, tasks: 0 };
  }

  if (draft.kind === 'goal') {
    const goalInsert = db.insert(goals).values({
      id,
      title: draft.title,
      why: draft.why,
      horizonType: draft.horizonType,
      // The schema's CHECK insists these agree. `coerceDraft` already nulls the
      // value for none/custom; this fills the other direction, so picking
      // "quarterly" and leaving the period blank lands on the current quarter
      // rather than on a constraint violation.
      horizonValue:
        draft.horizonType === 'none' || draft.horizonType === 'custom'
          ? null
          : (draft.horizonValue ?? currentHorizonValue(draft.horizonType, now)),
      customStart: draft.horizonType === 'custom' ? draft.customStart : null,
      customEnd: draft.horizonType === 'custom' ? draft.customEnd : null,
      kind: draft.goalKind,
      status: draft.goalStatus,
      competencyId: draft.competencyId,
      // Entering Active is what sets the start date; a backlog goal has not started.
      startedOn: draft.goalStatus === 'active' ? toIsoDate(now) : null,
      estHours: draft.estHours,
      cost: draft.cost,
      createdAt: now,
      updatedAt: now,
    });

    // The plan the person actually ticked, in the same batch as the goal it hangs
    // off. One press of Save writes the goal and its plan or neither: a batch is
    // one transaction, so a failing milestone insert takes the goal down with it
    // and pressing Save again cannot leave a second copy of the goal behind.
    //
    // Still ordered goal-first inside the batch — milestones with no goal are not
    // rows this schema can hold — and a brand-new goal has no milestones to
    // append to, so the plan starts at sortOrder 0 with no SELECT to find that out.
    const rows = planRows(id, draft.competencyId, plan, 0);

    if (rows.milestones.length === 0) {
      await goalInsert;
    } else if (rows.tasks.length === 0) {
      await db.batch([goalInsert, db.insert(milestones).values(rows.milestones)]);
    } else {
      await db.batch([
        goalInsert,
        db.insert(milestones).values(rows.milestones),
        db.insert(tasks).values(rows.tasks),
      ]);
    }

    // What `writePlan` does for its own caller; the goal path used to inherit it.
    if (rows.milestones.length > 0) revalidatePath('/career', 'layout');

    return { kind: 'goal', id, milestones: rows.milestones.length, tasks: rows.tasks.length };
  }

  // Milestone and task both hang off a goal that must already exist.
  const goalId = draft.goalId as string;
  const parent = await db.select().from(goals).where(eq(goals.id, goalId)).limit(1);
  if (parent.length === 0) throw new Error('That goal no longer exists.');

  if (draft.kind === 'milestone') {
    const siblings = await db.select().from(milestones).where(eq(milestones.goalId, goalId));
    const sortOrder = siblings.reduce((max, m) => Math.max(max, m.sortOrder), 0) + 1;

    await db.insert(milestones).values({
      id,
      goalId,
      title: draft.title,
      sortOrder,
      // Always todo. A milestone cannot be born done — done needs evidence, and
      // evidence is the one thing worth asking for.
      status: 'todo',
      competencyId: draft.competencyId || parent[0].competencyId,
      evidenceUrl: draft.evidenceUrl || null,
      evidenceNote: draft.evidenceNote || null,
      targetDate: draft.targetDate,
      createdAt: now,
      updatedAt: now,
    });
    return { kind: 'milestone', id, milestones: 0, tasks: 0 };
  }

  await db.insert(tasks).values({
    id,
    goalId,
    milestoneId: null,
    title: draft.title,
    status: 'todo',
    effort: draft.effort,
    createdAt: now,
    updatedAt: now,
  });
  return { kind: 'task', id, milestones: 0, tasks: 0 };
}

/* ------------------------------------------------------------------- routes */

/** The goal picker's options, and whether suggestions can be offered at all. */
export async function GET() {
  const denied = await adminOnly();
  if (denied) return denied;

  try {
    // Both in parallel: the probe is a spawn, and there is no reason for the
    // goal list to wait behind it.
    const [goals, suggest] = await Promise.all([getAttachableGoals(), claudeCliAvailable()]);
    return Response.json({ ok: true, goals, suggest });
  } catch (error) {
    console.error('career/quick-add: goal list failed', error);
    return Response.json({ ok: false, error: 'unavailable' }, { status: 503 });
  }
}

export async function POST(request: Request) {
  const denied = await adminOnly();
  if (denied) return denied;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, error: 'bad request' }, { status: 400 });
  }

  const input = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const today = toIsoDate(new Date());

  if (input.action === 'parse') {
    const text = typeof input.text === 'string' ? input.text.trim().slice(0, MAX_TEXT) : '';
    if (!text) return Response.json({ ok: false, error: 'nothing to parse' }, { status: 400 });

    const { draft, parsed } = await parse(text, today);
    return Response.json({ ok: true, draft, parsed });
  }

  if (input.action === 'suggest') {
    // The draft is re-coerced like every other client payload, then asked whether
    // it is even the sort of thing that gets suggestions.
    const context = suggestContext(coerceDraft(input.draft, today));
    if (!context) {
      return Response.json(
        {
          ok: false,
          error: 'not_suggestable',
          message: 'Suggestions are only offered for a goal that has a title.',
        },
        { status: 400 },
      );
    }

    const note = typeof input.note === 'string' ? normaliseNote(input.note) : '';

    try {
      const text = await askClaudeCli({
        model: CLAUDE.model,
        system: suggestSystemPrompt(),
        prompt: suggestUserPrompt(context, note),
        // The one place in this app that grants a tool. See lib/career/claudeCli.ts.
        tools: ['WebSearch'],
        maxTurns: SUGGEST_MAX_TURNS,
        timeoutMs: SUGGEST_TIMEOUT_MS,
      });

      // One parse, two readings of it: the plan, and the links it says it opened.
      // Both are coerced — this is the trust boundary, even though nothing here
      // writes, because both go straight to a screen.
      const raw = extractJson(text);
      return Response.json({ ok: true, plan: coercePlan(raw), sources: coerceSources(raw) });
    } catch (error) {
      console.error('career/quick-add: suggest failed', error);

      // Same reasoning as the parse path: a missing binary is every deployed
      // build, not an incident, so it never raises an alert.
      if (!isCliMissing(error)) after(() => notifyClaudeParseFailure(error));

      const [code, message] = describeSuggestFailure(error);
      return Response.json({ ok: false, error: code, message }, { status: 503 });
    }
  }

  if (input.action === 'commit') {
    // Re-coerced server-side: the client's draft is a suggestion, never trusted.
    const draft = coerceDraft(input.draft, today);
    const blocker = draftBlocker(draft);
    if (blocker) return Response.json({ ok: false, error: blocker }, { status: 400 });

    // Coerced exactly like the draft beside it, and for the same reason: this has
    // been through an editing panel in a browser and is a suggestion, not a fact.
    // A plan sent with anything other than a goal is dropped rather than refused —
    // the capture is what matters, and there is nowhere to put milestones.
    const plan = draft.kind === 'goal' ? coercePlan(input.plan) : { milestones: [] };

    try {
      const result = await commit(draft, plan);
      return Response.json({ ok: true, ...result });
    } catch (error) {
      console.error('career/quick-add: commit failed', error);
      const message =
        error instanceof Error && error.message === 'That goal no longer exists.'
          ? error.message
          : 'That could not be saved.';
      return Response.json({ ok: false, error: message }, { status: 500 });
    }
  }

  return Response.json({ ok: false, error: 'unknown action' }, { status: 400 });
}
