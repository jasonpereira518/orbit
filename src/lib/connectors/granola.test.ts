import "../../../scripts/smoke/_env";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { json, mockFetch, route, status } from "../../../scripts/smoke/http-mock";
import { finishGranolaAuthorization, GranolaReauthError } from "@/lib/connectors/granola";

const SERVER = "https://granola.example";
const SENTENCE = "Lunch with Ada Lovelace was not found";
const RPC = { "content-type": "application/json" };

let http: ReturnType<typeof mockFetch> | undefined;
afterEach(() => http?.restore());

const signedIn = () => json({ access_token: "token", token_type: "bearer", expires_in: 3600 });

/**
 * Signs in to a Granola that answers `tools/call` with `answer` and a sign-in with `token`, and
 * hands back what was thrown.
 */
async function thrownWhen(answer: (id: number) => Response, token: () => Response = signedIn): Promise<Error> {
  http = mockFetch([
    route("GET", /oauth-protected-resource/, () => status(404)),
    route("GET", /oauth-authorization-server|openid-configuration/, () =>
      json({
        issuer: SERVER,
        authorization_endpoint: `${SERVER}/authorize`,
        token_endpoint: `${SERVER}/token`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
      })
    ),
    route("POST", /\/token$/, token),
    route("GET", /./, () => status(405)),
    route("POST", /./, ({ body }) => {
      const { id, method, params } = JSON.parse(body ?? "{}");
      if (method === "initialize") {
        const result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "granola", version: "1" } };
        return json({ jsonrpc: "2.0", id, result }, { headers: RPC });
      }
      return id === undefined ? new Response(null, { status: 202 }) : answer(id);
    }),
  ]);
  const input = { code: "code", codeVerifier: "verifier", clientId: "client", redirectUri: "https://orbit.example/callback" };
  return finishGranolaAuthorization(input).then(
    () => assert.fail("nothing was thrown"),
    (err: Error) => err
  );
}

describe("what Granola refused with", () => {
  it("is a code, never Granola's sentence", async () => {
    const rpc = await thrownWhen((id) => json({ jsonrpc: "2.0", id, error: { code: -32602, message: SENTENCE, data: SENTENCE } }));
    assert.equal(rpc.message, "Granola call failed (code -32602)");
    const page = await thrownWhen(() => status(500, SENTENCE));
    assert.equal(page.message, "Granola call failed (code 500)");
    const tool = await thrownWhen((id) =>
      json({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: SENTENCE }] } })
    );
    assert.equal(tool.message, "Granola list_meetings failed");
    for (const err of [rpc, page, tool]) assert.ok(!`${err.stack} ${err.cause}`.includes("Ada"), String(err.stack));
  });

  it("still asks for a new sign-in when the token is refused", async () => {
    for (const code of [401, 403]) {
      const err = await thrownWhen(() => status(code, SENTENCE));
      assert.ok(err instanceof GranolaReauthError);
      assert.equal(err.message, "Granola signed Orbit out — reconnect it from Settings");
      assert.equal((err.cause as Error).message, `Granola call failed (code ${code})`);
    }
  });

  it("is a code when the sign-in itself is refused", async () => {
    const never = () => assert.fail("no tool is called");
    const refused = await thrownWhen(never, () => json({ error: "invalid_grant", error_description: SENTENCE }, { status: 400 }));
    assert.equal(refused.message, "Granola sign-in refused (code invalid_grant)");
    const page = await thrownWhen(never, () => status(502, SENTENCE));
    assert.equal(page.message, "Granola sign-in refused (code server_error, HTTP 502)");
    const odd = await thrownWhen(never, () => json({ access_token: { said: SENTENCE } }));
    assert.equal(odd.message, "Granola sign-in answer unreadable (ZodError)");
    for (const err of [refused, page, odd]) assert.ok(!`${err.stack} ${err.cause}`.includes("Ada"), String(err.stack));
  });
});
