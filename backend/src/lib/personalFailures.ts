/**
 * One person's failing jobs and refused requests, told to the failure reporter, so the owner sees "this account's cloned-voice job failed
 * 4 times" in the daily digest. Never mailed one by one; codes only, never text or names.
 *
 * The account id is sent only with REPORT_USER_REF=1. OFF: both privacy texts say today that crash and error reports carry no account ID
 * (readaloudai.org/privacy section 9 and 10, kreativekoala.llc/privacy section 29). Change those first. Until then refusals are counted only.
 */
import { createUserFailures, type UserFailureReport } from './userFailures.js';
import { reportUserFailure } from './failureReporter.js';

export type PersonalJob = 'tts' | 'clone' | 'music' | 'sound_effect' | 'dub' | 'voice_conversion';

export function createPersonalFailures(report: (r: UserFailureReport) => void = (r) => reportUserFailure(r)) {
  const people = createUserFailures({
    report,
    userOf: (req) => req.user?.id, // callers without a sign-in share one all-zero id, which the helper does not count as a person
    tell5xx: true, // the app's own 5xx reports name the route only
    skip: /^\/(api\/(latency|install|config)|internal)(\/|$)/,
  });
  return {
    ...people,
    jobFailed: (userId: string | null | undefined, job: PersonalJob, code: string) => people.refused(userId ?? undefined, `${job}_job`, code),
    jobDone: (userId: string | null | undefined, job: PersonalJob) => people.succeeded(userId ?? undefined, `${job}_job`, { always: true }),
  };
}

export const personalFailures = createPersonalFailures();
