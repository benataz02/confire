import { createFileRoute, redirect, useRouter, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Icon, MessageStrip } from "@ui5/webcomponents-react";
import { authClient, sessionQuery } from "../auth-client.ts";
import { lobbyQuery } from "../orpc.ts";
import { AuthLayout } from "../features/auth/AuthLayout.tsx";
import { SocialButtons } from "../features/auth/SocialButtons.tsx";
import { authUrl, guardRedirect, currentSlug, safeRedirect } from "@confire/ui/host.ts";
import { authErrorMessage, notVerifiedMessage } from "@confire/ui/auth/messages.ts";
import { AuthCard, AuthChip, AuthField, AuthHead, initials } from "@confire/ui/auth/AuthLayout.tsx";
import { useI18n } from "../i18n.ts";

type Place = {
  url: string;
  active: boolean;
  title: string;
  kind: "workspace" | "portal";
  cardName?: string;
  role?: string;
};

const ROLE_KEY: Record<string, string> = {
  owner: "SHELL_ROLE_OWNER",
  buyer: "SHELL_ROLE_BUYER",
  viewer: "SHELL_ROLE_VIEWER",
};

// The one sign-in for staff and customers, and the dispatcher (spec 2026-10-19-path-tenancy-design.md).
// Signed out it is the form. Signed in it sends the user on: to `redirect` (the page a 401 bounced
// from — that app's own guard decides from there, which is how a portal stays invite-only), else to
// the place the session last worked in (staff app or portal), else to their one place, else it renders
// "Where to?" — which `?choose` asks for when there are several ("Switch supplier", a switched account). No place at all is workspace
// setup. ?error=<code> (social sign-in, a dead verification link) reads through authErrorMessage.
// ?add (the user menu's "Add another account", and its Sign out, which leaves the browser's other
// accounts signed in) shows the form even when signed in: the multi-session plugin keeps the current
// account beside the new one.
export const Route = createFileRoute("/login")({
  validateSearch: (s: Record<string, unknown>): { redirect?: string; error?: string; choose?: boolean; email?: string; add?: boolean } => ({
    redirect: typeof s.redirect === "string" ? s.redirect : undefined,
    email: typeof s.email === "string" ? s.email : undefined,
    error: typeof s.error === "string" ? s.error : undefined,
    choose: s.choose !== undefined ? true : undefined,
    add: s.add !== undefined ? true : undefined,
  }),
  beforeLoad: async ({ context, search, location, preload }) => {
    if (currentSlug()) return guardRedirect(authUrl(`/login${location.searchStr}`), preload);
    const data = await context.queryClient.ensureQueryData(sessionQuery);
    if (!data?.session || search.add) return { places: null, email: "" };
    const to = safeRedirect(search.redirect);
    if (to) return guardRedirect(to, preload);
    const { workspace, portals } = await context.queryClient.fetchQuery(lobbyQuery);
    if (!workspace && !portals.length) throw redirect({ to: "/onboarding" });
    if (workspace?.needsAgent) throw redirect({ to: "/onboarding" });
    const places: Place[] = [
      ...(workspace ? [{ url: workspace.url, active: workspace.active, title: workspace.name, kind: "workspace" as const }] : []),
      ...portals.map((p) => ({
        url: p.url, active: p.active, title: p.tenantName, kind: "portal" as const,
        cardName: p.cardName, role: p.role,
      })),
    ];
    // ?choose (switch place, switch account) skips only the last-used place: a lone one is still gone to.
    const next = places.length === 1 ? places[0] : search.choose ? undefined : places.find((p) => p.active);
    if (next) return guardRedirect(next.url, preload);
    return { places, email: data.user.email };
  },
  component: Login,
});

function Login() {
  const { places, email } = Route.useRouteContext();
  return places ? <WhereTo places={places} email={email} /> : <SignIn />;
}

function SignIn() {
  const i18n = useI18n();
  const router = useRouter();
  const { redirect: redirectTo, error: oauthError, email: invited, add } = Route.useSearch();
  const [email, setEmail] = useState(invited ?? "");
  const [password, setPassword] = useState("");

  const queryClient = useQueryClient();

  const signIn = useMutation({
    // Deliberately unconditional: an existing session must NOT short-circuit this. Another tab
    // can sign in as someone else while this page sits open, and returning that session would
    // hand these credentials the wrong workspace. Better Auth replaces the session cookie.
    mutationFn: async (vars: { email: string; password: string }) => {
      const res = await authClient.signIn.email(vars);
      // Unverified: Better Auth has just mailed a fresh link (sendOnSignIn), so say where it went.
      if (res.error?.code === "EMAIL_NOT_VERIFIED") throw new Error(notVerifiedMessage(vars.email));
      if (res.error) throw new Error(res.error.message ?? i18n.getText("SHELL_AUTH_SIGN_IN_FAILED"));
      return res.data;
    },
    onSuccess: async (data) => {
      // An MCP client's sign-in: Better Auth answers where the authorization goes on, and its client
      // already navigates there — dispatching too would race it to the workspace.
      if ((data as { redirect?: boolean } | null)?.redirect) return;
      // staleTime:0 is load-bearing: a cached `null` counts as a cache hit, so ensureQueryData
      // would never refetch after sign-in. Then re-run beforeLoad: signed in, it dispatches.
      await queryClient.fetchQuery({ ...sessionQuery, staleTime: 0 });
      // Added beside another account: drop ?add, or beforeLoad would show the form again.
      if (add) await router.navigate({ to: "/login", search: (s) => ({ ...s, add: undefined }) });
      else await router.invalidate();
    },
  });

  const submit = () => email && password && signIn.mutate({ email, password });
  const error = signIn.error?.message ?? (oauthError ? authErrorMessage(oauthError) : null);

  return (
    <AuthLayout>
      <AuthHead title={i18n.getText("SHELL_AUTH_WELCOME")} lead={i18n.getText("SHELL_AUTH_SIGN_IN_SUB")} />
      <AuthCard onSubmit={submit}>
        {error ? <MessageStrip design="Negative" hideCloseButton>{error}</MessageStrip> : null}
        <SocialButtons redirect={redirectTo} />
        <div className="or">{i18n.getText("SHELL_AUTH_OR")}</div>
        <AuthField
          label={i18n.getText("SHELL_AUTH_EMAIL")} type="email" name="email" autoComplete="username" required
          value={email} onChange={(e) => setEmail(e.target.value)}
        />
        <AuthField
          label={i18n.getText("SHELL_AUTH_PASSWORD")} type="password" name="password" autoComplete="current-password" required
          aside={<Link to="/forgot-password">{i18n.getText("SHELL_AUTH_FORGOT")}</Link>}
          value={password} onChange={(e) => setPassword(e.target.value)}
        />
        <button type="submit" className="btn btn--primary" disabled={signIn.isPending}>
          {signIn.isPending ? i18n.getText("SHELL_AUTH_SIGN_IN_PENDING") : i18n.getText("SHELL_AUTH_SIGN_IN")}
        </button>
      </AuthCard>
      <p className="note">
        {i18n.getText("SHELL_AUTH_NEW")} <Link to="/signup" search={{ redirect: redirectTo, email: invited, add }}>{i18n.getText("SHELL_AUTH_CREATE_ACCOUNT_LINK")}</Link>
      </p>
    </AuthLayout>
  );
}

/** More than one place (spec S6): the workspace first, then each supplier portal. Rows are plain links:
 *  each is a full page load into its app, and open-in-new-tab works. */
function WhereTo({ places, email }: { places: Place[]; email: string }) {
  const i18n = useI18n();
  const queryClient = useQueryClient();
  const signOut = async () => {
    await authClient.signOut();
    queryClient.clear();
    window.location.assign("/login");
  };
  return (
    <AuthLayout wide>
      <AuthHead title={i18n.getText("SHELL_AUTH_WHERE")} lead={i18n.getText("SHELL_AUTH_SIGNED_IN_AS", email)} />
      <AuthCard list>
        {places.map((p) => {
          const roleKey = p.role ? ROLE_KEY[p.role] : undefined;
          return (
            <a key={p.url} className="place" href={p.url}>
              {p.kind === "workspace"
                ? <span className="avatar avatar--ws"><Icon name="building" /></span>
                : <span className="avatar">{initials(p.title)}</span>}
              <span>
                <b>{p.title}</b>
                <small>{p.kind === "workspace"
                  ? i18n.getText("SHELL_AUTH_YOUR_WORKSPACE")
                  : i18n.getText("SHELL_AUTH_CUSTOMER_PORTAL", p.cardName ?? "")}</small>
              </span>
              <span className="place-chips">
                {p.role ? <AuthChip tone="neutral">{roleKey ? i18n.getText(roleKey) : p.role}</AuthChip> : null}
                {p.active ? <AuthChip tone="info">{i18n.getText("SHELL_AUTH_LAST_USED")}</AuthChip> : null}
              </span>
              <Icon name="slim-arrow-right" />
            </a>
          );
        })}
      </AuthCard>
      <p className="note">
        {i18n.getText("SHELL_AUTH_NOT_YOU")} <a href="/login" onClick={(e) => { e.preventDefault(); void signOut(); }}>{i18n.getText("SHELL_AUTH_SIGN_OUT")}</a>
      </p>
    </AuthLayout>
  );
}
