<h1 align="center">
  <img src="docs/assets/readme/bossbench.svg" alt="Bossbench — mission control for coding agents" width="100%">
</h1>

<h2 align="center">Stop managing chats. Start managing agents.</h2>

Boss is your AI project manager. Tell it what you want to build. It plans the work, delegates independent tasks to coding agents in parallel, and tracks them on one board. You can see who’s working and who needs an answer without babysitting a row of terminals.

<p align="center">
  <strong>Download now for Mac</strong> ·
  <a href="https://github.com/mintzo/bossbench/releases/latest/download/Bossbench-macOS-arm64.zip">Apple silicon</a> ·
  <a href="https://github.com/mintzo/bossbench/releases/latest/download/Bossbench-macOS-x64.zip">Intel</a>
</p>

<p align="center">
  <a href="docs/adr/006-provider-portability.md"><img src="https://img.shields.io/badge/agents-Codex_%2B_Claude_Code-5B459F?style=flat" alt="Supported agents: Codex and Claude Code"></a>
  <a href="https://github.com/mintzo/bossbench/issues"><img src="https://img.shields.io/badge/GitHub-Issues-334155?style=flat&amp;logo=github&amp;logoColor=white" alt="GitHub Issues"></a>
</p>

## Watch Bossbench in 60 seconds

Follow a newsletter signup from the first request to an approved commit. See two tasks run in parallel, answer a worker’s question, and review the visual change.

https://github.com/user-attachments/assets/7b044284-382a-4363-bc6a-32319b1f9709

<p align="center">
  <a href="docs/assets/readme/bossbench-walkthrough.mp4">Open the MP4</a> ·
  <a href="#run-locally"><strong>Try the sample</strong></a> ·
  <a href="docs/GUIDE.md">User guide</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

## Compare changes before you approve

<a href="docs/assets/readme/before-and-after.gif">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme/review.webp">
    <img src="docs/assets/readme/before-and-after.gif" width="100%" alt="Bossbench’s Review slider moves between two Fieldnotes newsletter revisions. The plain signup becomes an evergreen panel with contour lines and a brighter Subscribe button.">
  </picture>
</a>

The worker redesigned this newsletter signup. Drag the divider in **Review** to compare the two captures, pin feedback to the part you want changed, or approve the revision for your branch. [View the full review screen](docs/assets/readme/review.webp)

## Run locally

To install a release, unzip the download for your Mac and drag Bossbench into Applications. These builds use free ad-hoc signing. macOS may ask you to approve the first launch in **System Settings → Privacy &amp; Security**. When a newer release is available, use the download link in the app, then quit Bossbench and replace the copy in Applications.

For private releases, sign in to GitHub in your browser to download. Bossbench can check for private updates using an existing GitHub CLI login with repository access. You can also open **Help → View Bossbench releases**.

On macOS, install Git, npm 10 or newer, and a supported Node.js LTS version (22.13+ in the 22.x line, 24.x, or 26.x). The sample runs with a built-in demo agent and needs no model account.

```sh
git clone https://github.com/mintzo/bossbench.git
cd bossbench
npm ci
npm run dev
```

1. Select **Try the sample**, then **Talk to Boss**.
2. Send “Add a newsletter signup. Ask me which accent color to use.” Boss creates the task. Answer the color question on the board to let the worker continue.
3. Open the result’s **Review** tab and check the verification results. Choose **Request changes** for another revision or **Approve & apply** to commit the accepted change to the sample’s primary branch.

To run the same workflow from the terminal, use `npm run demo` after installation. To work on your own code, choose **Connect a project**, select a Git repository with at least one commit, and use an authenticated Codex or Claude Code connection.

To get a comparison on your own task, ask the worker to capture the same view at the same width before and after the change. Bossbench can also compare the current capture with a matching one from an earlier revision, as shown above.

## The task board

Routine work moves on its own. In this sample, one worker is checking the signup while another task waits for a color choice. Answer **Green** on the card and that task resumes. For a larger feature, Boss tracks dependencies and can bring several tickets back for one approval.

The **Event stream** shows what just happened across the board. Open **View activity** on a card to see the current command, how long it has been running, and the worker’s latest update.

[![Bossbench board for the Fieldnotes sample. One task is running checks, another asks which accent color to use, and a third has been applied to main.](docs/assets/readme/board.webp)](docs/assets/readme/board.webp)

## What you control

- **Your code.** Workers start from a local commit and make changes in separate worktrees. You decide which revision gets applied to your primary branch. Task history, decisions, and review artifacts travel with the repository on `bossbench/state`.
- **Your models.** Use your own authenticated Codex or Claude Code connection. In **Project settings → Agents**, choose a provider, model, and effort for each role. The chosen provider processes the prompts and project context sent to it. [Provider and permission details](docs/adr/006-provider-portability.md)
- **Your resources.** Cap concurrent jobs per project, per provider, or across your Mac. Give tasks that share a test database the same resource key so they take turns. The **Intelligence** tab breaks down elapsed time and available token usage by role and run.

## Development and feedback

Trying Bossbench on a real project? Tell us what you delegated, when you had to step in, and whether the evidence was enough to approve the change. [Share workflow feedback](https://github.com/mintzo/bossbench/issues/new?template=workflow-feedback.md)

Bossbench currently runs from source on macOS. See the [release readiness notes](docs/LOCAL_RELEASE.md) for installer and licensing plans, the [user guide](docs/GUIDE.md) for setup and recovery, and the [contributing guide](CONTRIBUTING.md) to work on the project.
