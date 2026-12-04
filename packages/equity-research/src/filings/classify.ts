type FilingCategory = "fundamentals" | "material_event" | "proxy" | "insider" | "fund" | "other";

const FUNDAMENTALS = new Set(["10-K", "10-Q", "20-F", "40-F"]);
const MATERIAL = new Set(["8-K", "6-K"]);
const INSIDER = new Set(["3", "4", "5"]);

export function classifyFiling(form: string): {
  baseForm: string;
  amendment: boolean;
  category: FilingCategory;
  fetchContent: boolean;
  triggersFundamentals: boolean;
} {
  const amendment = form.endsWith("/A");
  const baseForm = form.replace(/\/A$/, "");
  if (FUNDAMENTALS.has(baseForm))
    return { baseForm, amendment, category: "fundamentals", fetchContent: true, triggersFundamentals: true };
  if (MATERIAL.has(baseForm))
    return { baseForm, amendment, category: "material_event", fetchContent: true, triggersFundamentals: false };
  if (baseForm === "DEF 14A")
    return { baseForm, amendment, category: "proxy", fetchContent: true, triggersFundamentals: false };
  if (INSIDER.has(baseForm))
    return { baseForm, amendment, category: "insider", fetchContent: false, triggersFundamentals: false };
  if (baseForm.startsWith("N-"))
    return { baseForm, amendment, category: "fund", fetchContent: false, triggersFundamentals: false };
  return { baseForm, amendment, category: "other", fetchContent: false, triggersFundamentals: false };
}

/** Document-body allowlist shared by scheduled and explicit on-demand paths.
 * Metadata remains available for every form, but an ordinary 8-K body is
 * fetched only when SEC item metadata indicates earnings or a material/public
 * disclosure. */
export function filingContentPolicyAllows(form: string, items: readonly string[] = []): boolean {
  const classification = classifyFiling(form);
  if (!classification.fetchContent) return false;
  if (classification.baseForm !== "8-K") return true;
  return items.some((item) => ["2.02", "7.01", "8.01"].includes(item));
}
