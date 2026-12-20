---
'sendwend': minor
'@sendwend/studio': minor
---

Steps that reach a person and send them nothing are now recorded: a push to someone with no device (`no_device`) and a message to someone who opted out of its topic or channel (`opted_out`). The engine reports them through a new `messageSkipped` observer hook, and the Postgres reporting writes one `message` row per skip, never claimed or sent, with that `undelivered_reason` (channel `push` for a push with no device).

In the Studio, a workflow's Message Metrics table gains a Skipped column: how many people each step skipped, as a share of everyone it reached, with the reasons on hover. Skips are never counted as messages sent, delivered or undelivered. A person's timeline shows them as skipped, and a person whose pushes all found no device reads as Unreachable.
