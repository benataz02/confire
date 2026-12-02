import { Form, FormGroup, FormItem, Input, Label, type InputPropTypes } from "@ui5/webcomponents-react";
import { FORM_LAYOUT } from "@confire/ui/object-page/formLayout.ts";

// A flat record as a form (spec §5.4–§5.5): the workspace's billing details and Confire's issuer settings.
// `problems` is the server's field → code (profileProblems), drawn on its field.

export type Field = { key: string; label: string; type?: InputPropTypes["type"]; optional?: boolean };

const PROBLEM: Record<string, string> = {
  required: "Required.", nif: "Not a valid Spanish NIF, NIE or CIF.", postalCode: "A postcode has 5 digits.", email: "Enter an email address.",
};

export function FieldsForm({ id, fields, values, onChange, problems }: {
  id: string; fields: readonly Field[]; values: Record<string, string>; onChange: (key: string, value: string) => void;
  problems?: Record<string, string>;
}) {
  return (
    <Form layout={FORM_LAYOUT}>
      <FormGroup>
        {fields.map((f) => (
          <FormItem key={f.key} labelContent={<Label for={`${id}-${f.key}`} required={!f.optional} showColon>{f.label}</Label>}>
            <Input id={`${id}-${f.key}`} type={f.type ?? "Text"} value={values[f.key] ?? ""} required={!f.optional}
              valueState={problems?.[f.key] ? "Negative" : "None"}
              valueStateMessage={problems?.[f.key] ? <div>{PROBLEM[problems[f.key]!] ?? problems[f.key]}</div> : undefined}
              onInput={(e) => onChange(f.key, e.target.value)} />
          </FormItem>
        ))}
      </FormGroup>
    </Form>
  );
}

/** A refused save's field problems (billing/invoices.ts saveProfile's `data.fields`). */
export const problemsOf = (error: unknown) => (error as { data?: { fields?: Record<string, string> } } | null)?.data?.fields;

export const PROFILE_FIELDS: readonly Field[] = [
  { key: "legalName", label: "Legal name" }, { key: "nif", label: "NIF/CIF" }, { key: "street", label: "Address" },
  { key: "postalCode", label: "Postcode" }, { key: "city", label: "City" }, { key: "province", label: "Province" },
  { key: "email", label: "Invoices go to", type: "Email" },
];
