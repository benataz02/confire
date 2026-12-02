import { useState } from "react";
import { Button, Menu, MenuItem } from "@ui5/webcomponents-react";
import { confirm, promptNote } from "@confire/ui/feedback/confirm.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { authUrl, hardRedirect } from "@confire/ui/host.ts";
import { authClient } from "../../auth-client.ts";

type Result = Promise<{ error: { message?: string } | null }>;

/** One account's actions (spec §5.2): the admin plugin's own endpoints, behind the operator gate
 *  (auth.ts). No role change: ADMIN_EMAILS is the only way to an operator, and the role lacks set-role. */
export function UserActions({ user, onDone, landing }: {
  user: { id: string; name: string; email: string; banned: boolean };
  onDone: () => void;
  /** Where Sign in as lands: a workspace page names the user's place there; else the sign-in host's
   *  dispatcher picks one (which may be Where to? or onboarding, pages with no strip). */
  landing?: string;
}) {
  const [open, setOpen] = useState(false);
  const opener = `user-actions-${user.id}`;
  const run = async (done: string, call: Result) => {
    const { error } = await call;
    if (error) return toast(error.message ?? "That did not work");
    toast(done);
    onDone();
  };
  const actions: Record<string, () => Promise<void>> = {
    // The operator's session is kept aside (admin_session) for Back to admin; the sign-in host's
    // dispatcher then lands on the user's own place, workspace or portal.
    signInAs: async () => {
      const { error } = await authClient.admin.impersonateUser({ userId: user.id });
      if (error) return toast(error.message ?? "Could not sign in as them");
      void hardRedirect(landing ?? authUrl("/login"));
    },
    ban: async () => {
      const reason = await promptNote({ title: `Ban ${user.name}`, message: "They are signed out everywhere and cannot sign in until unbanned.",
        actionText: "Ban", label: "Reason (optional)" });
      if (reason !== null) await run("Banned", authClient.admin.banUser({ userId: user.id, banReason: reason || undefined }));
    },
    unban: () => run("Unbanned", authClient.admin.unbanUser({ userId: user.id })),
    password: async () => {
      // ponytail: typed in clear in the note dialog; a generated password shown once if this is used often.
      const password = await promptNote({ title: `New password for ${user.name}`, message: "At least 8 characters. Their other sessions stay signed in.",
        actionText: "Set password", label: "New password" });
      if (password) await run("Password set", authClient.admin.setUserPassword({ userId: user.id, newPassword: password }));
    },
    revoke: async () => {
      if (await confirm({ message: `Sign ${user.name} out on every device?`, actionText: "Revoke sessions" })) {
        await run("Sessions revoked", authClient.admin.revokeUserSessions({ userId: user.id }));
      }
    },
    remove: async () => {
      if (await confirm({ title: `Delete ${user.name}?`, actionText: "Delete", destructive: true,
        message: "Deleting a user is permanent: their account, sessions and memberships go, and it cannot be undone." })) {
        await run("User deleted", authClient.admin.removeUser({ userId: user.id }));
      }
    },
  };
  return (
    <>
      <Button id={opener} icon="overflow" design="Transparent" tooltip={`Actions for ${user.email}`}
        accessibilityAttributes={{ hasPopup: "menu", expanded: open }} onClick={() => setOpen((o) => !o)} />
      <Menu open={open} opener={opener} onClose={() => setOpen(false)}
        onItemClick={(e) => { const k = (e.detail.item as HTMLElement).dataset.k; if (k) void actions[k]!(); }}>
        <MenuItem text="Sign in as" icon="visits" data-k="signInAs" />
        {user.banned ? <MenuItem text="Unban" icon="unlocked" data-k="unban" /> : <MenuItem text="Ban" icon="locked" data-k="ban" />}
        <MenuItem text="Set password" icon="key" data-k="password" />
        <MenuItem text="Revoke all sessions" icon="log" data-k="revoke" />
        <MenuItem text="Delete user" icon="delete" data-k="remove" />
      </Menu>
    </>
  );
}
