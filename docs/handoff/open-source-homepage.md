# Orca homepage release handoff

## Source and verification

- The public install path is Git source followed by `npm ci` and `npm run build`. The 2026-12-13 homepage baseline is [`f7e6a9443fc35f384be0ee37345823bc2606360a`](https://github.com/blrbiran/Orca/commit/f7e6a9443fc35f384be0ee37345823bc2606360a). Its manifest is `orca@0.1.0` with `private: true`, and it pins ccloop at `8f520378e0f294c2e4adaec389b2ad2537c09051`. The npm registry's `orca` name belongs to a different project.
- The newest public [Git tag](https://github.com/blrbiran/Orca/tags) at that baseline was `v0.1.1` at `03ac8c0cd2a2f384f12e0eba0298830ec5b8ce67`. The GitHub Releases list was empty. Use the homepage's `main` checkout for the new sample. The earlier tag predates it.
- Preview with `python3 -m http.server 8000 --bind 127.0.0.1 --directory docs` and open `http://127.0.0.1:8000/`. The site has no build step. `python3 .github/scripts/check-site.py` checks local page targets, and `npm test -- tests/control/sampleTask.test.ts` prints a real Git diff from the simulated-worker fixture. The [empty panel smoke test](../../README.md#first-run-the-panel) also needs no model account. For a provider run, follow the separate [agent walkthrough](../../README.md#run-one-task-with-your-agent) in a throwaway repository.
- For a future authorized release, record the tag, exact published commit (`git rev-parse HEAD`), `npm pkg get version private`, and the lockfile pin with the verification log. Run the repository's tag gate with `ORCA_RELEASE_TAG=<tag> npm run verify` for that release, then update the install version and links if the published source path changes.

## GitHub administrator handoff

1. After merging the reviewed commit into `main`, set **Settings → Pages → Deploy from a branch → main → /docs**. Wait for the Pages deployment and verify the URL GitHub displays, including the Quickstart link and the assets on the project subpath. At the baseline GitHub reported Pages disabled and the default project URL returned 404. [GitHub Pages setup](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
2. Set the repository's **About → Website** to the verified Pages URL. Add the same URL near the README quick links once it resolves publicly.
3. Upload [the 1280×640 social preview](../assets/orca-social.png) in **Settings → General → Social preview**. It uses the homepage's task fixture. [GitHub social preview settings](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/customizing-your-repositorys-social-media-preview)
4. In **Settings → Advanced Security**, enable **Private vulnerability reporting** and verify **Security → Advisories → Report a vulnerability** with a signed-in non-maintainer account. The GitHub setting returned `false` at the baseline. [GitHub private reporting settings](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/configure-vulnerability-reporting/configure-for-a-repository)
5. Confirm the Bug report and Feature request forms appear under **New issue** and that the PR check completes. Publish and pin the Start here issue after checking for an existing equivalent. Apply the `good first issue` label to the two drafts below if their work is still open.
6. Once a public Studio URL is confirmed, link the **Orca Studio** heading on the homepage and the matching paragraph under **Optional integrations** in the README. For two-machine acceptance, review a kept Orca branch on the first machine, publish it to an authorized remote, and retest the exact SHA from Studio on a second machine. The maintainer or user compares both commit IDs and the check results.

## Issue draft for Start here

### Start here · run your first Orca sample

Orca is a local panel for running coding tasks and reviewing the branch they produce. Try the [sample task](https://github.com/blrbiran/Orca/blob/main/README.md#run-a-sample-task) to see the diff in a temporary repository. The [empty panel smoke test](https://github.com/blrbiran/Orca/blob/main/README.md#first-run-the-panel) shows how the CLI starts and reads a panel without an agent account.

If you get stuck, share the Orca commit, your OS and Node.js version, the command that failed, and a redacted result in a bug report. If you want to contribute, see the [contribution guide](https://github.com/blrbiran/Orca/blob/main/CONTRIBUTING.md) and look for the `good first issue` label. For security reports use the [security policy](https://github.com/blrbiran/Orca/blob/main/SECURITY.md).

## Good first issue drafts

### Explain empty-panel `status` warnings in the troubleshooting guide

The empty-panel walkthrough succeeds with `ok panel` and an empty group list. The same command emits warnings about the uninstalled service and missing agents table, which can make a healthy first run look broken.

Add a short section to `docs/troubleshooting.md` that shows the expected warnings and tells readers where to configure a real agent. Verify every example by running the README smoke test in a temporary home. Acceptance is that a reader can distinguish these warnings from an unreachable panel without having to install a service.

### Check homepage font paths in the static site check

`.github/scripts/check-site.py` catches missing HTML link and asset targets. A bad `url(...)` in `docs/homepage.css` can still pass that check and silently fall back to system fonts.

Extend the check to cover the local CSS font files. Demonstrate that the normal checkout passes and that a bad relative font path in a temporary copy exits nonzero with the offending path. Keep the check usable with the Python standard library.
