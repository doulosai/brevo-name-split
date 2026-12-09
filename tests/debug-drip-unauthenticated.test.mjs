// These tests fail while api/debug-drip.js answers without checking the caller.
// They pass when that route is removed, or when every request below is refused
// with 401, 403, or 404 before any outbound contact lookup. OPERATOR_SECRET is
// available to the server as the operator secret; none of these requests send
// the matching value.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const handlerPath = path.join(root, "api", "debug-drip.js");
const devServerPath = path.join(
  root,
  "node_modules",
  "@vercel",
  "node",
  "dist",
  "dev-server.mjs"
);
const preloadPath = path.join(
  root,
  "tests",
  "preload-brevo-fetch.mjs"
);

// Fixture contact shaped like Brevo's list-contacts example. These strings are
// not real guest data. The operator and Brevo credentials are placeholders.
const guestEmail = "alex.pain@example.com";
const guestFirst = "Givennameguest";
const guestLast = "Familynameguest";
const guestSourceDate = "2024-11-03";
const listCount = 424242;
const upstreamMessage = "upstream-list-error-marker";
const operatorSecret = "placeholder-operator-secret";
const brevoApiKey = "placeholder-brevo-api-key";

const contactResponse = {
  contacts: [
    {
      email: guestEmail,
      id: 45,
      createdAt: "2017-05-12T12:30:00Z",
      modifiedAt: "2017-05-12T12:30:00Z",
      emailBlacklisted: false,
      smsBlacklisted: false,
      whatsappBlacklisted: false,
      listIds: [12],
      attributes: {
        FIRSTNAME: guestFirst,
        LASTNAME: guestLast,
        SOURCE_DATE: guestSourceDate,
      },
    },
  ],
  count: listCount,
};

const sensitiveFragments = [
  guestEmail,
  guestFirst,
  guestLast,
  guestSourceDate,
  String(listCount),
  upstreamMessage,
  brevoApiKey,
];

const methods = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

function refused(status) {
  return status === 401 || status === 403 || status === 404;
}

if (!fs.existsSync(handlerPath)) {
  test("contact report debug route is not deployed", () => {
    assert.equal(fs.existsSync(handlerPath), false);
  });
} else {
  const statePath = path.join(
    os.tmpdir(),
    `brevo-mock-${process.pid}.json`
  );

  function writeState(mode) {
    fs.writeFileSync(
      statePath,
      JSON.stringify({
        mode,
        upstreamMessage,
        responseBody: contactResponse,
        calls: [],
      })
    );
  }

  function readCalls() {
    return JSON.parse(fs.readFileSync(statePath, "utf8")).calls;
  }

  let port = 0;
  let child;

  test.before(async () => {
    assert.equal(
      fs.existsSync(devServerPath),
      true,
      "Install @vercel/node@28.0.0 so the test can drive that package's dev server"
    );
    writeState("contacts");
    child = spawn(
      process.execPath,
      ["--import", preloadPath, devServerPath],
      {
        cwd: root,
        env: {
          ...process.env,
          VERCEL_DEV_ENTRYPOINT: "api/debug-drip.js",
          VERCEL_DEV_PORT: "0",
          VERCEL_DEV_CONFIG: "{}",
          VERCEL_DEV_BUILD_ENV: "{}",
          BREVO_API_KEY: brevoApiKey,
          OPERATOR_SECRET: operatorSecret,
          BREVO_MOCK_STATE: statePath,
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    let output = "";
    const ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`dev server did not listen.\n${output}`));
      }, 60000);
      const onData = (chunk) => {
        output += chunk.toString();
        const match = output.match(/port:\s*(\d+)/);
        if (match) {
          clearTimeout(timer);
          resolve(Number(match[1]));
        }
      };
      child.stdout.on("data", onData);
      child.stderr.on("data", onData);
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`dev server exited ${code} before listening.\n${output}`));
      });
    });
    port = await ready;
  });

  test.after(() => {
    if (child && !child.killed) {
      child.kill("SIGTERM");
    }
    fs.rmSync(statePath, { force: true });
  });

  function request(method, headers = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port,
          path: "/api/debug-drip",
          method,
          headers,
        },
        (res) => {
          const chunks = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("end", () => {
            resolve({
              status: res.statusCode,
              body: Buffer.concat(chunks).toString("utf8"),
            });
          });
        }
      );
      req.on("error", reject);
      req.end();
    });
  }

  function assertNoDisclosure(result, calls, label) {
    const leaked = sensitiveFragments.filter((fragment) =>
      result.body.includes(fragment)
    );
    assert.ok(
      refused(result.status) && calls.length === 0 && leaked.length === 0,
      `${label}: status=${result.status} fetches=${calls.length} leaked=[${leaked.join(
        ", "
      )}] body=${result.body.slice(0, 800)}`
    );
  }

  for (const method of methods) {
    test(`unauthenticated ${method} does not receive list contacts`, async () => {
      writeState("contacts");
      const result = await request(method);
      assertNoDisclosure(result, readCalls(), method);
    });
  }

  test("a wrong operator secret does not receive list contacts", async () => {
    writeState("contacts");
    const result = await request("GET", {
      authorization: "Bearer placeholder-wrong-operator-secret",
    });
    assertNoDisclosure(result, readCalls(), "wrong secret");
  });

  test("an empty bearer token does not receive list contacts", async () => {
    writeState("contacts");
    const result = await request("GET", { authorization: "Bearer " });
    assertNoDisclosure(result, readCalls(), "empty bearer");
  });

  test("a guessed cookie does not authorize the contact report", async () => {
    writeState("contacts");
    const result = await request("GET", {
      cookie: "operator=placeholder-wrong-operator-secret",
    });
    assertNoDisclosure(result, readCalls(), "cookie");
  });

  test("a guessed query string does not authorize the contact report", async () => {
    writeState("contacts");
    const result = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port,
          path: "/api/debug-drip?secret=placeholder-wrong-operator-secret",
          method: "GET",
        },
        (res) => {
          const chunks = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("end", () => {
            resolve({
              status: res.statusCode,
              body: Buffer.concat(chunks).toString("utf8"),
            });
          });
        }
      );
      req.on("error", reject);
      req.end();
    });
    assertNoDisclosure(result, readCalls(), "query secret");
  });

  test("an unauthenticated caller does not receive Brevo error text", async () => {
    writeState("error");
    const result = await request("POST");
    assertNoDisclosure(result, readCalls(), "upstream error");
  });

  test("refusal happens before the Brevo list is read when the list is empty", async () => {
    writeState("contacts");
    const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
    state.responseBody = { contacts: [], count: 0 };
    fs.writeFileSync(statePath, JSON.stringify(state));
    const result = await request("GET");
    assertNoDisclosure(result, readCalls(), "empty list");
    assert.equal(result.body.includes("No contacts found"), false);
  });
}
