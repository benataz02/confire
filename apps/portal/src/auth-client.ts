import { createAuthClient } from "better-auth/react";
import { inferAdditionalFields, multiSessionClient } from "better-auth/client/plugins";

// The one Better Auth instance (apps/server/src/platform/auth.ts), which the portal process mounts at /api/auth
// on this origin too — proxied to it in dev. The portal only signs out: signing in is the sign-in
// host's (@confire/ui/host.ts loginUrl). multiSessionClient: the user menu's account switcher. The
// settings dialog saves the user's preferences through updateUser.
export const authClient = createAuthClient({
  plugins: [multiSessionClient(), inferAdditionalFields({ user: {
    preferences: { type: "json", required: false },
    givenName: { type: "string", required: false }, familyName: { type: "string", required: false },
  } })],
});
