// Reading another device's conversation means decoding DSH's own session log. These tests
// pin the format assumptions against a synthetic log written in exactly the shape a live
// installation produced (§「多帧 zstd、{type,seq,time,data} 记录」), plus the two security
// rules: the sessions directory has to be declared, and an id cannot escape it.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { decodeSessionFrames, listSessions, readSession } from "../lib/sessions/reader.js";
import { createHandlers } from "../lib/peer/handlers.js";
import { resolveConfig } from "../lib/config.js";

/** Build one zstd frame holding the given records, as DSH appends them. */
function frame(records) {
  const text = records.map((record) => JSON.stringify(record)).join("\n") + "\n";
  return zlib.zstdCompressSync(Buffer.from(text, "utf8"));
}

/** Write a session that mirrors the real layout: header frame, then one frame per append. */
function writeSession(root, cwdKey, id, { title, userText, assistantText, toolName } = {}) {
  const dir = path.join(root, "sessions", cwdKey, id);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "session.v4.jsonl.zstd");
  const parts = [
    frame([{ type: "session", version: 4, id, createdAt: 1, cwd: "G:\\work", isSeeded: false, delegationDepth: 0, agentPreset: "standard" }]),
    frame([{ type: "system/message", seq: 0, time: 2, data: { content: [{ type: "text", text: "system text" }] } },
           { type: "user/message", seq: 1, time: 3, data: { content: [{ type: "text", text: userText ?? "hello" }] } }]),
    frame([{ type: "assistant/message", seq: 2, time: 4, data: { message: { content: [{ type: "text", text: assistantText ?? "hi there" }] } } },
           { type: "tool/call", seq: 3, time: 5, data: { name: toolName ?? "pwsh" } }]),
    frame([{ type: "session/title", seq: 4, time: 6, data: { title: title ?? "a title" } }]),
  ];
  fs.writeFileSync(file, Buffer.concat(parts));
  return file;
}

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mesh-sessions-"));
}

test("decodes every frame, not just the first", () => {
  // zstdDecompressSync stops after one frame; a session that used it would read as a
  // header-only log. This asserts the whole file is decoded.
  const home = tempHome();
  try {
    const file = writeSession(home, "--G-work--", "abc");
    const frames = decodeSessionFrames(file, 100);
    assert.equal(frames.length, 4, "four append frames");
    assert.match(frames[1], /hello/);
    assert.match(frames[3], /a title/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("projects the conversation from the nested data field", () => {
  // The payload lives at data.content (user) and data.message.content (assistant). Reading
  // only the record's own keys yields nothing — the bug this test exists to catch.
  const home = tempHome();
  try {
    const file = writeSession(home, "--G-work--", "abc", { userText: "请帮我查一下", assistantText: "好的，我先看看", title: "查一下" });
    const read = readSession(file, { maxFrames: 100, maxMessages: 100 });
    assert.equal(read.summary.title, "查一下");
    assert.equal(read.summary.cwd, "G:\\work");
    const roles = read.messages.map((message) => message.role);
    assert.deepEqual(roles, ["system", "user", "assistant", "tool"]);
    assert.equal(read.messages[1].text, "请帮我查一下");
    assert.equal(read.messages[2].text, "好的，我先看看");
    assert.equal(read.messages[3].tool, "pwsh", "the tool name is exposed for a tool call");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("listing finds sessions under every working-directory key", () => {
  const home = tempHome();
  try {
    writeSession(home, "--G-one--", "first", { title: "one" });
    writeSession(home, "_no-cwd", "second", { title: "two" });
    const sessions = listSessions(home, 10);
    assert.equal(sessions.length, 2);
    const ids = sessions.map((session) => session.id).sort();
    assert.deepEqual(ids, ["first", "second"]);
    assert.ok(sessions.every((session) => session.cwdKey !== ""), "each summary names its key");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("a device without $DSH_HOME reports that instead of failing obscurely", async () => {
  const zero = createHandlers({
    config: resolveConfig({ permissions: { allowedRoots: [] }, audit: { enabled: false } }),
    stateDir: tempHome(),
    audit: { record() {}, recent: () => [] },
    deviceId: () => "x",
    capabilityDocument: () => ({}),
    taskRunner: () => undefined,
    dshHome: () => undefined,
  });
  await assert.rejects(
    async () => zero["mesh.sessions.list"]({}, { from: "a", signal: AbortSignal.abort(), emit() {} }),
    (error) => error.code === "NO_DSH_HOME",
  );
});

test("sessions are refused unless the operator declared that directory", async () => {
  // Sharing a project folder must not implicitly share conversations, so the sessions
  // directory itself has to appear in allowedRoots.
  const home = tempHome();
  const dir = tempHome();
  try {
    writeSession(home, "--G-work--", "abc");
    const make = (roots) => createHandlers({
      config: resolveConfig({ permissions: { allowedRoots: roots }, audit: { enabled: false } }),
      stateDir: dir,
      audit: { record() {}, recent: () => [] },
      deviceId: () => "x",
      capabilityDocument: () => ({}),
      taskRunner: () => undefined,
      dshHome: () => home,
    });
    const ctx = { from: "a", signal: AbortSignal.abort(), emit() {} };
    await assert.rejects(async () => make([])["mesh.sessions.list"]({}, ctx), (error) => error.code === "SESSIONS_NOT_PERMITTED");
    const allowed = await make([home])["mesh.sessions.list"]({}, ctx);
    assert.equal(allowed.count, 1);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an id cannot escape the sessions root", async () => {
  const home = tempHome();
  const dir = tempHome();
  try {
    writeSession(home, "--G-work--", "abc");
    const handlers = createHandlers({
      config: resolveConfig({ permissions: { allowedRoots: [home] }, audit: { enabled: false } }),
      stateDir: dir,
      audit: { record() {}, recent: () => [] },
      deviceId: () => "x",
      capabilityDocument: () => ({}),
      taskRunner: () => undefined,
      dshHome: () => home,
    });
    const ctx = { from: "a", signal: AbortSignal.abort(), emit() {} };
    for (const attempt of ["../../etc/passwd", "..", "abc/../../.."]) {
      await assert.rejects(
        async () => handlers["mesh.sessions.read"]({ cwdKey: "--G-work--", id: attempt }, ctx),
        (error) => error.code === "NO_SESSION",
        `"${attempt}" must not resolve to anything`,
      );
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
