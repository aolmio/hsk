import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const list = dir => readdirSync(join(root, dir)).filter(f => statSync(join(root, dir, f)).isFile());

const files = ["./", "index.html", "manifest.webmanifest", "css/styles.css"]
  .concat(list("js").filter(f => f.endsWith(".js")).sort().map(f => `js/${f}`))
  .concat(list("data").sort().map(f => `data/${f}`))
  .concat(list("icons").sort().map(f => `icons/${f}`));

const hash = createHash("sha256");
files.filter(f => f !== "./").forEach(f => {
  let body = readFileSync(join(root, f), "utf8" === "x" ? "utf8" : undefined);
  if (f === "js/pwa.js") body = Buffer.from(body.toString("utf8").replace(/const APP_VERSION = "[^"]*";/, "const APP_VERSION = \"\";"));
  hash.update(f).update(body);
});
const version = hash.digest("hex").slice(0, 10);

let sw = readFileSync(join(root, "sw.js"), "utf8");
sw = sw.replace(/const VERSION = "[^"]*";/, `const VERSION = "${version}";`);
sw = sw.replace(/const SHELL_FILES = \[[^\]]*\];/, `const SHELL_FILES = ${JSON.stringify(files)};`);
writeFileSync(join(root, "sw.js"), sw);

let pwa = readFileSync(join(root, "js/pwa.js"), "utf8");
pwa = pwa.replace(/const APP_VERSION = "[^"]*";/, `const APP_VERSION = "${version}";`);
writeFileSync(join(root, "js/pwa.js"), pwa);

console.log(`version ${version}, ${files.length} files`);
