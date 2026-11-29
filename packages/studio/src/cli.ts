#!/usr/bin/env node
import { generateSchema } from './generate';
import { startStudio } from './server';

/**
 * `sendwend`: the command `@sendwend/studio` installs, run in a project that has the package.
 *
 *   sendwend dev                     # the studio over ./workflow.config.ts (and ./workflow.stats.ts)
 *   sendwend dev --port 5000
 *   sendwend dev --config apps/marketing/workflow.config.ts
 *   sendwend generate --out ../../packages/db/src/schema/workflow.ts [--check]
 *   sendwend plan --database-url $DATABASE_URL
 */

interface Args {
  port?: number;
  config?: string;
  stats?: string;
  out?: string;
  databaseUrl?: string;
  check: boolean;
  open: boolean;
  help: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { open: false, check: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg === '--open') args.open = true;
    else if (arg === '--check') args.check = true;
    else if (arg === '--out' || arg === '-o') args.out = argv[++i];
    else if (arg === '--database-url' || arg === '-d') args.databaseUrl = argv[++i];
    else if (arg === '--port' || arg === '-p') args.port = Number(argv[++i]);
    else if (arg === '--config' || arg === '-c') args.config = argv[++i];
    else if (arg === '--stats' || arg === '-s') args.stats = argv[++i];
  }
  return args;
}

const HELP = `
  sendwend — the studio, the database schema and the deploy check of a sendwend project

  Usage
    $ sendwend dev [options]
    $ sendwend generate --out <file> [--check] [--config <path>]
    $ sendwend plan --database-url <url> [--config <path>]

  Commands
    dev                  Start the studio: workflows, templates and reports in the browser
    generate             Write the engine's Postgres tables as a drizzle schema file
    plan                 Check the bundle against the journeys still running in the database

  Options
    -p, --port <port>    dev: port to listen on (default 4321)
    -s, --stats <path>   dev: stats source (default ./workflow.stats.ts, if present)
        --open           dev: open the browser on start
    -c, --config <path>  Project file (default ./workflow.config.ts)
    -o, --out <file>     generate: where the drizzle schema file goes
        --check          generate: fail when the file is out of date, write nothing
    -d, --database-url   plan: the engine's database (default $DATABASE_URL); exits 1 when the
                         bundle would break journeys still running there
    -h, --help           Show this message
`;

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (command === 'generate') {
    const args = parseArgs(rest);
    if (args.help || args.out === undefined) {
      console.log(HELP);
      if (args.out === undefined && !args.help) process.exitCode = 1;
      return;
    }
    try {
      const result = await generateSchema({
        out: args.out,
        check: args.check,
        ...(args.config !== undefined ? { config: args.config } : {}),
      });
      if (result === 'outdated') {
        console.error(
          `\n  ${args.out} is out of date — run sendwend generate, then your migration tool\n`
        );
        process.exitCode = 1;
      } else {
        console.log(`\n  ${args.out} ${result === 'written' ? 'written' : 'is up to date'}\n`);
      }
    } catch (error) {
      console.error(`\n${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    }
    return;
  }

  if (command === 'plan') {
    const args = parseArgs(rest);
    const databaseUrl = args.databaseUrl ?? process.env.DATABASE_URL;
    if (args.help || databaseUrl === undefined) {
      console.log(HELP);
      if (!args.help) {
        console.error('\n  plan needs --database-url <url> (or DATABASE_URL in the environment)\n');
        process.exitCode = 1;
      }
      return;
    }
    try {
      // Loaded here, not at the top: `plan` is the one command that needs `postgres`, an optional
      // peer — a static import would make every command, `--help` included, fail without it
      const { formatPlan, planDeploy } = await import('./plan');
      const report = await planDeploy({
        databaseUrl,
        ...(args.config !== undefined ? { config: args.config } : {}),
      });
      console.log(`\n  ${formatPlan(report).join('\n  ')}\n`);
      if (report.problems.length > 0) process.exitCode = 1;
    } catch (error) {
      console.error(`\n${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    }
    return;
  }

  if (command !== 'dev') {
    // No command, or `--help` alone, asks what there is; anything else is a mistake.
    const asksForHelp = command === undefined || command === '--help' || command === '-h';
    console.log(HELP);
    if (!asksForHelp) {
      console.error(`\n  unknown command "${command}"\n`);
      process.exitCode = 1;
    }
    return;
  }

  const args = parseArgs(rest);
  if (args.help) {
    console.log(HELP);
    return;
  }

  try {
    const server = await startStudio({
      ...(args.port !== undefined ? { port: args.port } : {}),
      ...(args.config !== undefined ? { config: args.config } : {}),
      ...(args.stats !== undefined ? { stats: args.stats } : {}),
      open: args.open,
    });
    const address = server.resolvedUrls?.local[0] ?? `http://localhost:${args.port ?? 4321}`;
    console.log(`\n  Sendwend Studio ready at ${address}\n`);
  } catch (error) {
    console.error(`\n${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}

void main();
