// Stand-in SHIELD desktop for the :benchmark module: the real phone gateway,
// with scripted chats and replies in place of the renderer and a model, so
// the benchmarks see the same content on every run and no GPU is needed.
//
//   node_modules/.bin/tsx android/benchmark/bench-desktop.mts
//
// Gateway on 8798; GET http://127.0.0.1:8799/link?host=<address> returns a
// fresh pairing link (10.0.2.2 for the emulator; 127.0.0.1 for a phone on USB
// after `adb reverse tcp:8798 tcp:8798`). See android/benchmark/README.md.
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const { GatewayServer } = await import(pathToFileURL(path.join(root, "electron/gateway/GatewayServer.ts")).href);
const { PairingStore } = await import(pathToFileURL(path.join(root, "electron/gateway/pairing.ts")).href);

const PORT = 8798;
const CONTROL = 8799;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shield-bench-"));
const store = new PairingStore(path.join(dir, "gateway.json"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 23), ...a);
const MODEL = { id: "bench", name: "Bench 9B" };

const CODE = [
  "```kotlin",
  "suspend fun sizes(root: File): Map<String, Long> = withContext(Dispatchers.IO) {",
  "    root.listFiles().orEmpty()",
  "        .filter { it.isDirectory }",
  "        .associate { dir -> dir.name to dir.walk().sumOf { it.length() } }",
  "}",
  "```",
].join("\n");

const TABLE = [
  "| Model | Size | Speed |",
  "|-------|-----:|------:|",
  "| Bonsai 27B | 15.2 GB | 50 tok/s |",
  "| Qwen 9B | 5.6 GB | 71 tok/s |",
  "| Gemma 4B | 2.9 GB | 104 tok/s |",
].join("\n");

const CHART =
  '```chart\n{"type":"bar","title":"Folder sizes","unit":"GB","labels":["AIMODELS","Games","Projects","Photos"],"series":[{"name":"Size","values":[214,180,42,31]}]}\n```';

/** One reply of each shape the phone draws: prose, lists, code, tables, charts */
const REPLIES = [
  `## Disk check\n\nYour **model folder** is the biggest by far. Here's the breakdown:\n\n${CHART}\n\nWant me to look for duplicates?`,
  `Here's a helper that totals each folder:\n\n${CODE}\n\nIt walks every file once, so it's quick even on large drives.`,
  `### Models that fit in 12 GB\n\n${TABLE}\n\n- Bonsai is the best **all-rounder**\n- Qwen is faster for *code*\n- Gemma is fine for quick questions`,
  "Sure. I'd go in three steps:\n\n1. **Back up** the settings file\n2. Change `maxTokens` to 4096\n3. Restart the server and check the log\n\n> The old value stays in the backup if anything goes wrong.",
  "Done. I renamed **214 files** in `D:\\Photos\\2024`, from `IMG_0001.jpg` style names to dates like `2024-06-01 09.14.jpg`. Nothing was overwritten.",
];

const TOOLS = [
  { toolCallId: "a", name: "list_directory", label: "List D:\\", state: "done", summary: "12 folders", durationMs: 140 },
  { toolCallId: "b", name: "measure_folder", label: "Measure D:\\AIMODELS", state: "done", summary: "214 GB", durationMs: 3600 },
];

const at = (i: number) => new Date(Date.UTC(2026, 11, 1, 9, 0, i)).toISOString();

/** 40 exchanges: long enough that a fling never reaches the end */
function longChat() {
  const messages: unknown[] = [];
  for (let i = 0; i < 40; i++) {
    messages.push({ id: `u${i}`, role: "user", text: `Question ${i + 1}: can you check this for me?`, createdAt: at(2 * i) });
    messages.push({
      id: `r${i}`,
      role: "assistant",
      text: REPLIES[i % REPLIES.length],
      createdAt: at(2 * i + 1),
      ...(i % 3 === 0 ? { tools: TOOLS } : {}),
      stats: { tokens: 180, tokensPerSecond: 42.5 },
    });
  }
  return messages;
}

type Chat = { id: string; title: string; messages: unknown[] };
const chats: Chat[] = [
  { id: "bench-long", title: "Benchmark: long chat", messages: longChat() },
  ...Array.from({ length: 20 }, (_, i) => ({
    id: `bench-${i}`,
    title: `Older chat ${i + 1}`,
    messages: [{ id: `o${i}`, role: "user", text: "Hi", createdAt: at(i) }],
  })),
];

const server = new GatewayServer({
  store,
  pcName: "BENCH-DESKTOP",
  appVersion: "bench",
  wakeMacs: () => [],
  log: (m: string) => log(m),
  listChats: async (req: { requestId: string }) => ({
    type: "chats",
    requestId: req.requestId,
    items: chats.map((c) => ({ id: c.id, title: c.title, updatedAt: at(0), origin: "phone" as const })),
  }),
  getChat: async (req: { requestId: string; chatId: string }) => {
    const c = chats.find((x) => x.id === req.chatId);
    if (!c) return { type: "error", requestId: req.requestId, code: "not_found", message: "No such chat" };
    return { type: "chat", requestId: req.requestId, chat: { id: c.id, title: c.title, updatedAt: at(0), origin: "phone" }, messages: c.messages };
  },
  toRenderer: (frame: { type: string; requestId: string; chatId?: string; text: string }, connectionId: string) => {
    if (frame.type === "chat.send") void turn(frame.requestId, frame.chatId, frame.text);
    else if (frame.type === "model.list") {
      server.send({ type: "models", requestId: frame.requestId, items: [{ ...MODEL, fitsInGpu: true, sizeBytes: 5_600_000_000 }] }, connectionId);
    }
    return true;
  },
});

let turns = 0;
/** A reply streamed like a local model: two tool steps, then ~40 tok/s in bursts */
async function turn(requestId: string, chatId: string | undefined, text: string) {
  const id = chatId ?? `bench-new-${++turns}`;
  const t = `t${Date.now()}`;
  const reply = REPLIES.join("\n\n");
  server.send({ type: "turn.started", requestId, chatId: id, turnId: t, userMessageId: `${t}u`, assistantMessageId: `${t}r` });
  for (const tool of TOOLS) {
    server.send({ type: "turn.tool", turnId: t, tool: { ...tool, state: "running", summary: undefined, durationMs: undefined } });
    await sleep(400);
    server.send({ type: "turn.tool", turnId: t, tool });
  }
  const words = reply.split(/(?<=[ \n])/);
  let seq = 0;
  for (let i = 0; i < words.length; i += 4) {
    server.send({ type: "turn.token", turnId: t, seq: seq++, text: words.slice(i, i + 4).join("") });
    await sleep(80);
  }
  const stats = { tokens: Math.round(words.length * 1.3), tokensPerSecond: 41.8 };
  server.send({ type: "turn.ended", turnId: t, outcome: "done", stats, title: chatId ? undefined : "Benchmark reply" });
  const msgs = [
    { id: `${t}u`, role: "user", text, createdAt: new Date().toISOString() },
    { id: `${t}r`, role: "assistant", text: reply, createdAt: new Date().toISOString(), tools: TOOLS, stats },
  ];
  const existing = chats.find((c) => c.id === id);
  if (existing) existing.messages.push(...msgs);
  else chats.push({ id, title: "Benchmark reply", messages: msgs });
}

await server.start(PORT);
server.setRendererState({ model: { state: "loaded", model: MODEL } });

http
  .createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${CONTROL}`);
    if (url.pathname !== "/link") return void res.writeHead(404).end();
    const host = url.searchParams.get("host") ?? "10.0.2.2";
    const { token } = store.createPairingToken();
    res.end(`shield://pair?host=${encodeURIComponent(host)}&port=${PORT}&token=${token}&name=BENCH-DESKTOP`);
  })
  .listen(CONTROL, "127.0.0.1");
log(`ready: gateway on ${PORT}, pairing links from http://127.0.0.1:${CONTROL}/link?host=...`);
