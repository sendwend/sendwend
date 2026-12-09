// Send an event for a user, the way your api would (JourneyClient does the same in TypeScript):
//   node scripts/send-event.mjs <userId> [sign_up|activated]
const userId = process.argv[2] ?? 'u_1';
const event = process.argv[3] ?? 'sign_up';
const payload = event === 'sign_up' ? { method: 'google' } : {};
const response = await fetch('http://localhost:8787/ingest', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    userId,
    profile: { email: `${userId}@acme.test`, name: 'Ada' },
    events: [{ event, payload, id: `${event}-${userId}` }],
  }),
});
console.log(response.status, await response.text());
