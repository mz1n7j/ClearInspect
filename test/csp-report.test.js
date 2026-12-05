// Synthetic CSP reports only. No PII. Run: node --test test/csp-report.test.js
const test = require("node:test");
const assert = require("node:assert");
const { Readable } = require("stream");

const handler = require("../api/csp-report");

function mkRes() {
  const r = {
    headers: {},
    setHeader(k, v) { r.headers[k] = v; },
    status(c) { r.code = c; return r; },
    json(b) { r.body = b; return r; },
    end() { r.ended = true; return r; },
  };
  return r;
}

function mkReq({ method = "POST", contentType, body = "", contentLength } = {}) {
  const buf = Buffer.from(body);
  const req = Readable.from([buf]);
  req.method = method;
  req.headers = {};
  if (contentType !== undefined) req.headers["content-type"] = contentType;
  if (contentLength !== undefined) req.headers["content-length"] = String(contentLength);
  else if (method === "POST") req.headers["content-length"] = String(buf.length);
  return req;
}

async function call(opts) {
  const res = mkRes();
  await handler(mkReq(opts), res);
  return res;
}

function captureWarn(fn) {
  const lines = [];
  const orig = console.warn;
  console.warn = (s) => { lines.push(String(s)); };
  return Promise.resolve()
    .then(fn)
    .finally(() => { console.warn = orig; })
    .then((result) => ({ result, lines }));
}

test("non-POST returns 405 and no CORS", async () => {
  for (const method of ["GET", "OPTIONS", "PUT"]) {
    const res = await call({ method, contentType: "application/csp-report", body: "{}" });
    assert.strictEqual(res.code, 405);
    assert.strictEqual(res.headers.Allow, "POST");
    assert.ok(!Object.keys(res.headers).some((k) => /^access-control-/i.test(k)));
  }
});

test("wrong content type returns 415", async () => {
  const body = JSON.stringify({ "csp-report": { "effective-directive": "script-src" } });
  assert.strictEqual((await call({ contentType: "application/json", body })).code, 415);
  assert.strictEqual((await call({ contentType: "text/plain", body })).code, 415);
  assert.strictEqual((await call({ body })).code, 415);
});

test("legacy csp-report: 204, no CORS, stripped log only", async () => {
  const body = JSON.stringify({
    "csp-report": {
      "document-uri": "https://www.inspectortrust.com/app/upload?token=secret#frag",
      "referrer": "https://www.inspectortrust.com/signin?email=hidden",
      "violated-directive": "script-src-elem",
      "effective-directive": "script-src",
      "blocked-uri": "https://cdn.example/lib/gadget.js?token=secret",
      "source-file": "https://www.inspectortrust.com/assets/app.js?v=1#L10",
      "line-number": 12,
      "column-number": 4,
      "disposition": "report",
      "status-code": 200,
      "original-policy": "default-src 'self'; script-src 'self'",
    },
  });
  const { result, lines } = await captureWarn(() => call({
    contentType: "application/csp-report; charset=utf-8",
    body,
  }));
  assert.strictEqual(result.code, 204);
  assert.ok(result.ended);
  assert.ok(!Object.keys(result.headers).some((k) => /^access-control-/i.test(k)));
  assert.strictEqual(lines.length, 1);
  const logged = JSON.parse(lines[0]);
  assert.deepStrictEqual(Object.keys(logged).sort(), ["blocked", "directive", "document"]);
  assert.strictEqual(logged.directive, "script-src");
  assert.strictEqual(logged.blocked, "https://cdn.example");
  assert.strictEqual(logged.document, "/app/upload");
  assert.ok(!lines[0].includes("secret"));
  assert.ok(!lines[0].includes("token="));
  assert.ok(!lines[0].includes("frag"));
  assert.ok(!lines[0].includes("gadget.js"));
  assert.ok(!lines[0].includes("referrer"));
  assert.ok(!lines[0].includes("source"));
  assert.ok(!lines[0].includes("disposition"));
});

test("legacy falls back to violated-directive; keywords kept as-is", async () => {
  const body = JSON.stringify({
    "csp-report": {
      "document-uri": "https://inspectortrust.com/terms",
      "violated-directive": "script-src",
      "blocked-uri": "inline",
    },
  });
  const { result, lines } = await captureWarn(() => call({
    contentType: "application/csp-report",
    body,
  }));
  assert.strictEqual(result.code, 204);
  const logged = JSON.parse(lines[0]);
  assert.strictEqual(logged.directive, "script-src");
  assert.strictEqual(logged.blocked, "inline");
  assert.strictEqual(logged.document, "/terms");
});

test("Reporting API array: 204 and one log per csp-violation", async () => {
  const body = JSON.stringify([
    {
      type: "csp-violation",
      url: "https://www.inspectortrust.com/reports?id=1",
      body: {
        documentURL: "https://www.inspectortrust.com/reports?id=1#top",
        blockedURL: "https://evil.example:8443/x.js?q=1",
        sourceFile: "https://www.inspectortrust.com/assets/x.js",
        effectiveDirective: "connect-src",
        lineNumber: 9,
        columnNumber: 2,
        disposition: "report",
        statusCode: 200,
      },
    },
    { type: "other", body: { documentURL: "https://www.inspectortrust.com/ignore" } },
  ]);
  const { result, lines } = await captureWarn(() => call({
    contentType: "application/reports+json",
    body,
  }));
  assert.strictEqual(result.code, 204);
  assert.strictEqual(lines.length, 1);
  const logged = JSON.parse(lines[0]);
  assert.strictEqual(logged.directive, "connect-src");
  assert.strictEqual(logged.blocked, "https://evil.example:8443");
  assert.strictEqual(logged.document, "/reports");
  assert.ok(!lines[0].includes("id=1"));
  assert.ok(!lines[0].includes("/x.js"));
  assert.ok(!lines[0].includes("ignore"));
});

test("malformed JSON returns 400 and does not log the body", async () => {
  const { result, lines } = await captureWarn(() => call({
    contentType: "application/csp-report",
    body: "{not-json",
  }));
  assert.strictEqual(result.code, 400);
  assert.strictEqual(lines.length, 0);
});

test("unknown JSON shape returns 400", async () => {
  const { result, lines } = await captureWarn(() => call({
    contentType: "application/csp-report",
    body: JSON.stringify({ foo: 1 }),
  }));
  assert.strictEqual(result.code, 400);
  assert.strictEqual(lines.length, 0);
});

test("empty Reporting API array returns 204 with no log", async () => {
  const { result, lines } = await captureWarn(() => call({
    contentType: "application/reports+json",
    body: "[]",
  }));
  assert.strictEqual(result.code, 204);
  assert.strictEqual(lines.length, 0);
});

test("bodies over 8 KB return 413 and are not logged", async () => {
  const over = "x".repeat(8 * 1024 + 1);
  const { result, lines } = await captureWarn(() => call({
    contentType: "application/csp-report",
    body: over,
  }));
  assert.strictEqual(result.code, 413);
  assert.strictEqual(lines.length, 0);
});

test("content-length over 8 KB returns 413 without reading", async () => {
  const { result, lines } = await captureWarn(() => call({
    contentType: "application/csp-report",
    body: "{}",
    contentLength: 8 * 1024 + 1,
  }));
  assert.strictEqual(result.code, 413);
  assert.strictEqual(lines.length, 0);
});

test("exactly 8 KB of valid JSON is accepted", async () => {
  const prefix = '{"csp-report":{"effective-directive":"script-src","blocked-uri":"eval","document-uri":"https://www.inspectortrust.com/ok","pad":"';
  const suffix = '"}}';
  const pad = 8 * 1024 - Buffer.byteLength(prefix) - Buffer.byteLength(suffix);
  assert.ok(pad > 0);
  const body = prefix + "n".repeat(pad) + suffix;
  assert.strictEqual(Buffer.byteLength(body), 8 * 1024);
  JSON.parse(body);
  const { result, lines } = await captureWarn(() => call({
    contentType: "application/csp-report",
    body,
  }));
  assert.strictEqual(result.code, 204);
  assert.strictEqual(lines.length, 1);
  const logged = JSON.parse(lines[0]);
  assert.strictEqual(logged.blocked, "eval");
  assert.strictEqual(logged.document, "/ok");
  assert.ok(!lines[0].includes("pad"));
});
