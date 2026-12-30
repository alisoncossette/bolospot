#!/usr/bin/env node
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { main } from './cli.js';

const someoneIsThere = process.stdin.isTTY === true && process.stdout.isTTY === true;

// When the reader of the output goes away, as in `bolo-lanes feed | head`, stop quietly.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EPIPE') process.exit(0);
    throw error;
  });
}

process.exitCode = await main(process.argv.slice(2), {
  out: text => void process.stdout.write(`${text}\n`),
  err: text => void process.stderr.write(`${text}\n`),
  cwd: process.cwd(),
  env: process.env,
  self: [process.execPath, fileURLToPath(import.meta.url)],
  stdin: process.stdin,
  stdout: process.stdout,
  ...(someoneIsThere
    ? {
        confirm: async (question: string) => {
          const lines = createInterface({ input: process.stdin, output: process.stdout });
          try {
            return /^y(es)?$/i.test((await lines.question(question)).trim());
          } finally {
            lines.close();
          }
        },
      }
    : {}),
});
