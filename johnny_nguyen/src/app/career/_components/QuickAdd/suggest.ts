/**
 * Everything quick-add's suggestion step needs that is not IO.
 *
 * Pure on purpose, like `plan.ts` beside it: no database, no `node:` imports, no
 * React, so `scripts/check-career-suggest.ts` can import it directly. The route
 * supplies the model call; this file decides what is eligible, what is asked, and
 * what is allowed back.
 */

import { horizonLabel } from '@/lib/career/horizon';
import type { QuickAddDraft } from './draft';

export const SUGGEST_LIMITS = {
  /** Footnote, not a bibliography. */
  sources: 6,
  /** Characters of a source's link text. */
  sourceTitleMax: 120,
} as const;

/** A link the model says it actually opened. Shown under the rows, never stored. */
export type PlanSource = {
  title: string;
  url: string;
};

/** The goal as the prompt sees it. Built from a draft, because no row exists yet. */
export type SuggestContext = {
  title: string;
  why: string;
  kind: string;
  competencyId: string;
  horizon: string;
};

/**
 * The draft as prompt context, or null when suggestions do not apply.
 *
 * Goals only. A milestone draft already belongs to a goal that has a plan and a
 * Break-this-down button of its own, and a task is a single line with nothing
 * underneath it — offering to decompose either is offering a worse version of
 * something that already exists.
 */
export function suggestContext(draft: QuickAddDraft): SuggestContext | null {
  if (draft.kind !== 'goal') return null;

  const title = draft.title.trim();
  if (!title) return null;

  return {
    title,
    why: draft.why.trim(),
    kind: draft.goalKind,
    competencyId: draft.competencyId,
    // A label rather than the four raw columns: "Q4 2026" is what a person would
    // say, and the model plans against a deadline it can read.
    horizon: horizonLabel(draft),
  };
}

/**
 * The rules, plus the one thing that makes this different from the goal page's
 * generator: it may search, and it is told what searching is *for*.
 */
export function suggestSystemPrompt(): string {
  return [
    'You break a career goal into milestones, and each milestone into a few tasks.',
    'You have web search. Use it before answering.',
    'Reply with one JSON object and nothing else. No prose, no code fences.',
    '',
    'Shape:',
    '  { "milestones": [ { "title": string, "tasks": [ { "title": string, "effort": "S"|"M"|"L" } ] } ],',
    '    "sources": [ { "title": string, "url": string } ] }',
    '',
    'What search is for:',
    '  - Current specifics. The real name and current version of a certification,',
    '    the actual title of a course or a book, the documentation that exists now.',
    '  - Prefer a named, dated, checkable thing over advice you could have written',
    '    without looking. "Pass SAA-C03" beats "study for the AWS exam".',
    '  - If searching turns up nothing better than what you already knew, say so by',
    '    returning an empty "sources" array. Never cite a page you did not open.',
    '',
    'Rules for the plan:',
    '  - 3 to 5 milestones. Each one a checkpoint worth telling someone about —',
    '    something with a visible result, not a phase of work like "research".',
    '  - 2 to 4 tasks per milestone. A task is one sitting to a week of work.',
    '  - Order the milestones so each one is possible once the one before it is done.',
    '  - Titles under 60 characters, phrased as outcomes, in plain words.',
    '    Good: "Ship the API to staging". Bad: "Phase 2: Implementation & Deployment".',
    '  - No leading numbers, no "Milestone 1:", no trailing full stops.',
    '  - effort: "S" a sitting, "M" a few days, "L" a week or more. Default "M".',
    '  - No dates anywhere. Never invent a deadline.',
    '',
    'This goal is being captured right now and has nothing under it yet, so plan it',
    'from the start. Returning {"milestones": []} is valid if the goal is too vague',
    'to break down honestly.',
  ].join('\n');
}

/** The goal itself, and the person's own steer if they wrote one. */
export function suggestUserPrompt(context: SuggestContext, note: string): string {
  const lines = [
    `Goal: ${context.title}`,
    `Why: ${context.why || '(not given)'}`,
    `Kind: ${context.kind}`,
    `Horizon: ${context.horizon}`,
  ];

  if (note) {
    lines.push('', 'What I want from this plan, in my own words:');
    for (const line of note.split('\n')) lines.push(`  ${line}`);
  }

  return lines.join('\n');
}

/**
 * The `sources` array, cleaned.
 *
 * A model with a search tool is not thereby truthful, and the one failure that
 * matters here is a confident citation of something it never opened. So anything
 * that is not an absolute http(s) URL is dropped rather than shown — an entry
 * reading "internal knowledge" is exactly the entry a person would trust.
 */
export function coerceSources(raw: unknown): PlanSource[] {
  const list =
    typeof raw === 'object' && raw !== null && Array.isArray((raw as Record<string, unknown>).sources)
      ? ((raw as Record<string, unknown>).sources as unknown[])
      : [];

  const out: PlanSource[] = [];
  const seen = new Set<string>();

  for (const entry of list) {
    if (out.length >= SUGGEST_LIMITS.sources) break;
    if (typeof entry !== 'object' || entry === null) continue;

    const item = entry as Record<string, unknown>;
    const url = typeof item.url === 'string' ? item.url.trim() : '';
    if (!/^https?:\/\/\S+$/i.test(url)) continue;
    if (seen.has(url)) continue;
    seen.add(url);

    const title =
      typeof item.title === 'string'
        ? item.title.replace(/\s+/g, ' ').trim().slice(0, SUGGEST_LIMITS.sourceTitleMax)
        : '';

    out.push({ title: title || url, url });
  }

  return out;
}
