// 啟動 Firebase Emulator。用法：node scripts/emulators.mjs start | test | robot
//
// Oracle Java 在 Windows 的 PATH 上放的是轉接程式，firebase-tools 只會關掉轉接程式，
// 真正的 Java 會留在背景占用連接埠。所以先找出真正的 Java，放到 PATH 最前面。
import { spawn, spawnSync } from "node:child_process";
import { delimiter, join } from "node:path";

const COMMANDS = {
  start: 'emulators:start --project demo-srs',
  test: 'emulators:exec --project demo-srs "pnpm test:run"',
  robot: 'emulators:exec --only database --project demo-srs "python -m unittest discover -s script/tests"',
};
const command = COMMANDS[process.argv[2]];
if (!command) {
  console.error("用法：node scripts/emulators.mjs start | test | robot");
  process.exit(1);
}

const java = spawnSync("java", ["-XshowSettings:properties", "-version"], { encoding: "utf8" });
const javaHome = java.stderr?.match(/java\.home = (.+)/)?.[1].trim();
if (!javaHome) {
  console.error("找不到 Java。Firebase Emulator 需要 Java 11 以上");
  process.exit(1);
}

const env = { ...process.env, REQUIRE_EMULATOR: "1" }; // 找不到 Emulator 時測試要失敗，不能略過
const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
env[pathKey] = join(javaHome, "bin") + delimiter + env[pathKey];

const child = spawn(`pnpm dlx firebase-tools@14.10.1 ${command}`, { shell: true, stdio: "inherit", env });
process.on("SIGINT", () => {}); // Ctrl+C 交給 Emulator 自己收尾
child.on("exit", (code) => process.exit(code ?? 1));
