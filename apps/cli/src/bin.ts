#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { runCli } from "./cli.js";
import { FIXTURE_TEMPLATE_DESCRIPTIONS } from "./fixture-templates.js";

async function selectFixtureTemplate(): Promise<string | null> {
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  const closed = new AbortController();
  terminal.once("close", () => { closed.abort(); });
  try {
    for (const [name, description] of Object.entries(FIXTURE_TEMPLATE_DESCRIPTIONS)) {
      process.stderr.write(`  ${name.padEnd(18)} ${description}\n`);
    }
    const answer = await terminal.question("Choose a fixture template [trustline]: ", { signal: closed.signal });
    return answer.trim() || "trustline";
  } catch (error) {
    if (closed.signal.aborted) return null;
    throw error;
  } finally {
    terminal.close();
  }
}

const exitCode = await runCli(process.argv.slice(2), undefined,
  process.stdin.isTTY && process.stderr.isTTY ? { selectFixtureTemplate } : {});
process.exitCode = exitCode;
