import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fixContacts from "../api/fix-contacts.js";
import debugDrip from "../api/debug-drip.js";

// Placeholders only. These are not real credentials.
const API_KEY = "placeholder-brevo-api-key";
const CRON_SECRET = "placeholder-cron-secret";
const BEARER = `Bearer ${CRON_SECRET}`;

const BOOKING_EMAIL = "guest@booking.com";
const VRBO_EMAIL = "stay@vrbo.com";
const AIRBNB_EMAIL = "stay@airbnb.com";
const JANE_EMAIL = "jane@example.com";
const BOB_EMAIL = "bob@example.com";
const CLEAN_EMAIL = "clean@example.com";
const OLD_EMAIL = "old@example.com";
const OTA_DRIP_EMAIL = "ota-drip@booking.com";
const NONAME_EMAIL = "noname@example.com";
const DRIP_ONE = "drip-one@example.com";
const DRIP_TWO = "drip-two@example.com";

function ymd(iso) {
  const parsed = new Date(iso);
  const year = parsed.getFullYear();
  const month = String(parsed.getMonth() + 1).padStart(2, "0");
  const day = String(parsed.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

const JANE_CREATED_AT = "2026-06-15T15:00:00.000Z";
const BOB_SOURCE_DATE = "2026-01-05T00:00:00.000Z";

function mainContacts() {
  return [
    { email: BOOKING_EMAIL, attributes: {} },
    {
      email: VRBO_EMAIL,
      attributes: { PHONE: "5551234567", SMS: "5559990000" },
    },
    {
      email: AIRBNB_EMAIL,
      attributes: { SMS: "15559876543" },
    },
    {
      email: JANE_EMAIL,
      createdAt: JANE_CREATED_AT,
      attributes: { FULL_NAME: "Jane Q Doe", PHONE: "(555) 111-2222" },
    },
    {
      email: BOB_EMAIL,
      attributes: {
        FIRSTNAME: "Bob",
        SOURCE_DATE: BOB_SOURCE_DATE,
        PHONE: "1-555-000-1111",
      },
    },
    {
      email: CLEAN_EMAIL,
      attributes: { FIRSTNAME: "Clean", LASTNAME: "Guest" },
    },
    {
      email: OLD_EMAIL,
      createdAt: "2020-01-01T00:00:00.000Z",
      attributes: { FIRSTNAME: "Old" },
    },
  ];
}

function tempContacts() {
  return [
    { email: OTA_DRIP_EMAIL, attributes: { FIRSTNAME: "Ota" } },
    { email: NONAME_EMAIL, attributes: {} },
    { email: DRIP_ONE, attributes: { FIRSTNAME: "Ada" } },
    { email: DRIP_TWO, attributes: { FIRSTNAME: "Grace" } },
  ];
}

function eligibleDripContacts(count) {
  return Array.from({ length: count }, (_, index) => ({
    email: `eligible-${index}@example.com`,
    attributes: { FIRSTNAME: "Guest" },
  }));
}

function createRes() {
  return {
    statusCode: null,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    send(body) {
      this.body = body;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

function jsonResponse(body, ok = true) {
  return {
    ok,
    status: ok ? 200 : 500,
    async json() {
      return body;
    },
    async text() {
      return typeof body === "string" ? body : JSON.stringify(body);
    },
  };
}

function installFetch({ main = mainContacts(), temp = tempContacts() } = {}) {
  const calls = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    let body;
    if (options.body !== undefined) {
      body = JSON.parse(options.body);
    }
    calls.push({
      url: String(url),
      method,
      body,
      apiKey: options.headers?.["api-key"],
    });

    const parsed = new URL(String(url));
    const offset = Number(parsed.searchParams.get("offset") || 0);
    if (parsed.pathname === "/v3/contacts") {
      return jsonResponse({ contacts: offset === 0 ? main : [] });
    }
    if (parsed.pathname === "/v3/contacts/lists/12/contacts") {
      return jsonResponse({
        contacts: offset === 0 ? temp : [],
        count: temp.length,
      });
    }
    return jsonResponse({});
  };
  return {
    calls,
    restore() {
      globalThis.fetch = previous;
    },
  };
}

function summarize(calls) {
  return calls
    .map((call) => `${call.method} ${call.url} ${call.body ? JSON.stringify(call.body) : ""}`.trim())
    .join("\n");
}

async function invoke(handler, { method = "GET", headers = {}, query = {}, body } = {}) {
  const res = createRes();
  await handler({ method, headers, query, body }, res);
  return res;
}

function withEnv(overrides, fn) {
  const previous = {
    BREVO_API_KEY: process.env.BREVO_API_KEY,
    CRON_SECRET: process.env.CRON_SECRET,
  };
  for (const name of Object.keys(previous)) {
    if (overrides[name] === undefined) delete process.env[name];
    else process.env[name] = overrides[name];
  }
  const installed = installFetch(overrides.fetch);
  return Promise.resolve()
    .then(() => fn(installed.calls))
    .finally(() => {
      installed.restore();
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    })
    .then((result) => ({ ...result, calls: installed.calls }));
}

function assertRefused(res, calls) {
  const detail = `status=${res.statusCode} body=${JSON.stringify(res.body)}\n${summarize(calls)}`;
  assert.equal(res.statusCode, 401, detail);
  assert.equal(calls.length, 0, detail);
  const serialized = JSON.stringify(res.body ?? "");
  assert.equal(serialized.includes(BOOKING_EMAIL), false, detail);
  assert.equal(serialized.includes(DRIP_ONE), false, detail);
  assert.equal(serialized.includes("Processed"), false, detail);
}

describe("guest cleanup authorization", { concurrency: false }, () => {
  it("rejects an unauthenticated GET before any contact delete, email clear, field rewrite, or list move", async () => {
    await withEnv(
      { BREVO_API_KEY: API_KEY, CRON_SECRET: CRON_SECRET },
      async (calls) => {
        const res = await invoke(fixContacts, {
          method: "GET",
          headers: { "api-key": "attacker-supplied-key" },
        });
        assertRefused(res, calls);
      }
    );
  });

  it("rejects an unauthenticated POST before any Brevo call", async () => {
    await withEnv({ BREVO_API_KEY: API_KEY, CRON_SECRET: CRON_SECRET }, async (calls) => {
      const res = await invoke(fixContacts, { method: "POST" });
      assertRefused(res, calls);
    });
  });

  it("rejects an unauthenticated PUT and DELETE before any Brevo call", async () => {
    await withEnv({ BREVO_API_KEY: API_KEY, CRON_SECRET: CRON_SECRET }, async (calls) => {
      for (const method of ["PUT", "DELETE"]) {
        const res = await invoke(fixContacts, { method });
        assertRefused(res, calls);
      }
    });
  });

  it("rejects a wrong bearer token before any Brevo call", async () => {
    await withEnv({ BREVO_API_KEY: API_KEY, CRON_SECRET: CRON_SECRET }, async (calls) => {
      const res = await invoke(fixContacts, {
        headers: { authorization: "Bearer placeholder-wrong-secret" },
      });
      assertRefused(res, calls);
    });
  });

  it("rejects the cron secret when the Bearer scheme is missing or mistyped", async () => {
    await withEnv({ BREVO_API_KEY: API_KEY, CRON_SECRET: CRON_SECRET }, async (calls) => {
      for (const authorization of [CRON_SECRET, `bearer ${CRON_SECRET}`, `Bearer  ${CRON_SECRET}`]) {
        const res = await invoke(fixContacts, { headers: { authorization } });
        assertRefused(res, calls);
      }
    });
  });

  it("rejects a bearer token that matches the Brevo API key instead of the cron secret", async () => {
    await withEnv({ BREVO_API_KEY: API_KEY, CRON_SECRET: CRON_SECRET }, async (calls) => {
      const res = await invoke(fixContacts, {
        headers: { authorization: `Bearer ${API_KEY}` },
      });
      assertRefused(res, calls);
    });
  });

  it("does not accept the cron secret from the query string or body", async () => {
    await withEnv({ BREVO_API_KEY: API_KEY, CRON_SECRET: CRON_SECRET }, async (calls) => {
      const fromQuery = await invoke(fixContacts, {
        query: { authorization: BEARER, cron_secret: CRON_SECRET },
      });
      assertRefused(fromQuery, calls);
      const fromBody = await invoke(fixContacts, {
        method: "POST",
        body: { authorization: BEARER },
        headers: { "content-type": "application/json" },
      });
      assertRefused(fromBody, calls);
    });
  });

  it("rejects every caller when CRON_SECRET is unset, including Bearer undefined", async () => {
    await withEnv({ BREVO_API_KEY: API_KEY, CRON_SECRET: undefined }, async (calls) => {
      for (const authorization of [undefined, "Bearer undefined", "Bearer null", BEARER]) {
        const headers = authorization === undefined ? {} : { authorization };
        const res = await invoke(fixContacts, { headers });
        assertRefused(res, calls);
      }
    });
  });

  it("rejects a second unauthenticated request after the first was refused", async () => {
    await withEnv({ BREVO_API_KEY: API_KEY, CRON_SECRET: CRON_SECRET }, async (calls) => {
      const first = await invoke(fixContacts, { method: "GET" });
      const second = await invoke(fixContacts, { method: "POST" });
      assertRefused(first, calls);
      assertRefused(second, calls);
    });
  });

  it("with the cron bearer, deletes blocked contacts, clears emails, rewrites fields, and drips the temp list", async () => {
    await withEnv({ BREVO_API_KEY: API_KEY, CRON_SECRET: CRON_SECRET }, async (calls) => {
      const res = await invoke(fixContacts, {
        method: "GET",
        headers: {
          authorization: BEARER,
          "api-key": "attacker-supplied-key",
        },
      });

      assert.equal(res.statusCode, 200, summarize(calls));
      assert.equal(
        res.body,
        "Scanned 7 contacts. Processed 5. Dripped 2 contacts from temp to Past Guest list."
      );

      const contact = (email) =>
        `https://api.brevo.com/v3/contacts/${encodeURIComponent(email)}`;
      const expected = [
        {
          method: "GET",
          url: "https://api.brevo.com/v3/contacts?limit=200&offset=0",
        },
        { method: "DELETE", url: contact(BOOKING_EMAIL) },
        {
          method: "PUT",
          url: contact(VRBO_EMAIL),
          body: {
            attributes: { PHONE: "1-555-123-4567", SMS: "" },
            email: null,
          },
        },
        {
          method: "PUT",
          url: contact(AIRBNB_EMAIL),
          body: {
            attributes: { PHONE: "1-555-987-6543", SMS: "" },
            email: null,
          },
        },
        {
          method: "PUT",
          url: contact(JANE_EMAIL),
          body: {
            attributes: {
              SOURCE_DATE: ymd(JANE_CREATED_AT),
              FIRSTNAME: "Jane",
              LASTNAME: "Q Doe",
              PHONE: "1-555-111-2222",
            },
          },
        },
        {
          method: "PUT",
          url: contact(BOB_EMAIL),
          body: { attributes: { SOURCE_DATE: ymd(BOB_SOURCE_DATE) } },
        },
        {
          method: "GET",
          url: "https://api.brevo.com/v3/contacts?limit=200&offset=200",
        },
        {
          method: "GET",
          url: "https://api.brevo.com/v3/contacts/lists/12/contacts?limit=200&offset=0",
        },
        {
          method: "POST",
          url: "https://api.brevo.com/v3/contacts/lists/8/contacts/add",
          body: { emails: [DRIP_ONE] },
        },
        {
          method: "POST",
          url: "https://api.brevo.com/v3/contacts/lists/12/contacts/remove",
          body: { emails: [DRIP_ONE] },
        },
        {
          method: "POST",
          url: "https://api.brevo.com/v3/contacts/lists/8/contacts/add",
          body: { emails: [DRIP_TWO] },
        },
        {
          method: "POST",
          url: "https://api.brevo.com/v3/contacts/lists/12/contacts/remove",
          body: { emails: [DRIP_TWO] },
        },
        {
          method: "GET",
          url: "https://api.brevo.com/v3/contacts/lists/12/contacts?limit=200&offset=200",
        },
      ];

      assert.equal(calls.length, expected.length, summarize(calls));
      expected.forEach((want, index) => {
        const got = calls[index];
        assert.equal(got.method, want.method, summarize(calls));
        assert.equal(got.url, want.url, summarize(calls));
        assert.deepEqual(got.body, want.body, summarize(calls));
        assert.equal(got.apiKey, API_KEY, summarize(calls));
      });

      const moved = calls
        .filter((call) => call.url.includes("/contacts/add") || call.url.includes("/contacts/remove"))
        .flatMap((call) => call.body.emails);
      assert.equal(moved.includes(OTA_DRIP_EMAIL), false);
      assert.equal(moved.includes(NONAME_EMAIL), false);
      assert.equal(moved.includes(BOOKING_EMAIL), false);
    });
  });

  it("with the cron bearer, moves at most fifty temporary-list contacts onto the past-guest list", async () => {
    const temp = eligibleDripContacts(51);
    await withEnv(
      {
        BREVO_API_KEY: API_KEY,
        CRON_SECRET: CRON_SECRET,
        fetch: { main: [], temp },
      },
      async (calls) => {
        const res = await invoke(fixContacts, { headers: { authorization: BEARER } });
        assert.equal(res.statusCode, 200, summarize(calls));
        assert.match(String(res.body), /Dripped 50 contacts/);
        const adds = calls.filter((call) => call.url.endsWith("/contacts/lists/8/contacts/add"));
        const removes = calls.filter((call) =>
          call.url.endsWith("/contacts/lists/12/contacts/remove")
        );
        assert.equal(adds.length, 50, summarize(calls));
        assert.equal(removes.length, 50, summarize(calls));
        assert.deepEqual(
          adds.map((call) => call.body.emails[0]),
          temp.slice(0, 50).map((contact) => contact.email)
        );
        assert.equal(
          adds.some((call) => call.body.emails.includes("eligible-50@example.com")),
          false
        );
        for (const call of calls) assert.equal(call.apiKey, API_KEY);
      }
    );
  });
});

describe("debug drip authorization", { concurrency: false }, () => {
  it("rejects an unauthenticated read of the temporary list before any Brevo call", async () => {
    await withEnv({ BREVO_API_KEY: API_KEY, CRON_SECRET: CRON_SECRET }, async (calls) => {
      for (const method of ["GET", "POST"]) {
        const res = await invoke(debugDrip, {
          method,
          headers: { "api-key": "attacker-supplied-key" },
        });
        assertRefused(res, calls);
      }
    });
  });

  it("rejects a wrong bearer and a missing CRON_SECRET before reading contacts", async () => {
    await withEnv({ BREVO_API_KEY: API_KEY, CRON_SECRET: CRON_SECRET }, async (calls) => {
      const res = await invoke(debugDrip, {
        headers: { authorization: "Bearer placeholder-wrong-secret" },
      });
      assertRefused(res, calls);
    });
    await withEnv({ BREVO_API_KEY: API_KEY, CRON_SECRET: undefined }, async (calls) => {
      const res = await invoke(debugDrip, {
        headers: { authorization: "Bearer undefined" },
      });
      assertRefused(res, calls);
    });
  });

  it("with the cron bearer, returns the temporary-list sample and does not mutate contacts", async () => {
    await withEnv({ BREVO_API_KEY: API_KEY, CRON_SECRET: CRON_SECRET }, async (calls) => {
      const res = await invoke(debugDrip, { headers: { authorization: BEARER } });
      assert.equal(res.statusCode, 200, summarize(calls));
      assert.equal(calls.length, 1, summarize(calls));
      assert.equal(calls[0].method, "GET");
      assert.equal(
        calls[0].url,
        "https://api.brevo.com/v3/contacts/lists/12/contacts?limit=10&offset=0"
      );
      assert.equal(calls[0].apiKey, API_KEY);
      assert.equal(res.body.sample.some((row) => row.email === DRIP_ONE), true);
      assert.equal(
        calls.some((call) => call.method !== "GET"),
        false,
        summarize(calls)
      );
    });
  });
});
