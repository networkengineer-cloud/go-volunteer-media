---
name: roadmap-update
description: "Use when a feature is complete, or a change affects the roadmap, and the Product Owner needs to be told."
disable-model-invocation: true
argument-hint: [feature name or PR number]
---

# Communicating Roadmap Updates

**ROADMAP.md is read-only for developers and agents.** Only the Product Owner updates it. Your job is to communicate completions clearly so the PO can act on them.

There are two ways to communicate a roadmap-impacting change:

---

## Option A — Open a GitHub Issue (for completed features)

Create an issue with the `roadmap-update` label using this template:

**Title:** `[Roadmap Update] <Feature Name>`

**Body:**
```markdown
## Feature Completed

**Feature name:** <exact name as it appears or should appear in ROADMAP.md>
**Completed in PR:** #<PR number>
**Branch merged:** <branch name>

## What was implemented

<2–4 sentence description of what was built and how it fits the roadmap>

## Acceptance criteria met

- [ ] <criterion 1>
- [ ] <criterion 2>

## Notes for Product Owner

<Any caveats, follow-up items, or scope changes the PO should know about>
```

**Labels to apply:** `roadmap-update`

Open it with `gh issue create --title "[Roadmap Update] <Feature Name>" --label roadmap-update --body-file <file>`,
with the body written to a file from the template above.

---

## Option B — Add a "Roadmap Impact" section to the PR description

When the PR itself is the natural place to record the change, add this section to the PR body:

```markdown
## Roadmap Impact

**Feature:** <Feature name>
**Status:** Complete / Partial / In Progress
**Notes:** <What changed, any scope adjustments, follow-on work needed>
```

---

## What NOT to Do

- ❌ Do not edit `ROADMAP.md` directly — your change will be reverted
- ❌ Do not open a PR that modifies `ROADMAP.md`
- ❌ Do not assume the PO saw a PR merge — explicitly create an issue if the feature is significant

---

## Example Issue

**Title:** `[Roadmap Update] Animal Profile Group Sessions`

**Body:**
```
## Feature Completed

**Feature name:** Animal Profile - Group Sessions
**Completed in PR:** #87
**Branch merged:** feature/group-session-comments

## What was implemented

Added SessionMetadata to animal comments, allowing volunteers to record session
goal, outcome, behavior notes, medical observations, and a 1–5 rating alongside
each comment. Data is stored as JSONB in the animal_comments table.

## Acceptance criteria met

- [x] Volunteers can add session metadata when commenting
- [x] Session notes are visible on the animal profile
- [x] Admins can view and export session history

## Notes for Product Owner

Session notes are not yet filterable by date range — that can be a follow-on task.
```
