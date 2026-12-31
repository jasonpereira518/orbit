import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

/** Whether any file of the package has been evaluated in this process. */
const loaded = (pkg: string) =>
  Object.keys(createRequire(import.meta.url).cache).some((file) =>
    file.replaceAll("\\", "/").includes(`/node_modules/${pkg}/`)
  );

// One test, in this order: a package stays loaded once anything has asked for it.
describe("jszip loads with the first .docx, not with the module", () => {
  it("loads to read a document, and not to refuse an oversized one", async () => {
    // The capture page reaches this module; most visits never open a .docx.
    const { docxToText } = await import("./cloud-files");
    assert.equal(loaded("jszip"), false, "importing the module");

    await assert.rejects(docxToText(new Uint8Array(10 * 1024 * 1024 + 1)), { name: "DriveFileTooLargeError" });
    assert.equal(loaded("jszip"), false, "over the size cap");

    const { default: JSZip } = await import("jszip");
    const docx = new JSZip().file("word/document.xml", "<w:p><w:t>Coffee with Priya</w:t></w:p>");
    assert.equal(await docxToText(await docx.generateAsync({ type: "uint8array" })), "Coffee with Priya");
    assert.equal(loaded("jszip"), true);
  });
});
