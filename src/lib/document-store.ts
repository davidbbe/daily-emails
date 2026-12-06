import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { neon, type NeonQueryFunction } from "@neondatabase/serverless";
import { get, put } from "@vercel/blob";
import { getBlobAccess } from "@/lib/config";

/** Neon row that tells readers to skip Blob until this time. */
export const BLOB_OUTAGE_PATH = "daily-emails/blob-unavailable-until.json";

const BLOB_OUTAGE_MS = 36 * 60 * 60 * 1000;
const STORE_TIMEOUT_MS = 8_000;

let blobDownUntil = 0;
let tableReady: Promise<void> | null = null;
let cachedUrl = "";
let cachedSql: NeonQueryFunction<false, false> | null = null;

export type DocumentIo = {
  blobEnabled: () => boolean;
  databaseEnabled: () => boolean;
  readBlob: (pathname: string) => Promise<string | null>;
  writeBlob: (pathname: string, body: string) => Promise<void>;
  readRows: (pathnames: string[]) => Promise<Array<{ pathname: string; body: string }>>;
  writeRow: (pathname: string, body: string) => Promise<void>;
  deleteRow: (pathname: string) => Promise<void>;
  readLocal: (localPath: string) => Promise<string | null>;
  writeLocal: (localPath: string, body: string) => Promise<void>;
};

export function resetDocumentStoreForTests() {
  blobDownUntil = 0;
  tableReady = null;
  cachedUrl = "";
  cachedSql = null;
}

function isVercelRuntime() {
  return Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
}

function blobCoolingDown() {
  return Date.now() < blobDownUntil;
}

function markBlobDown() {
  blobDownUntil = Date.now() + 15 * 60 * 1000;
}

function safeError(error: unknown) {
  const message = error instanceof Error ? error.message : "failed";
  return message.replace(/postgres(?:ql)?:\/\/\S+/gi, "postgres://redacted");
}

function documentTime(body: string): number | null {
  try {
    const value = JSON.parse(body) as { generatedAt?: unknown; updatedAt?: unknown };
    for (const candidate of [value.generatedAt, value.updatedAt]) {
      if (typeof candidate !== "string") continue;
      const time = Date.parse(candidate);
      if (Number.isFinite(time)) return time;
    }
  } catch {
    return null;
  }
  return null;
}

/** Blob wins ties. Neon wins when its copy is newer, which covers a Blob file left behind during an outage. */
export function chooseStoredBody(blobBody: string | null, databaseBody: string | null): string | null {
  if (!blobBody) return databaseBody;
  if (!databaseBody) return blobBody;
  const blobTime = documentTime(blobBody);
  const databaseTime = documentTime(databaseBody);
  if (blobTime == null || databaseTime == null) return blobBody;
  if (databaseTime > blobTime) return databaseBody;
  return blobBody;
}

function flagUntil(body: string | undefined) {
  if (!body) return 0;
  try {
    const parsed = JSON.parse(body) as { until?: unknown };
    if (typeof parsed.until !== "string") return 0;
    const time = Date.parse(parsed.until);
    return Number.isFinite(time) ? time : 0;
  } catch {
    return 0;
  }
}

function databaseUrl() {
  return process.env.DATABASE_URL?.trim() ?? "";
}

function getSql() {
  const url = databaseUrl();
  if (!url) return null;
  if (!cachedSql || cachedUrl !== url) {
    cachedUrl = url;
    cachedSql = neon(url);
  }
  return cachedSql;
}

function isMissingTable(error: unknown) {
  if (typeof error === "object" && error && "code" in error && (error as { code?: unknown }).code === "42P01") {
    return true;
  }
  const message = error instanceof Error ? error.message : "";
  return /does not exist/i.test(message) && /daily_documents/i.test(message);
}

async function ensureTable(sql: NeonQueryFunction<false, false>) {
  if (!tableReady) {
    tableReady = sql.query(
      `CREATE TABLE IF NOT EXISTS daily_documents (
        pathname text PRIMARY KEY,
        body text NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`,
      [],
      { fetchOptions: { signal: AbortSignal.timeout(STORE_TIMEOUT_MS) } },
    ).then(() => undefined).catch((error: unknown) => {
      tableReady = null;
      throw error;
    });
  }
  await tableReady;
}

async function readBlob(pathname: string): Promise<string | null> {
  const token = process.env.BLOB_READ_WRITE_TOKEN?.trim() || undefined;
  try {
    const result = await get(pathname, {
      access: getBlobAccess(),
      abortSignal: AbortSignal.timeout(STORE_TIMEOUT_MS),
      useCache: false,
      ...(token ? { token } : {}),
    });
    if (!result || result.statusCode !== 200 || !result.stream) return null;
    return new Response(result.stream).text();
  } catch (error) {
    if (error instanceof Error && error.name === "BlobNotFoundError") return null;
    throw error;
  }
}

async function writeBlob(pathname: string, body: string) {
  const token = process.env.BLOB_READ_WRITE_TOKEN?.trim() || undefined;
  await put(pathname, body, {
    access: getBlobAccess(),
    abortSignal: AbortSignal.timeout(STORE_TIMEOUT_MS),
    contentType: "application/json",
    allowOverwrite: true,
    addRandomSuffix: false,
    cacheControlMaxAge: 60,
    ...(token ? { token } : {}),
  });
}

async function readRows(pathnames: string[]) {
  const sql = getSql();
  if (!sql || pathnames.length === 0) return [];
  const where = pathnames.map((_, index) => `pathname = $${index + 1}`).join(" OR ");
  try {
    const rows = await sql.query(
      `SELECT pathname, body FROM daily_documents WHERE ${where}`,
      pathnames,
      { fetchOptions: { signal: AbortSignal.timeout(STORE_TIMEOUT_MS) } },
    );
    return rows as Array<{ pathname: string; body: string }>;
  } catch (error) {
    if (isMissingTable(error)) return [];
    throw error;
  }
}

async function writeRow(pathname: string, body: string) {
  const sql = getSql();
  if (!sql) return;
  await ensureTable(sql);
  await sql.query(
    `INSERT INTO daily_documents (pathname, body, updated_at)
     VALUES ($1, $2, now())
     ON CONFLICT (pathname) DO UPDATE SET body = EXCLUDED.body, updated_at = now()`,
    [pathname, body],
    { fetchOptions: { signal: AbortSignal.timeout(STORE_TIMEOUT_MS) } },
  );
}

async function deleteRow(pathname: string) {
  const sql = getSql();
  if (!sql) return;
  try {
    await sql.query(
      "DELETE FROM daily_documents WHERE pathname = $1",
      [pathname],
      { fetchOptions: { signal: AbortSignal.timeout(STORE_TIMEOUT_MS) } },
    );
  } catch (error) {
    if (isMissingTable(error)) return;
    throw error;
  }
}

async function readLocal(localPath: string) {
  try {
    return await readFile(localPath, "utf8");
  } catch {
    return null;
  }
}

async function writeLocal(localPath: string, body: string) {
  await mkdir(path.dirname(localPath), { recursive: true });
  await writeFile(localPath, body, "utf8");
}

const defaultIo: DocumentIo = {
  blobEnabled: () => Boolean(process.env.BLOB_READ_WRITE_TOKEN?.trim() || process.env.BLOB_STORE_ID?.trim()),
  databaseEnabled: () => Boolean(databaseUrl()),
  readBlob,
  writeBlob,
  readRows,
  writeRow,
  deleteRow,
  readLocal,
  writeLocal,
};

async function writeOutage(io: DocumentIo) {
  const until = new Date(Date.now() + BLOB_OUTAGE_MS).toISOString();
  await io.writeRow(BLOB_OUTAGE_PATH, JSON.stringify({ until }));
}

export async function loadStoredDocument(options: {
  blobPathnames: string[];
  localPath?: string;
  /** Cron reads try Blob even during a recorded outage. Page reads honor that record and do not write it. */
  probeBlob?: boolean;
  io?: DocumentIo;
}): Promise<string | null> {
  const io = options.io ?? defaultIo;
  const primary = options.blobPathnames[0];
  if (!primary) return null;

  const rows = new Map<string, string>();
  if (io.databaseEnabled()) {
    try {
      for (const row of await io.readRows([primary, BLOB_OUTAGE_PATH])) {
        if (row?.pathname && typeof row.body === "string") rows.set(row.pathname, row.body);
      }
    } catch (error) {
      console.warn("document-store: database read failed", safeError(error));
    }
  }

  const databaseBody = rows.get(primary) ?? null;
  const honorOutage = !options.probeBlob && flagUntil(rows.get(BLOB_OUTAGE_PATH)) > Date.now();
  let blobBody: string | null = null;
  if (io.blobEnabled() && !honorOutage && !blobCoolingDown()) {
    try {
      for (const pathname of options.blobPathnames) {
        const text = await io.readBlob(pathname);
        if (text) {
          blobBody = text;
          break;
        }
      }
    } catch (error) {
      markBlobDown();
      console.warn("document-store: blob read failed", safeError(error));
      if (options.probeBlob && io.databaseEnabled()) {
        await writeOutage(io).catch((flagError) => {
          console.warn("document-store: could not record blob outage", safeError(flagError));
        });
      }
    }
  }

  const chosen = chooseStoredBody(blobBody, databaseBody);
  if (chosen) return chosen;
  if (!options.localPath || isVercelRuntime()) return null;
  return io.readLocal(options.localPath);
}

export async function saveStoredDocument(options: {
  blobPathname: string;
  localPath?: string;
  body: string;
  /** fallback writes the local file only when Blob did not accept the save. mirror always writes it off Vercel. */
  local: "never" | "fallback" | "mirror";
  io?: DocumentIo;
}): Promise<void> {
  const io = options.io ?? defaultIo;
  let blobSaved = false;

  if (io.blobEnabled() && !blobCoolingDown()) {
    try {
      await io.writeBlob(options.blobPathname, options.body);
      blobSaved = true;
    } catch (error) {
      markBlobDown();
      console.warn("document-store: blob save failed", safeError(error));
    }
  }

  if (io.databaseEnabled()) {
    try {
      await io.writeRow(options.blobPathname, options.body);
    } catch (error) {
      console.warn("document-store: database save failed", safeError(error));
    }
    try {
      if (blobSaved) await io.deleteRow(BLOB_OUTAGE_PATH);
      else if (io.blobEnabled()) await writeOutage(io);
    } catch (error) {
      console.warn("document-store: could not update blob outage record", safeError(error));
    }
  } else if (isVercelRuntime() && !io.blobEnabled()) {
    console.warn("document-store: no durable store on Vercel; this save will not be available later");
  }

  if (!options.localPath || options.local === "never" || isVercelRuntime()) return;
  if (options.local === "fallback" && blobSaved) return;
  try {
    await io.writeLocal(options.localPath, options.body);
  } catch (error) {
    console.warn("document-store: local save failed", safeError(error));
  }
}
