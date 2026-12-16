// Work that takes longer than a web request should: transcribing, writing notes, converting
// audio. The browser starts a job, then asks how it is going, so closing the tab or losing
// the connection doesn't stop it. Each lane runs a few at a time (speech: one, since it uses
// every processor core); the rest wait their turn.
const crypto = require("node:crypto");
const { Problem } = require("./files.cjs");

const KEEP = 15 * 60 * 1000;

function createJobs({ lanes = { speech: 1, agent: 2, convert: 2 }, now = Date.now } = {}) {
  const jobs = new Map(),
    queues = Object.fromEntries(Object.keys(lanes).map((lane) => [lane, []])),
    running = Object.fromEntries(Object.keys(lanes).map((lane) => [lane, 0]));
  const active = (job) => job.state === "waiting" || job.state === "running";
  function tidy() {
    for (const [id, job] of jobs)
      if (!active(job) && now() - job.endedAt > KEEP) jobs.delete(id);
  }
  function settle(job, state, extra) {
    Object.assign(job, { state, endedAt: now(), stop: null }, extra);
    job.version++;
  }
  function pump(lane) {
    while (running[lane] < lanes[lane] && queues[lane].length) {
      const job = queues[lane].shift();
      running[lane]++;
      job.state = "running";
      job.version++;
      const context = {
        report: (progress) => {
          job.progress = { ...job.progress, ...progress };
          job.version++;
        },
        cancelled: () => job.cancelled,
        // How to stop what is running now.
        onCancel: (stop) => {
          job.stop = stop;
          if (job.cancelled) stop();
        },
      };
      Promise.resolve()
        .then(() => job.work(context))
        .then(
          (result) =>
            job.cancelled
              ? settle(job, "cancelled", { error: "Cancelled." })
              : settle(job, "done", { result }),
          (error) => {
            if (!job.cancelled && !(error instanceof Problem)) console.error(`${job.kind} failed:`, error);
            settle(job, job.cancelled ? "cancelled" : "failed", {
              error: job.cancelled ? "Cancelled." : error.message,
            });
          },
        )
        .finally(() => {
          running[lane]--;
          pump(lane);
        });
    }
  }
  const find = (owner, id) => {
    const job = jobs.get(id);
    if (!job || job.owner !== owner) throw new Problem(404, "That job is no longer known.");
    return job;
  };
  // `since`: the version the browser already has; nothing new is answered briefly.
  const show = (job, since) =>
    job.version === since
      ? { id: job.id, state: job.state, version: job.version, unchanged: true }
      : {
          id: job.id,
          kind: job.kind,
          about: job.about,
          state: job.state,
          version: job.version,
          progress: job.progress,
          ahead: job.state === "waiting" ? queues[job.lane].indexOf(job) + running[job.lane] : 0,
          result: job.result,
          error: job.error,
        };
  return {
    // Starting what is already going on returns the job that is doing it.
    start(owner, { lane, kind, about, limit = Infinity }, work) {
      tidy();
      const mine = [...jobs.values()].filter((j) => j.owner === owner && active(j));
      const same = mine.find((j) => j.kind === kind && j.about === about);
      if (same) return show(same);
      if (mine.filter((j) => j.lane === lane).length >= limit)
        throw new Problem(429, "Let what is already running finish first.");
      const job = {
        id: crypto.randomUUID(),
        owner,
        lane,
        kind,
        about,
        work,
        state: "waiting",
        version: 1,
        progress: null,
        startedAt: now(),
      };
      jobs.set(job.id, job);
      queues[lane].push(job);
      pump(lane);
      return show(job);
    },
    get: (owner, id, since) => show(find(owner, id), since),
    running: (owner) => [...jobs.values()].filter((j) => j.owner === owner && active(j)).map((j) => show(j)),
    cancel(owner, id) {
      const job = find(owner, id);
      if (!active(job)) return show(job);
      job.cancelled = true;
      if (job.state === "waiting") {
        queues[job.lane].splice(queues[job.lane].indexOf(job), 1);
        settle(job, "cancelled", { error: "Cancelled." });
      } else job.stop?.();
      return show(job);
    },
    cancelAll(owner) {
      for (const job of jobs.values())
        if ((owner === undefined || job.owner === owner) && active(job)) this.cancel(job.owner, job.id);
    },
  };
}
module.exports = { createJobs };
