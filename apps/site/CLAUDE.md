# Marketing site

`apps/site`: Astro, static, **no UI5**. Raw colours live only in `packages/brand/brand.css`
(`@confire/brand`, shared with the auth pages under `.auth`; the prebuild fails on one in the site).
Copy in `src/i18n/{en,es,eu}.ts`. Snapshots: `bun run seed:demo`, then
`CHROME=… bun --cwd apps/site snapshots`. Deploys separately.
