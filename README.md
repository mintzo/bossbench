<h1 align="center">
  <img src="docs/assets/readme/bossbench.svg" alt="Bossbench — visual review for coding agents" width="100%">
</h1>

<p align="center">
  <a href="#run-locally"><img src="https://img.shields.io/badge/macOS-source_build-4659C9?style=flat&amp;logo=apple&amp;logoColor=white" alt="macOS source build"></a>
  <a href="docs/adr/006-provider-portability.md"><img src="https://img.shields.io/badge/agents-Codex_%2B_Claude_Code-5B459F?style=flat" alt="Supported agents: Codex and Claude Code"></a>
  <a href="https://github.com/mintzo/bossbench/issues"><img src="https://img.shields.io/badge/GitHub-Issues-334155?style=flat&amp;logo=github&amp;logoColor=white" alt="GitHub Issues"></a>
</p>

<p align="center">
  <a href="#run-locally"><strong>Try the sample</strong></a> ·
  <a href="#the-task-board">The task board</a> ·
  <a href="docs/GUIDE.md">User guide</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

**See what your coding agent changed before you approve it.** Drag the divider across matching screenshots of the same view. Pin feedback to a spot that needs work, ask for another revision, or apply the result to your branch. Bossbench runs Codex and Claude Code tasks in Git worktrees on your Mac.

<a href="docs/assets/readme/before-and-after.gif">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme/review.webp">
    <img src="docs/assets/readme/before-and-after.gif" width="100%" alt="Bossbench’s Review slider moves between two Fieldnotes newsletter revisions. The plain signup becomes an evergreen panel with contour lines and a brighter Subscribe button.">
  </picture>
</a>

*Two revisions of a sample newsletter signup, recorded in the Review tab.* [View the full review screen](docs/assets/readme/review.webp)

## Run locally

On macOS, install Git, npm 10 or newer, and a supported Node.js LTS version (22.13+ in the 22.x line, 24.x, or 26.x). The sample runs with a built-in demo agent and needs no model account.

```sh
git clone https://github.com/mintzo/bossbench.git
cd bossbench
npm ci
npm run dev
```

1. Select **Try the sample**, then **Add task**.
2. Enter “Add a newsletter signup. Ask me which accent color to use.” Select **Start task**, then pick a color when Boss asks.
3. Open the result’s **Review** tab and check the verification results. Choose **Request changes** for another revision or **Approve & apply** to commit the accepted change to the sample’s primary branch.

To run the same workflow from the terminal, use `npm run demo` after installation. To work on your own code, choose **Connect a project**, select a Git repository with at least one commit, and use an authenticated Codex or Claude Code connection.

To get a comparison on your own task, ask the worker to capture the same view at the same width before and after the change. Bossbench can also compare the current capture with a matching one from an earlier revision, as shown above.

## The task board

Describe an outcome to Boss and follow the work on one board. In the Fieldnotes sample below, one worker is running checks, a second task needs a color decision, and the first signup change has already landed on `main`.

[![Bossbench board for the Fieldnotes sample. One task is running checks, another asks which accent color to use, and a third has been applied to main.](docs/assets/readme/board.webp)](docs/assets/readme/board.webp)

- **Give Boss context.** Mention a file, task, or saved decision with `@` in project chat. Turn the discussion into a backlog task or start work from the conversation.
- **Split a larger change.** Boss can delegate independent tickets, track their dependencies, and assemble them into one result for you to review.
- **Keep the handoff with the code.** Task history, decisions, and review artifacts live on the separate `bossbench/state` branch. Export a project bundle to bring that history to another machine.

See the [user guide](docs/GUIDE.md) for project setup, agent settings, and recovery. For development, start with [build and verification](docs/GUIDE.md#build-and-verify) or the [architecture decisions](docs/adr).
