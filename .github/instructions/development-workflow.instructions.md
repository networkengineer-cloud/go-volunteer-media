---
description: Workflow rules for the go-volunteer-media project
applyTo: '**'
---

# Development workflow

`CLAUDE.md` describes the architecture and conventions. The how-to guides in
`.claude/skills/*/SKILL.md` cover specific tasks: read the matching one before
adding an endpoint or a page, or touching authorization, uploads, CSS or tests.

## Branches and commits

- Never commit to `main`. Branch from it as `feature/`, `fix/`, `refactor/`,
  `docs/`, `perf/`, `test/` or `copilot/`, then open a pull request.
- Use Conventional Commits: `fix: reject expired reset tokens`.
- Keep each pull request to one topic.

## Documentation

- Don't create summary, status, plan or assessment `.md` files.
- Update `API.md` when an endpoint is added or changed. Update other docs when
  your change makes them wrong.
- Never edit `ROADMAP.md`: the Product Owner owns it. Report a finished feature
  in a "Roadmap Impact" section of the pull request, or in an issue labelled
  `roadmap-update`.

## Before opening a pull request

```bash
go build ./... && go vet ./... && gofmt -l internal/
go test ./...
cd frontend && npx tsc -b && npx vitest run
npm run test:e2e        # from frontend/, for UI changes
```

- New behaviour has tests.
- No secrets, `.env` files, `console.log` calls or commented-out code.
- UI changes work by keyboard, have labels, and are readable in dark mode.
