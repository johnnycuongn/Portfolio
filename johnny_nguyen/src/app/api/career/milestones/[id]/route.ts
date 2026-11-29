import { and, eq, inArray, ne } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';

import { db } from '@/lib/db';
import { milestones, tasks, type Milestone, type Task } from '@/lib/db/schema';
import { adminOnly } from '@/lib/career/auth';
import { isCompetencyId, isItemStatus } from '@/lib/career/types';
import { parseIsoDate, toIsoDate } from '@/lib/career/horizon';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * One milestone — read (public) and patch (admin).
 *
 * Two spec rules live here and nowhere else:
 *
 *   1. "A milestone cannot be marked done with both evidence fields empty."
 *      The database enforces it with a CHECK; this route enforces it first so
 *      the answer is a readable 422 instead of a constraint violation.
 *   2. "A milestone can also be marked done directly, which completes its
 *      remaining tasks." That cascade happens server-side, and every task it
 *      touches comes back in the undo steps, so one click of Undo puts the
 *      whole thing back — not just the milestone row.
 *
 * Archiving and deleting, and why they are two different things:
 *
 *   - `archivedAt` puts a row out of sight without destroying it. It is a date
 *     column, not a status, so an archived milestone is still `done` and still
 *     holds the evidence that made it done. Every read that feeds a screen
 *     filters `archived_at is null`; the row itself never goes anywhere.
 *   - DELETE removes it, and is refused once the milestone has been reached,
 *     because its evidence is what the record is made of. Reopen it first, or
 *     archive it. Deleting one does NOT delete its tasks:
 *     `tasks.milestone_id` is ON DELETE SET NULL, so they come back up a level
 *     and belong to the goal itself.
 */

/* --- route preamble: duplicated across the career routes, see goals/route.ts --- */

type Body = Record<string, unknown>;

const has = (body: Body, key: string) => Object.prototype.hasOwnProperty.call(body, key);

class FieldError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly field?: string,
  ) {
    super(message);
  }
}

function fail(status: number, error: string, message: string, field?: string): Response {
  return Response.json({ ok: false, error, message, ...(field ? { field } : {}) }, { status });
}

function caught(error: unknown, where: string): Response {
  if (error instanceof FieldError) {
    return fail(error.status, error.code, error.message, error.field);
  }
  console.error(where, error);
  return fail(500, 'server_error', 'The write did not go through. Nothing was changed.');
}

async function readBody(request: Request): Promise<Body> {
  try {
    const value: unknown = await request.json();
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Body;
  } catch {
    /* fall through */
  }
  throw new FieldError(400, 'invalid_body', 'Expected a JSON object.');
}

function optText(body: Body, key: string, max = 2000): string | null | undefined {
  if (!has(body, key)) return undefined;
  const value = body[key];
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new FieldError(400, 'invalid_field', `${key} must be a string or null.`, key);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) {
    throw new FieldError(400, 'invalid_field', `${key} is longer than ${max} characters.`, key);
  }
  return trimmed.length > 0 ? trimmed : null;
}

function optIso(body: Body, key: string): string | null | undefined {
  const value = optText(body, key, 10);
  if (value === undefined || value === null) return value;
  if (!parseIsoDate(value)) {
    throw new FieldError(400, 'invalid_field', `${key} must be a date as YYYY-MM-DD.`, key);
  }
  return value;
}

function optOneOf<T extends string>(
  body: Body,
  key: string,
  guard: (v: unknown) => v is T,
): T | undefined {
  if (!has(body, key)) return undefined;
  const value = body[key];
  if (!guard(value)) {
    throw new FieldError(400, 'invalid_field', `${String(value)} is not a valid ${key}.`, key);
  }
  return value;
}

function today(body: Body): string {
  return optIso(body, 'today') ?? toIsoDate(new Date());
}

function revalidateCareer(): void {
  revalidatePath('/career', 'layout');
}

/* ----------------------------------------------------------------------- undo */

type UndoStep = { method: 'PATCH'; path: string; body: Record<string, unknown> };

function undoFor(
  path: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  keys: readonly string[],
): UndoStep | null {
  const body: Record<string, unknown> = {};
  for (const key of keys) {
    if (!Object.is(before[key] ?? null, after[key] ?? null)) body[key] = before[key] ?? null;
  }
  return Object.keys(body).length > 0 ? { method: 'PATCH', path, body } : null;
}

const MILESTONE_COLUMNS = [
  'title',
  'archivedAt',
  'sortOrder',
  'status',
  'competencyId',
  'evidenceUrl',
  'evidenceNote',
  'targetDate',
  'completedAt',
] as const;

const TASK_COLUMNS = ['status', 'completedAt', 'startedOn'] as const;

/* ---------------------------------------------------------------------- GET */

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { id } = await context.params;
    const [milestone] = await db.select().from(milestones).where(eq(milestones.id, id)).limit(1);
    if (!milestone) return fail(404, 'not_found', 'No milestone with that id.');
    return Response.json({ ok: true, milestone });
  } catch (error) {
    return caught(error, 'api/career/milestones/[id] GET');
  }
}

/* -------------------------------------------------------------------- PATCH */

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const denied = await adminOnly();
  if (denied) return denied;

  try {
    const { id } = await context.params;
    const body = await readBody(request);
    const stamp = today(body);

    const [before] = await db.select().from(milestones).where(eq(milestones.id, id)).limit(1);
    if (!before) return fail(404, 'not_found', 'No milestone with that id.');

    const patch: Partial<Milestone> = {};

    if (has(body, 'title')) {
      const title = optText(body, 'title', 300);
      if (!title) throw new FieldError(400, 'invalid_field', 'A milestone needs a title.', 'title');
      patch.title = title;
    }
    if (has(body, 'sortOrder')) {
      const value = body['sortOrder'];
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new FieldError(400, 'invalid_field', 'sortOrder must be a number.', 'sortOrder');
      }
      patch.sortOrder = Math.trunc(value);
    }
    const competencyId = optOneOf(body, 'competencyId', isCompetencyId);
    if (competencyId) patch.competencyId = competencyId;

    if (has(body, 'evidenceUrl')) patch.evidenceUrl = optText(body, 'evidenceUrl', 1000) ?? null;
    if (has(body, 'evidenceNote')) patch.evidenceNote = optText(body, 'evidenceNote', 2000) ?? null;
    if (has(body, 'targetDate')) patch.targetDate = optIso(body, 'targetDate') ?? null;
    // Orthogonal to status on purpose: archiving a reached milestone leaves it
    // done, keeps its evidence, and keeps satisfying the CHECK behind it.
    if (has(body, 'archivedAt')) patch.archivedAt = optIso(body, 'archivedAt') ?? null;

    const status = optOneOf(body, 'status', isItemStatus);
    const nextStatus = status ?? before.status;
    const becomingDone = status === 'done' && before.status !== 'done';

    // Checked against the MERGED row. Evidence already on the milestone counts,
    // so ticking one that was captured with a note does not ask twice — and
    // emptying both fields on an already-done milestone breaks the same rule,
    // which is why this is not nested inside a status change.
    const nextEvidenceUrl = has(body, 'evidenceUrl')
      ? (patch.evidenceUrl ?? null)
      : before.evidenceUrl;
    const nextEvidenceNote = has(body, 'evidenceNote')
      ? (patch.evidenceNote ?? null)
      : before.evidenceNote;

    if (nextStatus === 'done' && !nextEvidenceUrl && !nextEvidenceNote) {
      throw new FieldError(
        422,
        'evidence_required',
        'A milestone needs a link or a note before it can be done. That evidence is what turns the log into a promotion packet.',
        'evidenceUrl',
      );
    }

    if (status && status !== before.status) {
      patch.status = status;

      if (status === 'done') {
        if (!has(body, 'completedAt')) patch.completedAt = before.completedAt ?? stamp;
      } else if (!has(body, 'completedAt')) {
        patch.completedAt = null;
      }
    }

    if (has(body, 'completedAt')) patch.completedAt = optIso(body, 'completedAt') ?? null;

    if (Object.keys(patch).length === 0) {
      return Response.json({ ok: true, milestone: before, completedTasks: [], undo: [] });
    }

    const [after] = await db
      .update(milestones)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(milestones.id, id))
      .returning();

    // --- the cascade -----------------------------------------------------------
    // Spec: marking a milestone done completes its remaining tasks. The driver is
    // neon-http, which has no interactive transactions, so this is a second
    // statement. It is idempotent — re-marking the milestone done re-runs it — so
    // a failure between the two leaves nothing that a second click cannot repair.
    let completedTasks: Task[] = [];
    const taskUndo: UndoStep[] = [];

    if (becomingDone) {
      const remaining = await db
        .select()
        .from(tasks)
        .where(and(eq(tasks.milestoneId, id), ne(tasks.status, 'done')));

      if (remaining.length > 0) {
        completedTasks = await db
          .update(tasks)
          .set({ status: 'done', completedAt: stamp, updatedAt: new Date() })
          .where(
            inArray(
              tasks.id,
              remaining.map((task) => task.id),
            ),
          )
          .returning();

        const byId = new Map(completedTasks.map((task) => [task.id, task]));
        for (const task of remaining) {
          const written = byId.get(task.id);
          if (!written) continue;
          const step = undoFor(`/api/career/tasks/${task.id}`, task, written, TASK_COLUMNS);
          if (step) taskUndo.push(step);
        }
      }
    }

    revalidateCareer();

    const milestoneUndo = undoFor(`/api/career/milestones/${id}`, before, after, MILESTONE_COLUMNS);
    return Response.json({
      ok: true,
      milestone: after,
      completedTasks,
      // Milestone first, then its tasks: reopening the milestone before putting
      // the tasks back means no intermediate state has a done milestone with
      // open tasks under it.
      undo: [...(milestoneUndo ? [milestoneUndo] : []), ...taskUndo],
    });
  } catch (error) {
    return caught(error, 'api/career/milestones/[id] PATCH');
  }
}

/* ------------------------------------------------------------------- DELETE */

/**
 * Remove a milestone, once it is clear that is what you mean.
 *
 * This route used to refuse every delete on the grounds that a reached milestone
 * is evidence. That reasoning still holds for a reached one and is enforced
 * below — but it never applied to the other kind. A milestone that has not been
 * reached records nothing except an intention you have since changed your mind
 * about, and the plan generator now writes three to five of them in a single
 * commit. Without this, a generated plan you did not like was permanent.
 *
 * Its tasks are not deleted with it. `tasks.milestone_id` is ON DELETE SET NULL,
 * so they come back up a level and belong to the goal itself — exactly where a
 * task added before any milestone existed already lives. They are counted before
 * the delete, because afterwards there is nothing left to ask.
 */
export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const denied = await adminOnly();
  if (denied) return denied;

  try {
    const { id } = await context.params;

    const [before] = await db.select().from(milestones).where(eq(milestones.id, id)).limit(1);
    if (!before) return fail(404, 'not_found', 'No milestone with that id.');

    if (before.status === 'done') {
      return fail(
        409,
        'reached_not_deletable',
        'This milestone has been reached, and the evidence on it is part of the record. Archive it to put it out of sight, or reopen it first if you really do mean to delete it.',
      );
    }

    const released = await db
      .select({ id: tasks.id })
      .from(tasks)
      .where(eq(tasks.milestoneId, id));

    await db.delete(milestones).where(eq(milestones.id, id));

    revalidateCareer();

    // No undo step. Every other write on this route is a reversible PATCH; this
    // one is not, which is why the client asks twice before sending it.
    return Response.json({ ok: true, deleted: before, releasedTasks: released.length });
  } catch (error) {
    return caught(error, 'api/career/milestones/[id] DELETE');
  }
}
