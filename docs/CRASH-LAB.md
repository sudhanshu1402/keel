# When does a retry become a duplicate?

A worker can stop after a receiver accepts a file but before Keel saves the result. On restart, the only honest answer is that the delivery might have happened. Try it locally with synthetic files.

## Reproduce

Use Node 22 on macOS or Linux, in the repository root. The scripts send SIGKILL only to their own test workers. They use temporary directories and the export example opens a loopback port.

```sh
npm ci
npm run build
node bench/crash.mjs 1000 > trials.csv
node --test examples/export-service.test.mjs
```

## Four equal groups

[Crash harness](../bench/crash.mjs) · [Recorded results and CSV](https://sudhanshu1402.github.io/recovery/)

For each trial a child runs a fresh workflow with a private FileStore. The parent waits for the child to die, opens the same file with a new engine, resumes the run and checks the receiver’s ledger. One group per crash point runs in parallel. No two trials share a store.

| Crash point | Receiver checks key | Runs | Attempts | Deliveries |
| --- | --- | ---: | ---: | ---: |
| Before sending | Yes | 250 | 250 | 250 |
| After delivery, before saving | Yes | 250 | 500 | 250 |
| After saving | Yes | 250 | 250 | 250 |
| After delivery, before saving | No | 250 | 500 | 500 |

All 1,000 workflows completed in this local run with Keel 1.0.2, Node 22.23.2 and macOS arm64. Completion alone hides the extra 250 deliveries in the control. The receiver must recognize the same key on retry. The harness tests process termination at fixed points. It does not measure throughput, sudden power loss or concurrent writes to one store.

## Follow one export

The [HTTP service](../examples/export-service.mjs) accepts a synthetic tenant session and queues an export. The [integration test](../examples/export-service.test.mjs) runs both the API and the worker.

1. Two simultaneous POSTs to `/exports/items` from the blue tenant return the same job ID. Amber uses the same key and gets its own ID.
2. One worker reads the append-only queue, renders a CSV, publishes it with an exclusive hard link, then dies before the step is saved.
3. The next worker resumes the job. A matching key and identical content let it reuse the file. Different content fails the step. A third drain skips completed jobs.
4. A GET to `/exports/{id}` checks ownership before opening the file. Another tenant gets a 404. Each job ID ties its trace events together.

The fixture uses fixed demo identities, one API process and one worker at a time. It assumes a local filesystem with hard links and a complete queue snapshot before draining. For a shared service, authenticate requests, persist the tenant and key under a unique constraint, and claim work with leases. A real receiver must enforce idempotency atomically.
