import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  BLOB_OUTAGE_PATH,
  chooseStoredBody,
  loadStoredDocument,
  resetDocumentStoreForTests,
  saveStoredDocument,
  type DocumentIo,
} from "@/lib/document-store";
import { hideDurableStores } from "./fixtures";

function memoryIo(blobEnabled = true, databaseEnabled = true) {
  const rows = new Map<string, string>();
  const calls = { readBlob: 0, writeBlob: 0, writeLocal: 0, readLocal: 0 };
  let blobBody: string | null = null;
  let blobError: Error | null = null;
  const io: DocumentIo = {
    blobEnabled: () => blobEnabled,
    databaseEnabled: () => databaseEnabled,
    readBlob: async () => {
      calls.readBlob += 1;
      if (blobError) throw blobError;
      return blobBody;
    },
    writeBlob: async (_pathname, body) => {
      calls.writeBlob += 1;
      if (blobError) throw blobError;
      blobBody = body;
    },
    readRows: async (pathnames) => pathnames.flatMap((pathname) => {
      const body = rows.get(pathname);
      return body == null ? [] : [{ pathname, body }];
    }),
    writeRow: async (pathname, body) => { rows.set(pathname, body); },
    deleteRow: async (pathname) => { rows.delete(pathname); },
    readLocal: async () => { calls.readLocal += 1; return "local"; },
    writeLocal: async () => { calls.writeLocal += 1; },
  };
  return {
    io,
    rows,
    calls,
    setBlob(body: string | null) { blobBody = body; },
    failBlob(message = "store suspended") { blobError = new Error(message); },
  };
}

describe("document store", { concurrency: false }, () => {
test("stored brief prefers the newer copy and keeps Blob on a tie", () => {
  const older = JSON.stringify({ generatedAt: "2026-10-01T09:00:00.000Z" });
  const newer = JSON.stringify({ updatedAt: "2026-11-23T09:00:00.000Z" });
  assert.equal(chooseStoredBody(older, newer), newer);
  assert.equal(chooseStoredBody(newer, older), newer);
  const tieBlob = JSON.stringify({ generatedAt: "2026-11-23T09:00:00.000Z", source: "blob" });
  const tieNeon = JSON.stringify({ generatedAt: "2026-11-23T09:00:00.000Z", source: "neon" });
  assert.equal(chooseStoredBody(tieBlob, tieNeon), tieBlob);
  assert.equal(chooseStoredBody("not-json", newer), "not-json");
  assert.equal(chooseStoredBody(null, newer), newer);
  assert.equal(chooseStoredBody(older, null), older);
});

test("page read uses Neon when Blob fails and does not record the outage", async () => {
  resetDocumentStoreForTests();
  const store = memoryIo();
  store.failBlob();
  store.rows.set("daily-emails/markets-latest.json", JSON.stringify({ generatedAt: "2026-11-23T09:00:00.000Z" }));
  const text = await loadStoredDocument({
    blobPathnames: ["daily-emails/markets-latest.json"],
    io: store.io,
  });
  assert.match(text ?? "", /2026-11-23/);
  assert.equal(store.rows.has(BLOB_OUTAGE_PATH), false);
  assert.equal(store.calls.writeLocal, 0);
});

test("a recorded Blob outage lets the page skip Blob", async () => {
  resetDocumentStoreForTests();
  const store = memoryIo();
  store.failBlob();
  store.rows.set("daily-emails/markets-latest.json", JSON.stringify({ generatedAt: "2026-11-23T09:00:00.000Z" }));
  store.rows.set(BLOB_OUTAGE_PATH, JSON.stringify({ until: "2099-01-01T00:00:00.000Z" }));
  const text = await loadStoredDocument({
    blobPathnames: ["daily-emails/markets-latest.json"],
    io: store.io,
  });
  assert.match(text ?? "", /2026-11-23/);
  assert.equal(store.calls.readBlob, 0);
});

test("cron read still probes Blob during an outage and keeps the newer Neon copy", async () => {
  resetDocumentStoreForTests();
  const store = memoryIo();
  store.setBlob(JSON.stringify({ generatedAt: "2026-10-01T09:00:00.000Z" }));
  store.rows.set("daily-emails/previous-brief.json", JSON.stringify({ generatedAt: "2026-11-23T09:00:00.000Z" }));
  store.rows.set(BLOB_OUTAGE_PATH, JSON.stringify({ until: "2099-01-01T00:00:00.000Z" }));
  const text = await loadStoredDocument({
    blobPathnames: ["daily-emails/previous-brief.json"],
    probeBlob: true,
    io: store.io,
  });
  assert.match(text ?? "", /2026-11-23/);
  assert.equal(store.calls.readBlob, 1);
});

test("failed Blob save still stores the document in Neon and does not throw", async () => {
  resetDocumentStoreForTests();
  const store = memoryIo();
  store.failBlob();
  const body = JSON.stringify({ generatedAt: "2026-11-23T09:00:00.000Z" });
  await saveStoredDocument({
    blobPathname: "daily-emails/markets-latest.json",
    body,
    local: "fallback",
    io: store.io,
  });
  assert.equal(store.rows.get("daily-emails/markets-latest.json"), body);
  assert.equal(store.rows.has(BLOB_OUTAGE_PATH), true);
  await saveStoredDocument({
    blobPathname: "daily-emails/markets-latest.json",
    body,
    local: "fallback",
    io: store.io,
  });
  assert.equal(store.calls.writeBlob, 1);
});

test("successful Blob save clears the outage record and mirrors Neon", async () => {
  resetDocumentStoreForTests();
  const store = memoryIo();
  store.rows.set(BLOB_OUTAGE_PATH, JSON.stringify({ until: "2099-01-01T00:00:00.000Z" }));
  const body = JSON.stringify({ generatedAt: "2026-11-23T09:00:00.000Z" });
  await saveStoredDocument({
    blobPathname: "daily-emails/markets-latest.json",
    body,
    local: "fallback",
    io: store.io,
  });
  assert.equal(store.rows.get("daily-emails/markets-latest.json"), body);
  assert.equal(store.rows.has(BLOB_OUTAGE_PATH), false);
  assert.equal(store.calls.writeBlob, 1);
  assert.equal(store.calls.writeLocal, 0);
});

test("local files remain the fallback only off Vercel", async (t) => {
  resetDocumentStoreForTests();
  const oldEnv = { ...process.env };
  t.after(() => { process.env = oldEnv; resetDocumentStoreForTests(); });
  hideDurableStores();
  delete process.env.VERCEL;
  delete process.env.AWS_LAMBDA_FUNCTION_NAME;
  const directory = await mkdtemp(path.join(tmpdir(), "daily-emails-store-"));
  const localPath = path.join(directory, "markets-latest.json");
  const body = JSON.stringify({ generatedAt: "2026-11-23T09:00:00.000Z" });
  await saveStoredDocument({ blobPathname: "daily-emails/markets-latest.json", localPath, body, local: "fallback" });
  assert.equal(await readFile(localPath, "utf8"), body);
  assert.equal(await loadStoredDocument({ blobPathnames: ["daily-emails/markets-latest.json"], localPath }), body);

  process.env.VERCEL = "1";
  assert.equal(await loadStoredDocument({ blobPathnames: ["daily-emails/markets-latest.json"], localPath }), null);
});
});
