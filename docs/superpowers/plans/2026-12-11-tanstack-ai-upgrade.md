# TanStack AI 1.13 upgrade and assistant token plan: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the assistant and MCP server from TanStack AI 1.0.0 to the newest set that installs. Fix the metered Sonnet 5.5 price. Delete the workarounds the new adapter makes redundant. Set the one remaining token lever, effort, by measurement.

**Architecture:** No new modules. The upgrade lets `@tanstack/ai-anthropic` take over two things Confire built around 1.0.0:
- the mid-conversation channels (`model.ts` `chatAdapter`);
- the thinking-replay guard (`route.ts` `prefixHash`, `threads.ts` `replayable`). The adapter now sends `thinking.block_binding: drop_block`, which makes the guard redundant.

The `@tanstack/ai-mcp` patch is regenerated for 1.4.0. These stay as they are:
- one cached system breakpoint plus top-level caching;
- skill tools held back until a skill is loaded;
- `fallbacks: "default"`.

**Tech Stack:** Bun; `@tanstack/ai` 1.13.1, `@tanstack/ai-anthropic` 1.3.1, `@tanstack/ai-mcp` 1.4.0 (patched), `@tanstack/ai-skills` 1.0.7, `@tanstack/ai-react` 1.4.0; Claude Sonnet 5.5.

**Spec:** `docs/superpowers/specs/2026-10-24-ai-assistant-design.md` (§4.4 provider seam, §11–§13). Task 3 adds §14 (2026-12-11), which records these decisions. The research behind them is below.

## Findings (2026-12-11)

**Versions.**
- Installed today: every `@tanstack/ai*` package at 1.0.0.
- Latest on npm: ai 1.13.1, ai-anthropic 1.4.0, ai-mcp 1.4.1. But ai-anthropic 1.4.0 (as a peer) and ai-mcp 1.4.1 (as a dependency) need `@tanstack/ai` ^1.14.0, which is in the changelog but not published.
- The newest set that installs is **ai 1.13.1, ai-anthropic 1.3.1, ai-mcp 1.4.0, ai-skills 1.0.7, ai-react 1.4.0**. ai-client 1.5.0 comes with ai-react.
- All 31 symbols the repo imports from these packages exist in that set.

**What the set changes for Confire:**

| Change (version) | Effect here |
|---|---|
| Sonnet and Haiku 5.5 join the adapter's channel table as `{ tools: true, systemPrompts: true }` (ai-anthropic 1.2.1) | `chatAdapter()`'s `Object.assign` is redundant. The system-prompt channel turns on too: a page's model block that joins mid-thread goes in as a mid-conversation system message, and the cached history holds. |
| The adapter sends `thinking.block_binding: { prefix_mismatch_behavior: "drop_block" }` and its beta whenever thinking is on (1.2.2) | The API drops a replayed thinking block that no longer binds, instead of returning a 400. `prefixHash`, `replayable`, `thinkingRefused` and `resetThinking` become redundant. `replayable` also now costs tokens: it strips thinking whenever the prefix changes, which rewrites history the API would have kept. |
| ai-mcp 1.4.0 still has no `instructions` option, and its confirmation form still requires a `value` field | The patch is still needed. Regenerate it for 1.4.0. |
| ai-react 1.4.0 moves `@tanstack/markdown` from 0.0.13 to ^1.2.0 under `TextPart` | Someone needs to look at the chat panel's markdown. |
| `emitActivity` is required on hand-built middleware contexts (ai 1.10) | No test builds one (checked). |

**Measured token profile** (dev `ai_usage`, 2026-10-25 → 2026-12-11, at list prices):

| Slice | Calls | Cost | Where it went |
|---|---|---|---|
| Sonnet chat, all | 358 | $14.19 metered | Cache writes $8.10; cache reads $1.14 (metered as $2.27); output $2.11; input $1.79 |
| … week of 2026-11-02 | 60 calls over an 80k prompt | $5.09 of the writes | Single steps that added 100–166k tokens, and two ~190k cache rewrites after 13–14 minutes idle |
| … since 2026-11-09 | 64 | $1.06 | Writes $0.74, mostly the 14.6k-token prefix written at each thread start. Hit rate ~89%. No call over 80k. |
| Sonnet research | 46 | $6.89 | All on 2026-11-30, from the per-company design that the CRM spec replaced with Haiku the same day. $0.01 since. |

- The meter charges Sonnet 5.5 cache reads at $0.20/MTok. The live price is $0.10 (pricing page, checked 2026-12-11).
- Context editing (trigger 80k, clear at least 20k) never cleared in the traced threads: the largest prompt drop was 7k. As configured, a clear would rewrite ~60k of cache ($0.15) to save $0.002 per later call.
- Conclusion: for its traffic, the chat's spend is already close to the minimum. Three free wins are left: the price fix, the upgrade's deletions, and context-editing values that keep clears rare and large. Effort is the one lever that trades quality, so the eval decides it.

## Global Constraints

- Work in a Herdr worktree. Run `confire-wt claude ai-upgrade`, then `EnterWorktree` with path `/home/benataz02/.herdr/worktrees/confire/ai-upgrade`. Never use `git worktree add`. Never run `bun install` or `bun run dev` in the main checkout: that is the user's live stack.
- Before Task 1, run `bun run db:test`, then `bun test` from the worktree root, and record which tests fail. That list is the baseline: a task passes when it adds no failure to it.
- Pin exact versions in the root `"catalog"`, with workspaces saying `"catalog:"`: `@tanstack/ai` `1.13.1`, `@tanstack/ai-anthropic` `1.3.1`, `@tanstack/ai-mcp` `1.4.0`, `@tanstack/ai-skills` `1.0.7`, `@tanstack/ai-react` `1.4.0`. A caret range would resolve ai-anthropic to 1.4.0 and ai-mcp to 1.4.1, and those need a `@tanstack/ai` ^1.14.0 that does not exist yet.
- Gates for every task:
  - `bunx tsc -p apps/server/tsconfig.json --noEmit`
  - `bunx tsc -p apps/app/tsconfig.json --noEmit`
  - `bun test` from the root
  - `bun run dead`

  Task 2 adds `bun --cwd apps/app build`.
- No billed model call, evals included, without the user's yes.
- One commit per task on branch `ai-upgrade`. Each message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Merging to `main` deploys the demo VM, so the user merges.

## Review Focus

1. **MCP Accept after the patch is regenerated.** When an MCP client accepts a SAP-write confirmation, the write posts and the form has no `value` field. A missed hunk would break every MCP write without failing a mocked test. → test in Task 2.
2. **A thread stored before the upgrade continues.** Assistant messages stamped with an old `metadata.prefix` and carrying thinking go back as stored, and the turn runs. → test in Task 3.
3. **A page's model block joins a running thread.** It goes in as a mid-conversation system prompt, and the earlier turn's thinking still goes back. → test in Task 3.
4. **A skill loaded mid-thread still joins as a `tool_addition` with both channels on.** → the existing mid-conversation test (`assistant-tools.test.ts:142`), its fake switched to both channels in Task 3.
5. **Markdown in the chat panel after `@tanstack/markdown` 1.x.** Lists, tables, code and links should render as before. No test renders them → the user checks (Task 2, Step 8).

---

### Task 1: Meter Sonnet 5.5 cache reads at $0.10

**Files:**
- Modify: `apps/server/src/assistant/usage.ts:13-17`
- Test: `apps/server/src/assistant/assistant-usage.test.ts:20-22`

**Interfaces:** none new. `costOf` keeps its signature.

- [ ] **Step 1: Change the test to the live price**

```ts
test("costOf: Sonnet 5.5 per MTok, cache reads at 0.10, 1-hour writes at 4", () => {
  expect(costOf("claude-sonnet-5-5", { input: 1e6, cacheRead: 1e6, cacheWrite: 1e6, output: 1e6 })).toBeCloseTo(2 + 0.10 + 2.5 + 10);
  // the 1-hour line and the Opus 5.5 line (0.20, correct) stay as they are
```

- [ ] **Step 2: Run it to see it fail.** `bun test apps/server/src/assistant/assistant-usage.test.ts`. Expected: FAIL, 14.7 received, 14.6 expected.
- [ ] **Step 3: Fix `PRICES`.** Set `"claude-sonnet-5-5"` to `cacheRead: 0.10`. The comment above it becomes "Checked 2026-12-11 against the live pricing page". Add `// shortcut: past ai_usage rows overstate Sonnet cache reads 2x and are not rewritten; they age out of the monthly cap`.
- [ ] **Step 4: Run it to see it pass.** Same command. Expected: PASS.
- [ ] **Step 5: Commit** `fix(assistant): meter Sonnet 5.5 cache reads at $0.10`.

### Task 2: Upgrade TanStack AI to 1.13.1, ai-mcp patch regenerated

**Files:**
- Modify: `package.json` (`catalog`, `patchedDependencies`, `intent.skills`), `apps/server/package.json`, `apps/app/package.json`, `bun.lock`
- Delete: `patches/@tanstack%2Fai-mcp@1.0.0.patch`
- Create: `patches/@tanstack%2Fai-mcp@1.4.0.patch` (written by `bun patch --commit`)
- Modify: `apps/server/src/assistant/threads.ts` (the `stamped` comment names adapter 1.0.0)
- Test: `apps/server/src/assistant/mcp.test.ts`

**Interfaces:**
- Produces: `createMCPServer({ …, instructions?: string })` from `@tanstack/ai-mcp/server` (patched). `mcp.ts` uses it as it does today.

- [ ] **Step 1: Move the packages into the catalog.**
  - Add the five pins from Global Constraints to `"catalog"`.
  - Change their entries in `apps/server` and `apps/app` to `"catalog:"`.
  - Add `"@tanstack/ai"`, `"@tanstack/ai-mcp"` and `"@tanstack/ai-skills"` to `intent.skills`. These three ship skills.
- [ ] **Step 2: Drop the old patch and install.**
  - Remove the `"@tanstack/ai-mcp@1.0.0"` entry from `patchedDependencies` and delete the old patch file.
  - Run `bun install` in the worktree.
  - Expected: no unmet `@tanstack/*` peers, and the stale `ai-gemini` / `ai-openai` links are gone from `apps/server/node_modules/@tanstack`.
- [ ] **Step 3: Write the failing test** in `mcp.test.ts`, inside the describe that holds the b1_write tests (line 336, same mock agent):

```ts
test("an MCP confirmation asks with an empty form, and an accept without content posts", async () => {
  // b1_write over raw spec-2026 JSON-RPC (the `post` helper, line 188): the first tools/call answers
  // input_required, whose input request carries
  expect(requestedSchema).toEqual({ type: "object", properties: {} });
  // the same tools/call again, answering that request with { action: "accept" } and no content
  expect(result).toMatchObject({ written: { entity: "Orders" } });
});
```

  The wire shapes are in `node_modules/@tanstack/ai-mcp/src/server/context.ts` (`inputAnswer`) and in the spec-2026 input-required types of `@modelcontextprotocol/server`.
- [ ] **Step 4: Run `bun test apps/server/src/assistant/mcp.test.ts` to see it fail.** Expected two failures:
  - the new test (the form requires `value`);
  - "a base-only workspace: … the instructions say why" (line 185), because unpatched 1.4.0 has no `instructions`.
- [ ] **Step 5: Regenerate the patch.**
  1. Run `bun patch @tanstack/ai-mcp`.
  2. In `node_modules/@tanstack/ai-mcp/dist/esm/server/`, re-apply the old patch's three changes. `git show HEAD:'patches/@tanstack%2Fai-mcp@1.0.0.patch'` shows them.
     - `create-server.d.ts` and `create-server.js`: add `MCPServerOptions.instructions?: string` and pass it as `new McpServer(info, { …serverOptions, instructions })`.
     - The input form schema becomes `{ type: "object", properties: {} }`, so the client shows only Accept/Decline.
     - In `context.js`, `inputAnswer` and `waitForInput` treat an accept with empty or no content as an answer.
  3. Run `bun patch --commit node_modules/@tanstack/ai-mcp`. Expected: the new patch file, and the key `"@tanstack/ai-mcp@1.4.0"` in `patchedDependencies`.
- [ ] **Step 6: Run `mcp.test.ts` again.** Expected: PASS.
- [ ] **Step 7: Update the comment, then run the gates.**
  - In `threads.ts` `stamped`, change "1.0.0" to "1.3.1". Also note that 1.3.1 reads only its compaction key off a message's metadata. Our `at` stamp is still never sent.
  - Run both tsc projects, `bun --cwd apps/app build`, `bun test` and `bun run dead`. Expected: no failure beyond the baseline.
- [ ] **Step 8: Ask the user to check the panel in their own stack.** A reply with a list, a table, a code block and a link should render as it did on 1.0.0.
- [ ] **Step 9: Commit** `chore(deps): TanStack AI 1.13.1, ai-anthropic 1.3.1, ai-mcp 1.4.0 (patch regenerated)`.

### Task 3: Let the adapter own the channels and thinking replay

**Files:**
- Modify: `apps/server/src/assistant/model.ts`: delete `chatAdapter`.
- Modify: `apps/server/src/assistant/route.ts`:
  - delete `ADAPTER_VERSION`, `schemaOf`, `THINKING_EPOCH`, `prefixHash` and `thinkingRefused`;
  - delete the `resetThinking` parameters of `mark` / `store` / `end` and the `onError` reset;
  - drop the `prefix` stamp in `mark` (`clientContent` stays);
  - drop the `replayable(…)` wrapper on the hydrated messages;
  - pass `adapter: textAdapter()`.
- Modify: `apps/server/src/assistant/threads.ts`: delete `replayable` and `withoutThinking`; `MessageMeta` becomes `{ at?: string }`.
- Modify: `apps/server/src/assistant/skills.ts`: delete `fingerprint`; `skillsFor` returns `{ middleware }`.
- Modify: `apps/server/src/assistant/chat-eval.ts:6,280` (`textAdapter()`), and the comment at `apps/server/src/assistant/tools.ts:447`.
- Modify: `CLAUDE.md` (Assistant bullet) and the spec (new §14).
- Test: `apps/server/src/assistant/assistant-tools.test.ts`, `apps/server/src/assistant/assistant-route.test.ts`

**Interfaces:**
- Consumes: Task 2's adapter. `createAnthropicChat(model, apiKey)` is exported by `@tanstack/ai-anthropic`.
- Produces: `skillsFor(configurator: boolean): { middleware: ChatMiddleware }`, `MessageMeta = { at?: string }`. `chatAdapter` no longer exists; callers use `textAdapter()`.

- [ ] **Step 1: Write the tests.**

  In `assistant-tools.test.ts`, beside the mid-conversation test. It passes as soon as Task 2 lands: it pins what this task relies on.

```ts
test("the Anthropic adapter opens both mid-conversation channels for the chat's model", () => {
  expect(createAnthropicChat(ASSISTANT_MODEL as "claude-sonnet-5-5", "test-key").midConversationChannels)
    .toEqual({ tools: true, systemPrompts: true });
});
```

  In `assistant-route.test.ts`. The first test follows "a configuration's chat works on it from any page" (line 127): turn 1 creates the configuration, turn 2 runs with its model block.

```ts
test("a model block that joins mid-thread is a mid-conversation system prompt, and earlier thinking goes back", async () => {
  // world(), then: Object.assign(w.fake, { midConversationChannels: { tools: true, systemPrompts: true } })
  // turn 1: [{ toolCalls: [configs_create] }, { thinking: "Made it for ACME.", text: "Created." }]
  // turn 2 captures request.midConversationChanges and request.messages
  expect(changes.changes).toEqual([expect.objectContaining({ systemPrompts: 1 })]);
  expect(JSON.stringify(messages)).toContain("Made it for ACME.");
});

test("a thread stored before 2026-12-11 continues: its thinking goes back, the old prefix stamp is ignored", async () => {
  // appendMessages(thread.id, [{ role: "user", content: "Hi" },
  //   { role: "assistant", content: "Hello", thinking: [{ content: "Greet back.", signature: "sig" }], metadata: { prefix: "0ld" } }])
  // then one turn, capturing request.messages
  expect(JSON.stringify(messages)).toContain("Greet back.");
});
```

- [ ] **Step 2: Run the two route tests to see them fail.** `bun test apps/server/src/assistant/assistant-route.test.ts`. Expected: both FAIL, because `replayable` strips the thinking.
- [ ] **Step 3: Delete what the Files list names.**
  - In `assistant-tools.test.ts:143-144`, give the fake `{ tools: true, systemPrompts: true }`, with the comment "As the Anthropic adapter sets for the 5.5 models".
  - Drop the fingerprint assertion (line 76) and "under another fingerprint" from that test's name (line 64).
- [ ] **Step 4: Run the gates.** Expected: the two route tests PASS, and no failure beyond the baseline. `bun run dead` is clean, with no `chatAdapter` or `replayable` left.
- [ ] **Step 5: Update the docs.**
  - `CLAUDE.md` Assistant bullet: replace "The prompt prefix must stay stable across turns (`route.ts`, `prefixHash`)." with "The prompt prefix must stay stable across turns (`route.ts`): a skill's tools and a page's model block join mid-thread through the adapter's channels, and the API drops replayed thinking that no longer binds."
  - Spec §14 "TanStack AI 1.13 (2026-12-11)" covers:
    - the pinned set, and why it is pinned;
    - the adapter now owns both channels;
    - thinking replay is left to `drop_block`, and old `prefix` stamps are harmless;
    - Task 4's values and their reason;
    - Task 5's outcome;
    - the Skipped table below.
- [ ] **Step 6: Commit** `refactor(assistant): the adapter owns mid-conversation channels and thinking replay`.

### Task 4: Context editing as a window guard only

**Files:**
- Modify: `apps/server/src/assistant/route.ts:56-66` (`CHAT_OPTIONS`)

- [ ] **Step 1: Raise the trigger and the minimum clear.**
  - Set `trigger: { type: "input_tokens", value: 200_000 }` and `clear_at_least: { type: "input_tokens", value: 100_000 }`. Keep `keep` (8 tool uses) and `exclude_tools`.
  - Comment: `// A clear rewrites the cache from the cut ($2.50/MTok) to save $0.10/MTok per later call: it is for the window, not the bill, so rarely and in large batches. No thread came near 200k since 2026-11-09.`
  - No new test: these are two constants, and the route tests already send `CHAT_OPTIONS` through.
- [ ] **Step 2: Run the gates.** Expected: no failure beyond the baseline.
- [ ] **Step 3: Commit** `perf(assistant): context editing clears rarely and in large batches`.

### Task 5: Set the chat's effort from the eval (needs the user's yes)

**Files:**
- Modify (only if the eval says so): `apps/server/src/assistant/model.ts:15` (`CHAT_EFFORT` default), `DEPLOY.md:100`, spec §14

- [ ] **Step 1: Get the free estimate.** `bun --env-file=.env scripts/assistant-chat-eval.ts --effort medium,high --runs 3`. On 2026-12-11, before Task 1, it printed: "13 scenario(s) × medium/high × 3 run(s) on claude-sonnet-5-5, estimated $8.19". Nothing is sent.
- [ ] **Step 2: Ask the user.** Only after a yes, run the same command with `--yes`.
- [ ] **Step 3: Apply the decision rule.** Medium becomes the default if, across the 3 runs, it keeps every rule that high keeps (the same number of rules kept per scenario). Otherwise high stays. Note: dev `.env` already runs `ASSISTANT_EFFORT=medium`.
- [ ] **Step 4: If the default changes,** set the `CHAT_EFFORT` default to `"medium"`. Its doc comment, `DEPLOY.md:100` and §14 give the run's date, the rules kept and the cost per level. Commit `perf(assistant): chat effort medium (eval <date>)`. If it does not change, record the numbers in §14 in a docs commit.

---

## Follow-ups (not in this plan)

- **When `@tanstack/ai` 1.14.0 is on npm:** bump to ai 1.14.x, ai-anthropic 1.4.0 and ai-mcp 1.4.1, then regenerate the patch again. That brings:
  - ai-mcp's spec-2025 sessions wait for the GET stream before `requestInput` (our MCP confirmations);
  - strict tool schemas for `z.record`;
  - Sonnet 5.5's `reasoning: 'off'` mapped to `between_tools`.
- **Upstream the ai-mcp patch** (server `instructions`, an empty confirmation form) as a TanStack/ai PR, so the patch goes away. This publishes outside the repo, so it is the user's call.
- **CRM `webCandidates`** still runs on Sonnet with 5 searches (~$0.14 a run on 2026-11-30). If prospecting runs become frequent, try `INTAKE_MODEL` side by side.

## Skipped, and why

| Lever | Why not |
|---|---|
| 1-hour cache TTL | Its writes cost 2x base instead of 1.25x, so it pays only when turns are 5–60 minutes apart. There have been none since 2026-11-09. Revisit with a production gap histogram. |
| Message threads (beta) | Not in the adapter, and can't be combined with context editing. |
| Compaction (`withCompaction`) | No thread has passed 150k since 2026-11-09. |
| Claude tool search, TanStack `lazy` tools | The skill tools are already held back until a skill is loaded (`tool_addition`). The rest are needed every turn. |
| Programmatic tool calling, `eager_input_streaming`, `web_search_20260318` / `web_fetch_20260318` | `@tanstack/ai-anthropic` 1.3.1 doesn't expose them: its web tools are hard-coded to the basic variants. Research's quote check wants whole pages anyway. |
| `setResultMetadata`, `@tanstack/ai-optimize` projections | Unmeasured: the dev threads are gone, and `ai_action` caps results at 8k characters. Measure per-tool result size in production first. |
| Page `<context>` as a mid-conversation system message | It needs the system-prompt list to grow by every turn's context, and any change to the model block would move all of them back to the top. No token gain. |
| Adapter `defaultModelOptions` for `fallbacks` | Every call already passes `modelOptions()`. Moving it saves six arguments, not tokens. |
| Cache pre-warming (`max_tokens: 0`) | A latency lever; the thread-start write is paid either way. |
