// A stand-in MCP pool worker for tests: 'echo' answers, 'sleep' waits,
// 'exit' ends the thread, 'throw' dies of an uncaught error, 'spin' never
// yields (a run that makes events without end), 'oom' allocates until the heap is full.
import { parentPort } from 'node:worker_threads';

parentPort.on('message', ({ job, name, args }) => {
  if (name === 'echo') parentPort.postMessage({ job, ok: true, out: args });
  else if (name === 'sleep') setTimeout(() => parentPort.postMessage({ job, ok: true, out: 'slept' }), args.ms);
  else if (name === 'exit') process.exit(3);
  else if (name === 'spin') for (;;);
  else if (name === 'oom') {
    const keep = [];
    for (;;) keep.push(new Array(1e6).fill(keep.length));
  } else if (name === 'throw') setTimeout(() => { throw new Error('boom in the worker'); });
});
