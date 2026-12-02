import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { move } from "./move.ts";

let root = "";
function repo(files: Record<string, string>) {
  root = mkdtempSync(join(tmpdir(), "move-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  Bun.spawnSync(["git", "init", "-q"], { cwd: root });
  Bun.spawnSync(["git", "add", "-A"], { cwd: root });
}
const read = (path: string) => readFileSync(join(root, path), "utf8");
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("an importer that stays points at the moved file", () => {
  repo({ "a/x.ts": 'import { y } from "./y.ts";\n', "a/y.ts": "export const y = 1;\n" });
  move(root, "a/y.ts\tb/y.ts\n");
  expect(read("a/x.ts")).toBe('import { y } from "../b/y.ts";\n');
  expect(existsSync(join(root, "b/y.ts"))).toBe(true);
  expect(existsSync(join(root, "a/y.ts"))).toBe(false);
});

test("a moved importer re-relativises its imports", () => {
  repo({ "a/x.ts": 'import { y } from "./y.ts";\nconst m = import("./y.ts");\n', "a/y.ts": "export const y = 1;\n" });
  move(root, "a/x.ts\tc/d/x.ts\n");
  expect(read("c/d/x.ts")).toBe('import { y } from "../../a/y.ts";\nconst m = import("../../a/y.ts");\n');
});

test("a folder moves with its files; imports inside it stay as they were", () => {
  repo({ "a/x.ts": 'import "./sub/y.ts";\n', "a/sub/y.ts": 'import "./z.ts";\n', "a/sub/z.ts": "" });
  move(root, "a/sub/\tb/\n");
  expect(read("a/x.ts")).toBe('import "../b/y.ts";\n');
  expect(read("b/y.ts")).toBe('import "./z.ts";\n');
});

test("@confire/ui specifiers follow files moved inside packages/ui/src", () => {
  repo({ "packages/ui/src/toast.ts": "", "apps/app/src/main.tsx": 'import { toast } from "@confire/ui/toast.ts";\n' });
  move(root, "packages/ui/src/toast.ts\tpackages/ui/src/feedback/toast.ts\n");
  expect(read("apps/app/src/main.tsx")).toBe('import { toast } from "@confire/ui/feedback/toast.ts";\n');
});

test("query suffixes survive, package.json targets and repo-relative paths in docs are rewritten", () => {
  repo({
    "pkg/package.json": '{ "exports": { "./router": "./src/orpc/router.ts" } }\n',
    "pkg/src/orpc/router.ts": "",
    "pkg/src/i.ts": 'import t from "./orpc/router.ts?raw";\n',
    "README.md": "See pkg/src/orpc/router.ts and ../pkg/src/orpc/router.tsx.\n",
  });
  move(root, "pkg/src/orpc/router.ts\tpkg/src/router.ts\n");
  expect(read("pkg/package.json")).toBe('{ "exports": { "./router": "./src/router.ts" } }\n');
  expect(read("pkg/src/i.ts")).toBe('import t from "./router.ts?raw";\n');
  expect(read("README.md")).toBe("See pkg/src/router.ts and ../pkg/src/orpc/router.tsx.\n");
});

test("the script's own files are left alone: their paths are fixtures", () => {
  const fixture = 'repo({ "a/y.ts": "" }); move(root, "a/y.ts\\tb/y.ts\\n"); import "@confire/ui/a.ts";\n';
  repo({ "a/y.ts": "", "packages/ui/src/a.ts": "", "scripts/move.test.ts": fixture });
  move(root, "a/y.ts\tb/y.ts\npackages/ui/src/a.ts\tpackages/ui/src/b/a.ts\n");
  expect(read("scripts/move.test.ts")).toBe(fixture);
});

test("a mapping naming an untracked file is refused before anything moves", () => {
  repo({ "a/x.ts": "" });
  expect(() => move(root, "a/nope.ts\tb/nope.ts\n")).toThrow("a/nope.ts");
  expect(existsSync(join(root, "a/x.ts"))).toBe(true);
});
