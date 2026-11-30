import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  Button, Dialog, Form, FormItem, Icon, Input, Label, Link, Menu, MenuItem, MessageStrip, Option, Select, Tag, Text, TextArea,
} from "@ui5/webcomponents-react";
import { channelRule, type Basis, type Channel, type Channels, type PermissionChannel, type PersonSource } from "@confire/db/crm";
import { confirm } from "@confire/ui/confirm.ts";
import { toast } from "@confire/ui/toast.ts";
import { orpc } from "../../orpc.ts";
import { DatedCheck, useCrmInvalidate, useT, type T } from "./shared.tsx";

// A company's people with what each channel may be used for (CRM spec 2026-11-23 §5.3): channelRule
// decides, the page disables what it refuses and says why. Nothing here sends: a phone is a `tel:` link,
// an email opens the user's own mail client and logs an `email` activity.

export type PersonRow = {
  id: string; name: string; title: string | null; email: string | null; phone: string | null; linkedinUrl: string | null;
  howWeKnow: string | null; source: PersonSource; channels: Channels;
  noticeSentAt: Date | string | null; objectedAt: Date | string | null; exclusionCheckedAt: Date | string | null;
};
type CompanyCtx = { id: string; name: string; country: string | null; exclusionCheckedAt: Date | string | null };

/** `mailto:` with the follow-up's subject and body; France's footer when the rule asks for it. */
export function mailtoOf(p: PersonRow, company: CompanyCtx, t: T, footer: boolean) {
  const body = [t("CRM_MAIL_BODY", p.name.split(" ")[0] ?? p.name), footer ? `\n\n—\n${t("CRM_MAIL_FOOTER_FR")}` : ""].join("");
  return `mailto:${encodeURIComponent(p.email ?? "")}?subject=${encodeURIComponent(t("CRM_MAIL_SUBJECT", company.name))}&body=${encodeURIComponent(body)}`;
}

/** One channel as a link when the rule allows it, else plain text with the reason beside it. */
function ChannelLink({ allowed, why, href, text, icon, onOpen }: {
  allowed: boolean; why: string; href: string; text: string; icon: string; onOpen?: () => void;
}) {
  return (
    <span className="confire-crm-channel" title={why}>
      <Icon name={icon} mode="Decorative" />
      {allowed
        ? <Link href={href} onClick={onOpen}>{text}</Link>
        : <Text className="confire-crm-refused">{text} — {why}</Text>}
    </span>
  );
}

export function PeoplePanel({ company, people }: { company: CompanyCtx; people: PersonRow[] }) {
  const t = useT();
  const invalidate = useCrmInvalidate();
  const [editing, setEditing] = useState<PersonRow | "new" | null>(null);
  const [permitting, setPermitting] = useState<PersonRow | null>(null);
  const [menu, setMenu] = useState<{ opener: HTMLElement; person: PersonRow } | null>(null);
  const done = (text: string) => () => { invalidate(); toast(text); };
  const update = useMutation(orpc.crm.people.update.mutationOptions({ onSuccess: done(t("CRM_SAVED")) }));
  const object = useMutation(orpc.crm.people.object.mutationOptions({ onSuccess: done(t("CRM_OBJECTION_RECORDED")) }));
  const notice = useMutation(orpc.crm.people.notice.mutationOptions({ onSuccess: done(t("CRM_NOTICE_RECORDED")) }));
  const remove = useMutation(orpc.crm.people.remove.mutationOptions({ onSuccess: done(t("CRM_PERSON_DELETED")) }));
  const findPhone = useMutation(orpc.crm.people.findPhone.mutationOptions({ onSuccess: done(t("CRM_LOOKUP_STARTED")) }));
  const logEmail = useMutation(orpc.crm.activities.create.mutationOptions({ onSuccess: invalidate }));
  const error = update.error ?? object.error ?? notice.error ?? remove.error ?? logEmail.error ?? findPhone.error;

  return (
    <div className="confire-crm-people">
      {error ? <MessageStrip design="Negative" hideCloseButton>{error.message}</MessageStrip> : null}
      {people.length === 0 ? <Label wrappingType="Normal">{t("CRM_NO_PEOPLE")}</Label> : null}
      {people.map((p) => {
        const verdict = (c: Channel) => channelRule(company.country, c, p, company);
        const email = verdict("email");
        const phone = verdict("phone");
        return (
          <article key={p.id} className="confire-crm-person" aria-label={p.name}>
            <header>
              <div>
                <Text className="confire-crm-person-name">{p.name}</Text>
                {p.title ? <Text className="confire-crm-muted">{p.title}</Text> : null}
              </div>
              <div className="confire-crm-tags">
                {p.objectedAt ? <Tag design="Negative">{t("CRM_OBJECTED")}</Tag> : null}
                {(["email", "phone", "whatsapp"] as PermissionChannel[]).map((c) => p.channels[c] ? (
                  <Tag key={c} design={p.channels[c]!.state === "allowed" ? "Positive" : "Negative"}
                    title={`${t(`CRM_BASIS_${p.channels[c]!.basis.toUpperCase()}`)} · ${p.channels[c]!.evidence}`}>
                    {t(`CRM_CHANNEL_${c.toUpperCase()}`)}: {t(p.channels[c]!.state === "allowed" ? "CRM_ALLOWED" : "CRM_OBJECTED")}
                  </Tag>
                ) : null)}
                {!p.noticeSentAt && !p.objectedAt ? <Tag design="Critical">{t("CRM_NOTICE_PENDING")}</Tag> : null}
              </div>
              <Button design="Transparent" icon="overflow" tooltip={t("CRM_MORE")} accessibleName={t("CRM_MORE")}
                accessibilityAttributes={{ hasPopup: "menu" }}
                onClick={(e) => setMenu({ opener: e.currentTarget as HTMLElement, person: p })} />
            </header>
            <div className="confire-crm-channels">
              {p.phone ? <ChannelLink icon="call" href={`tel:${p.phone.replace(/\s+/g, "")}`} text={p.phone} allowed={phone.allowed} why={t(phone.why)} /> : null}
              {p.email ? (
                <ChannelLink icon="email" href={mailtoOf(p, company, t, !!email.footer)} text={p.email} allowed={email.allowed} why={t(email.why)}
                  onOpen={() => logEmail.mutate({ companyId: company.id, personId: p.id, kind: "email", note: t("CRM_FOLLOW_UP_OPENED") })} />
              ) : null}
              {p.linkedinUrl ? <ChannelLink icon="chain-link" href={p.linkedinUrl} text="LinkedIn" allowed={!p.objectedAt} why={t(verdict("linkedin").why)} /> : null}
            </div>
            {p.phone ? (
              <DatedCheck text={t("CRM_EXCLUSION_DIRECT")} at={p.exclusionCheckedAt} disabled={update.isPending}
                onChange={(on) => update.mutate({ id: p.id, exclusionChecked: on })} />
            ) : null}
            {p.howWeKnow ? <Text className="confire-crm-muted">{t("CRM_HOW_WE_KNOW")}: {p.howWeKnow}</Text> : null}
            <Text className="confire-crm-muted">
              {t("CRM_SOURCE")}: {t(`CRM_SOURCE_${p.source.kind.toUpperCase()}`)}
              {p.source.url ? <> · <Link href={p.source.url} target="_blank" className="confire-crm-ai-mark" title={p.source.quote}>{t("CRM_SOURCE_PAGE")}</Link></> : null}
              {p.source.lookup ? ` · ${t(`CRM_LOOKUP_${p.source.lookup.status.toUpperCase()}`)}${p.source.lookup.credits ? ` (${t("CRM_LOOKUP_CREDITS", String(p.source.lookup.credits))})` : ""}` : ""}
            </Text>
          </article>
        );
      })}
      <div><Button icon="add" design="Transparent" onClick={() => setEditing("new")}>{t("CRM_ADD_PERSON")}</Button></div>
      {menu ? (
        <Menu open opener={menu.opener} onClose={() => setMenu(null)}
          onItemClick={async (e) => {
            const p = menu.person;
            switch ((e.detail.item as HTMLElement).dataset.action) {
              case "edit": return setEditing(p);
              case "permission": return setPermitting(p);
              case "notice": return notice.mutate({ id: p.id });
              case "phone": return findPhone.mutate({ id: p.id });
              case "object":
                if (await confirm({ title: t("CRM_OBJECT_TITLE"), message: t("CRM_OBJECT_MESSAGE", p.name), actionText: t("CRM_OBJECT"), destructive: true }))
                  object.mutate({ id: p.id });
                return;
              case "delete":
                if (await confirm({ title: t("CRM_DELETE_PERSON"), message: t("CRM_DELETE_PERSON_MESSAGE", p.name), actionText: t("CRM_DELETE"), destructive: true }))
                  remove.mutate({ id: p.id });
            }
          }}>
          <MenuItem data-action="edit" icon="edit" text={t("CRM_EDIT")} />
          <MenuItem data-action="permission" icon="permission" text={t("CRM_RECORD_PERMISSION")} disabled={!!menu.person.objectedAt} />
          <MenuItem data-action="notice" icon="message-information" text={t("CRM_NOTICE_GIVEN")} disabled={!!menu.person.noticeSentAt} />
          <MenuItem data-action="phone" icon="call" text={t("CRM_FIND_PHONE")}
            disabled={!!menu.person.objectedAt || menu.person.source.lookup?.status === "pending" || findPhone.isPending} />
          <MenuItem data-action="object" icon="cancel" text={t("CRM_OBJECT")} disabled={!!menu.person.objectedAt} />
          <MenuItem data-action="delete" icon="delete" text={t("CRM_DELETE")} />
        </Menu>
      ) : null}
      {editing ? <PersonDialog companyId={company.id} person={editing === "new" ? null : editing} onClose={() => setEditing(null)} /> : null}
      {permitting ? <PermissionDialog person={permitting} onClose={() => setPermitting(null)} /> : null}
    </div>
  );
}

/** Add or edit a person. */
export function PersonDialog({ companyId, person, onClose }: { companyId: string; person: PersonRow | null; onClose: () => void }) {
  const t = useT();
  const invalidate = useCrmInvalidate();
  const [f, setF] = useState({
    name: person?.name ?? "", title: person?.title ?? "", email: person?.email ?? "", phone: person?.phone ?? "",
    linkedinUrl: person?.linkedinUrl ?? "", howWeKnow: person?.howWeKnow ?? "",
  });
  const after = () => { invalidate(); toast(t("CRM_SAVED")); onClose(); };
  const create = useMutation(orpc.crm.people.create.mutationOptions({ onSuccess: after }));
  const update = useMutation(orpc.crm.people.update.mutationOptions({ onSuccess: after }));
  const save = () => (person ? update.mutate({ id: person.id, ...f }) : create.mutate({ companyId, ...f }));
  const error = create.error ?? update.error;
  const field = (key: keyof typeof f, label: string, o: { required?: boolean; type?: "Email" | "Tel" | "URL" } = {}) => (
    <FormItem labelContent={<Label required={o.required}>{label}</Label>}>
      <Input value={f[key]} type={o.type} onInput={(e) => setF((x) => ({ ...x, [key]: e.target.value }))} />
    </FormItem>
  );
  return (
    <Dialog open headerText={person ? t("CRM_EDIT_PERSON") : t("CRM_ADD_PERSON")} onClose={onClose} style={{ width: "30rem" }}
      footer={
        <div className="confire-crm-dialog-footer">
          <Button design="Emphasized" disabled={!f.name.trim() || create.isPending || update.isPending} onClick={save}>{t("CRM_SAVE")}</Button>
          <Button design="Transparent" onClick={onClose}>{t("CRM_CANCEL")}</Button>
        </div>
      }>
      <Form layout="S1 M1 L1 XL1">
        {field("name", t("CRM_NAME"), { required: true })}
        {field("title", t("CRM_TITLE"))}
        {field("email", t("CRM_EMAIL"), { type: "Email" })}
        {field("phone", t("CRM_DIRECT_PHONE"), { type: "Tel" })}
        {field("linkedinUrl", "LinkedIn", { type: "URL" })}
        <FormItem labelContent={<Label>{t("CRM_HOW_WE_KNOW")}</Label>}>
          <TextArea rows={2} value={f.howWeKnow} onInput={(e) => setF((x) => ({ ...x, howWeKnow: e.target.value }))} />
        </FormItem>
      </Form>
      {error ? <MessageStrip design="Negative" hideCloseButton>{error.message}</MessageStrip> : null}
    </Dialog>
  );
}

const BASES: Basis[] = ["consent", "customer", "legitimate_interest"];

/** What a channel may be used for, as a person records it: allowed or objected, on what basis, with the
 *  evidence (the call, the email, the contract). */
export function PermissionDialog({ person, onClose }: { person: PersonRow; onClose: () => void }) {
  const t = useT();
  const invalidate = useCrmInvalidate();
  const [channel, setChannel] = useState<PermissionChannel>("email");
  const [state, setState] = useState<"allowed" | "objected">("allowed");
  const [basis, setBasis] = useState<Basis>("consent");
  const [evidence, setEvidence] = useState("");
  const save = useMutation(orpc.crm.people.permission.mutationOptions({
    onSuccess: () => { invalidate(); toast(t("CRM_PERMISSION_RECORDED")); onClose(); },
  }));
  return (
    <Dialog open headerText={t("CRM_RECORD_PERMISSION_FOR", person.name)} onClose={onClose} style={{ width: "30rem" }}
      footer={
        <div className="confire-crm-dialog-footer">
          <Button design="Emphasized" disabled={!evidence.trim() || save.isPending}
            onClick={() => save.mutate({ id: person.id, channel, state, basis, evidence })}>{t("CRM_SAVE")}</Button>
          <Button design="Transparent" onClick={onClose}>{t("CRM_CANCEL")}</Button>
        </div>
      }>
      <Form layout="S1 M1 L1 XL1">
        <FormItem labelContent={<Label>{t("CRM_CHANNEL")}</Label>}>
          <Select onChange={(e) => setChannel(e.detail.selectedOption.dataset.v as PermissionChannel)}>
            {(["email", "phone", "whatsapp"] as const).map((c) => <Option key={c} data-v={c} selected={channel === c}>{t(`CRM_CHANNEL_${c.toUpperCase()}`)}</Option>)}
          </Select>
        </FormItem>
        <FormItem labelContent={<Label>{t("CRM_PERMISSION_STATE")}</Label>}>
          <Select onChange={(e) => setState(e.detail.selectedOption.dataset.v as "allowed" | "objected")}>
            <Option data-v="allowed" selected={state === "allowed"}>{t("CRM_ALLOWED")}</Option>
            <Option data-v="objected" selected={state === "objected"}>{t("CRM_OBJECTED")}</Option>
          </Select>
        </FormItem>
        <FormItem labelContent={<Label>{t("CRM_BASIS")}</Label>}>
          <Select onChange={(e) => setBasis(e.detail.selectedOption.dataset.v as Basis)}>
            {BASES.map((b) => <Option key={b} data-v={b} selected={basis === b}>{t(`CRM_BASIS_${b.toUpperCase()}`)}</Option>)}
          </Select>
        </FormItem>
        <FormItem labelContent={<Label required>{t("CRM_EVIDENCE")}</Label>}>
          <TextArea rows={2} value={evidence} placeholder={t("CRM_EVIDENCE_HINT")} onInput={(e) => setEvidence(e.target.value)} />
        </FormItem>
      </Form>
      {save.error ? <MessageStrip design="Negative" hideCloseButton>{save.error.message}</MessageStrip> : null}
    </Dialog>
  );
}
