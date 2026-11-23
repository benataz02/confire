// `bun run db:test`: creates the tests' database (dev's name + `_test`, see test-preload.ts) if it
// is missing and pushes the schema to it. Run once, and again after a schema change. `--force`
// accepts data-loss statements: nothing in this database is worth keeping.
import { SQL } from "bun";

const dev = new URL(process.env.DATABASE_URL!);
const test = new URL(dev);
test.pathname = dev.pathname + "_test";
const name = test.pathname.slice(1);

const admin = new SQL(dev.toString());
const [exists] = await admin`select 1 from pg_database where datname = ${name}`;
if (!exists) await admin.unsafe(`create database "${name}"`);
await admin.close();

const push = Bun.spawnSync(["bunx", "drizzle-kit", "push", "--force"], {
  cwd: `${import.meta.dir}/../packages/db`,
  env: { ...process.env, DATABASE_URL: test.toString() },
  stdio: ["inherit", "inherit", "inherit"],
});
process.exit(push.exitCode ?? 1);
