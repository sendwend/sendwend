// Fill the quickstart's database with a realistic little audience, through the running host
// (`pnpm dev`), so the Studio's reports, People and timelines read real rows:
//   node scripts/seed.mjs [people=60] [seconds=60]
// People sign up spread over `seconds` (days of journey time at the quickstart's time scale),
// most log in, about half activate, some start a trial, half start a checkout (a third of those on
// Pro) and some of those buy, a few Pro customers cancel; the six journeys take it from there; then emails not opened yet are opened through the real open pixel and a few unsubscribed
// from through the real one-click endpoint. Safe to run again: events carry ids, so a repeat is a
// no-op for the same people.
import { setTimeout as sleep } from 'node:timers/promises';
import postgres from 'postgres';

const host = process.env.HOST_URL ?? 'http://localhost:8787';
const url = process.env.DATABASE_URL ?? 'postgres://postgres:pw@localhost:54321/workflow';
const people = Number(process.argv[2] ?? 60);
const seconds = Number(process.argv[3] ?? 60);

const FIRST = [
  'Finn',
  'Lucas',
  'Felix',
  'Lena',
  'Ingrid',
  'Jonas',
  'Mateo',
  'Noah',
  'Sam',
  'Olivia',
  'Wen',
  'Aiko',
];
const LAST = [
  'Larsen',
  'Schmidt',
  'Rossi',
  'Ortiz',
  'Novak',
  'Moreau',
  'Fischer',
  'Costa',
  'Martin',
  'Silva',
];
const DOMAINS = ['fastmail.com', 'gmail.com', 'icloud.com', 'proton.me', 'outlook.com'];
const METHODS = ['google', 'email', 'github'];
const BROWSER =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';

const pick = (list, i) => list[i % list.length];

async function ingest(userId, profile, event, payload) {
  // One id per user and event: a second run is deduplicated by the engine
  const response = await fetch(`${host}/ingest`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      userId,
      profile,
      events: [{ event, payload, id: `${event}-${userId}` }],
    }),
  });
  if (!response.ok)
    throw new Error(`${event} for ${userId}: ${response.status} ${await response.text()}`);
}

const users = Array.from({ length: people }, (_, i) => {
  const first = pick(FIRST, i * 7 + 3);
  const last = pick(LAST, i * 3 + 1);
  return {
    id: `u_${String(i + 1).padStart(3, '0')}`,
    profile: {
      name: `${first} ${last}`,
      email: `${first}.${last}${i}@${pick(DOMAINS, i)}`.toLowerCase(),
      plan: i % 3 === 0 ? 'pro' : 'free',
      locale: i % 5 === 0 ? 'zh-CN' : 'en-US',
    },
    activates: i % 2 === 0,
    checksOut: i % 2 === 1 || i % 5 === 0,
    buys: i % 4 === 1,
    logsIn: i % 3 !== 2,
    trial: i % 3 === 1,
    cancels: i % 6 === 0,
  };
});

console.log(`seeding ${people} people over ${seconds}s against ${host}`);
const gap = (seconds * 1000) / people;
for (const [i, user] of users.entries()) {
  await ingest(user.id, user.profile, 'sign_up', { method: pick(METHODS, i) });
  // Activate a little later, some before the nudge (a conversion), some after
  if (user.activates) {
    const delay = (i % 4 === 0 ? 40_000 : 5_000) + (i % 5) * 1000;
    setTimeout(
      () => void ingest(user.id, user.profile, 'activated', {}).catch(console.error),
      delay
    );
  }
  const later = (ms, event, payload = {}) =>
    setTimeout(() => void ingest(user.id, user.profile, event, payload).catch(console.error), ms);
  if (user.logsIn) later(2000, 'login');
  if (user.trial) later(1500, 'trial_started');
  if (user.cancels) later(15_000, 'subscription_cancelled', { reason: 'too expensive' });
  // Start a checkout a little after signing up; some buy before the last call (a day = 10 s)
  if (user.checksOut) {
    setTimeout(
      () =>
        void ingest(user.id, user.profile, 'checkout_started', { plan: user.profile.plan }).catch(
          console.error
        ),
      3000 + (i % 3) * 1000
    );
    if (user.buys) {
      setTimeout(
        () => void ingest(user.id, user.profile, 'purchased', {}).catch(console.error),
        9000
      );
    }
  }
  await sleep(gap);
}

// Let the delays and the nudges run, then open and unsubscribe through the real endpoints.
console.log('waiting for the journeys to play out…');
await sleep(45_000);
const sql = postgres(url, { max: 1 });
// Only copies nobody opened yet, so running the seed again does not open the same email twice
const messages =
  await sql`select id, user_id, topic from workflow.message where channel = 'email' and opened_at is null order by sent_at`;
let opened = 0;
let unsubscribed = 0;
for (const [i, message] of messages.entries()) {
  if (i % 3 !== 2) {
    await fetch(`${host}/t/o/${message.id}`, { headers: { 'user-agent': BROWSER } });
    opened++;
  }
  if (message.topic !== null && i % 11 === 5) {
    const response = await fetch(`${host}/t/u/${message.id}`, { method: 'POST' });
    if (response.ok) unsubscribed++;
  }
}
await sql.end();
console.log(`done: ${messages.length} messages, ${opened} opened, ${unsubscribed} unsubscribed`);
