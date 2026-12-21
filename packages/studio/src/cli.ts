#!/usr/bin/env node
import { generateSchema } from './generate';
import { startStudio } from './server';

/**
 * `sendwend`: the command `@sendwend/studio` installs, run in a project that has the package.
 *
 *   sendwend dev [--cf-config ./cloudflare.config.ts] [--database-url $DATABASE_URL] [--keep-warm]
 *   sendwend generate --out ../../packages/db/src/schema/workflow.ts [--check]
 *   sendwend plan --database-url $DATABASE_URL
 *   sendwend check-env [--env ./src/env.ts] [--cf-config ./cloudflare.config.ts] [--local]
 *   sendwend vapid-keys
 *   sendwend broadcast <preview|launch|status|cancel> <id> [--confirm <n>] [--at <time>]
 */

interface Args {
  port?: number;
  config?: string;
  stats?: string;
  out?: string;
  databaseUrl?: string;
  cloudflareConfig?: string;
  /** Set when the removed `--wrangler` flag is passed, to say what replaced it. */
  wrangler?: string;
  env?: string;
  mode?: string;
  tz?: string;
  origin?: string;
  confirm?: string;
  at?: string;
  local: boolean;
  check: boolean;
  open: boolean;
  keepWarm: boolean;
  help: boolean;
}

const WRANGLER_REMOVED =
  'sendwend: --wrangler was removed with Wrangler support. Move the Worker to the cf CLI ' +
  '(`npx cf migrate` writes cloudflare.config.ts), then pass --cf-config ./cloudflare.config.ts.';

function parseArgs(argv: string[]): Args {
  const args: Args = { local: false, open: false, check: false, keepWarm: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg === '--open') args.open = true;
    else if (arg === '--keep-warm') args.keepWarm = true;
    else if (arg === '--check') args.check = true;
    else if (arg === '--local') args.local = true;
    else if (arg === '--out' || arg === '-o') args.out = argv[++i];
    else if (arg === '--database-url' || arg === '-d') args.databaseUrl = argv[++i];
    else if (arg === '--cf-config' || arg === '-w') args.cloudflareConfig = argv[++i];
    else if (arg === '--wrangler') args.wrangler = argv[++i];
    else if (arg === '--env' || arg === '-e') args.env = argv[++i];
    else if (arg === '--mode') args.mode = argv[++i];
    else if (arg === '--tz') args.tz = argv[++i];
    else if (arg === '--origin') args.origin = argv[++i];
    else if (arg === '--confirm') args.confirm = argv[++i];
    else if (arg === '--at') args.at = argv[++i];
    else if (arg === '--port' || arg === '-p') args.port = Number(argv[++i]);
    else if (arg === '--config' || arg === '-c') args.config = argv[++i];
    else if (arg === '--stats' || arg === '-s') args.stats = argv[++i];
  }
  return args;
}

const HELP = `
  sendwend — the studio, schema generator, deploy checks and helpers of a sendwend project

  Usage
    $ sendwend dev [options]
    $ sendwend generate --out <file> [--check] [--config <path>]
    $ sendwend plan --database-url <url> [--config <path>]
    $ sendwend check-env [--config <path>] [--env <schema>] [--cf-config <path>] [--local]
    $ sendwend vapid-keys
    $ sendwend broadcast <preview|launch|status|cancel> <id> [--confirm <n>] [--at <time>]

  Commands
    dev                  Start the studio: workflows, templates and reports in the browser
    generate             Write the engine's Postgres tables as a drizzle schema file
    plan                 Check the bundle against the journeys still running in the database
    check-env            Verify required vars and secrets from workflow.config.ts (and --env)
    vapid-keys           Generate a P-256 VAPID key pair for Web Push
    broadcast            Preview, launch, follow or cancel a trigger.broadcast workflow on
                         the host (--origin or $WORKFLOW_ORIGIN, bearer $API_TOKEN)

  Options
    -p, --port <port>      dev: port to listen on (default 4321)
    -s, --stats <path>     dev: custom stats source (default workflow.stats.ts beside config)
    -d, --database-url     dev / plan: Postgres connection string (dev also reads $STATS_DATABASE_URL)
    -w, --cf-config <path> dev / check-env: the Worker's cloudflare.config.ts (dev reads the
                           Hyperdrive dev.connectionString; check-env finds it by default)
    -e, --env <val>        dev: runtime mode for stats timeScale; check-env: path to Zod envSchema
        --tz <iana>        dev: IANA time zone for built-in stats day buckets
        --open             dev: open the browser on start
        --keep-warm        dev: keep built-in stats' database connections open (also
                           $STATS_KEEP_WARM=1): faster pages on a far database, but an
                           idle serverless database never suspends
    -c, --config <path>    Project file (default ./workflow.config.ts)
    -o, --out <file>       generate: where the drizzle schema file goes
        --check            generate: fail when the file is out of date, write nothing
        --mode <mode>      check-env: target mode (default production, or development with --local)
        --local            check-env: validate against .dev.vars + process.env
        --origin <url>     broadcast: the host (default $WORKFLOW_ORIGIN)
        --confirm <n>      broadcast launch: the audience the preview gave
        --at <time>        broadcast launch: when to start (ISO 8601; default now)
    -h, --help             Show this message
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
      if (report.problems.length > 0 || report.schema.length > 0) process.exitCode = 1;
    } catch (error) {
      console.error(`\n${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    }
    return;
  }

  if (command === 'check-env') {
    const args = parseArgs(rest);
    if (args.help) {
      console.log(HELP);
      return;
    }
    if (args.wrangler !== undefined) {
      console.error(`\n  ${WRANGLER_REMOVED}\n`);
      process.exitCode = 1;
      return;
    }
    try {
      const { checkEnv, formatEnvCheck } = await import('./check-env');
      const report = await checkEnv({
        ...(args.config !== undefined ? { config: args.config } : {}),
        ...(args.env !== undefined ? { envSchema: args.env } : {}),
        ...(args.cloudflareConfig !== undefined ? { cloudflareConfig: args.cloudflareConfig } : {}),
        ...(args.mode !== undefined ? { mode: args.mode } : {}),
        local: args.local,
      });
      console.log(`\n  ${formatEnvCheck(report).join('\n  ')}\n`);
      if (report.missing.length > 0 || report.issues.length > 0) process.exitCode = 1;
    } catch (error) {
      console.error(`\n${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    }
    return;
  }

  if (command === 'broadcast') {
    const [action, id, ...flags] = rest;
    const args = parseArgs(flags);
    if (args.help || action === '--help' || action === '-h') {
      console.log(HELP);
      return;
    }
    try {
      const { runBroadcast } = await import('./broadcast');
      const result = await runBroadcast({
        action,
        id,
        confirm: args.confirm,
        at: args.at,
        origin: args.origin ?? process.env.WORKFLOW_ORIGIN,
        token: process.env.API_TOKEN,
      });
      const print = result.failed ? console.error : console.log;
      print(`\n  ${result.lines.join('\n  ')}\n`);
      if (result.failed) process.exitCode = 1;
    } catch (error) {
      console.error(`\n${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    }
    return;
  }

  if (command === 'vapid-keys') {
    const args = parseArgs(rest);
    if (args.help) {
      console.log(HELP);
      return;
    }
    try {
      const { generateVapidKeys } = await import('sendwend/webpush');
      const keys = await generateVapidKeys();
      console.log(`VAPID_PUBLIC_KEY=${keys.publicKey}`);
      console.log(`VAPID_PRIVATE_KEY=${keys.privateKey}`);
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
  if (args.wrangler !== undefined) {
    console.error(`\n  ${WRANGLER_REMOVED}\n`);
    process.exitCode = 1;
    return;
  }

  try {
    const server = await startStudio({
      ...(args.port !== undefined ? { port: args.port } : {}),
      ...(args.config !== undefined ? { config: args.config } : {}),
      ...(args.stats !== undefined ? { stats: args.stats } : {}),
      ...(args.databaseUrl !== undefined ? { databaseUrl: args.databaseUrl } : {}),
      ...(args.cloudflareConfig !== undefined ? { cloudflareConfig: args.cloudflareConfig } : {}),
      ...(args.env !== undefined ? { environment: args.env } : {}),
      ...(args.tz !== undefined ? { timeZone: args.tz } : {}),
      ...(args.keepWarm ? { keepWarm: true } : {}),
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
