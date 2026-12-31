// Publishes a directory to a Firebase Hosting site (Hosting's REST API) and checks that the site serves it.
//   ACCESS_TOKEN=<token> node publish.mjs <directory> <site> <config.json> [message]
// PREVIEW=true asks search engines to stay away. Needs Node.js 22, nothing else. The token is never stored or logged.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { gzipSync } from "node:zlib";

const [dir, site, configFile, message = ""] = process.argv.slice(2);
if (!dir || !/^[a-z0-9-]+$/.test(site ?? "") || !configFile) {
  console.error("usage: publish.mjs <directory> <site> <config.json> [message]");
  process.exit(2);
}
const token = process.env.ACCESS_TOKEN;
if (!token) throw new Error("ACCESS_TOKEN is not set");

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => {
  const full = join(entry.parentPath, entry.name);
  const content = readFileSync(full);
  const zipped = gzipSync(content, { level: 9 });
  return { path: `/${relative(dir, full).split(sep).join("/")}`, content, zipped, hash: sha256(zipped) };
});
if (!files.some((file) => file.path === "/index.html" && file.content.length)) throw new Error(`${dir} has no index.html`);

const config = JSON.parse(readFileSync(configFile, "utf8"));
if (process.env.PREVIEW === "true") {
  // In every rule, because Hosting may let one rule's headers take another's place.
  const rules = config.headers?.length ? config.headers : [{ glob: "**", headers: {} }];
  config.headers = rules.map((rule) => ({ ...rule, headers: { "X-Robots-Tag": "noindex", ...rule.headers } }));
}

async function call(method, url, body, type = "application/json") {
  const response = await fetch(url.startsWith("https:") ? url : `https://firebasehosting.googleapis.com/v1beta1/${url}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": type },
    body: type === "application/json" ? JSON.stringify(body) : body,
    signal: AbortSignal.timeout(120_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${url}: HTTP ${response.status} ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : {};
}

const version = await call("POST", `sites/${site}/versions`, { config });
const upload = await call("POST", `${version.name}:populateFiles`, {
  files: Object.fromEntries(files.map((file) => [file.path, file.hash])),
});
const wanted = upload.uploadRequiredHashes ?? [];
for (const hash of wanted) {
  await call("POST", `${upload.uploadUrl}/${hash}`, files.find((file) => file.hash === hash).zipped, "application/octet-stream");
}
await call("PATCH", `${version.name}?updateMask=status`, { status: "FINALIZED" });
await call("POST", `sites/${site}/releases?versionName=${version.name}`, { message: message.slice(0, 512) });

async function check({ path, content }) {
  const response = await fetch(`https://${site}.web.app${path === "/index.html" ? "/" : encodeURI(path)}`, {
    headers: { "Cache-Control": "no-cache" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  if (sha256(Buffer.from(await response.arrayBuffer())) !== sha256(content)) throw new Error(`${path} is not the file that was built`);
  if (path !== "/index.html") return; // a narrower rule may say something else for another file
  for (const [name, value] of Object.entries(config.headers?.find((rule) => rule.glob === "**")?.headers ?? {})) {
    if (response.headers.get(name) !== value) throw new Error(`${path}: ${name} is ${response.headers.get(name)}`);
  }
}
// Hosting can serve the version before for some seconds yet.
for (let attempt = 1; ; attempt++) {
  try {
    for (const file of files) await check(file);
    break;
  } catch (error) {
    if (attempt === 6) throw error;
    console.log(`Not live yet (${error.message}), trying again`);
    await wait(10_000);
  }
}
console.log(`Published ${files.length} files (${wanted.length} new) to https://${site}.web.app and checked them`);
