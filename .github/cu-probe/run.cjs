const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-probe-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const target = spawn(
  "powershell.exe",
  ["-STA", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "target.ps1"), dir],
  { stdio: "inherit" },
);
const worker = spawn(process.execPath, [process.argv[2]], {
  env: { ...process.env, T3_KOFFI_MODULE_PATH: process.argv[3] },
  stdio: ["pipe", "pipe", "inherit"],
});
const pending = new Map();
let nextId = 1;
readline.createInterface({ input: worker.stdout }).on("line", (line) => {
  const msg = JSON.parse(line);
  pending.get(msg.id)?.(msg);
});
const call = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, (msg) =>
      msg.ok ? resolve(msg.result) : reject(new Error(`${msg.code}: ${msg.reason}`)),
    );
    worker.stdin.write(JSON.stringify({ id, method, params }) + "\n");
  });

async function report() {
  const file = path.join(dir, "result.json");
  fs.rmSync(file, { force: true });
  fs.writeFileSync(path.join(dir, "report"), "");
  for (let i = 0; i < 100 && !fs.existsSync(file); i++) await sleep(100);
  await sleep(200);
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

(async () => {
  await sleep(5000);
  const cases = {
    reported: "héllo ✅\n".repeat(5),
    mixed: "a\tb — “quoted” 日本語 😀 Ω",
    ascii: Array.from({ length: 20 }, (_, i) => `Line ${i + 1}`).join("\n"),
  };
  let failed = 0;
  for (const [name, text] of Object.entries(cases)) {
    fs.writeFileSync(path.join(dir, "clear"), "");
    await sleep(600);
    await call("focusWindow", { titleContains: "cu-probe" });
    await call("typeText", { text, delayMs: 0, expectedProcessId: target.pid });
    await sleep(1000);
    const got = await report();
    const ok = got.text === text && got.clipboard === "previous clipboard" && got.image === "4x3";
    if (!ok) failed++;
    console.log(name, ok ? "PASS" : "FAIL", JSON.stringify(got));
  }
  worker.kill();
  target.kill();
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  worker.kill();
  target.kill();
  process.exit(1);
});
