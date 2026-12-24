export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || !process.env.ASKO_DB_PATH) return;
  const { autoEnqueueScheduledDrafts } = await import('./lib/production-scheduler');
  const { skipOverdueStoryboardScenes, sweepBlockingStoryboards } = await import('./lib/storyboard-store');
  const { azkaLaneEnabled: azkaLaneOn } = await import('./lib/render-lanes/azka');
  // The TikTok publishing worker only runs when the owner has enabled scheduled Direct Post.
  const publishing = process.env.TIKTOK_SCHEDULE_WORKER === 'true' && process.env.TIKTOK_DIRECT_POST === 'true';
  const { runDirectWorker, sweepExpiredBrowserPosts, skipOverdueDirectJobs } = publishing
    ? await import('./lib/tiktok-direct-queue')
    : { ...(await import('./lib/tiktok-direct-queue')), runDirectWorker: undefined };
  const { skipOverdueConnectorJobs } = await import('./lib/connector-jobs');
  const { tiktokAccountId } = publishing ? await import('./lib/tiktok') : { tiktokAccountId: undefined };
  const { listConnectorJobs } = publishing ? await import('./lib/connector-jobs') : { listConnectorJobs: undefined };
  let working = false;
  const timer = setInterval(async () => {
    if (working) return;
    working = true;
    try {
      // Orphaned browser-post leases expire on the server clock, whether
      // or not any connector can claim right now (2026-12-19 Mukena).
      try { sweepExpiredBrowserPosts(); } catch (error) { console.error('AsKO sweep lease posting gagal', error instanceof Error ? error.message : error); }
      // Storyboard sweep + auto-enqueue run BEFORE the direct worker: a
      // hung API publish must not stall storyboard/QC and scheduling
      // behind its await (4 Mukena diam, 2026-12-20). Failures are
      // logged, never swallowed silently.
      try { skipOverdueDirectJobs(); skipOverdueConnectorJobs(); skipOverdueStoryboardScenes(); } catch (error) { console.error('AsKO sweep skip overdue gagal', error instanceof Error ? error.message : error); }
      // Lane azka: sweep storyboard (retry QC/regenerate scene lama) berhenti.
      if (!azkaLaneOn()) {
        try { sweepBlockingStoryboards(); } catch (error) { console.error('AsKO sweep storyboard gagal', error instanceof Error ? error.message : error); }
      }
      try { autoEnqueueScheduledDrafts(); } catch (error) { console.error('AsKO auto-enqueue gagal', error instanceof Error ? error.message : error); }
      if (runDirectWorker) await runDirectWorker();
      // Auto-enqueue is idempotent (a draft with a live job is left alone), so restarts never duplicate production.
      if (listConnectorJobs && tiktokAccountId?.()) listConnectorJobs(1);
    }
    catch { console.error('AsKO scheduler could not check the queue'); }
    finally { working = false; }
  }, 5000);
  timer.unref();
  // Push notices to the owner's devices (held video, stopped post, PC off before a video is due): once a minute.
  const { runNotifier } = await import('./lib/notifier');
  let notifying = false;
  setInterval(async () => {
    if (notifying) return;
    notifying = true;
    try { await runNotifier(); } catch { console.error('AsKO could not send notifications'); } finally { notifying = false; }
  }, 60_000).unref();
  // This month's viral words (lib/trend-store): checked every 6 hours, looked up with Google only when a week old.
  const { refreshTrends } = await import('./lib/trend-store');
  const trends = () => { refreshTrends().catch(() => console.error('AsKO could not refresh the viral words')); };
  setTimeout(trends, 2 * 60_000).unref();
  setInterval(trends, 6 * 3600_000).unref();
  // Autopilot writes new drafts (two AI calls each), so it runs every 10 minutes rather than every few seconds.
  const { runAutopilot } = await import('./lib/autopilot');
  let writing = false;
  const autopilot = async () => {
    if (writing) return;
    writing = true;
    try { await runAutopilot(); } catch { console.error('AsKO autopilot could not write drafts'); } finally { writing = false; }
  };
  setTimeout(autopilot, 60_000).unref();
  setInterval(autopilot, process.env.ASIKO_AZKA_LANE && process.env.ASIKO_AZKA_LANE !== 'off' ? 60_000 : 10 * 60_000).unref();
  // A full copy of the database once a day (lib/db-backup), checked every hour; the first a few minutes after start.
  const { backupDatabase } = await import('./lib/db-backup');
  // The journal says where each copy went, or why it could not be made (no space, folder not writable…).
  const backup = () => {
    try { const file = backupDatabase(); if (file) console.log('AsKO database backup written: ' + file); }
    catch (error) { console.error('AsKO could not back up the database: ' + (error instanceof Error ? error.message : String(error))); }
  };
  setTimeout(backup, 5 * 60_000).unref();
  setInterval(backup, 3600_000).unref();
  // The server's own maintenance (lib/server-maintenance): disk room, every 30 minutes.
  const { runServerMaintenance } = await import('./lib/server-maintenance');
  const maintain = () => { try { runServerMaintenance(); } catch { console.error('AsKO server maintenance could not run'); } };
  setTimeout(maintain, 3 * 60_000).unref();
  setInterval(maintain, 30 * 60_000).unref();
  // Lane azka (keputusan Cak 2026-12-25): render server-side lewat API
  // azka, loop sendiri supaya render lama tidak memblokir scheduler
  // utama. Guard reentrancy: satu job sekali jalan (1 worker azka),
  // tick berikutnya langsung sesudah job selesai supaya tidak nganggur.
  const { azkaLaneEnabled } = await import('./lib/render-lanes/azka');
  if (azkaLaneEnabled()) {
    const { runAzkaLaneOnce, sweepAzkaFinalMedia, sweepAzkaFootage } =
      await import('./lib/render-lanes/azka-worker');
    let azkaWorking = false;
    const azkaTick = async () => {
      if (azkaWorking) return;
      azkaWorking = true;
      try {
        sweepAzkaFootage();
        sweepAzkaFinalMedia();
        let result = await runAzkaLaneOnce();
        // Ngebut: job berikutnya langsung dikerjakan tanpa menunggu
        // interval, selama antrean masih ada dan lane sehat.
        while (result.state === 'delivered' || result.state === 'editing') result = await runAzkaLaneOnce();
      } catch (error) {
        console.error('AsKO lane azka gagal', error instanceof Error ? error.message : error);
      } finally { azkaWorking = false; }
    };
    setTimeout(azkaTick, 10_000).unref();
    setInterval(azkaTick, 15_000).unref();
  }
}
