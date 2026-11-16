import { createAuthClient } from "better-auth/react";
import { adminClient } from "better-auth/client/plugins";

// The one Better Auth instance, which the admin listener mounts at /api/auth on this origin too (proxied
// in dev). adminClient: the account management is the admin plugin's own endpoints, behind the same
// operator gate as the panel's procedures (auth.ts hooks.before).
export const authClient = createAuthClient({ plugins: [adminClient()] });
