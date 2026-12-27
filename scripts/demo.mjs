// 示範模式：建立假資料後啟動網站，全部連本機 Emulator。請先在另一個視窗執行 `pnpm emulators`。
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { DEMO_ACCOUNTS, DEMO_PASSWORD, seed } from "./seed-emulator.mjs";

const isUp = (port) =>
  new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1", () => { socket.destroy(); resolve(true); });
    socket.on("error", () => resolve(false));
  });

if (!(await Promise.all([9099, 8080, 9000].map(isUp))).every(Boolean)) {
  console.error("找不到 Firebase Emulator。請先在另一個視窗執行：pnpm emulators");
  process.exit(1);
}
await seed();
console.log(`\n示範帳號（密碼都是 ${DEMO_PASSWORD}，只存在本機 Emulator）：`);
for (const { email, displayName } of DEMO_ACCOUNTS) console.log(`  ${email}  ${displayName}`);

const nextBin = createRequire(import.meta.url).resolve("next/dist/bin/next");
const child = spawn(process.execPath, [nextBin, "dev", "-H", "localhost", ...process.argv.slice(2)], {
  stdio: "inherit",
  env: { ...process.env, NEXT_PUBLIC_USE_EMULATORS: "true" },
});
child.on("exit", (code) => process.exit(code ?? 0));
