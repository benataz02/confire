import type { IconName } from "./generated/icons.ts";

// The solutions (spec 2026-11-11 §7): the Product menu, the home page's switcher and a page each
// under /product/<slug>/. Their words are `solutions[slug]` in the dictionaries.

export const SOLUTIONS = ["ai-quoting", "configurator", "sap-quotations", "customer-portal", "project-tracking", "reports", "ask-your-sap", "security"] as const;
export type SolutionSlug = (typeof SOLUTIONS)[number];

export const SOLUTION_ICON: Record<SolutionSlug, IconName> = {
  "ai-quoting": "ai", configurator: "product", "sap-quotations": "sales-quote", "customer-portal": "customer",
  "project-tracking": "process", reports: "bar-chart", "ask-your-sap": "da", security: "shield",
};

/** The product, redrawn (components/ui/View.astro): one view per screen moment. */
export type ViewName = "mail" | "config" | "quote" | "price" | "portal" | "timeline" | "report" | "chat";

/** The product views that show each solution (security draws its diagram instead). */
export const SOLUTION_VIEWS: Record<SolutionSlug, ViewName[]> = {
  "ai-quoting": ["mail", "config"], configurator: ["config", "price"], "sap-quotations": ["quote"], "customer-portal": ["portal"],
  "project-tracking": ["timeline"], reports: ["report"], "ask-your-sap": ["chat"], security: [],
};

/** Language-neutral, like every `path` the layout takes: localePath() adds the language. */
export const solutionPath = (s: SolutionSlug) => `/product/${s}/`;

/** The two solutions a page links on to: the next step of the same story. */
export const NEIGHBOURS: Record<SolutionSlug, [SolutionSlug, SolutionSlug]> = {
  "ai-quoting": ["configurator", "sap-quotations"],
  "configurator": ["ai-quoting", "sap-quotations"],
  "sap-quotations": ["configurator", "project-tracking"],
  "customer-portal": ["project-tracking", "sap-quotations"],
  "project-tracking": ["customer-portal", "reports"],
  "reports": ["ask-your-sap", "project-tracking"],
  "ask-your-sap": ["reports", "security"],
  "security": ["ask-your-sap", "customer-portal"],
};
