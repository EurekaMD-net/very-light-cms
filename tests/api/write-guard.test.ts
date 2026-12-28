import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import jwt from "jsonwebtoken";

// The app as src/index.ts wires it: the other test files build their own Hono
// app without the guard, so they cannot see a write route that is left open.
const { served, dir } = await vi.hoisted(async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vlcms-write-guard-"));
  process.env.DB_PATH = ":memory:";
  process.env.JWT_SECRET = "test-secret-for-vitest";
  process.env.CONTENT_DIR = dir;
  type Fetch = (req: Request) => Response | Promise<Response>;
  return { served: {} as { fetch: Fetch }, dir };
});
vi.mock("@hono/node-server", () => ({
  serve: (options: typeof served) => {
    served.fetch = options.fetch;
  },
}));

await import("../../src/index.js");
const { getDatabase, closeDatabase } = await import("../../src/db/database.js");
const { signToken } = await import("../../src/lib/auth.js");

const FILE = join(dir, "kept.md");
const TEXT = '---\ntitle: "Kept"\nslug: "kept"\ndraft: false\n---\nOld text';

function send(method: string, path: string, headers = {}, body?: unknown) {
  return served.fetch(
    new Request(`http://localhost${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}

const state = () => ({
  rows: getDatabase().prepare("SELECT * FROM pages ORDER BY id").all(),
  files: readdirSync(dir)
    .sort()
    .map((f) => [f, readFileSync(join(dir, f), "utf-8")]),
});

const WRITES: [string, string, unknown?][] = [
  ["POST", "/api/pages", { title: "New", draft: false, body: "x" }],
  ["PUT", "/api/pages/kept", { title: "Changed", body: "x" }],
  ["DELETE", "/api/pages/kept"],
  ["DELETE", "/api/pages/kept?permanent=true"],
];

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const signed = (secret: string, expiresIn: number) =>
  jwt.sign({ userId: "1", role: "admin" }, secret, { expiresIn });

beforeEach(() => {
  closeDatabase();
  for (const f of readdirSync(dir)) rmSync(join(dir, f));
  writeFileSync(FILE, TEXT);
  // updated_at is old, so that a write shows in it as well
  getDatabase()
    .prepare(
      "INSERT INTO pages (slug, title, draft, created_at, updated_at) VALUES ('kept', 'Kept', 0, 1000, 1000)",
    )
    .run();
});
afterEach(() => closeDatabase());
afterAll(() => rmSync(dir, { recursive: true }));

describe("page writes in the real app", () => {
  for (const [method, path, body] of WRITES) {
    const refused: [string, () => object][] = [
      ["no credentials", () => ({})],
      ["a token that is not one", () => bearer("junk")],
      ["a token signed with another secret", () => bearer(signed("other-secret", 60))],
      ["an expired token", () => bearer(signed("test-secret-for-vitest", -60))],
      [
        "an expired token in the cookie",
        () => ({ Cookie: `token=${signed("test-secret-for-vitest", -60)}` }),
      ],
    ];
    for (const [what, headers] of refused) {
      it(`${method} ${path} with ${what}: 401, nothing changes`, async () => {
        const before = state();
        const res = await send(method, path, headers(), body);
        expect(state()).toEqual(before);
        expect(res.status).toBe(401);
      });
    }
  }

  const accepted: [string, () => object][] = [
    ["Bearer token", () => bearer(signToken("1", "admin"))],
    ["cookie", () => ({ Cookie: `token=${signToken("1", "admin")}` })],
  ];
  for (const [what, headers] of accepted) {
    it(`a valid ${what} creates, updates, hides and deletes`, async () => {
      const row = (slug: string) =>
        getDatabase()
          .prepare("SELECT title, draft FROM pages WHERE slug = ?")
          .get(slug);
      const [post, put, soft, hard] = WRITES;

      expect((await send(post[0], post[1], headers(), post[2])).status).toBe(201);
      expect(row("new")).toEqual({ title: "New", draft: 0 });
      expect(existsSync(join(dir, "new.md"))).toBe(true);

      expect((await send(put[0], put[1], headers(), put[2])).status).toBe(200);
      expect(row("kept")).toEqual({ title: "Changed", draft: 0 });
      expect(readFileSync(FILE, "utf-8")).toContain('title: "Changed"');

      expect((await send(soft[0], soft[1], headers())).status).toBe(200);
      expect(row("kept")).toEqual({ title: "Changed", draft: 1 });
      expect(existsSync(FILE)).toBe(true);

      expect((await send(hard[0], hard[1], headers())).status).toBe(200);
      expect(row("kept")).toBeUndefined();
      expect(existsSync(FILE)).toBe(false);
    });
  }

  it("the list and a page stay readable without credentials", async () => {
    const list = await send("GET", "/api/pages");
    expect(list.status).toBe(200);
    expect(await list.text()).toContain('"kept"');
    const page = await send("GET", "/api/pages/kept");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Old text");
    expect((await send("GET", "/api/pages/no-such-page")).status).toBe(404);
  });
});
