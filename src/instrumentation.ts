export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || !process.env.ASKO_DB_PATH) return;
  const { autoEnqueueScheduledDrafts } = await import('./lib/production-scheduler');
  // The TikTok publishing worker only runs when the owner has enabled scheduled Direct Post.
  const publishing = process.env.TIKTOK_SCHEDULE_WORKER === 'true' && process.env.TIKTOK_DIRECT_POST === 'true';
  const { runDirectWorker } = publishing ? await import('./lib/tiktok-direct-queue') : { runDirectWorker: undefined };
  const { tiktokAccountId } = publishing ? await import('./lib/tiktok') : { tiktokAccountId: undefined };
  const { listConnectorJobs } = publishing ? await import('./lib/connector-jobs') : { listConnectorJobs: undefined };
  let working = false;
  const timer = setInterval(async () => {
    if (working) return;
    working = true;
    try {
      if (runDirectWorker) await runDirectWorker();
      // Every scheduled brief is queued for rendering by itself; the user only sets profile, schedule and quality.
      autoEnqueueScheduledDrafts();
      // Auto-enqueue is idempotent (a draft with a live job is left alone), so restarts never duplicate production.
      if (listConnectorJobs && tiktokAccountId?.()) listConnectorJobs(1);
    }
    catch { console.error('AsKO scheduler could not check the queue'); }
    finally { working = false; }
  }, 5000);
  timer.unref();
}
