# Demo add-ons

Amends the licensing spec (`2026-12-03-licensing-design.md` §5.1, §5.3, §5.5, §5.6), which is updated with it.

## Intent

Today demo mode opens every add-on (Configurator, Portal, CRM) whatever the license says. An operator wants
to choose which add-ons a demo opens, on a workspace in demo and on a demo grant, so a prospect sees only
what they are trying.

## Goals, non-goals

- Goal: per add-on, in or out of a workspace's demo; the same choice on a demo grant, so the workspace is
  born with it.
- Goal: today's demos and open demo grants unchanged when this ships (every add-on in).
- Non-goal: anything else demo opens (active: SAP, the assistant, MCP). Demo still means active.
- Anti-goal: a demo add-on surviving as a paid license when demo goes off. The `<addon>_since` columns stay
  "licensed since".

## Approaches

- **A.** Workspace page only; a demo grant still opens all three and the operator narrows it after.
  Smallest, but the prospect sees everything between creating the workspace and the operator's edit.
- **B (picked by the founder).** A, plus the grant dialog: with Demo ticked, the add-on boxes say what the
  demo opens.
- Rejected: reusing the add-on switches for demo. A trial add-on would stay licensed when demo goes off,
  and every current demo workspace (add-on columns empty) would lose its add-ons on deploy.

## Design

- **Data.** `license.demo_without` and `license_grant.demo_without`: `text[]`, not null, default `{}`, the
  add-ons the demo leaves out. Empty = every add-on, so existing rows and every current writer of a demo
  grant (seeds, test harness) keep today's meaning. One migration, no data update.
- **The rule** (`effectiveLicense`): demo → active; an add-on is on when licensed (`active_since` and
  `<addon>_since`, as today) or when demo is on and it is not in `demo_without`. A paid add-on stays on
  even if left out of the demo.
- **Writer** (`setLicense`): the patch takes `demoWithout` (the whole list). An add-on that comes on
  (effective off → on) clears its open demo request, as switching on its license already does. Demo still
  sends no `license.on`.
- **Grants**: `createGrant` stores `demoWithout`; `applyGrant` copies it to a demo workspace's row.
- **Admin panel.** Workspace page, under the Demo switch while demo is on: "In the demo:" and a checkbox per
  add-on. The add-on switches' note drops "(or Demo)": they are the license. Grant dialog: the add-on boxes
  stay enabled; ticking Demo ticks all three, unticking it clears them; with Demo ticked they say what the
  demo opens (sent as `demoWithout`). The open grants list names them: "Demo, Configurator, Portal", as
  it does a license's.
- **Staff app**: unchanged. An add-on left out of a demo shows its locked page with Ask for a demo, as for
  any workspace without it. *(My call.)*

## Left to the builder

Labels and muted lines in the admin panel; the tests: the pure rule (`packages/db/src/license.test.ts`), the
writer's request clearing, a demo grant's add-ons reaching the new workspace.
