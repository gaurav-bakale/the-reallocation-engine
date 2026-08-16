import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { runGateProofWorkerRequest } from './cli.mjs';

const MODULE_PATH = fs.realpathSync(fileURLToPath(import.meta.url));
const PROTOCOL_VERSION = 1;

async function readStandardInput() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function harnessResult() {
  return {
    exitCode: 6,
    stopCondition: 'HARNESS_ERROR',
    stdout: 'Stop condition: HARNESS_ERROR\n',
    executionContext: 'default-production-worker',
  };
}

async function main() {
  let result;
  try {
    const request = JSON.parse(await readStandardInput());
    result = await runGateProofWorkerRequest(request);
  } catch {
    result = harnessResult();
  }
  process.stdout.write(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, result }));
}

const invokedPath = process.argv[1] ? fs.realpathSync(process.argv[1]) : null;
if (invokedPath && invokedPath === MODULE_PATH) await main();
