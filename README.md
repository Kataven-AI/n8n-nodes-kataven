# n8n-nodes-kataven

n8n community nodes for [Kataven](https://kataven.ai) voice AI agents: start a
workflow when a call starts, ends, is analyzed, is transferred, reaches
voicemail or has its outcome saved; have an agent call a number; look up a
call.

## Install

In n8n: **Settings → Community nodes → Install**, enter `n8n-nodes-kataven`.
(Self-hosted n8n; on n8n Cloud the node appears once n8n has verified it.)

The package is not on npm yet. Until it is, build it from this repository and
link it into n8n (see **Development** below).

## Credentials

Create an API key in Kataven under **Settings → API keys** with the
**Automations** access (`webhooks:write`, `calls:write`, `conversations:read`,
`agents:read`). That covers exactly what these nodes call and nothing else, so a
leaked key can't change agents, settings or billing. Paste it into the
**Kataven API** credential. Leave **Base URL** as `https://api.kataven.ai/v1`.
A key without the needed access gets `403 insufficient_scope`, shown as the node
error. More: https://docs.kataven.ai/guides/integrations-and-automations

## Nodes

| Node | What it does | Kataven API |
|---|---|---|
| **Kataven Trigger** | Starts the workflow on a call event | subscribes `POST /automations/hooks` when the workflow is activated, unsubscribes `DELETE /automations/hooks/{id}` when it is deactivated |
| **Kataven** | Call → Start outbound call; Call → Get; Agent → Get many | `POST /calls/originate`, `GET /automations/calls/{id}`, `GET /automations/agents` |

### Trigger events

| Event | When |
|---|---|
| Call Started (`call.started`) | an agent started a call (inbound, outbound, web or chat) |
| Call Ended (`call.ended`) | a call ended, with its duration and how it ended |
| Call Analyzed (`call.analyzed`) | analysis is ready: outcome, sentiment, topic, tags, summary, extracted fields |
| Call Transferred (`transfer`) | the agent handed the caller to a person or another number |
| Voicemail Detected (`voicemail`) | an outbound call reached voicemail |
| Call Outcome Saved (`call.outcome`) | the agent saved how the call went: `data.outcome` = `outcome` (e.g. `callback_requested`, `not_interested`), `label`, `callback_at` + `callback_time_zone`, `callback_date` (with `callback_day_only` true and `callback_at` null when the caller gave a day but no time), `notes`, `fields` (your extra details), `campaign_id`, `campaign_contact_id`, `revision`, `saved_at`. A corrected outcome arrives again with a higher `revision` |

**Calls** (required): *Live calls* (default), *Test calls* (the in-app
tester, test runs, numbers pinned to a version) or *Both*. Under **Options**:
**Agent** (any agent when not set), **Include Transcript** (off by default;
transcripts can contain personal data) and **Verify Signature**. Each item is the event envelope:
`{id, event, created_at, api_version, environment, data: {call, …}}`.

**Verify Signature** (on by default) checks `X-Kataven-Signature: t=…,v1=…`
(HMAC-SHA256 of `"<t>.<raw body>"` with the signing secret Kataven returned when
the trigger subscribed) in constant time, accepts either `v1` during a secret
rotation and rejects timestamps more than 5 minutes off. A failed check answers
**401** — never 410, because a 410 makes Kataven delete the subscription.

## Example workflows

1. **Log every analyzed call in a sheet.** *Kataven Trigger* (Event: Call
   Analyzed, Calls: Live calls) → *Google Sheets* (Append row) with
   `{{$json.data.call.from}}`, `{{$json.data.analysis.outcome}}` and
   `{{$json.data.analysis.summary}}`.
2. **Call back new leads.** *Typeform Trigger* (or any form) → *Kataven*
   (Call → Start Outbound Call: pick the agent and your From number, To Number
   `{{$json.phone}}`).
3. **Follow up on callback requests.** *Kataven Trigger* (Event: Call Outcome
   Saved) → *If* `{{$json.data.outcome.outcome}}` is `callback_requested` →
   *Google Calendar* (Create event at `{{$json.data.outcome.callback_at}}`).
4. **Alert a person on a transfer.** *Kataven Trigger* (Event: Call
   Transferred) → *Slack* (Send message) with `{{$json.data.call.url}}`.

## How the trigger manages its subscription

- `create` stores the subscription `id`, its `signing_secret`, the target URL and a
  fingerprint of the parameters in the node's workflow static data.
- `checkExists` is true when a stored subscription matches the current URL and
  parameters. If the parameters changed for the same URL, it deletes the old
  subscription and lets n8n create a new one. A subscription for a *different* URL
  (n8n's test URL vs production URL) is left alone, so testing never tears down the
  live hook.
- `delete` treats an unknown id as already deleted; on a server error it logs a
  warning and keeps the id so n8n can retry.

## Development

```bash
npm ci
npm run lint    # n8n-node lint (strict, n8n Cloud rules)
npm test        # compiles to .test-dist/ and runs node:test — no n8n, no network
npm run build   # tsc → dist/, then copies icons and *.node.json codex files
npm run scan    # build + npx @n8n/scan-community-package . (n8n's pre-publish checks)
```

Tests are `test/*.test.cts` (TypeScript compiled to CommonJS) so n8n's lint,
which covers `*.ts` and forbids imports such as `node:test` in shipped code,
doesn't apply to them; they never ship (`files` is `dist` only). They cover the
signature helper (valid, rotated, tampered, stale and future timestamps,
malformed headers), request building, the trigger's
`checkExists`/`create`/`delete`/`webhook` and the action node's
`execute`/`loadOptions`, against small fakes of the n8n function contexts.

To try it in a local n8n: `npm run build && npm link`, then
`npm link n8n-nodes-kataven` inside `~/.n8n/custom`, and restart n8n
(https://docs.n8n.io/connect/create-nodes/build-your-node/set-up-your-development-environment.md).

No runtime dependencies (only Node's `crypto`), as n8n verification requires.
Releases are published to npm only by `.github/workflows/publish.yml` (GitHub
Actions, with npm provenance, as n8n's verification requires). It runs when a
GitHub release is published or when started by hand; never on a push. CI
(`.github/workflows/ci.yml`) runs lint, tests and the build on every push and
pull request.

## Support

support@kataven.ai, or open an issue in this repository.

## License

MIT

## Docs this was built from

- Node building reference: https://docs.n8n.io/connect/create-nodes/build-your-node/reference.md
- Credentials files: https://docs.n8n.io/connect/create-nodes/build-your-node/reference/credentials-files.md
- Submit community nodes / verification: https://docs.n8n.io/connect/create-nodes/deploy-your-node/submit-community-nodes.md
- Starter template (package.json, eslint config, publish workflow): https://github.com/n8n-io/n8n-nodes-starter
- Webhook lifecycle and `req.rawBody` signature pattern: n8n's own Stripe trigger, https://github.com/n8n-io/n8n/blob/master/packages/nodes-base/nodes/Stripe/StripeTrigger.node.ts
