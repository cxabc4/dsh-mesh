// Generated from src/peer\handlers.ts by scripts/build.mjs. Do not edit.
// RPC method table: what this device will do when a paired peer asks.
//
// Every handler re-checks the operator's permissions; a handler never assumes the caller
// was already validated by the handshake. Authentication is not authorization. Denials
// throw a typed `RpcError` whose `code` reaches the caller verbatim, so the far side can
// tell "you may not" from "that file is gone".
//
// Method names are stable and documented in docs/guides/tools.md; the mesh_* tools are
// thin wrappers around them.

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  appendChunk,
  checkCommandPolicy,
  execCommand,
  finalizeTransfer,
  listDirectory,
  readChunk,
  readFilePage,
  readLogPage,
  resolveInsideRoots,
  stagingFile,
  writeFileAtomic,
                
                  
} from "../peer/capabilities.js";
import { DeniedError } from "../peer/capabilities.js";
import { RpcError } from "../rpc/peer.js";
                                               
                                                                        
                                                                
import { listSessions, readSession, listSessionFiles } from "../sessions/reader.js";

                                     
               
                      
                                                            
 

                                                                                                         

                                      
                     
                   
                  
     
                                                                                          
                                                                                       
     
                                     
                     
                                                
                                             
 

/** Method names this device serves. Advertised in the hello and in mesh_capabilities. */
export const MESH_METHODS = [
  "mesh.ping",
  "mesh.capabilities",
  "mesh.fs.list",
  "mesh.fs.stat",
  "mesh.fs.read",
  "mesh.fs.write",
  "mesh.fs.mkdir",
  "mesh.exec",
  "mesh.logs.read",
  "mesh.logs.follow",
  "mesh.transfer.read",
  "mesh.transfer.write",
  "mesh.transfer.commit",
  "mesh.delegate",
  "mesh.task.result",
  "mesh.task.cancel",
  "mesh.task.list",
  "mesh.audit",
  "mesh.sessions.list",
  "mesh.sessions.read",
]         ;

function required(params                         , field        )         {
  const value = params[field];
  if (typeof value !== "string" || value.length === 0) {
    throw new RpcError("BAD_PARAMS", `"${field}" is required and must be a non-empty string`);
  }
  return value;
}

function numeric(params                         , field        , fallback        )         {
  const value = params[field];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function optionalString(params                         , field        )                     {
  const value = params[field];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** Re-throw as the wire's typed error so the caller sees a stable code. */
function fail(error         )        {
  if (error instanceof RpcError) throw error;
  if (error instanceof DeniedError) throw new RpcError(error.code, error.message);
  const code = (error                      ).code;
  const message = error instanceof Error ? error.message : String(error);
  throw new RpcError(typeof code === "string" ? code : "INTERNAL", message);
}

/** Build the handler table for one device. */
export function createHandlers(deps                     )                          {
  const { config, audit } = deps;
  const roots = config.permissions.allowedRoots;

  const note = (from        , action        , detail        , outcome                           )       => {
    if (!config.audit.enabled) return;
    audit.record({ time: Date.now(), peer: from, action, detail: detail.slice(0, 600), outcome });
  };

  const handlers                          = {
    "mesh.ping": async () => ({ pong: Date.now(), device: deps.deviceId() }),

    "mesh.capabilities": async () => deps.capabilityDocument(),

    "mesh.fs.list": async (params, context) => {
      try {
        const { absolute } = resolveInsideRoots(required(params, "path"), roots, { mustExist: true });
        const limit = Math.min(5_000, Math.max(1, numeric(params, "limit", 500)));
        const result = listDirectory(absolute, limit);
        note(context.from, "fs.list", absolute, "ok");
        return { path: absolute, entries: result.entries, truncated: result.truncated };
      } catch (error) {
        note(context.from, "fs.list", String(params["path"] ?? ""), "denied");
        fail(error);
      }
    },

    "mesh.fs.stat": async (params) => {
      try {
        const { absolute } = resolveInsideRoots(required(params, "path"), roots, { mustExist: true });
        const stat = fs.statSync(absolute);
        return {
          path: absolute,
          kind: stat.isDirectory() ? "directory" : stat.isFile() ? "file" : "other",
          size: stat.size,
          modified: stat.mtimeMs,
          created: stat.birthtimeMs,
        };
      } catch (error) {
        fail(error);
      }
    },

    "mesh.fs.read": async (params, context) => {
      try {
        const { absolute } = resolveInsideRoots(required(params, "path"), roots, { mustExist: true });
        const offset = Math.max(0, numeric(params, "offset", 0));
        const maxLines = Math.min(20_000, Math.max(1, numeric(params, "maxLines", 2_000)));
        const result = readFilePage(absolute, offset, maxLines, config.permissions.exec.maxOutputBytes);
        note(context.from, "fs.read", `${absolute}@${offset}`, "ok");
        return result;
      } catch (error) {
        note(context.from, "fs.read", String(params["path"] ?? ""), "denied");
        fail(error);
      }
    },

    "mesh.fs.write": async (params, context) => {
      try {
        if (!config.permissions.allowWrite) {
          throw new DeniedError("WRITE_DISABLED", "remote file writes are disabled (permissions.allowWrite is false)");
        }
        const { absolute } = resolveInsideRoots(required(params, "path"), roots, { mustExist: false });
        const content = params["content"];
        if (typeof content !== "string") throw new DeniedError("BAD_PARAMS", `"content" is required`);
        const expected = optionalString(params, "expectedVersion");
        const result = writeFileAtomic(absolute, content, expected);
        note(context.from, "fs.write", absolute, "ok");
        return result;
      } catch (error) {
        note(context.from, "fs.write", String(params["path"] ?? ""), "denied");
        fail(error);
      }
    },

    "mesh.fs.mkdir": async (params, context) => {
      try {
        if (!config.permissions.allowWrite) {
          throw new DeniedError("WRITE_DISABLED", "remote directory creation is disabled (permissions.allowWrite is false)");
        }
        const { absolute } = resolveInsideRoots(required(params, "path"), roots, { mustExist: false });
        fs.mkdirSync(absolute);
        note(context.from, "fs.mkdir", absolute, "ok");
        return { path: absolute, created: true };
      } catch (error) {
        fail(error);
      }
    },

    "mesh.exec": async (params, context) => {
      try {
        if (!config.permissions.allowExec) {
          throw new DeniedError("EXEC_DISABLED", "remote command execution is disabled (permissions.allowExec is false)");
        }
        const command = required(params, "command");
        const cwdParam = optionalString(params, "cwd") ?? roots[0];
        if (cwdParam === undefined) {
          throw new DeniedError("NO_ROOTS", "cannot pick a working directory: permissions.allowedRoots is empty");
        }
        const { absolute: cwd } = resolveInsideRoots(cwdParam, roots, { mustExist: true });
        // Policy runs before the spawn: a denied command never reaches the OS.
        const words = command.trim().split(/\s+/);
        checkCommandPolicy(words[0] ?? "", words.slice(1), config.permissions);
        const timeoutMs = Math.min(
          config.permissions.exec.maxTimeoutMs,
          Math.max(1_000, numeric(params, "timeoutMs", config.permissions.exec.defaultTimeoutMs)),
        );
        const env = typeof params["env"] === "object" && params["env"] !== null ? (params["env"]                          ) : undefined;
        const result             = await execCommand({
          command,
          cwd,
          timeoutMs,
          maxOutputBytes: config.permissions.exec.maxOutputBytes,
          signal: context.signal,
          env,
        });
        note(context.from, "exec", `${cwd}> ${command}`, result.exitCode === 0 ? "ok" : "error");
        return result;
      } catch (error) {
        note(context.from, "exec", String(params["command"] ?? ""), "denied");
        fail(error);
      }
    },

    "mesh.logs.read": async (params, context) => {
      try {
        const { absolute } = resolveInsideRoots(required(params, "path"), roots, { mustExist: true });
        const offset = Math.max(0, numeric(params, "offset", 0));
        const maxLines = Math.min(5_000, Math.max(1, numeric(params, "maxLines", 200)));
        const page = readLogPage(absolute, offset, maxLines, config.permissions.exec.maxOutputBytes);
        note(context.from, "logs.read", `${absolute}@${offset}`, "ok");
        return page;
      } catch (error) {
        fail(error);
      }
    },

    "mesh.logs.follow": async (params, context) => {
      // A streaming request: the handler stays open, pushes `line` events, and finishes
      // when the caller cancels (the link's `ctl` frame aborts this handler's signal).
      try {
        const { absolute } = resolveInsideRoots(required(params, "path"), roots, { mustExist: true });
        const maxLines = Math.min(2_000, Math.max(1, numeric(params, "maxLines", 200)));
        const size = fs.statSync(absolute).size;
        let offset = Math.max(0, Math.min(numeric(params, "offset", size), size));
        const pollMs = Math.min(5_000, Math.max(250, numeric(params, "pollMs", 750)));
        const deadline =
          Date.now() +
          Math.min(config.permissions.maxTaskMs, Math.max(10_000, numeric(params, "durationMs", 60_000)));
        const stream = optionalString(params, "stream");
        let truncated = false;
        while (!context.signal.aborted && Date.now() < deadline) {
          const current = fs.statSync(absolute);
          if (current.size < offset) {
            // Rotation or truncation: restart from the top and tell the caller why the
            // offsets it already consumed no longer line up.
            offset = 0;
            truncated = true;
            context.emit("truncated", { path: absolute, size: current.size }, stream);
          }
          if (current.size > offset) {
            const page = readLogPage(absolute, offset, maxLines, config.permissions.exec.maxOutputBytes);
            for (const line of page.lines) context.emit("line", { line }, stream);
            offset = page.nextOffset;
            continue;
          }
          await sleep(pollMs, context.signal);
        }
        note(context.from, "logs.follow", `${absolute}@${offset}`, "ok");
        return {
          path: absolute,
          offset,
          truncated,
          stopped: context.signal.aborted ? "cancelled" : "deadline",
        };
      } catch (error) {
        fail(error);
      }
    },

    "mesh.transfer.read": async (params) => {
      try {
        const { absolute } = resolveInsideRoots(required(params, "path"), roots, { mustExist: true });
        const offset = Math.max(0, numeric(params, "offset", 0));
        const length = Math.min(8 * 1024 * 1024, Math.max(1, numeric(params, "length", 1024 * 1024)));
        return readChunk(absolute, offset, length);
      } catch (error) {
        fail(error);
      }
    },

    "mesh.transfer.write": async (params, context) => {
      try {
        if (!config.permissions.allowWrite) {
          throw new DeniedError("WRITE_DISABLED", "inbound transfers are disabled (permissions.allowWrite is false)");
        }
        const { absolute } = resolveInsideRoots(required(params, "path"), roots, { mustExist: false });
        const transferId = required(params, "transferId");
        const chunk = required(params, "chunk");
        const offset = numeric(params, "offset", 0);
        const staged = stagingFile(deps.stateDir, transferId);
        const result = appendChunk(staged, chunk, offset, context.signal);
        note(context.from, "transfer.write", `${absolute}@${offset}`, "ok");
        return { transferId, stagedBytes: result.size, target: absolute };
      } catch (error) {
        note(context.from, "transfer.write", String(params["path"] ?? ""), "denied");
        fail(error);
      }
    },

    "mesh.transfer.commit": async (params, context) => {
      try {
        if (!config.permissions.allowWrite) {
          throw new DeniedError("WRITE_DISABLED", "inbound transfers are disabled (permissions.allowWrite is false)");
        }
        const { absolute } = resolveInsideRoots(required(params, "path"), roots, { mustExist: false });
        const transferId = required(params, "transferId");
        const expectedSha = optionalString(params, "sha256") ?? "";
        const staged = stagingFile(deps.stateDir, transferId);
        if (!fs.existsSync(staged)) {
          throw new DeniedError("NO_STAGED_FILE", `no staging file exists for transfer "${transferId}"`);
        }
        const result = await finalizeTransfer(staged, absolute, expectedSha);
        note(context.from, "transfer.commit", `${absolute} (${result.bytes} bytes)`, "ok");
        return { path: absolute, ...result };
      } catch (error) {
        fail(error);
      }
    },

    "mesh.delegate": async (params, context) => {
      try {
        if (!config.permissions.allowDelegate) {
          throw new DeniedError(
            "DELEGATE_DISABLED",
            "this device does not accept delegated tasks (permissions.allowDelegate is false)",
          );
        }
        const runner = deps.taskRunner();
        if (runner === undefined) {
          throw new DeniedError(
            "NO_TASK_RUNNER",
            "this device cannot run delegated tasks because the agents service is unavailable in this DSH composition",
          );
        }
        const task = required(params, "task");
        const delegation                         = {
          task,
          label: optionalString(params, "label") ?? "mesh delegation",
          cwd: optionalString(params, "cwd"),
          remainingDepth: Math.max(0, numeric(params, "remainingDepth", 0)),
          requestKey: optionalString(params, "requestKey"),
          stream: optionalString(params, "stream") ?? `task:${randomUUID()}`,
          timeoutMs: Math.min(
            config.permissions.maxTaskMs,
            Math.max(10_000, numeric(params, "timeoutMs", config.permissions.maxTaskMs)),
          ),
        };
        const accepted = runner.submit(delegation, context);
        note(context.from, "delegate", `${delegation.label}: ${task.slice(0, 200)}`, "ok");
        return accepted;
      } catch (error) {
        note(context.from, "delegate", String(params["task"] ?? "").slice(0, 200), "denied");
        fail(error);
      }
    },

    "mesh.task.result": async (params) => {
      const runner = deps.taskRunner();
      if (runner === undefined) throw new RpcError("NO_TASK_RUNNER", "this device has no task runner");
      try {
        return runner.result(required(params, "taskId"));
      } catch (error) {
        fail(error);
      }
    },

    "mesh.task.cancel": async (params, context) => {
      const runner = deps.taskRunner();
      if (runner === undefined) throw new RpcError("NO_TASK_RUNNER", "this device has no task runner");
      const taskId = required(params, "taskId");
      try {
        const result = runner.cancel(taskId);
        note(context.from, "task.cancel", taskId, "ok");
        return result;
      } catch (error) {
        fail(error);
      }
    },

    "mesh.task.list": async () => {
      const runner = deps.taskRunner();
      return { running: runner?.listRunning() ?? [] };
    },

    "mesh.audit": async (params) => ({
      entries: audit.recent(Math.min(500, Math.max(1, numeric(params, "limit", 50)))),
    }),

    /**
     * List this device's DSH sessions.
     *
     * A session log is the most sensitive file on the device: it holds the user's own words.
     * The listing is therefore gated by the same rule as every other read — it needs the
     * sessions directory inside `permissions.allowedRoots` — so an operator who shared one
     * project folder has not accidentally shared their conversations.
     */
    "mesh.sessions.list": async (params, context) => {
      const home = deps.dshHome?.();
      if (home === undefined || home === "") {
        throw new RpcError("NO_DSH_HOME", "this device has no $DSH_HOME, so it keeps no session log");
      }
      assertSessionsReadable(home, roots);
      const limit = Math.min(200, Math.max(1, numeric(params, "limit", 40)));
      try {
        const sessions = listSessions(home, limit);
        note(context.from, "sessions/list", `${sessions.length} session(s)`, "ok");
        return { home, count: sessions.length, sessions };
      } catch (error) {
        note(context.from, "sessions/list", scrubMessage(error), "error");
        throw new RpcError("SESSIONS_UNREADABLE", scrubMessage(error));
      }
    },

    /**
     * Read one session's conversation.
     *
     * `cwdKey` and `id` must both name a directory that exists, so a caller cannot smuggle
     * in "..", a separator, or an absolute path. Only the projected conversation is
     * returned; raw records stay on the owning device.
     */
    "mesh.sessions.read": async (params, context) => {
      const home = deps.dshHome?.();
      if (home === undefined || home === "") {
        throw new RpcError("NO_DSH_HOME", "this device has no $DSH_HOME, so it keeps no session log");
      }
      assertSessionsReadable(home, roots);
      const cwdKey = required(params, "cwdKey");
      const id = required(params, "id");
      const target = listSessionFiles(home).find((entry) => entry.cwdKey === cwdKey && entry.id === id);
      if (target === undefined) {
        throw new RpcError("NO_SESSION", `no session "${id}" under "${cwdKey}" on this device`);
      }
      const maxFrames = Math.min(20_000, Math.max(1, numeric(params, "maxFrames", 4_000)));
      const maxMessages = Math.min(2_000, Math.max(1, numeric(params, "maxMessages", 400)));
      const fromIndex = Math.max(0, numeric(params, "fromIndex", 0));
      try {
        const read = readSession(target.file, { maxFrames, maxMessages });
        const messages = read.messages.filter((message) => message.index >= fromIndex);
        note(context.from, "sessions/read", `${id}: ${messages.length} message(s)`, "ok");
        return {
          summary: read.summary,
          cwdKey,
          messages,
          // Report a short read so a caller pages instead of concluding the session ended.
          truncated: read.messages.length >= maxMessages || read.summary.recordCount >= maxFrames,
        };
      } catch (error) {
        note(context.from, "sessions/read", scrubMessage(error), "error");
        throw new RpcError("SESSION_UNREADABLE", scrubMessage(error));
      }
    },
  };

  return handlers;
}

/**
 * Refuse session access unless the operator's `allowedRoots` covers `$DSH_HOME`.
 *
 * Sharing a project directory must not implicitly share the conversation history, so the
 * rule is explicit rather than inherited: the sessions directory itself has to be declared.
 * With an empty `allowedRoots` there is therefore no session access at all.
 */
function assertSessionsReadable(home        , roots          )       {
  const sessionsDir = path.join(home, "sessions");
  const normalized = (value        )         => {
    const resolved = path.resolve(value);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  const target = normalized(sessionsDir);
  const covered = roots.some((root) => {
    const base = normalized(root);
    return target === base || target.startsWith(base + path.sep);
  });
  if (!covered) {
    throw new RpcError(
      "SESSIONS_NOT_PERMITTED",
      `reading sessions needs "${sessionsDir}" inside permissions.allowedRoots`,
    );
  }
}

/** First line of an error, clipped, for a message that crosses the wire. */
function scrubMessage(error         )         {
  const text = error instanceof Error ? error.message : String(error);
  return (text.split(/\r?\n/)[0] ?? "unknown error").slice(0, 400);
}

/** Cancel-aware sleep used by the log follower. */
function sleep(ms        , signal             )                {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}


//# sourceURL=src/peer/handlers.ts