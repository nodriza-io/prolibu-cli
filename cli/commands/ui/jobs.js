// Long operations of the web page (pull, push) run here as jobs the page polls: each keeps a
// log the sync modules write to, a status and a result. One job runs at a time.
const jobs = new Map();
let seq = 0;

function view(job) {
  return {
    id: job.id, title: job.title, status: job.status, lines: job.lines, result: job.result, error: job.error, startedAt: job.startedAt, endedAt: job.endedAt,
  };
}

function running() {
  for (const job of jobs.values()) if (job.status === 'running') return job;
  return null;
}

function start(title, fn) {
  const busy = running();
  if (busy) {
    const err = new Error(`Another operation is still running: ${busy.title}.`);
    err.status = 409;
    throw err;
  }
  seq += 1;
  const job = { id: String(seq), title, status: 'running', lines: [], result: null, error: null, startedAt: Date.now(), endedAt: null };
  jobs.set(job.id, job);
  const log = (line) => job.lines.push(String(line));
  Promise.resolve()
    .then(() => fn(log))
    .then((result) => {
      job.status = 'done';
      job.result = result === undefined ? null : result;
    })
    .catch((err) => {
      job.status = 'error';
      job.error = err && err.message ? err.message : String(err);
    })
    .finally(() => {
      job.endedAt = Date.now();
    });
  // Keep the last few only.
  for (const id of [...jobs.keys()].slice(0, -20)) if (jobs.get(id).status !== 'running') jobs.delete(id);
  return job;
}

function get(id) {
  return jobs.get(String(id)) || null;
}

module.exports = { start, get, view, running };
