// Stand-in for https://api.brevo.com list-contact responses.
// Response shape follows Brevo GET /v3/contacts/lists/{listId}/contacts
// (contacts[], count, contact.email, contact.attributes) as documented at
// https://developers.brevo.com/reference/get-contacts-from-list
// The handler under test performs the mapping from that JSON to the HTTP body.
import fs from "node:fs";

const statePath = process.env.BREVO_MOCK_STATE;
if (!statePath) {
  throw new Error("BREVO_MOCK_STATE must point at the mock state file");
}

function readState() {
  return JSON.parse(fs.readFileSync(statePath, "utf8"));
}

function writeState(state) {
  fs.writeFileSync(statePath, JSON.stringify(state));
}

globalThis.fetch = async function mockedBrevoFetch(url, init) {
  const state = readState();
  const headers = init && init.headers ? init.headers : {};
  const apiKeyHeader = headers["api-key"] ?? headers["Api-Key"];
  state.calls.push({
    url: String(url),
    method: (init && init.method) || "GET",
    sentApiKeyHeader: typeof apiKeyHeader === "string" && apiKeyHeader.length > 0,
  });
  writeState(state);

  if (state.mode === "error") {
    const payload = JSON.stringify({
      code: "unauthorized",
      message: state.upstreamMessage,
    });
    return {
      ok: false,
      status: 401,
      async text() {
        return payload;
      },
      async json() {
        return JSON.parse(payload);
      },
    };
  }

  const body = state.responseBody;
  const payload = JSON.stringify(body);
  return {
    ok: true,
    status: 200,
    async text() {
      return payload;
    },
    async json() {
      return JSON.parse(payload);
    },
  };
};
