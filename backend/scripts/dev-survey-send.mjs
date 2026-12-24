#!/usr/bin/env node
// ReadAloud developer API survey email (owner-approved wording, 2026-12-23). No dependencies; Node 20+.
//
//   node dev-survey-send.mjs --dry-run [--out <file>]
//       Rebuilds the recipient list now (same exclusion rules as the review) and prints/writes the masked To list,
//       counts per template and one rendered sample. Sends nothing, writes nothing to the database.
//   node dev-survey-send.mjs --send [--window-start <ISO>] [--window-end <ISO>] [--report <file>]
//       Rebuilds the list, then for each recipient: mint a single-use link, render, send through the ReadAloud sender
//       (calldesk.tech outreach route, brand "readaloud" = hello@send.readaloudai.org), mark sent. Never sends twice:
//       a per-recipient marker file is written right after the provider accepts the email, and the backend refuses
//       to mint a link for an invite that is already marked sent. Outside the window it sends nothing and reports why.
//   node dev-survey-send.mjs --test-user <uuid> --test-template A|B|C [--test-campaign <id>]
//       End-to-end test of the same path for ONE of our own test accounts (excluded from the real list).
//   node dev-survey-send.mjs --referral-alert
//       Reads the campaign-wide referral counter (cap 20 rewarded) and emails OWNER_EMAIL once when the total
//       reaches each alert level (15, then 20). One marker file per level, so each email goes out once.
//
// Environment (the Mac mini keeps these in ~/.ra-dev-survey/env, mode 600):
//   DEV_SURVEY_OPS_KEY   backend ops key (listenai-backend secret of the same name)
//   CRON_SECRET          calldesk.tech admin bearer (the same one ~/.calldesk-autosend/env uses)
//   OWNER_EMAIL          gets a one-line summary after --send
//   RA_SURVEY_STATE      state dir (default ~/.ra-dev-survey)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CAMPAIGN = 'api-followup-2027-01';
const BACKEND = process.env.RA_BACKEND_URL || 'https://listenai-backend.fly.dev';
const SENDER = process.env.RA_SENDER_URL || 'https://calldesk.tech/api/admin/outreach/reply';
const STATE = process.env.RA_SURVEY_STATE || path.join(os.homedir(), '.ra-dev-survey');
const POSTAL = '5900 Balcones Drive, Ste 100, Austin, TX 78731';

// --- Approved wording (A and B: "5 quick multiple-choice questions", owner 2026-12-23). Do not edit without approval. ---
const SIGN = 'Thanks,\nSushanth\nReadAloud';
export const TEMPLATES = {
  A: {
    subject: '1-minute survey, 50,000 free ReadAloud characters',
    body: (date, link) => `Hi,\n\nYou made a ReadAloud API key on ${date} but haven't sent a request yet. We'd like to know what got in the way so we can fix it.\n\nAnswer 5 quick multiple-choice questions and we'll add 50,000 free characters to your key straight away, 5 times the free tier:\n${link}\n\n${SIGN}`,
  },
  B: {
    subject: '1-minute survey, 50,000 free ReadAloud characters',
    body: (date, link) => `Hi,\n\nYou tried the ReadAloud API on ${date}. We'd like to know what would make it worth coming back.\n\nAnswer 5 quick multiple-choice questions and we'll add 50,000 free characters to your key straight away:\n${link}\n\n${SIGN}`,
  },
  C: {
    subject: 'How is ReadAloud working for you?',
    body: (_date, link) => `Hi,\n\nWe set up 200,000 characters for you on 12-01 and saw you haven't used them yet. If something got in the way, this 1-minute survey tells us what to fix:\n${link}\n\n${SIGN}`,
  },
};
export const FOOTER = `--\nReadAloud (https://readaloudai.org)\n${POSTAL}\nYou are getting this because you made a ReadAloud API key. To stop emails from us, reply "unsubscribe".`;

export function render(template, date, link) {
  const t = TEMPLATES[template];
  if (!t) throw new Error(`unknown template ${template}`);
  const text = `${t.body(date, link)}\n\n${FOOTER}`;
  if (/[^\x09\x0A\x20-\x7E]/.test(t.subject + text)) throw new Error('non-ASCII character in the email');
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const para = (s) => esc(s).replace(/(https:\/\/[^\s<]+)/g, '<a href="$1">$1</a>').replace(/\n/g, '<br>');
  const [main, foot] = text.split(`\n\n--\n`);
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#111">${main.split('\n\n').map((p) => `<p style="margin:0 0 14px">${para(p)}</p>`).join('')}`
    + `<p style="margin:24px 0 0;font-size:12px;color:#666">${para(foot)}</p></div>`;
  return { subject: t.subject, text, html };
}

export const maskEmail = (e) => { const s = String(e || ''); const at = s.lastIndexOf('@'); return at < 1 ? '(none)' : `${s[0]}***${s.slice(at)}`; };

function args(argv) {
  const o = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    o[k] = v;
  }
  return o;
}

async function ops(action, body) {
  const key = process.env.DEV_SURVEY_OPS_KEY;
  if (!key) throw new Error('DEV_SURVEY_OPS_KEY is not set');
  const r = await fetch(`${BACKEND}/api/admin/dev-survey/ops/${action}`, {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await r.text();
  let j; try { j = JSON.parse(text); } catch { j = { error: text.slice(0, 200) }; }
  if (!r.ok) { const e = new Error(`ops ${action}: HTTP ${r.status} ${j.error || ''}`); e.status = r.status; throw e; }
  return j;
}

async function sendMail(to, mail) {
  if (!process.env.CRON_SECRET) throw new Error('CRON_SECRET is not set');
  const r = await fetch(SENDER, {
    method: 'POST', headers: { Authorization: `Bearer ${process.env.CRON_SECRET}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ to, subject: mail.subject, body: mail.text, html: mail.html, brand: 'readaloud' }),
    signal: AbortSignal.timeout(90_000),
  });
  const text = await r.text();
  let j; try { j = JSON.parse(text); } catch { j = {}; }
  return { ok: r.status === 200 && j.ok !== false, status: r.status, id: j.id || null, code: j.code || null, error: j.error || (r.status === 200 ? null : text.slice(0, 200)) };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const counts = (rs) => rs.reduce((a, r) => ({ ...a, [r.template]: (a[r.template] || 0) + 1 }), {});
const write = (file, text) => { if (!file) return; fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const now = () => new Date().toISOString();

function describePlan(plan) {
  const c = counts(plan.recipients);
  const lines = [
    `Recipient list rebuilt ${now()} (campaign ${CAMPAIGN})`,
    `Total ${plan.recipients.length}: A ${c.A || 0}, B ${c.B || 0}, C ${c.C || 0}. Excluded ${plan.excluded.length}.`,
    '', 'To (masked):',
    ...plan.recipients.map((r) => `  ${r.template}  ${maskEmail(r.email).padEnd(28)} ${r.date.padEnd(12)} ${r.grant_units ? `${r.grant_units} chars` : 'no credits'}  user ${r.user_id.slice(0, 8)}`),
    '', 'Excluded (masked):',
    ...plan.excluded.map((e) => `  ${maskEmail(e.email).padEnd(28)} ${e.reason}  user ${e.user_id.slice(0, 8)}`),
  ];
  return lines.join('\n');
}

async function dryRun(o) {
  const plan = await ops('plan', {});
  const sample = plan.recipients.find((r) => r.template === 'A') || plan.recipients[0];
  const out = [describePlan(plan)];
  for (const t of ['A', 'B', 'C']) {
    const r = plan.recipients.find((x) => x.template === t);
    if (!r) continue;
    const m = render(t, r.date, 'https://readaloudai.org/developers/survey?t=<single-use token, made at send time>');
    out.push('', `----- Sample ${t} (to ${maskEmail(r.email)}) -----`, `Subject: ${m.subject}`, '', m.text);
    if (r === sample) out.push('', '(HTML twin: the same text as paragraphs with the link clickable.)');
  }
  const text = out.join('\n') + '\n';
  process.stdout.write(text);
  write(o.out, text);
}

function markerPath(campaign, userId) { return path.join(STATE, 'sent', campaign, userId); }

async function sendOne(r, campaign) {
  const marker = markerPath(campaign, r.user_id);
  if (fs.existsSync(marker)) return { r, result: 'skipped', detail: 'marker file exists (already sent)' };
  let minted;
  try {
    minted = await ops('mint', { campaign, user_id: r.user_id, template: r.template, grant: r.grant_units });
  } catch (e) {
    return { r, result: e.status === 409 ? 'skipped' : 'failed', detail: e.message };
  }
  const mail = render(r.template, r.date, minted.link);
  const s = await sendMail(r.email, mail);
  if (!s.ok) return { r, result: 'failed', detail: `NOT SENT ${s.status} ${s.code || ''} ${s.error || ''}`.trim() };
  fs.mkdirSync(path.dirname(marker), { recursive: true });
  fs.writeFileSync(marker, JSON.stringify({ at: now(), resend_id: s.id, invite_id: minted.invite_id, template: r.template }));
  try { await ops('mark-sent', { invite_id: minted.invite_id }); } catch (e) { return { r, result: 'sent', detail: `sent (Resend ${s.id}); mark-sent failed: ${e.message}` }; }
  return { r, result: 'sent', detail: `Resend ${s.id}` };
}

function summarize(results, header) {
  const by = (res) => results.filter((x) => x.result === res);
  const sent = by('sent');
  const c = counts(sent.map((x) => x.r));
  const lines = [
    header,
    `Sent ${sent.length} (A ${c.A || 0}, B ${c.B || 0}, C ${c.C || 0}); failed ${by('failed').length}; skipped ${by('skipped').length}.`,
    '',
    ...results.map((x) => `  ${x.result.padEnd(7)} ${x.r.template}  ${maskEmail(x.r.email).padEnd(28)} ${x.detail}`),
  ];
  return { text: lines.join('\n') + '\n', sent: sent.length, failed: by('failed').length, c };
}

async function notifyOwner(line) {
  const to = process.env.OWNER_EMAIL;
  if (!to) return 'OWNER_EMAIL not set; no summary email';
  const s = await sendMail(to, { subject: 'ReadAloud API survey send', text: `${line}\n\nReport on the Mac mini: ~/Documents/reports/readaloud-api-survey-send-20270105.txt`, html: undefined });
  return s.ok ? `summary emailed to ${maskEmail(to)}` : `summary email failed: ${s.status} ${s.error || ''}`;
}

async function send(o) {
  const start = o['window-start'] ? Date.parse(o['window-start']) : null;
  const end = o['window-end'] ? Date.parse(o['window-end']) : null;
  const t = Date.now();
  if ((start && t < start) || (end && t > end)) {
    const msg = `NOT SENT: ${now()} is outside the send window ${o['window-start'] || '-'} to ${o['window-end'] || '-'} (the machine may have been asleep or off).`;
    write(o.report, msg + '\n');
    process.stdout.write(msg + '\n');
    process.stdout.write(await notifyOwner(msg) + '\n');
    return 3;
  }
  const doneFlag = path.join(STATE, 'sent', CAMPAIGN, '.campaign-done');
  if (fs.existsSync(doneFlag)) { process.stdout.write(`campaign already ran (${doneFlag}); nothing to do\n`); return 0; }
  const plan = await ops('plan', {});
  const planText = describePlan(plan);
  fs.mkdirSync(path.join(STATE, 'logs'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(STATE, 'logs', `plan-${Date.now()}.json`), JSON.stringify(plan, null, 2), { mode: 0o600 });
  const results = [];
  for (let i = 0; i < plan.recipients.length; i++) {
    const r = plan.recipients[i];
    results.push(await sendOne(r, CAMPAIGN));
    process.stdout.write(`${results.at(-1).result} ${r.template} ${maskEmail(r.email)} ${results.at(-1).detail}\n`);
    if (i < plan.recipients.length - 1 && results.at(-1).result === 'sent') await sleep(15_000 + Math.floor(Math.random() * 30_000)); // jitter
  }
  fs.writeFileSync(doneFlag, now());
  const sum = summarize(results, `ReadAloud API survey send, ${now()}, campaign ${CAMPAIGN}`);
  const note = await notifyOwner(`ReadAloud API survey: sent ${sum.sent} (A ${sum.c.A || 0}, B ${sum.c.B || 0}, C ${sum.c.C || 0}), failed ${sum.failed}.`);
  write(o.report, `${sum.text}\n${note}\n\n${planText}\n`);
  process.stdout.write(sum.text + note + '\n');
  return sum.failed ? 1 : 0;
}

export function alertsDue(status, sentLevels) {
  return (status.alert_at || []).filter((lvl) => status.rewarded >= lvl && !sentLevels.includes(lvl));
}

export function alertText(status, lvl) {
  const capped = status.rewarded >= status.cap;
  return {
    subject: `ReadAloud referrals: ${status.rewarded} of ${status.cap} rewarded`,
    text: `ReadAloud referral rewards reached ${lvl}: ${status.rewarded} of ${status.cap} rewarded (${status.chars_granted.toLocaleString('en-US')} of ${status.chars_cap.toLocaleString('en-US')} characters, both sides). `
      + (capped ? 'The cap is reached: referral links still record sign-ups, but no more credits are given and the survey page no longer promises them.'
                : `${status.remaining} left before the cap; after that no more credits are given.`)
      + '\n\nCounter: readaloudai.org/admin, API tab, Referrals.',
  };
}

async function referralAlert() {
  const status = await ops('referral-status', {});
  const dir = path.join(STATE, 'referral-alerts', CAMPAIGN);
  const sent = fs.existsSync(dir) ? fs.readdirSync(dir).map(Number).filter(Number.isFinite) : [];
  const due = alertsDue(status, sent);
  process.stdout.write(`${now()} referrals rewarded ${status.rewarded}/${status.cap}; due ${JSON.stringify(due)}\n`);
  for (const lvl of due) {
    const to = process.env.OWNER_EMAIL;
    if (!to) throw new Error('OWNER_EMAIL is not set');
    const s = await sendMail(to, { ...alertText(status, lvl), html: undefined });
    if (!s.ok) { process.stdout.write(`alert ${lvl} NOT SENT: ${s.status} ${s.error || ''}\n`); return 1; }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, String(lvl)), JSON.stringify({ at: now(), rewarded: status.rewarded, resend_id: s.id }));
    process.stdout.write(`alert ${lvl} sent to ${maskEmail(to)} (${s.id})\n`);
  }
  return 0;
}

async function testOne(o) {
  const userId = o['test-user'];
  const template = o['test-template'] || 'A';
  const campaign = o['test-campaign'] || `test-${Date.now()}`;
  const plan = await ops('plan', {});
  const who = [...plan.recipients, ...plan.excluded].find((x) => x.user_id === userId);
  if (!who?.email) throw new Error('test user not found among key holders');
  if (!/^puzzleverseai\+[a-z0-9]+test@gmail\.com$/.test(who.email)) throw new Error('--test-user must be one of our +test accounts');
  const r = { user_id: userId, email: who.email, template, date: 'October 17', grant_units: template === 'C' ? 0 : 50000 };
  const res = await sendOne(r, campaign);
  process.stdout.write(JSON.stringify({ campaign, result: res.result, detail: res.detail, to: maskEmail(who.email) }) + '\n');
  return res.result === 'sent' ? 0 : 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const o = args(process.argv);
  const run = o['dry-run'] ? dryRun(o).then(() => 0) : o.send ? send(o) : o['test-user'] ? testOne(o) : o['referral-alert'] ? referralAlert() : Promise.reject(new Error('use --dry-run, --send, --test-user or --referral-alert'));
  run.then((code) => process.exit(code ?? 0), (e) => { process.stderr.write(`ERROR ${e.message}\n`); process.exit(2); });
}
