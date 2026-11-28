// Diagnostic: runs the auto-enqueue logic against the live database and reports what it decides for every brief.
// Usage: node --env-file=.env.local --import tsx scripts/check-auto-enqueue.ts
import { listConnectorJobs } from '../src/lib/connector-jobs';
import { autoEnqueueScheduledDrafts } from '../src/lib/production-scheduler';
console.log('ASKO_DB_PATH', process.env.ASKO_DB_PATH);
console.log('jobs before', listConnectorJobs(500).map(job => ({ draft: job.draftId, state: job.state })));
try {
  const result = autoEnqueueScheduledDrafts();
  console.log('autoEnqueue result', result);
} catch (error) {
  console.log('autoEnqueue THREW', error);
}
console.log('jobs after', listConnectorJobs(500).map(job => ({ draft: job.draftId, state: job.state, duration: job.duration })));