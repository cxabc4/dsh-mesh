// Generated from src/sessions\reader.ts by scripts/build.mjs. Do not edit.
// Reading DSH's own session log, so one device's agent can see what the other device has
// been talking about.
//
// Why this exists: "see the other device's sessions" is not the same as "take over its
// UI". A session on disk is a compressed append-only log of typed records — the user's
// messages, the assistant's replies, tool calls and their results — and that is exactly
// the material an agent needs when it is asked "what has the phone been doing", or when
// it wants to pick up a thread without the other side's screen.
//
// Format discovered from the running installation, not from documentation:
//
//   $DSH_HOME/sessions/<cwd-key>/<session-id>/session.v4.jsonl.zstd
//     - mult-frame zstd (one frame per append), so it must be decoded frame by frame;
//     - each decoded line is one JSON record with a `type` field.
//
// `cwd-key` encodes the session's working directory (`--G-pyfile--` for `G:\pyfile`,
// `_no-cwd` for none), so a session is found by scanning one level down and reading its
// header record.
//
// Only the fields an agent can act on are projected: role, text, tool name, tool outcome.
// Raw records stay on the owning device — this is a read view, not a copy of the log.

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

/** One record of a session, projected to what a reader actually needs. */
                                 
                                                                                 
                
               
                         
                                                          
                                                                               
               
                                                                            
                
 

                                 
             
                                                                                          
                 
                          
                                
                            
                                                                                  
                      
                       
                                     
                             
                                      
                                  
                                                                                  
                
 

                                       
                                              
                           
                                                                          
                     
                                       
                       
 

/** zstd frame magic, little-endian. */
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

/**
 * Decode every frame of a mult-frame zstd file.
 *
 * `zstdDecompressSync` stops after the first frame, which for this format is the header
 * record only — a session that looks empty. Each frame is therefore sliced out by its
 * magic and decoded on its own. A frame that fails to decode ends the scan: the tail of
 * an append that was interrupted is not something a reader should treat as content.
 */
export function decodeSessionFrames(file        , maxFrames        )           {
  const buffer = fs.readFileSync(file);
  const starts           = [];
  let cursor = 0;
  while (starts.length <= maxFrames) {
    const at = buffer.indexOf(ZSTD_MAGIC, cursor);
    if (at < 0) break;
    starts.push(at);
    cursor = at + ZSTD_MAGIC.length;
  }
  if (starts.length === 0) return [];
  const text           = [];
  for (let index = 0; index < starts.length; index += 1) {
    const begin = starts[index] ;
    const end = index + 1 < starts.length ? starts[index + 1]  : buffer.length;
    let decoded        ;
    try {
      decoded = zlib.zstdDecompressSync(buffer.subarray(begin, end)).toString("utf8");
    } catch {
      break;
    }
    text.push(decoded);
  }
  return text;
}

/**
 * Pull the first text-ish payload out of a record.
 *
 * DSH wraps every record as `{ type, seq, time, data }`, so the payload sits one level
 * down. Reading only the top level finds nothing but the type name, which is why a naive
 * projection returns an empty session.
 */
/**
 * Pull the first text-ish payload out of a record.
 *
 * Two shapes matter, both discovered from a live log rather than guessed:
 *
 *   { type, seq, time, data: { content: [ {type:"text", text}, ... ] } }   user/message
 *   { type, seq, time, data: { message: { content: [ {type:"text", text}, ... ] } } }
 *                                                                          assistant/message
 *
 * Reading only the top level of the record finds the type name and nothing else, which is
 * why a naive projection reports an empty session.
 */
function textOf(record                         )         {
  const data = record["data"];
  if (typeof data !== "object" || data === null) {
    const plain = record["text"];
    return typeof plain === "string" ? plain : "";
  }
  const body = data                           ;
  // assistant/message nests the whole message one level deeper.
  const message = body["message"];
  const holder = typeof message === "object" && message !== null ? (message                           ) : body;
  for (const candidate of [holder, body]) {
    const text = blocksToText(candidate["content"]);
    if (text !== "") return text;
    for (const key of ["text", "title", "name", "summary", "output", "error"]) {
      const value = candidate[key];
      if (typeof value === "string" && value !== "") return value;
    }
  }
  return "";
}

/**
 * Join the textual blocks of a content array.
 *
 * Only `type: "text"` blocks carry prose. `tool-call` and `tool-result` blocks carry
 * structure that the surrounding projection renders separately, so including their JSON
 * would bury the conversation in arguments.
 */
function blocksToText(content         )         {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts           = [];
  for (const part of content) {
    if (typeof part === "string") {
      parts.push(part);
      continue;
    }
    if (typeof part !== "object" || part === null) continue;
    const block = part                           ;
    const kind = typeof block["type"] === "string" ? block["type"] : "";
    if (kind !== "" && kind !== "text") continue;
    const text = block["text"];
    if (typeof text === "string" && text !== "") parts.push(text);
    else if (typeof block["output"] === "string") parts.push(block["output"]);
  }
  return parts.join("\n");
}
/** Classify a record by its DSH `type`. */
function roleOf(type        )                         {
  if (type === "user/message") return "user";
  if (type === "assistant/message") return "assistant";
  if (type === "tool/call" || type === "tool/result") return "tool";
  if (type === "system/message") return "system";
  return "meta";
}

/** Truncate a long value for a read view, keeping the head so the meaning survives. */
function clip(value        , limit        )         {
  if (value.length <= limit) return value;
  return `${value.slice(0, limit)}\n…(${value.length - limit} more characters)`;
}

/** Project one decoded line into the shape a reader uses, or undefined to skip it. */
function project(record                         , index        )                             {
  const type = typeof record["type"] === "string" ? record["type"] : "";
  if (type === "") return undefined;
  const role = roleOf(type);
  if (role === "meta") return undefined;
  const text = clip(textOf(record), 4000);
  const at = typeof record["time"] === "number" ? record["time"] : typeof record["at"] === "number" ? record["at"] : undefined;
  const data = typeof record["data"] === "object" && record["data"] !== null
    ? (record["data"]                           )
    : undefined;
  const tool =
    data !== undefined && typeof data["name"] === "string"
      ? data["name"]
      : data !== undefined && typeof data["tool"] === "string"
        ? data["tool"]
        : typeof record["name"] === "string"
          ? record["name"]
          : undefined;
  return { index, type, at, role, text, ...(tool === undefined ? {} : { tool }) };
}

/** Read one session's header plus its projected messages. */
export function readSession(
  file        ,
  options                                               = {},
)                                                                                    {
  const maxFrames = options.maxFrames ?? 4000;
  const maxMessages = options.maxMessages !== undefined && options.maxMessages >= 0 ? options.maxMessages : 400;
  const frames = decodeSessionFrames(file, maxFrames);
  const records                                 = [];
  for (const frame of frames) {
    for (const line of frame.split("\n")) {
      if (line === "") continue;
      try {
        const parsed          = JSON.parse(line);
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          records.push(parsed                           );
        }
      } catch {
        // A torn trailing line is not content; skip it and keep going.
      }
    }
  }
  const header = records.find((record) => record["type"] === "session") ?? {};
  const messages                   = [];
  let lastActivityAt                    ;
  for (const [index, record] of records.entries()) {
    const at = typeof record["time"] === "number" ? record["time"] : typeof record["at"] === "number" ? record["at"] : undefined;
    if (at !== undefined && (lastActivityAt === undefined || at > lastActivityAt)) lastActivityAt = at;
    const projected = project(record, index);
    if (projected === undefined) continue;
    if (messages.length < maxMessages) messages.push(projected);
  }
  // A title is its own record; take the last one, which is what the shell shows.
  let title                    ;
  for (const record of records) {
    if (record["type"] !== "session/title") continue;
    const value = textOf(record);
    if (value !== "") title = value;
  }
  return {
    summary: {
      id: typeof header["id"] === "string" ? header["id"] : path.basename(path.dirname(file)),
      cwd: typeof header["cwd"] === "string" ? header["cwd"] : undefined,
      createdAt: typeof header["createdAt"] === "number" ? header["createdAt"] : undefined,
      title,
      recordCount: records.length,
      messageCount: messages.length,
      lastActivityAt,
      origin: typeof header["origin"] === "string" ? header["origin"] : undefined,
      delegationDepth: typeof header["delegationDepth"] === "number" ? header["delegationDepth"] : undefined,
      agentPreset: typeof header["agentPreset"] === "string" ? header["agentPreset"] : undefined,
    },
    messages,
  };
}

/** Locate every session file under `$DSH_HOME/sessions`, newest first by default. */
export function listSessionFiles(home                    )                                                                     {
  if (home === undefined || home === "") return [];
  const root = path.join(home, "sessions");
  let cwdKeys          ;
  try {
    cwdKeys = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
  const found                                                                     = [];
  for (const cwdKey of cwdKeys) {
    const dir = path.join(root, cwdKey);
    let ids          ;
    try {
      ids = fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    } catch {
      continue;
    }
    for (const id of ids) {
      const file = path.join(dir, id, "session.v4.jsonl.zstd");
      try {
        const stat = fs.statSync(file);
        if (stat.isFile()) found.push({ file, cwdKey, id, bytes: stat.size });
      } catch {
        /* a session directory without a log is not a session */
      }
    }
  }
  return found;
}

/** Summarise every session on the device, cheapest-first so a listing stays fast. */
export function listSessions(home                    , limit = 40)                   {
  const files = listSessionFiles(home);
  const summaries                   = [];
  for (const entry of files) {
    // The header lives in the first frame, so a listing does not pay for the whole log.
    const head = decodeSessionFrames(entry.file, 1);
    let header                          = {};
    for (const frame of head) {
      for (const line of frame.split("\n")) {
        if (line === "") continue;
        try {
          const parsed = unknownAsRecord(JSON.parse(line));
          if (parsed !== undefined && parsed["type"] === "session") { header = parsed; }
        } catch {
          /* skip */
        }
      }
      if (Object.keys(header).length > 0) break;
    }
    // A preview pass reads a bounded prefix so the listing can show a title and a time
    // without decoding megabytes; the full read is what `read` is for.
    const preview = readSession(entry.file, { maxFrames: 120, maxMessages: 1 });
    summaries.push({
      id: entry.id,
      cwdKey: entry.cwdKey,
      cwd: preview.summary.cwd ?? (typeof header["cwd"] === "string" ? header["cwd"] : undefined),
      createdAt: preview.summary.createdAt ?? (typeof header["createdAt"] === "number" ? header["createdAt"] : undefined),
      title: preview.summary.title,
      recordCount: preview.summary.recordCount,
      messageCount: preview.summary.messageCount,
      lastActivityAt: preview.summary.lastActivityAt,
      origin: preview.summary.origin,
      delegationDepth: preview.summary.delegationDepth,
      agentPreset: preview.summary.agentPreset,
      bytes: entry.bytes,
    });
  }
  summaries.sort((left, right) => (right.lastActivityAt ?? right.createdAt ?? 0) - (left.lastActivityAt ?? left.createdAt ?? 0));
  return summaries.slice(0, limit);
}

function unknownAsRecord(value         )                                      {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value                           ) : undefined;
}


//# sourceURL=src/sessions/reader.ts