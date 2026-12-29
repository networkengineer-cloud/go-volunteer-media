# Claude access (MCP server)

The app serves a read-only [MCP](https://modelcontextprotocol.io) server at
`/mcp`, so Claude can answer questions such as "what changed with Biscuit since
Tuesday?" or "get me ready for my shift". You sign in with your normal portal
login and Claude sees what you can see in the app, minus volunteers' contact
details.

It is a pilot for named users. The LaunchDarkly flag `mcp-pilot` decides who
can use it. For everyone else, and while the flag is off, every route is a 404.

## Tools

| Tool | What it returns |
| --- | --- |
| `get_animal` | One animal's profile, notes, photo and video links, past names and bite incidents |
| `list_animals` | A group's animals with status and latest note |
| `list_changes` | Everything new since a time: notes, media, group updates, renames, status changes, bite incidents |
| `pre_shift_summary` | Your next shift, what changed since your last one, animals that need care and how to handle them, every animal's tags, open coverage requests |
| `list_shifts` | Who is on shift, for up to 31 days |

`pre_shift_summary` is meant to be enough to handle the animals safely:

- `attention` has the animals in bite quarantine, vet care or behavior
  modification, or with a bite in the last 30 days. Each comes with its
  `description`, `trainer_notes`, `tags` and bite details, never cut off. At
  most 100 animals are listed; `attention_truncated` says when there are more.
- `animals` has every animal at the shelter in the shift's group with its
  `tags` (an empty list if it has none), whether or not anything changed. Like
  `list_animals`, it leaves out fostered and archived animals. Without a coming
  shift it covers all your groups, or the one you asked for.
- `changes` has every note since your last shift about animals in bite
  quarantine, however many there are, in full. Of all other changes it has at
  most the newest 100; `changes_truncated` says when there are more. Their texts
  are cut off after 3,000 characters. Any item with a cut text has
  `"truncated": true`; read the remainder in the portal.

Claude accepts about 150,000 characters per result, so a summary over 120,000
is made smaller, older changes first:

1. Texts that aren't about animals in bite quarantine are cut to 600 characters.
2. Those changes are dropped, and `changes_truncated` is set.
3. Only if that isn't enough, texts about animals in bite quarantine are cut
   too, and `note` says so. Those notes are never dropped.

`attention` and `animals` are never made smaller.

`list_changes` cuts texts off after 600 characters, and `get_animal` cuts notes
off after 3,000.

There are no tools that change anything. Dates mean the shelter's calendar day.

## Setup

Do this once per environment. Dev and prod have separate SDK keys and separate
users.

1. **Create the flag in LaunchDarkly.** Make a boolean flag with the key
   `mcp-pilot`. In the environment, add a rule for the context kind `user`:
   attribute `name`, *is one of*, your username, serving **true**. Set the
   default rule to **false**. Turn targeting **on**. Copy the username from the
   portal's Users page: upper and lower case have to match.
   A rule follows the username, not the person. When an admin changes the
   username of someone in the rule, change it there too: the old name is free
   for another account. To follow the person, add an individual target with
   their `public_id` as the key instead.
   LaunchDarkly lists people it has seen by username, with that key.
2. **Copy the SDK key.** In LaunchDarkly's settings for that environment, copy
   the **server-side SDK key** (it starts with `sdk-`).
3. **Give the app the key.** In the environment's HCP Terraform workspace, add a
   Terraform variable `launchdarkly_sdk_key` with the key as its value and mark
   it *Sensitive*. Then run a Terraform plan and apply for that environment;
   `scripts/deploy-ghcr-az.sh` only changes the image and doesn't add the key.
   Outside Terraform, set the environment variable `LAUNCHDARKLY_SDK_KEY`.
4. **Check it.** `curl -i -X POST https://www.myhaws.org/mcp` should answer 401.
   A 404 means the flag is off or the app can't reach LaunchDarkly. If curl
   works but Claude can't connect, look in Cloudflare's security events: claude.ai
   calls from Anthropic's servers, which bot protection may block. Allow `/mcp`,
   `/oauth/token` and `/.well-known/oauth-*`.

`FRONTEND_URL` must be the address people use for the portal, because the
sign-in addresses are built from it. Terraform already sets it.

## Connect Claude

**claude.ai, desktop and mobile.** Under *Settings → Connectors*, add a custom
connector:

- URL: `https://www.myhaws.org/mcp` (for dev, `https://dev.myhaws.org/mcp`).
  It must be the `FRONTEND_URL` followed by `/mcp`, exactly.
- OAuth client ID, under the advanced settings: `myhaws-claude`
- OAuth client secret: leave empty

Then connect, log in to the portal if asked, and choose **Allow**.

**Claude Code.**

```bash
claude mcp add --transport http --client-id myhaws-claude myhaws https://www.myhaws.org/mcp
```

Then run `/mcp` in Claude Code and pick `myhaws` to sign in.

## Turn it off

- **For everyone:** turn the flag off in LaunchDarkly. The next call is a 404.
- **For one person:** take them out of the rule, or remove their target.
- **One connection:** remove the connector in Claude. That deletes Claude's copy
  of the tokens. An unused connection lapses after 30 days. To end it on the
  server at once, turn the flag off or delete the connection's row from
  `mcp_grants`. Changing your password doesn't end it.

If LaunchDarkly becomes unreachable, the app keeps the last known flag for up to
about 7 minutes and then treats it as off: it can take 5 minutes to notice a
connection that died silently, and it then waits 2 more in case it comes back.
So a flag you turn off during an outage can look on for that long.

## How it works

- The code is in `internal/mcpserver` (server, OAuth and tools) and
  `internal/featureflag`. Queries shared with the REST API are in
  `internal/handlers/queries.go`.
- Sign-in is OAuth 2.1 with PKCE. There is one fixed client ID and no client
  registration. Codes can only be sent to Claude's own callback or to an app on
  your computer (Claude Code), and the approval page says which.
- Codes last 5 minutes, access tokens 1 hour. A refresh token works once and is
  replaced. Using an old one again later ends the connection, so if Claude loses
  the reply to a refresh and retries after a minute, you have to connect again.
  Only hashes are stored (`mcp_grants`, `mcp_tokens`).
- MCP tokens don't work on the REST API, and app logins and API tokens don't
  work on `/mcp`.
- LaunchDarkly receives your `public_id` and username, or the word `anonymous`
  before sign-in. It never gets a numeric ID, real name or email.
- Every tool call is logged as the audit event `mcp_tool_call` with the user's
  ID, tool, time and whether it worked, never what was asked or returned.

## Limits

- "Last shift" is worked out from today's schedule, because old schedules aren't
  kept. A shift you covered is missed if the other person later removed that
  slot from their schedule.
- Only an animal's latest status change is known. Edits to other profile fields,
  or to existing notes, aren't recorded.
- Bulk edits used to leave bite incidents open and record none for animals moved
  into quarantine, and the next release then closed every open incident with the
  same end date. Claude and the animal's page say the end date is unknown when an
  incident was left open, or has exactly the same end date as a later one that
  began before it. If that later quarantine was never recorded, the wrong end
  date can't be told apart and is still shown. An animal already in quarantine
  through a bulk edit can still show missing or old dates until someone corrects
  them on its edit page.
- Quarantine dates that the portal filled in used to be the UTC day, so ones saved
  on a US evening can be a day late (the end date up to three, over a weekend).
  They aren't corrected automatically.
- Photos and videos are links, not files.

## Local development

Without an SDK key every MCP route is a 404. With a key from a LaunchDarkly test
environment:

```bash
LAUNCHDARKLY_SDK_KEY=sdk-... go run ./cmd/api
claude mcp add --transport http --client-id myhaws-claude myhaws-local http://localhost:5173/mcp
```

The tests need no key; they use LaunchDarkly's offline test data:

```bash
go test ./internal/mcpserver ./internal/featureflag
cd frontend && npx playwright test connect-claude
```
