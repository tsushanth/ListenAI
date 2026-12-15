// Mirrors the (unmerged) text-to-music feature branch's
// workers/musicJobWorker.ts 1:1 in shape — polling worker, claim, call the
// shared Modal worker over HTTP with a shared secret, upload result, update
// status. Gated behind SOUND_EFFECT_WORKER_ENABLED (mirroring
// MUSIC_WORKER_ENABLED).
import { claimNextSoundEffectJob, updateSoundEffectJobStatus, uploadSoundEffectAudio, DBSoundEffectJob, supabase } from '../lib/supabaseClient.js';
import { generateSoundEffectAudioPath } from '../lib/cacheKey.js';
import { logger } from '../lib/logger.js';
import { personalFailures } from '../lib/personalFailures.js';
import { signalMediaJobFailed, signalStuckJobsReaped, signalProviderFailureFromStatus } from '../lib/failureSignals.js';
import { reportSoundEffectGenerationUsage } from '../lib/realtimeTtsBilling.js';

const workerLogger = logger.child({ module: 'sound-effect-worker' });

const SOUND_EFFECTS_WORKER_URL = process.env.SOUND_EFFECTS_WORKER_URL ?? '';
const SOUND_EFFECTS_WORKER_SHARED_SECRET = process.env.SOUND_EFFECTS_WORKER_SHARED_SECRET ?? '';
const POLL_INTERVAL_MS = 3000;
const STUCK_JOB_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes
const STUCK_JOB_CHECK_INTERVAL_MS = 60 * 1000;

async function callModalWorker(prompt: string, durationSec: number): Promise<Buffer> {
  const response = await fetch(`${SOUND_EFFECTS_WORKER_URL}/generate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${SOUND_EFFECTS_WORKER_SHARED_SECRET}`,
    },
    body: JSON.stringify({ prompt, duration_sec: durationSec }),
    signal: AbortSignal.timeout(120_000), // generation shouldn't take longer than this; avoids a hung job forever
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`Modal worker returned ${response.status}: ${body}`);
  }

  return Buffer.from(await response.arrayBuffer());
}

export interface SoundEffectWorkerDeps {
  claimJob: () => Promise<DBSoundEffectJob | null>;
  updateStatus: typeof updateSoundEffectJobStatus;
  uploadAudio: typeof uploadSoundEffectAudio;
  callModalWorker: (prompt: string, durationSec: number) => Promise<Buffer>;
}

const defaultDeps: SoundEffectWorkerDeps = {
  claimJob: claimNextSoundEffectJob,
  updateStatus: updateSoundEffectJobStatus,
  uploadAudio: uploadSoundEffectAudio,
  callModalWorker,
};

export async function processOneJob(deps: SoundEffectWorkerDeps = defaultDeps): Promise<boolean> {
  const job = await deps.claimJob();
  if (!job) {
    return false;
  }

  workerLogger.info({ jobId: job.id }, 'Processing sound effect job');

  try {
    const audioBuffer = await deps.callModalWorker(job.prompt, job.duration_sec);
    const audioPath = generateSoundEffectAudioPath(job.id);
    await deps.uploadAudio(audioPath, audioBuffer);
    await deps.updateStatus(job.id, 'ready', { audioPath });
    personalFailures.jobDone(job.user_id, 'sound_effect');
    workerLogger.info({ jobId: job.id, audioPath }, 'Sound effect job ready');
    // Billed per second of generated audio (rounded up, with a minimum), see AUDIO_JOB_PRICING.
    await reportSoundEffectGenerationUsage(job.user_id, job.duration_sec, job.id).catch((err) => {
      workerLogger.error({ err, jobId: job.id }, 'Failed to report usage after successful job');
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    workerLogger.error({ jobId: job.id, error: message }, 'Sound effect job failed');
    await deps.updateStatus(job.id, 'failed', { errorCode: 'GENERATION_FAILED', errorMessage: message });
    // Owner signal: stable class only (the raw message can echo the prompt). A 401/402/5xx from the Modal worker is provider-wide.
    signalMediaJobFailed('sound_effect');
    personalFailures.jobFailed(job.user_id, 'sound_effect', 'GENERATION_FAILED');
    const upstream = /returned (\d{3})/.exec(message);
    signalProviderFailureFromStatus('modal_sound_effect_worker', upstream ? Number(upstream[1]) : undefined, /ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND/.exec(message)?.[0]);
  }

  return true;
}

// Stuck-job reaper: mirrors musicJobWorker.ts's checkForStuckMusicJobs,
// simplified since sound_effect_jobs has no retry_count/chunking to reason
// about — a job stuck in 'processing' for more than STUCK_JOB_TIMEOUT_MS is
// just marked failed with a clear error code so it stops blocking polling
// clients forever (e.g. a worker crash mid-job, or a hung/unresponsive
// Modal call that somehow evaded the callModalWorker AbortSignal timeout).
export async function checkForStuckSoundEffectJobs(): Promise<void> {
  const cutoffTime = new Date(Date.now() - STUCK_JOB_TIMEOUT_MS).toISOString();

  const { data: stuckJobs, error } = await supabase
    .from('sound_effect_jobs')
    .select('id')
    .eq('status', 'processing')
    .lt('updated_at', cutoffTime);

  if (error) {
    workerLogger.error({ error }, 'Failed to check for stuck sound effect jobs');
    return;
  }

  let reaped = 0;
  for (const job of stuckJobs || []) {
    workerLogger.warn({ jobId: job.id }, 'Reaping stuck sound effect job');
    await updateSoundEffectJobStatus(job.id, 'failed', {
      errorCode: 'STUCK_JOB',
      errorMessage: `Job stuck in processing for over ${STUCK_JOB_TIMEOUT_MS / 1000}s`,
    }).then(() => { reaped++; }).catch((err) => {
      workerLogger.error({ err, jobId: job.id }, 'Failed to mark stuck sound effect job as failed');
    });
  }
  signalStuckJobsReaped('sound_effect', reaped);
}

let pollInterval: NodeJS.Timeout | null = null;
let stuckJobInterval: NodeJS.Timeout | null = null;
let jobInFlight = false;

export function startSoundEffectJobWorker(intervalMs: number = POLL_INTERVAL_MS): void {
  pollInterval = setInterval(() => {
    // Concurrency guard: skip this tick if the previous processOneJob() call
    // (from a prior tick) hasn't finished yet. Without this, a slow Modal
    // call (up to 120s, see callModalWorker's AbortSignal.timeout) combined
    // with a 3s poll interval would let dozens of overlapping processOneJob
    // calls race to claim jobs concurrently.
    if (jobInFlight) {
      return;
    }
    jobInFlight = true;
    processOneJob()
      .catch((err) => {
        workerLogger.error({ err }, 'Unexpected error in sound effect job worker poll loop');
      })
      .finally(() => {
        jobInFlight = false;
      });
  }, intervalMs);

  stuckJobInterval = setInterval(() => {
    checkForStuckSoundEffectJobs().catch((err) => {
      workerLogger.error({ err }, 'Unexpected error in sound effect stuck-job reaper');
    });
  }, STUCK_JOB_CHECK_INTERVAL_MS);

  workerLogger.info({ intervalMs }, 'Sound effect job worker started');
}

export function stopSoundEffectJobWorker(): void {
  if (pollInterval) {
    clearInterval(pollInterval);
    pollInterval = null;
  }
  if (stuckJobInterval) {
    clearInterval(stuckJobInterval);
    stuckJobInterval = null;
  }
}
