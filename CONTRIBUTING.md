# Contributing to Orca

Start with the [sample task](README.md#run-a-sample-task) or the [empty panel smoke test](README.md#first-run-the-panel). Browse [open issues](https://github.com/blrbiran/Orca/issues) before filing a report or starting a change. For a larger change, share the use case in an issue first.

## Work locally

Use macOS or Linux, Node.js 22.13.1 or newer, Git, and Python 3.9 or newer for the homepage check. The sample uses a simulated worker. Running a real task requires a signed-in Claude Code, Codex, or oh-my-pi CLI. Read the [repository rules](AGENTS.md) for test scope and isolated state.

```sh
npm ci
npm run build
npm test
```

`npm ci` installs the ccloop revision in the lockfile. If Git asks for SSH credentials, use the [HTTPS install command](README.md#install-over-https). `npm test` selects tests affected by your patch and prints any setup it still needs. To check the homepage and its task fixture directly:

```sh
python3 .github/scripts/check-site.py
npm test -- tests/control/sampleTask.test.ts
python3 -m http.server 8000 --bind 127.0.0.1 --directory docs
```

Open `http://127.0.0.1:8000/` to preview the static site. Use a temporary home and a throwaway repository for panel or task checks.

## Report or submit a change

- For a bug, provide the Orca tag or commit, relevant environment and CLI versions, the shortest steps or commands that reproduce it, and the expected and actual result. Prefer a small fixture you can share. Remove credentials, private paths and project data from logs or screenshots.
- For a feature, describe what you are trying to do, where you get stuck, and what would count as success.
- For a PR, use a topic branch, keep the diff scoped, link the relevant issue, and record the commands you ran and their outcomes. Add a screenshot for a visible change.

Follow the [Code of Conduct](CODE_OF_CONDUCT.md). Use the [security policy](SECURITY.md) for potential vulnerabilities.
