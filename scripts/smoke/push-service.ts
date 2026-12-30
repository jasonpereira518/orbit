/**
 * A push service on this machine, so a smoke can run the real `web-push` library end to end: HTTPS
 * on 127.0.0.1, with a key and certificate made in memory for each run and trusted by this process
 * only. Nothing leaves the machine.
 *
 * What it answers is the last part of the endpoint's path: a status code, or `hang` for no answer.
 */
import { createECDH, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";

export type ReceivedPush = { path: string; headers: IncomingHttpHeaders; body: Buffer };

/** One DER element: a tag, the length, the contents. */
function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const size = body.length < 128 ? [body.length] : body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 255];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
}
const hex = (text: string) => Buffer.from(text, "hex");
const utcTime = (at: number) => der(0x17, Buffer.from(`${new Date(at).toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`));

/** A self-signed certificate for 127.0.0.1, good for an hour. Node can sign one but not build one. */
function certificate(): { key: string; cert: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const ecdsaSha256 = der(0x30, hex("06082a8648ce3d040302"));
  const name = der(0x30, der(0x31, der(0x30, hex("0603550403"), der(0x0c, Buffer.from("smoke push service")))));
  const forLoopback = der(0x30, hex("0603551d11"), der(0x04, der(0x30, der(0x87, Buffer.from([127, 0, 0, 1])))));
  const body = der(
    0x30,
    der(0xa0, hex("020102")), // version 3
    der(0x02, Buffer.from([1])),
    ecdsaSha256,
    name,
    der(0x30, utcTime(Date.now() - 3_600_000), utcTime(Date.now() + 3_600_000)),
    name,
    publicKey.export({ type: "spki", format: "der" }),
    der(0xa3, der(0x30, forLoopback))
  );
  const signed = der(0x30, body, ecdsaSha256, der(0x03, Buffer.from([0]), sign("sha256", body, privateKey)));
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    cert: `-----BEGIN CERTIFICATE-----\n${signed.toString("base64").replace(/(.{64})(?!$)/g, "$1\n")}\n-----END CERTIFICATE-----\n`,
  };
}

/** A subscription as a browser would give it, with keys of its own. */
export function deviceAt(endpoint: string) {
  const browser = createECDH("prime256v1");
  return {
    endpoint,
    keys: { p256dh: browser.generateKeys("base64url"), auth: randomBytes(16).toString("base64url") },
  };
}

export async function startPushService() {
  const received: ReceivedPush[] = [];
  const { key, cert } = certificate();
  const server = https.createServer({ key, cert }, async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const path = req.url ?? "";
    received.push({ path, headers: req.headers, body: Buffer.concat(chunks) });
    const answer = path.split("/").pop();
    if (answer !== "hang") res.writeHead(Number(answer)).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  https.globalAgent.options.ca = cert;
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    host,
    received,
    device: (path: string) => deviceAt(`https://${host}/${path}`),
    async stop() {
      delete https.globalAgent.options.ca;
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
