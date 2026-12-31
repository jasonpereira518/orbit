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

/** Signs in to a Granola that answers `tools/call` with `answer`, and hands back what was thrown. */
async function thrownWhen(answer: (id: number) => Response): Promise<Error> {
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
    route("POST", /\/token$/, () => json({ access_token: "token", token_type: "bearer", expires_in: 3600 })),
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
    for (const code of [401, 403]) assert.ok((await thrownWhen(() => status(code, SENTENCE))) instanceof GranolaReauthError);
  });
});
