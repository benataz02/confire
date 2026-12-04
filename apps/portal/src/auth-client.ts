import { createAuthClient } from "better-auth/react";
import { inferAdditionalFields } from "better-auth/client/plugins";

// The one Better Auth instance (apps/server/src/platform/auth.ts), which the portal process mounts at /api/auth
// on this origin too — proxied to it in dev. The portal only signs out: signing in is the sign-in
// host's (@confire/ui/host.ts loginUrl). The settings dialog saves the user's preferences through updateUser.
export const authClient = createAuthClient({
  plugins: [inferAdditionalFields({ user: { preferences: { type: "json", required: false } } })],
});
