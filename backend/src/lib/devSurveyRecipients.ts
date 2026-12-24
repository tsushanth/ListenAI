// Who gets the developer survey email, and which one. Pure: the CLI (devSurveyCli.ts) feeds it database rows.
//   A  made a key, never had a successful request      -> survey A, 50,000 characters
//   B  tried the API on one day                         -> survey B, 50,000 characters (2+ days of use: not asked)
//   C  the 12-01 pt-BR evaluator (already has 200,000)  -> survey B, no extra characters
import { SURVEY_GRANT_UNITS, type InviteTemplate, type SurveyKind } from './devSurvey.js';

export interface KeyHolder {
  user_id: string;
  email: string | null;
  first_key_at: string;          // ISO
  key_preview: string | null;    // newest active key, if any
  first_use_day: string | null;  // YYYY-MM-DD of the first metered usage or 200 "Run it now"
  use_days?: number;             // distinct UTC days with metered usage or a 200 "Run it now"
}

export interface Recipient {
  user_id: string; email: string; template: InviteTemplate; survey: SurveyKind; grant_units: number; date: string;
}
export interface Excluded { user_id: string; email: string | null; reason: string }

export interface RecipientRules {
  /** Accounts that are ours (owner, puzzleverseai, ADMIN_EMAILS, ADMIN_EXCLUDE_EMAILS). Compared lower case. */
  ownEmails: string[];
  /** Key holders whose first key is on or after this UTC instant are left out (too new to judge). */
  newSinceIso: string;
  /** Gets template C (survey B, no credits). */
  checkInUserIds: string[];
}

// Zapier's app-review account and the automated-looking fastmesh signup; any +test alias of ours.
const ALWAYS_EXCLUDE: Array<[RegExp, string]> = [
  [/^integration-testing@zapier\.com$/i, "Zapier's review account"],
  [/^ops-[^@]*@fastmesh\.dev$/i, 'automated-looking signup (ops-...@fastmesh.dev)'],
  [/^puzzleverseai(\+[^@]*)?@gmail\.com$/i, 'our own or test account'],
];

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "2026-11-05..." -> "November 5". (Every date in this campaign is in 2026; the email reads "on November 5".) */
export function emailDate(isoOrDay: string): string {
  const [y, m, d] = isoOrDay.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return isoOrDay;
  return `${MONTHS[m - 1]} ${d}`;
}

export function planRecipients(holders: KeyHolder[], rules: RecipientRules): { recipients: Recipient[]; excluded: Excluded[] } {
  const own = new Set(rules.ownEmails.map((e) => e.trim().toLowerCase()).filter(Boolean));
  const checkIn = new Set(rules.checkInUserIds);
  const recipients: Recipient[] = [];
  const excluded: Excluded[] = [];
  const seen = new Set<string>();
  for (const h of holders) {
    if (seen.has(h.user_id)) continue;
    seen.add(h.user_id);
    const email = (h.email ?? '').trim().toLowerCase();
    if (!email) { excluded.push({ user_id: h.user_id, email: null, reason: 'no email (deleted account?)' }); continue; }
    if (own.has(email)) { excluded.push({ user_id: h.user_id, email, reason: 'our own account' }); continue; }
    const rule = ALWAYS_EXCLUDE.find(([re]) => re.test(email));
    if (rule) { excluded.push({ user_id: h.user_id, email, reason: rule[1] }); continue; }
    if (h.first_key_at >= rules.newSinceIso) { excluded.push({ user_id: h.user_id, email, reason: `signed up on or after ${rules.newSinceIso.slice(0, 10)}` }); continue; }
    // The survey is for people who never started or tried once; someone who came back on a second day is not asked.
    if ((h.use_days ?? 0) >= 2 && !checkIn.has(h.user_id)) { excluded.push({ user_id: h.user_id, email, reason: 'came back (used the API on 2 or more days)' }); continue; }
    if (checkIn.has(h.user_id) && h.first_use_day) { excluded.push({ user_id: h.user_id, email, reason: 'check-in account has started using its allowance (template C would no longer be true)' }); continue; }
    if (checkIn.has(h.user_id)) {
      recipients.push({ user_id: h.user_id, email, template: 'C', survey: 'B', grant_units: 0, date: emailDate(h.first_key_at) });
    } else if (h.first_use_day) {
      recipients.push({ user_id: h.user_id, email, template: 'B', survey: 'B', grant_units: SURVEY_GRANT_UNITS, date: emailDate(h.first_use_day) });
    } else {
      recipients.push({ user_id: h.user_id, email, template: 'A', survey: 'A', grant_units: SURVEY_GRANT_UNITS, date: emailDate(h.first_key_at) });
    }
  }
  return { recipients, excluded };
}
