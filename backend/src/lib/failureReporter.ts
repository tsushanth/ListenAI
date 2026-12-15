/**
 * Sends backend failures to the unified app-failure-reporter Worker (dedupes and emails).
 * Fire-and-forget: never throws, never blocks a request. Set FAILURE_REPORTER_DISABLED=1 to silence (tests/dev).
 * Never pass user content (transcripts, note text, emails) as message or context.
 * The ingest key comes only from FAILURE_REPORTER_KEY (a Fly secret); with no key set, reporting is off.
 */
import type { UserFailureReport } from './userFailures.js';

const ENDPOINT = process.env.FAILURE_REPORTER_URL || 'https://app-failure-reporter.t-sushanth.workers.dev/v1/report';
const KEY = process.env.FAILURE_REPORTER_KEY || '';
const APP_VERSION = process.env.FLY_IMAGE_REF || process.env.K_REVISION || process.env.npm_package_version || 'unknown';
const DISABLED = !KEY || process.env.FAILURE_REPORTER_DISABLED === '1' || process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'development' || !!process.env.NODE_TEST_CONTEXT; // node --test exports NODE_TEST_CONTEXT: never post test errors to the live reporter

type Kind = 'crash' | 'failure' | 'backend_error' | 'refusal' | 'recovered';

/**
 * Turn anything that was thrown into a real Error with a useful message. Supabase/PostgREST calls throw
 * a plain object ({ message, code, details, hint }), and String() of that is "[object Object]", which
 * made the alert useless. Only message and code are used (details/hint can echo row data), capped in length.
 */
export function describeThrown(err: unknown): Error {
  if (err instanceof Error) return err;
  if (err && typeof err === 'object') {
    const o = err as { message?: unknown; code?: unknown; name?: unknown };
    const msg = typeof o.message === 'string' && o.message ? o.message : '';
    const code = typeof o.code === 'string' || typeof o.code === 'number' ? ` [${String(o.code).slice(0, 40)}]` : '';
    if (msg) {
      const e = new Error(`${msg.slice(0, 300)}${code}`);
      if (typeof o.name === 'string' && o.name) e.name = o.name.slice(0, 60);
      return e;
    }
    return new Error('Non-Error object thrown' + code);
  }
  if (typeof err === 'string' && err) return new Error(err.slice(0, 300));
  return new Error(`Non-Error ${typeof err} thrown`);
}

async function post(kind: Kind, flow: string, err: unknown, context: Record<string, string>, timeoutMs: number, userRef?: string): Promise<void> {
  if (DISABLED) return;
  try {
    const e = describeThrown(err);
    await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Report-Key': KEY },
      body: JSON.stringify({ kind, platform: 'backend', version: APP_VERSION, flow, message: e.message || e.name, stack: e.stack ?? '', context, ...(userRef ? { user: { ref: userRef } } : {}) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch { /* reporting must never cause a failure of its own */ }
}

/** A handled server error (5xx). Path only: never log query strings, they can carry tokens. */
export function reportBackendError(req: { method: string; path?: string }, err: unknown, statusCode: number): void {
  if (statusCode < 500) return;
  void post('backend_error', `${req.method} ${req.path ?? ''}`, err, { status: String(statusCode) }, 5000);
}

/** A background job or flow failed (worker, queue, cron). */
export function reportFailure(flow: string, err: unknown, context: Record<string, string> = {}): void {
  void post('failure', flow, err, context, 5000);
}

/** A person's action we refused, or one that worked after failing (lib/userFailures.ts). The reporter stores these and never mails them one by
 *  one. The account id is in `userRef` only when REPORT_USER_REF=1 (lib/personalFailures.ts says why it is off). */
export function reportUserFailure(r: UserFailureReport): void {
  void post(r.kind, r.flow, Object.assign(new Error(r.message), { stack: '' }), r.context, 5000, r.userRef);
}

/** Process is about to die: await this before process.exit so the email actually goes out. */
export function reportCrash(flow: string, err: unknown): Promise<void> {
  return post('crash', flow, err, {}, 2500);
}
