// node publish-site/test.mjs: publishes to a Hosting that lives in this process, and checks what it was sent.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

const dir = mkdtempSync(join(tmpdir(), "site-"));
mkdirSync(join(dir, "sub"));
writeFileSync(join(dir, "index.html"), "<p>page</p>");
writeFileSync(join(dir, "sub", "app.mjs"), "run()");
const configFile = join(mkdtempSync(join(tmpdir(), "config-")), "hosting.json");
writeFileSync(configFile, JSON.stringify({ headers: [{ glob: "**", headers: { "Cache-Control": "no-cache" } }, { glob: "**/*.mjs", headers: {} }] }));

let config, paths, released = false;
const held = new Map();
const json = (value) => new Response(JSON.stringify(value));
globalThis.fetch = async (url, { method = "GET", body, headers }) => {
  const { host, pathname } = new URL(url);
  if (host === "my-site.web.app") {
    assert(released && !headers.Authorization);
    const hash = paths[pathname === "/" ? "/index.html" : pathname];
    return hash ? new Response(gunzipSync(held.get(hash)), { headers: config.headers[0].headers }) : new Response("", { status: 404 });
  }
  assert.equal(headers.Authorization, "Bearer secret");
  if (host === "upload.test") return held.set(pathname.slice(1), body), new Response("");
  if (pathname.endsWith("/versions")) return ({ config } = JSON.parse(body)), json({ name: "sites/my-site/versions/1" });
  if (pathname.endsWith(":populateFiles")) return (paths = JSON.parse(body).files), json({ uploadUrl: "https://upload.test", uploadRequiredHashes: Object.values(paths) });
  if (method === "PATCH") return assert.equal(held.size, 2), json({});
  if (pathname.endsWith("/releases")) return (released = true), json({});
  throw new Error(`${method} ${url}`);
};

process.env.ACCESS_TOKEN = "secret";
process.env.PREVIEW = "true";
process.argv.splice(2, Infinity, dir, "my-site", configFile, "main 1234567");
await import("./publish.mjs");
assert.deepEqual(Object.keys(paths).sort(), ["/index.html", "/sub/app.mjs"]);
assert.deepEqual(config.headers.map((rule) => rule.headers["X-Robots-Tag"]), ["noindex", "noindex"]);
