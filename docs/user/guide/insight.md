# Use Insight Agent on Windows

English | [中文](insight.zh.md)

Follow this guide to download Insight Agent and generate your first report with citations. Install the prerequisites once. **Already set up?** Go to [restart and find your reports](#restart).

Insight Agent runs on your computer and opens in a browser. Public searches and cloud models need internet access. Your model provider may charge for usage. Read the [safety notice](../../../SAFETY.md) before you start. Choose a workspace folder that the assistant has permission to access.

## 1. Install the prerequisites

Install [Node.js 24 LTS](https://nodejs.org/en/download) and [Git for Windows](https://git-scm.com/install/windows). Press `Win + R`, type `cmd`, and press Enter to open Command Prompt.

Run each line separately. The first two commands check your installation. The third installs the version of pnpm that the project uses.

```bat
node -v
git --version
npm install -g pnpm@11.28.5
pnpm --version
```

Continue when you see Node.js `v24.x.x`, a Git version, and pnpm `11.28.5`. If a command fails, check [troubleshooting](#help) before continuing.

## 2. Download and start Insight Agent

Open the [Insight Agent repository](https://github.com/ZhouZhixian2021/insight-agent) and keep the default `master` branch. The command below includes the address under the green **Code → HTTPS** menu. You can skip the ZIP download.

In File Explorer, create or open a folder for the application, such as `E:\agent`. Click the address bar, type `cmd`, and press Enter. Wait for each command to finish before running the next one.

```bat
git clone https://github.com/ZhouZhixian2021/insight-agent.git
cd insight-agent
pnpm install
pnpm run build:artifacts
pnpm run insight:web
```

The first three commands download the project, open its folder, and install its dependencies. The fourth builds the application and can take several minutes. The last starts the service. Look for `dsh web:` in the terminal. Your default browser opens the local page, normally at `http://localhost:3080`.

**Keep this command window open while using Insight Agent.** If the browser does not open, copy the full link from this launch into the browser, including everything after `?token=`. Keep this link private and out of shared screenshots.

## 3. Set up a model and workspace

The page may show the name DeepSeek Harness or DSH. If you see **Get started**, choose **Sign in** or **Add API Key**. Once connected, skip to workspace selection.

1. **Connect a model.** Sign in to DeepSeek under **Settings → Account**, or enter a [DeepSeek API key](https://platform.deepseek.com/) under **Settings → Models** and save it. Choose either method. See [model configuration](providers.md) for other providers. Keep keys out of chat messages.
2. **Choose a workspace.** Click **Choose workspace**. If a menu opens, click **Add workspace**. Select a dedicated folder, such as a new `E:\InsightWorkspace` folder. Selecting a workspace enables the message box.
3. **Select Insight.** Click **New session**. Before sending the first message, click the current mode name, such as **Standard mode**, and choose **Insight / 洞察**. Check that this name appears before you send the request.

## 4. Run your first investigation

Start with a focused question. Try sending this request.

> Investigate the ports and external display support on the Apple Mac mini (M4). Prioritize official specifications and check the limits on simultaneous displays. Submit a plan first and generate a report after I approve it.

1. **Set the scope.** If prompted, select your priorities and add any constraints. Let the assistant find sources if you have no preferred websites.
2. **Review the plan.** On the **Plan review** card, check the subject, questions, and sources. Select **Request changes** to explain any corrections. The background investigation starts after you click **Approve**.
3. **Follow progress.** Check the task card in the same session for search, reading, review, and writing progress. Send the request only once.
4. **Read the result.** Expand **Report content** for a product, technology, or conference investigation. For a paper review, choose **Preview report**. Follow citations to check the sources. Select **Download HTML** to keep the layout or **Download Markdown** to edit the text.

If the card shows a draft or lacks a report, check the reasons and unanswered questions. Provide original sources or narrow the scope and submit a new plan. On a web task, **Investigate this question** fills in a follow-up message. Check and send the message, then review the new plan.

## 5. Try other research questions

All four types use **Insight / 洞察**. Describe the subject, question, and desired result. Include any date, version, or source constraints.

| Type | Example request |
| --- | --- |
| Product | Compare color accuracy and latency on the Dell U2723QE and U2725QE monitors. List official specifications and independent measurements separately. |
| Technology | Investigate reranking methods for retrieval-augmented generation (RAG). Use papers and open-source projects to compare accuracy, latency, and deployment costs. |
| Conference | Review the Swift sessions at WWDC 2024. Summarize key changes from the talks and identify questions for further research. |
| Paper review | Read papers on knowledge distillation for large language models from 2024 and 2025. Compare training methods, experiments, and results. Explain which measurements are comparable. |

<a id="restart"></a>

## Restart and find your reports

Open the original `insight-agent` folder containing `package.json` and `scripts`. Type `cmd` in the File Explorer address bar and press Enter. For everyday use, run just this command.

```bat
pnpm run insight:web
```

Select the original workspace in the sidebar and reopen the session to find its task card. Ask follow-up questions about existing findings there. If a web investigation stopped unexpectedly, send “Please resume the interrupted web investigation” in that session.

Closing the browser tab leaves the service running. Once your tasks finish, press `Ctrl + C` in the command window to stop the service. The application stores sessions and local settings in `.dsh-runtime` under the application folder by default. Keep this directory and download separate copies of important reports.

<a id="help"></a>

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| Windows cannot find `node`, `git`, or `pnpm` | Reopen Command Prompt after installation and check the versions again. If PowerShell blocks scripts, use `cmd` as described above. |
| The `insight-agent` folder already exists | Leave the existing folder intact. Check that it contains this project. If you already installed it, follow the restart steps above. |
| Missing `package.json` or build files | Make sure the current folder is `insight-agent`. If setup was incomplete, run `pnpm install` followed by `pnpm run build:artifacts`. Start the service once both commands succeed. |
| Installation cannot reach GitHub or npm | Check that your network and proxy allow access to GitHub and the npm registry. Retry the failed step once connected. |
| Authentication required or HTTP 431 | Use the full link printed for the current launch. If 431 persists, clear browser site data for `localhost` only, then reopen the full link. This may sign you out of other local apps. |
| Port 3080 is in use | If the original service is running, use the link from that window. Alternatively, run `pnpm run insight:web -Port 3081` in the project folder and use the new link. |
| The page opens without an Insight mode | Verify that you downloaded `ZhouZhixian2021/insight-agent`. Run `pnpm run insight:web` from that folder. Start a new session and select **Insight / 洞察** before sending a message. |
| Previous conversations are missing | Start from the original application folder and select the original workspace. If you moved the application, use `pnpm run insight:web -RuntimeHome "E:\agent\insight-agent\.dsh-runtime"` with the actual path to your original data. |
