/**
 * Tells the failure reporter when a signed-in person's own action is refused (4xx: a limit, a size, a quota, a plan, bad input) and when the
 * same action later works. The reporter never mails these one by one: it lists a person whose same action keeps failing as one line in the
 * owner's daily digest (app-failure-reporter, worker/src/stuck.ts). Canonical copy: app-failure-reporter/node/userFailures.ts.
 *
 * - Only signed-in people (a 4xx to anyone else is a scanner or an expired session) and only actions (GET only with `reads`).
 * - What is sent: method and route TEMPLATE, status, the answer's machine code and limit. Never the answer's text, the body, or a path with ids.
 * - The account id goes out only when `sendRef()` is true. Each app's privacy text must say so first; until then refusals are only counted.
 * - 5xx answers are reported by the app's own reporter; here they are only remembered, so that the later success can be told. With `tell5xx` they
 *   are also recorded for the person: for apps whose own 5xx report carries no account.
 * Nothing here can throw into a request. Memory is per process: after a restart a success may go untold.
 */
export interface UserFailureReport { kind: 'refusal' | 'recovered'; flow: string; message: string; context: Record<string, string>; userRef?: string }
export interface UserFailureOptions {
  report: (r: UserFailureReport) => void;
  /** The signed-in person's opaque account id, read when the answer has been sent. Never an email. */
  userOf?: (req: any) => string | undefined;
  /** Default: the environment variable REPORT_USER_REF is "1". */
  sendRef?: () => boolean;
  /** Routes that are not a person's action. Added to the built-in list (webhooks, health, admin, internal, cron, analytics). */
  skip?: RegExp;
  /** An action whose success also ends other flows, e.g. {'POST /api/recordings/:id/complete': ['recording_upload']} for a flow the app reports. */
  ends?: Record<string, string[]>;
  tell5xx?: boolean;
  /** Also watch GET requests (not 404): for apps where reading is the action, such as opening a mailbox. */
  reads?: boolean;
  now?: () => number;
}
export interface Answer { method: string; route: string | undefined; status: number; userRef: string | undefined; code?: string; limit?: string; field?: string }


const NOT_AN_ACTION = /(^|[/_-])(webhooks?|health|admin|internal|cron|analytics|metrics|telemetry)([/_-]|$)/i;
const REF = /^(?!00000000-0000-)[A-Za-z0-9._-]{8,64}$/; // all-zero ids are shared stand-ins for "not signed in", never one person
const CODE = /^[A-Za-z][A-Za-z0-9_.:-]{1,59}$/;
const HOUR = 3_600_000;
const FORGET_AFTER = 7 * 24 * HOUR;
const MAX_REMEMBERED = 5000;
const MAX_PER_HOUR = 10; // of one person's one action: someone pressing a button in anger must not flood the reporter

/** Our own accounts and Google's automated testers (first.last.12345@gmail.com). Keep in step with OWNER_EMAIL_REGEX in worker/checks/lib.mjs. */
const TEST_EMAIL = /sushanth|puzzleverse|kreativekoala|sendsmiles|supravoice|calldesk\.tech|cloudtestlab|(^|[._+@-])test([._+@0-9-]|$)|@example\.com$|\.\d{5}@gmail\.com$/i;
/** For `userOf`: the account id, or undefined for a test account. The address is only looked at here, never sent. */
export const personOf = (user: { id?: string; email?: string | null } | null | undefined): string | undefined =>
  (user?.id && !TEST_EMAIL.test(user.email?.trim() ?? '') ? user.id : undefined);

const isId = (s: string) => /^\d+$/.test(s) || /^[0-9a-f]{8}-[0-9a-f-]+$/i.test(s) || (s.length >= 12 && /\d/.test(s) && !/^v\d/.test(s));

/** Route template of a finished express request, or undefined when no route matched. The mount path comes from the URL, not req.baseUrl: express
 *  has already cleared that when a handler ended in next(err). */
export function routeOf(req: any): string | undefined {
  const pattern = req?.route?.path;
  if (typeof pattern !== 'string') return undefined;
  const parts = (p: string) => p.split('/').filter(Boolean);
  const url = parts(String(req.originalUrl ?? req.url ?? '').split('?')[0] ?? '');
  const own = /[*()?+]/.test(pattern) ? url.map((s) => (isId(s) ? ':id' : s)) : parts(pattern);
  return `/${[...url.slice(0, Math.max(0, url.length - own.length)).map((s) => (isId(s) ? ':id' : s)), ...own].join('/')}`;
}

/** The machine code, the limit and the first refused field's name of an error answer ({code}, {error:"code"}, {error:{code}}, zod details). Sentences are not codes and are dropped. */
export function codeOf(body: unknown): { code?: string; limit?: string; field?: string } {
  if (!body || typeof body !== 'object') return {};
  const b = body as Record<string, any>;
  const inner = b.error && typeof b.error === 'object' ? b.error : {};
  const code = [b.code, inner.code, b.error, b.reason, inner.reason].find((c): c is string => typeof c === 'string' && CODE.test(c));
  const raw = b.limit ?? inner.limit;
  const limit = typeof raw === 'number' || (typeof raw === 'string' && /^[\w .]{1,20}$/.test(raw)) ? String(raw) : undefined;
  const details = b.details?.errors ?? b.details ?? inner.details;
  const field = details && typeof details === 'object' && !Array.isArray(details) ? Object.keys(details).find((k) => /^[A-Za-z_][\w.]{0,39}$/.test(k)) : undefined;
  return { ...(code ? { code } : {}), ...(limit ? { limit } : {}), ...(field ? { field } : {}) };
}

export function createUserFailures(opts: UserFailureOptions) {
  const now = opts.now ?? Date.now;
  const sendRef = opts.sendRef ?? (() => process.env.REPORT_USER_REF === '1');
  const failing = new Map<string, { at: number; sent: number[] }>();
  const valid = (ref: unknown): ref is string => typeof ref === 'string' && REF.test(ref);
  const tell = (r: UserFailureReport) => { try { opts.report(r); } catch { /* reporting must never cause a failure of its own */ } };

  function remember(key: string) {
    const entry = failing.get(key) ?? { at: 0, sent: [] };
    failing.delete(key); // re-inserted last: the map drops its oldest entry first
    entry.at = now();
    failing.set(key, entry);
    if (failing.size > MAX_REMEMBERED) failing.delete(failing.keys().next().value!);
    return entry;
  }

  /** A person's action or background job failed and the app reported it itself. */
  function failed(ref: string | undefined, flow: string): void { if (valid(ref)) remember(`${ref} ${flow}`); }

  /** It worked. Told only when this process saw it fail, or with `always` (jobs that end long after they failed; the reporter drops what it does not need). */
  function succeeded(ref: string | undefined, flow: string, o: { always?: boolean } = {}): void {
    if (!valid(ref)) return;
    const entry = failing.get(`${ref} ${flow}`);
    failing.delete(`${ref} ${flow}`);
    if (!sendRef() || !(o.always || (entry && now() - entry.at < FORGET_AFTER))) return;
    tell({ kind: 'recovered', flow, message: 'worked after failing', context: {}, userRef: ref });
  }

  /** A person did not get what they asked for, and it is no error of ours: refused by a limit, or an empty result. Code and context: fixed labels only. */
  function refused(ref: string | undefined, flow: string, code: string, context: Record<string, string> = {}): void {
    if (!valid(ref)) return;
    const entry = remember(`${ref} ${flow}`);
    entry.sent = entry.sent.filter((t) => now() - t < HOUR);
    if (entry.sent.length >= MAX_PER_HOUR) return;
    entry.sent.push(now());
    tell({ kind: 'refusal', flow, message: code, context, ...(sendRef() ? { userRef: ref } : {}) });
  }

  /** One finished answer. */
  function note(a: Answer): void {
    if (!a.route || a.method === 'HEAD' || a.method === 'OPTIONS') return;
    if (a.method === 'GET' && (!opts.reads || a.status === 404)) return;
    if (!valid(a.userRef) || NOT_AN_ACTION.test(a.route) || opts.skip?.test(a.route)) return;
    const flow = `${a.method} ${a.route}`;
    if (a.status < 400) {
      succeeded(a.userRef, flow);
      for (const other of opts.ends?.[flow] ?? []) succeeded(a.userRef, other, { always: true });
      return;
    }
    if (a.status === 401) return; // an expired session: the app signs in again by itself
    if (a.status >= 500 && !(opts.tell5xx && sendRef())) return failed(a.userRef, flow);
    refused(a.userRef, flow, `HTTP ${a.status}${a.code ? ` ${a.code}` : ''}`,
      { status: String(a.status), ...(a.code ? { code: a.code } : {}), ...(a.limit ? { limit: a.limit } : {}), ...(a.field ? { field: a.field } : {}) });
  }

  /** Express: mount before the routes. Set res.locals.refusalReported = true where a route reports its refusal itself. */
  function express() {
    return (req: any, res: any, next: (err?: any) => void): void => {
      try {
        let found: { code?: string; limit?: string; field?: string } = {};
        const json = res.json;
        if (typeof json === 'function') {
          res.json = function (body: unknown) {
            try { if (res.statusCode >= 400) found = codeOf(body); } catch { /* ignore */ }
            return json.call(this, body);
          };
        }
        res.on('finish', () => {
          try {
            if (res.locals?.refusalReported) return;
            note({ method: req.method, route: routeOf(req), status: res.statusCode, userRef: opts.userOf?.(req), ...found });
          } catch { /* never affect a response */ }
        });
      } catch { /* never affect a request */ }
      next();
    };
  }

  return { note, refused, failed, succeeded, express };
}
export type UserFailures = ReturnType<typeof createUserFailures>;
