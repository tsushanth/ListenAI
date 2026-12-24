// Developer API follow-up survey: single-use emailed links (no login) that store multiple-choice answers against the
// account id and add free characters to the account's allowance once. Answers that say "would recommend" also get a
// personal referral link (see devReferrals.ts). Storage and the atomic submit live in migration 044.
import { createHash, randomBytes } from 'node:crypto';

export type SurveyKind = 'A' | 'B';
export type InviteTemplate = 'A' | 'B' | 'C';

export interface SurveyOption { value: string; label: string }
export interface SurveyQuestion { id: 'q1' | 'q2' | 'q3' | 'q4' | 'recommend'; text: string; multi: boolean; options: SurveyOption[] }

const opts = (pairs: Array<[string, string]>): SurveyOption[] => pairs.map(([value, label]) => ({ value, label }));

const Q1: SurveyQuestion = {
  id: 'q1', text: 'What were you planning to build?', multi: false,
  options: opts([
    ['voice_app', 'Voice for an app or website'], ['podcasts', 'Podcasts or audio content'], ['accessibility', 'Accessibility or screen reading'],
    ['automation', 'Automation (n8n, Zapier, Make)'], ['ai_agent', 'AI agent or chatbot'], ['exploring', 'Just exploring'], ['other', 'Other'],
  ]),
};
const Q2A: SurveyQuestion = {
  id: 'q2', text: 'What stopped you from sending a first request? (pick all that apply)', multi: true,
  options: opts([
    ['got_busy', 'Got busy'], ['docs_unclear', 'Docs were unclear'], ['code_sample', "Couldn't get the code sample working"],
    ['pricing_unclear', 'Pricing or limits unclear'], ['voice_missing', 'Voice or language I need is missing'], ['other_provider', 'Chose another provider'], ['other', 'Other'],
  ]),
};
const Q2B: SurveyQuestion = {
  id: 'q2', text: 'What would bring you back? (pick all that apply)', multi: true,
  options: opts([
    ['more_voices', 'More voices'], ['better_quality', 'Better quality'], ['lower_price', 'Lower price'], ['longer_texts', 'Longer texts'],
    ['language_missing', 'A language we lack'], ['faster', 'Faster responses'], ['sdk', 'An SDK for my language'],
    ['nothing_missing', 'It did what I needed, nothing missing'], ['other', 'Other'],
  ]),
};
const Q3: SurveyQuestion = {
  id: 'q3', text: 'How would you call it? (pick all that apply)', multi: true,
  options: opts([
    ['rest_curl', 'REST/curl'], ['js_ts', 'JavaScript or TypeScript'], ['python', 'Python'], ['n8n', 'n8n'], ['zapier', 'Zapier'],
    ['mcp_agent', 'MCP or AI agent'], ['other', 'Other'],
  ]),
};
const Q4: SurveyQuestion = {
  id: 'q4', text: 'What are you using instead, if anything?', multi: false,
  options: opts([
    ['elevenlabs', 'ElevenLabs'], ['openai', 'OpenAI TTS'], ['google', 'Google'], ['azure', 'Azure'], ['polly', 'Amazon Polly'],
    ['nothing_yet', 'Nothing yet'], ['other', 'Other'],
  ]),
};
const RECOMMEND: SurveyQuestion = {
  id: 'recommend', text: 'How likely are you to recommend ReadAloud to another developer?', multi: false,
  options: opts([['very_likely', 'Very likely'], ['likely', 'Likely'], ['not_sure', 'Not sure'], ['unlikely', 'Unlikely']]),
};

export function surveyQuestions(kind: SurveyKind): SurveyQuestion[] {
  return [Q1, kind === 'A' ? Q2A : Q2B, Q3, Q4, RECOMMEND];
}

export const POSITIVE_RECOMMEND = new Set(['very_likely', 'likely']);
export const isPositive = (recommend: string): boolean => POSITIVE_RECOMMEND.has(recommend);
export const COMMENT_MAX = 2000;

export interface SurveyAnswers { q1: string; q2: string[]; q3: string[]; q4: string; recommend: string; comment: string }

/** Validates a submitted body against the survey's options. Every question is required; the comment is optional. */
export function validateAnswers(kind: SurveyKind, body: unknown): { ok: true; value: SurveyAnswers } | { ok: false; error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const q of surveyQuestions(kind)) {
    const allowed = new Set(q.options.map((o) => o.value));
    const v = b[q.id];
    if (q.multi) {
      if (!Array.isArray(v) || v.length === 0) return { ok: false, error: `Please answer: ${q.text}` };
      if (v.length > q.options.length || v.some((x) => typeof x !== 'string' || !allowed.has(x))) return { ok: false, error: `Unknown answer for: ${q.text}` };
      out[q.id] = [...new Set(v as string[])];
    } else {
      if (typeof v !== 'string' || !v) return { ok: false, error: `Please answer: ${q.text}` };
      if (!allowed.has(v)) return { ok: false, error: `Unknown answer for: ${q.text}` };
      out[q.id] = v;
    }
  }
  const c = b.comment;
  if (c !== undefined && c !== null && typeof c !== 'string') return { ok: false, error: 'The comment must be text.' };
  const comment = String(c ?? '').replace(/\r\n/g, '\n').trim();
  if (comment.length > COMMENT_MAX) return { ok: false, error: `The comment can be at most ${COMMENT_MAX} characters.` };
  out.comment = comment;
  return { ok: true, value: out as unknown as SurveyAnswers };
}

// Tokens: 32 random bytes, base64url (43 characters). Only the SHA-256 is stored, so a database read cannot be
// turned back into working links.
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const newSurveyToken = (): string => randomBytes(32).toString('base64url');
export const hashSurveyToken = (token: string): string => createHash('sha256').update(`ra-dev-survey:${token}`).digest('hex');

export const SURVEY_BASE_URL = 'https://readaloudai.org/developers/survey';
export const surveyLink = (token: string): string => `${SURVEY_BASE_URL}?t=${token}`;
export const referralLink = (code: string): string => `https://readaloudai.org/developers?ref=${code}`;

export const SURVEY_GRANT_UNITS = 50_000;
export const REFERRAL_GRANT_UNITS = 50_000;
export const REFERRAL_CAP = 10;
/** At most this many rewarded referrals in the whole campaign (20 x 2 sides x 50,000 = 2,000,000 characters). */
export const REFERRAL_CAMPAIGN_CAP = 20;
/** The owner gets an email when the rewarded total reaches each of these (sent by the Mac mini poller). */
export const REFERRAL_ALERT_AT = [15, 20] as const;

/** "rtts_ab12c..." -> "rtts_ab1" (8 characters at most, never more of the key than the dashboard preview shows). */
export function keyPrefix(preview: string | null | undefined): string | null {
  const p = String(preview ?? '').replace(/…$/, '').trim();
  return p ? p.slice(0, 8) : null;
}

export function creditedMessage(units: number, prefix: string | null): string {
  const n = units.toLocaleString('en-US');
  return prefix ? `Done: ${n} characters added to your key ${prefix}…` : `Done: ${n} characters added to your account. Make a key on readaloudai.org/developers to use them.`;
}
