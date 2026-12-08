import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  buildTitleContext, cleanTitle, completedTurns, DEFAULT_CONFIG, parseConfig,
  parseModel, restoreState, STATE_TYPE, SYSTEM_PROMPT, type Config, type State,
} from "./core.ts";

export function configPath(): string {
  return join(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "session-title.json");
}

export function loadConfig(): Config {
  try {
    return parseConfig(JSON.parse(readFileSync(configPath(), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...DEFAULT_CONFIG };
    throw error;
  }
}

// Release our wait even when a provider fails to cooperate with cancellation.
async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort: () => void = () => {};
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      }),
    ]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export default function sessionTitle(pi: ExtensionAPI) {
  let state: State = { attempted: false, manual: false, turns: 0 };
  let epoch = 0;
  let expectedName: string | undefined;
  let pending: AbortController | undefined;

  function cancel() {
    epoch++;
    pending?.abort();
    pending = undefined;
    expectedName = undefined;
  }

  function restore(ctx: ExtensionContext) {
    cancel();
    state = restoreState(ctx.sessionManager.getBranch(), pi.getSessionName());
  }

  function persist() {
    pi.appendEntry(STATE_TYPE, { ...state });
  }

  async function generate(ctx: ExtensionContext, config: Config, force = false) {
    if (pending || (state.manual && !force)) return;
    const branch = ctx.sessionManager.getBranch();
    const name = pi.getSessionName();
    const input = buildTitleContext(branch, name);
    if (!input) {
      ctx.ui.notify("Nothing to title yet.", "warning");
      return;
    }

    const sessionId = ctx.sessionManager.getSessionId();
    const generation = epoch;
    const controller = new AbortController();
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(new Error("Title request timed out")), config.timeoutMs);
    const signal = AbortSignal.any([controller.signal, timeout.signal]);
    pending = controller;
    const current = () => epoch === generation && !controller.signal.aborted &&
      ctx.sessionManager.getSessionId() === sessionId && pi.getSessionName() === name;

    try {
      // Persist attempts so reload/resume do not repeatedly spend tokens after a failure.
      state.attempted = true;
      state.turns = completedTurns(branch);
      persist();
      const pin = config.model ? parseModel(config.model) : undefined;
      const model = pin ? ctx.modelRegistry.find(pin.provider, pin.id) : ctx.model;
      if (!model || !ctx.modelRegistry.hasConfiguredAuth(model)) {
        throw new Error(`Title model unavailable or not authenticated: ${config.model ?? "session model"}`);
      }
      if (pin?.thinking && model.thinkingLevelMap?.[pin.thinking] === null) {
        throw new Error(`Title model does not support thinking level ${pin.thinking}`);
      }
      const response = await abortable(ctx.modelRegistry.streamSimple(model, {
        systemPrompt: SYSTEM_PROMPT,
        messages: [{ role: "user", content: [{ type: "text", text: input }], timestamp: Date.now() }],
      }, {
        signal,
        maxTokens: config.maxTokens,
        reasoning: pin?.thinking === "off" ? undefined : pin?.thinking ?? "low",
        cacheRetention: "none",
        sessionId: randomUUID(),
      }).result(), signal);
      if (!current()) return;
      if (response.usage) pi.appendUsage({ kind: "session_title", provider: response.provider, model: response.model, usage: response.usage });
      if (response.stopReason === "error" || response.stopReason === "aborted") {
        throw new Error(response.errorMessage || `stop reason: ${response.stopReason}`);
      }
      const title = cleanTitle(response.content, config.maxLength);
      if (!title) throw new Error(`No title text returned (stop reason: ${response.stopReason})`);
      state.manual = false;
      state.title = title;
      if (title !== name) {
        expectedName = title;
        pi.setSessionName(title);
      }
      persist();
      ctx.ui.notify(`Session title: ${title}`, "info");
    } catch (error) {
      if (current()) ctx.ui.notify(`Title failed: ${error instanceof Error ? error.message : String(error)}`, "warning");
    } finally {
      clearTimeout(timer);
      if (pending === controller) pending = undefined;
    }
  }

  pi.on("session_start", (_event, ctx) => restore(ctx));
  pi.on("session_shutdown", () => cancel());
  pi.on("session_tree", (_event, ctx) => restore(ctx));
  pi.on("session_info_changed", (event) => {
    if (expectedName !== undefined && event.name === expectedName) {
      expectedName = undefined;
      return;
    }
    cancel();
    state.manual = true;
    persist();
  });

  pi.on("agent_settled", (event, ctx) => {
    if (event.aborted || !ctx.hasUI || pending || state.manual) return;
    try {
      const config = loadConfig();
      const turns = completedTurns(ctx.sessionManager.getBranch());
      if (!config.enabled || turns === 0) return;
      if (state.attempted && (config.refreshTurns === 0 || turns < state.turns + config.refreshTurns)) return;
      // Never return the model request to Pi: the reply is already delivered.
      void generate(ctx, config).catch(() => {});
    } catch (error) {
      ctx.ui.notify(`Title config error: ${error instanceof Error ? error.message : String(error)}`, "warning");
    }
  });

  pi.registerCommand("title", {
    description: "Regenerate the session title from its overall context; force overrides a manual name",
    handler: async (args, ctx) => {
      try {
        const input = args.trim();
        if (!input || input === "force") {
          if (!ctx.isIdle()) throw new Error("Wait for the agent to finish before regenerating the title");
          const force = input === "force";
          if (state.manual && !force) throw new Error("Manual name protected; use /title force to replace it");
          cancel();
          await generate(ctx, loadConfig(), force);
        } else {
          ctx.ui.notify("Usage: /title [force]. Use /name to set a manual name; edit session-title.json for preferences.", "info");
        }
      } catch (error) {
        ctx.ui.notify(error instanceof Error ? error.message : String(error), "warning");
      }
    },
  });
}
