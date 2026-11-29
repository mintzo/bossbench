# Local release verification

`npm run package:mac` builds a ZIP for the current Mac architecture in `release/`. It uses ad-hoc signing and requires no Apple Developer credentials.

To ship a release, push a semantic version tag such as `v0.1.1` on the desired main commit. GitHub Actions sets the app version from the tag, tests and launches the packaged app on Apple silicon and Intel, then publishes both ZIPs to GitHub Releases. A tag such as `v0.2.0-beta.1` creates a prerelease. The README downloads and the in-app update check follow the latest stable release.

The local acceptance environment is macOS 27.2, Git 2.54.0, npm 10.9.2, and Electron 45.3.1 with Node 24.22.2. The host verification session used Node 23.11.1, which runs the workflows but is outside Vitest's declared supported engine range. Use a supported LTS Node release for a reproducible development setup.

Before a public release:

- Repeat the recorded workflows on a clean supported machine and both provider authentication modes to be advertised.
- Validate provider discovery outside a terminal PATH, unavailable credentials, unavailable selected models, cancellation, and quota freshness.
- Preserve preview isolation: project pages must not receive the Bossbench bridge, Node globals, unrestricted navigation, or privileged permissions.
- Run the inspection-and-feedback journey and direct completion journey with representative owners.
- Verify transfer using a bundle after removing the original repository and local runtime data.

Provider account limits are separate from task consumption. Unsupported windows are unavailable; failed refreshes preserve a stale timestamp when prior data exists. Costs are labeled with their source and estimate status. No subscription allowance is invented from local token totals.

Repository records and retained artifacts are local until exported or deliberately synchronized. Provider diagnostics and reports must not contain credentials. Full provider transcripts are not retained by Bossbench; durable plans, decisions, run summaries, checks, result revisions, and user-facing history are the recovery record.

## Owner walkthroughs

For inspection and feedback, create the sample with the demo provider, ask for a signup form, answer the color question, open the preview, submit the form, request a different color, inspect the new revision, and Complete. The prior revision should remain readable with acceptance disabled.

For direct completion, request a written assessment of the sample, wait for Ready, and drag its card to Complete without opening evidence. Restart the app and confirm that it remains Complete. Then archive, export a bundle outside the checkout, import into an empty folder, and restore the task. Automated versions of both journeys have run; a representative owner's ease of use still needs observation.

## Future platform checklist

| Area | macOS local evidence | Windows/Linux follow-up |
| --- | --- | --- |
| Runtime and SQLite | Development Electron app and restart journeys | Verify bundled Node/SQLite on supported architecture and OS versions. |
| Agent discovery/authentication | Installed Codex and native Claude, with explicit compatibility notes | Discover native executable paths outside terminal PATH; exercise advertised authentication modes. |
| Process ownership | Owned process groups, cancellation, loopback ports, and unknown-process recovery tests | Implement and test platform-specific identity/termination and occupied-port detection. |
| Filesystem/Git | Detached worktrees, dependency preparation, dirty-index preservation, guarded publication, artifact path checks, bundles | Verify case sensitivity, drive/UNC paths, permissions, symlinks, locks, and atomic rename behavior. |
| Desktop security | Isolated preview/artifact windows and validated IPC in native journeys | Repeat sandbox, navigation, permission, file-dialog, lifecycle, and privileged-bridge checks. |
| Distribution | Ad-hoc-signed application ZIPs and manual updates | Select and validate native packaging when adding a platform. |
