#!/usr/bin/env node
import { buildProgram } from './program.js';

await buildProgram(process.env, {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  fetch,
  now: () => new Date(),
}).parseAsync(process.argv);
