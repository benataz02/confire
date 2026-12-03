import { createFileRoute, redirect } from "@tanstack/react-router";
import { t, title } from "../../head.ts";
import { AddonPage, addonName, type Addon } from "../../features/license/AddonPage.tsx";

const isAddon = (a: string): a is Addon => a === "configurator" || a === "portal" || a === "crm";

// A locked add-on's page: admins and owners of a workspace without it only (licensing spec §5.4). Anyone
// else, or a workspace that has it (demo included), is sent home: there is nothing to ask for.
export const Route = createFileRoute("/$slug/addons/$addon")({
  head: ({ params }) => title(isAddon(params.addon) ? t(addonName(params.addon)) : undefined),
  beforeLoad: ({ context: { me }, params }) => {
    const admin = me.role === "admin" || me.role === "owner";
    if (!isAddon(params.addon) || !admin || me.license[params.addon]) throw redirect({ to: "/$slug", params: { slug: params.slug } });
  },
  component: Page,
});

function Page() {
  return <AddonPage addon={Route.useParams().addon as Addon} />; // beforeLoad let only an add-on through
}
