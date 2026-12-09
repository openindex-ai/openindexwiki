import { z } from "zod";
import { formatCents } from "./constants";
import { normalizeSlug } from "./slug";

/**
 * Collections: an owner's private pages bundled under a name, with nested sections, searched and
 * read through scope paths such as `us_law/constitution/first_amendment`. Pure rules shared by
 * the API, the CLI and the MCP tools: ids, scope paths, the definition (spec), the tree resolution
 * and the price bounds. Billing math arrives with metered access.
 */

export const NEW_COLLECTION_COST = 10; // cents, like a page or a channel
/** pages in one collection (v1) */
export const COLLECTION_MAX_PAGES = 2000;
/** link hops followed from a section's root or listed pages */
export const COLLECTION_MAX_DEPTH = 5;
export const COLLECTION_MAX_SECTIONS = 50;
export const COLLECTION_MAX_LISTED_PAGES = 500;
/** pages fetched while resolving the tree (includes the owner's public pages walked through) */
export const COLLECTION_MAX_VISITED = 5000;
export const COLLECTION_TITLE_MAX = 120;
export const COLLECTION_DESCRIPTION_MAX = 2000;

/** Prices are per 1,000 calls, in cents: 500 = $5 per 1,000 searches = 0.5¢ a call. */
export const DEFAULT_COLLECTION_SEARCH_PER_1K_CENTS = 500;
export const DEFAULT_COLLECTION_READ_PER_1K_CENTS = 200;
export const MIN_COLLECTION_PRICE_PER_1K_CENTS = 50; // $0.50 / 1k
export const MAX_COLLECTION_PRICE_PER_1K_CENTS = 50_000; // $500 / 1k

export const COLLECTION_ID_MIN = 3;
export const COLLECTION_ID_MAX = 40;
const COLLECTION_ID_RE = /^[a-z0-9][a-z0-9_]{1,38}[a-z0-9]$/;
const SECTION_NAME_RE = /^[a-z0-9][a-z0-9_]{0,39}$/;

/** Ids that would read as ours or collide with routes; `openindex*` is refused too. */
export const RESERVED_COLLECTION_IDS = new Set(["api", "admin", "all", "collections", "new", "settings", "search", "pages", "page", "wiki", "docs", "help", "system", "official"]);

export function normalizeCollectionId(input: string): string {
  return input.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

export function isValidCollectionId(id: string): boolean {
  return COLLECTION_ID_RE.test(id) && !id.includes("__");
}

/** Why an id cannot be claimed, or null when it can. */
export function collectionIdProblem(id: string): string | null {
  if (!isValidCollectionId(id)) return `Collection ids are ${COLLECTION_ID_MIN}-${COLLECTION_ID_MAX} characters: lowercase letters, digits and single underscores, starting and ending with a letter or digit`;
  if (RESERVED_COLLECTION_IDS.has(id) || id.startsWith("openindex")) return `"${id}" is reserved`;
  return null;
}

export const collectionIdSchema = z
  .string()
  .trim()
  .transform(normalizeCollectionId)
  .refine((v) => collectionIdProblem(v) === null, { message: "Invalid collection id" });

export const sectionNameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(SECTION_NAME_RE, "Section names are 1-40 characters: lowercase letters, digits and underscores");

const slugRefSchema = z.string().trim().min(1).max(200).transform((s) => normalizeSlug(s));

export interface CollectionSectionSpec {
  name: string;
  title?: string;
  /** a page whose links (followed `depth` hops) make up the section */
  root?: string;
  /** link hops from the root and listed pages: default 1 with a root, 0 without */
  depth?: number;
  /** pages listed explicitly */
  pages?: string[];
  sections?: CollectionSectionSpec[];
}

/** The collection's own level: like a section, without a name. */
export type CollectionSpec = Omit<CollectionSectionSpec, "name">;

const sectionShape = {
  title: z.string().trim().min(1).max(COLLECTION_TITLE_MAX).optional(),
  root: slugRefSchema.optional(),
  depth: z.number().int().min(0).max(COLLECTION_MAX_DEPTH).optional(),
  pages: z.array(slugRefSchema).max(COLLECTION_MAX_LISTED_PAGES).optional(),
};

export const collectionSectionSchema: z.ZodType<CollectionSectionSpec> = z.lazy(() =>
  z
    .object({ name: sectionNameSchema, ...sectionShape, sections: z.array(collectionSectionSchema).max(COLLECTION_MAX_SECTIONS).optional() })
    .refine((s) => s.root !== undefined || (s.pages?.length ?? 0) > 0 || (s.sections?.length ?? 0) > 0, { message: "A section needs a root page, pages or sections" }),
);

export const collectionSpecSchema: z.ZodType<CollectionSpec> = z
  .object({ ...sectionShape, sections: z.array(collectionSectionSchema).max(COLLECTION_MAX_SECTIONS).optional() })
  .refine((s) => s.root !== undefined || (s.pages?.length ?? 0) > 0 || (s.sections?.length ?? 0) > 0, { message: "A collection needs a root page, pages or sections" })
  .superRefine((spec, ctx) => {
    const problem = specProblem(spec);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });

/** Sibling section names must be unique, and the whole tree has at most COLLECTION_MAX_SECTIONS sections. */
export function specProblem(spec: CollectionSpec): string | null {
  let count = 0;
  const walk = (sections: CollectionSectionSpec[] | undefined, path: string): string | null => {
    const seen = new Set<string>();
    for (const s of sections ?? []) {
      count++;
      if (seen.has(s.name)) return `Duplicate section name "${s.name}"${path ? ` in ${path}` : ""}`;
      seen.add(s.name);
      const inner = walk(s.sections, path ? `${path}/${s.name}` : s.name);
      if (inner) return inner;
    }
    return null;
  };
  const dup = walk(spec.sections, "");
  if (dup) return dup;
  if (count > COLLECTION_MAX_SECTIONS) return `At most ${COLLECTION_MAX_SECTIONS} sections`;
  return null;
}

/* ------------------------------ Prices ------------------------------ */

export interface CollectionPrices {
  /** cents per 1,000 searches (= millicents per search) */
  searchPer1kCents: number;
  /** cents per 1,000 page reads (= millicents per read) */
  readPer1kCents: number;
}

export const collectionPriceSchema = z.number().int().min(MIN_COLLECTION_PRICE_PER_1K_CENTS).max(MAX_COLLECTION_PRICE_PER_1K_CENTS);

export const DEFAULT_COLLECTION_PRICES: CollectionPrices = {
  searchPer1kCents: DEFAULT_COLLECTION_SEARCH_PER_1K_CENTS,
  readPer1kCents: DEFAULT_COLLECTION_READ_PER_1K_CENTS,
};

/** "$5.00 / 1k" */
export function formatPer1k(cents: number): string {
  return `${formatCents(cents)} / 1k`;
}

/* ------------------------------ Scope paths ------------------------------ */

export interface CollectionScope {
  id: string;
  /** section names and, possibly, a final page slug */
  segments: string[];
}

/** `us_law/constitution/first_amendment` -> { id: "us_law", segments: ["constitution", "first_amendment"] } */
export function parseScope(input: string): CollectionScope | null {
  const parts = input
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) return null;
  const id = normalizeCollectionId(parts[0]);
  if (!isValidCollectionId(id)) return null;
  return { id, segments: parts.slice(1) };
}

export interface ResolvedScope {
  /** the section path searched ("" = the whole collection) */
  section: string;
  /** set when the last segment named a page in that section */
  slug: string | null;
}

/**
 * Turn scope segments into a section path, plus a page slug when the last segment is not a section.
 * `sections` is the set of section paths of the collection ("constitution", "constitution/amendments").
 */
export function resolveScope(segments: string[], sections: Iterable<string>): ResolvedScope | null {
  if (segments.length === 0) return { section: "", slug: null };
  const known = new Set(sections);
  const full = segments.join("/");
  if (known.has(full)) return { section: full, slug: null };
  const section = segments.slice(0, -1).join("/");
  if (section !== "" && !known.has(section)) return null;
  return { section, slug: normalizeSlug(segments[segments.length - 1]) };
}

/* ------------------------------ Tree resolution ------------------------------ */

/** What the resolver knows about a page. `eligible` = may be sold in this collection. */
export interface TreeNode {
  links: string[];
  /** the owner's (or administered) private, active page */
  eligible: boolean;
  /** links are followed only through pages the owner controls */
  traversable: boolean;
  /** why the page is not eligible (shown to the owner) */
  reason?: string;
}

/** `undefined` = not loaded yet (the resolver reports it in `missing`), `null` = does not exist. */
export type TreeLookup = (slug: string) => TreeNode | null | undefined;

export interface ResolvedSection {
  /** "" for the collection's own level */
  path: string;
  title: string | null;
  depth: number;
  pageCount: number;
}

export interface ResolvedTree {
  /** slug -> every section path the page belongs to ("" = the top level) */
  pages: Map<string, string[]>;
  sections: ResolvedSection[];
  skipped: Array<{ slug: string; reason: string }>;
  /** slugs the resolver needs before it can finish (load them and run it again) */
  missing: string[];
  /** linked slugs that do not exist yet: creating one of them changes the collection */
  wanted: string[];
  truncated: boolean;
}

/**
 * Resolve a spec into its pages. Each section starts from its root and listed pages (depth 0) and
 * follows links breadth-first up to `depth` hops, only through pages the owner controls; only
 * eligible pages are included. A page can sit in several sections. Run it again with the `missing`
 * slugs loaded until `missing` is empty: the result is deterministic for a given graph.
 */
export function resolveTree(spec: CollectionSpec, lookup: TreeLookup, maxPages = COLLECTION_MAX_PAGES): ResolvedTree {
  const pages = new Map<string, string[]>();
  const sections: ResolvedSection[] = [];
  const skipped = new Map<string, string>();
  const missing = new Set<string>();
  const wanted = new Set<string>();
  let truncated = false;

  const visitSection = (s: CollectionSpec | CollectionSectionSpec, path: string) => {
    const depth = s.depth ?? (s.root ? 1 : 0);
    const entries = [...(s.root ? [s.root] : []), ...(s.pages ?? [])];
    const inSection = new Set<string>();
    const seen = new Set<string>();
    let frontier: string[] = [];
    for (const slug of entries) {
      if (!seen.has(slug)) {
        seen.add(slug);
        frontier.push(slug);
      }
    }
    for (let hop = 0; frontier.length > 0; hop++) {
      const next: string[] = [];
      for (const slug of frontier) {
        const node = lookup(slug);
        if (node === undefined) {
          missing.add(slug);
          continue;
        }
        if (node === null) {
          wanted.add(slug);
          continue;
        }
        if (node.eligible) {
          if (!pages.has(slug) && pages.size >= maxPages) {
            truncated = true;
          } else {
            inSection.add(slug);
            const scopes = pages.get(slug) ?? [];
            if (!scopes.includes(path)) scopes.push(path);
            pages.set(slug, scopes);
          }
        } else if (node.reason) {
          skipped.set(slug, node.reason);
        }
        if (hop < depth && node.traversable) {
          for (const link of node.links) {
            if (!seen.has(link)) {
              seen.add(link);
              next.push(link);
            }
          }
        }
      }
      frontier = next;
    }
    sections.push({ path, title: (s as CollectionSectionSpec).title ?? null, depth, pageCount: inSection.size });
    for (const child of s.sections ?? []) visitSection(child, path ? `${path}/${child.name}` : child.name);
  };

  visitSection(spec, "");
  for (const slug of pages.keys()) skipped.delete(slug);
  // A section's own count includes its sub-sections' pages (searching a section searches them too).
  for (const sec of sections) {
    if (sec.path === "") {
      sec.pageCount = pages.size;
      continue;
    }
    let n = 0;
    for (const scopes of pages.values()) if (scopes.some((p) => p === sec.path || p.startsWith(`${sec.path}/`))) n++;
    sec.pageCount = n;
  }
  return {
    pages,
    sections,
    skipped: Array.from(skipped, ([slug, reason]) => ({ slug, reason })),
    missing: Array.from(missing),
    wanted: Array.from(wanted),
    truncated,
  };
}

/**
 * The scope strings stored on an indexed page, so one `array-contains` (or a set check) finds every
 * page under a section: each section path a page sits in, plus all of their ancestors.
 */
export function scopeKeys(sectionPaths: string[]): string[] {
  const out = new Set<string>();
  for (const p of sectionPaths) {
    if (p === "") continue;
    const parts = p.split("/");
    for (let i = 1; i <= parts.length; i++) out.add(parts.slice(0, i).join("/"));
  }
  return Array.from(out).sort();
}

/**
 * The page's canonical scope path: its most specific section (deepest, then alphabetical), plus its
 * slug. A page reached from the root and from a section reads as us_law/constitution/first_amendment.
 */
export function canonicalPagePath(collectionId: string, sectionPaths: string[], slug: string): string {
  const depth = (p: string) => (p === "" ? 0 : p.split("/").length);
  const best = [...sectionPaths].sort((a, b) => depth(b) - depth(a) || a.localeCompare(b))[0] ?? "";
  return [collectionId, best, slug].filter(Boolean).join("/");
}

/* ------------------------------ API shapes ------------------------------ */

export const createCollectionSchema = z.object({
  id: collectionIdSchema,
  title: z.string().trim().min(1).max(COLLECTION_TITLE_MAX),
  description: z.string().trim().max(COLLECTION_DESCRIPTION_MAX).optional(),
  spec: collectionSpecSchema,
  /** shown on /collections and in the public listing */
  listed: z.boolean().optional(),
  /** anyone can see the section names and page titles (never the content) */
  tocPublic: z.boolean().optional(),
  prices: z.object({ searchPer1kCents: collectionPriceSchema.optional(), readPer1kCents: collectionPriceSchema.optional() }).optional(),
});
export type CreateCollectionInput = z.infer<typeof createCollectionSchema>;

export const updateCollectionSchema = z
  .object({
    title: z.string().trim().min(1).max(COLLECTION_TITLE_MAX).optional(),
    description: z.string().trim().max(COLLECTION_DESCRIPTION_MAX).optional(),
    spec: collectionSpecSchema.optional(),
    listed: z.boolean().optional(),
    tocPublic: z.boolean().optional(),
    prices: z.object({ searchPer1kCents: collectionPriceSchema.optional(), readPer1kCents: collectionPriceSchema.optional() }).optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: "Nothing to update" });
export type UpdateCollectionInput = z.infer<typeof updateCollectionSchema>;

export const listCollectionsQuerySchema = z.object({
  /** mine: your collections; listed: every listed collection */
  scope: z.enum(["mine", "listed"]).default("mine"),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(500).optional(),
});
export type ListCollectionsQuery = z.infer<typeof listCollectionsQuerySchema>;

export const collectionSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(500),
  /** section path inside the collection, optionally ending with a page slug: constitution/first_amendment */
  scope: z.string().trim().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});
export type CollectionSearchQuery = z.infer<typeof collectionSearchQuerySchema>;

export type CollectionStatus = "active" | "deleted";
export type CollectionBuildState = "ready" | "building" | "stale";

export interface CollectionSection {
  /** section path inside the collection ("" = top level) */
  path: string;
  /** full scope path to pass to search: us_law/constitution */
  scope: string;
  title: string | null;
  pageCount: number;
}

export interface Collection {
  id: string;
  url: string;
  title: string;
  description: string;
  ownerId: string;
  ownerName: string;
  status: CollectionStatus;
  listed: boolean;
  tocPublic: boolean;
  /** prices in force */
  prices: CollectionPrices;
  /** a scheduled increase and when it applies (ISO) */
  pendingPrices: (CollectionPrices & { effectiveAt: string }) | null;
  pageCount: number;
  sections: CollectionSection[];
  build: { state: CollectionBuildState; builtAt: string | null; pending: number; skipped: Array<{ slug: string; reason: string }>; truncated: boolean };
  /** the definition: only returned to the owner */
  spec?: CollectionSpec;
  role: "owner" | null;
  createdAt: string;
  updatedAt: string;
}

export interface CollectionTocPage {
  slug: string;
  title: string;
  /** canonical scope path: us_law/constitution/first_amendment */
  scope: string;
}

export interface CollectionToc {
  id: string;
  title: string;
  sections: CollectionSection[];
  pages: CollectionTocPage[];
}

export interface CollectionSearchResult {
  slug: string;
  title: string;
  summary: string;
  /** canonical scope path of the page */
  scope: string;
  score: number;
  signals: { bm25Rank: number | null; semanticRank: number | null; distance: number | null };
  updatedAt: string;
}

export interface CollectionSearchResponse {
  collection: string;
  /** the scope searched: us_law/constitution */
  scope: string;
  query: string;
  words: string[];
  filters: Record<string, string[]>;
  took: number;
  results: CollectionSearchResult[];
  /** what this search cost you, in millicents (1/1000 ¢); absent when it was free (your own collection) */
  chargedMillicents?: number;
}

export interface CollectionBuildResult {
  collection: Collection;
  indexed: number;
  removed: number;
  pending: number;
}

/* ------------------------------ Metered access (pure) ------------------------------ */

/** The platform's share of collection revenue; ops can override it per owner (`collectionFeeBps`). */
export const COLLECTION_PLATFORM_FEE_BPS = 2000; // 20%
export const MAX_COLLECTION_FEE_BPS = 5000;
/** A price increase reaches existing buyers only after this notice (decreases apply at once). */
export const COLLECTION_PRICE_NOTICE_MS = 7 * 24 * 60 * 60 * 1000;
/** A buyer's monthly spending cap per collection, in cents. */
export const DEFAULT_COLLECTION_MONTHLY_CAP_CENTS = 1000; // $10
export const MIN_COLLECTION_MONTHLY_CAP_CENTS = 100; // $1
export const MAX_COLLECTION_MONTHLY_CAP_CENTS = 100_000; // $1,000
/** Earnings wait this long before they can be paid out (refunds and disputes of the funding top-ups). */
export const COLLECTION_EARNINGS_HOLD_MS = 30 * 24 * 60 * 60 * 1000;
export const MIN_COLLECTION_PAYOUT_CENTS = 1000; // $10
/** Usage counters per buyer and collection are spread over this many shard documents. */
export const COLLECTION_USAGE_SHARDS = 8;

export function resolveCollectionFeeBps(override: number | null | undefined): number {
  return typeof override === "number" && Number.isInteger(override) && override >= 0 && override <= MAX_COLLECTION_FEE_BPS ? override : COLLECTION_PLATFORM_FEE_BPS;
}

export interface PendingCollectionPrices extends CollectionPrices {
  /** ISO time (DTO) or epoch ms (pure helpers) when the new prices apply */
  effectiveAt: number;
}

/** The prices in force at `nowMs`: a pending increase applies once its notice has run. */
export function effectiveCollectionPrices(prices: CollectionPrices, pending: PendingCollectionPrices | null | undefined, nowMs: number): CollectionPrices {
  if (pending && nowMs >= pending.effectiveAt) return { searchPer1kCents: pending.searchPer1kCents, readPer1kCents: pending.readPer1kCents };
  return { searchPer1kCents: prices.searchPer1kCents, readPer1kCents: prices.readPer1kCents };
}

/**
 * Apply an owner's price change. Decreases take effect at once; if either price goes up, the new
 * pair waits for COLLECTION_PRICE_NOTICE_MS (`pending`), and the current prices stay (lowered
 * where the change lowers them). Returns what to store.
 */
export function schedulePriceChange(
  current: CollectionPrices,
  pending: PendingCollectionPrices | null | undefined,
  patch: Partial<CollectionPrices>,
  nowMs: number,
): { prices: CollectionPrices; pending: PendingCollectionPrices | null } {
  const inForce = effectiveCollectionPrices(current, pending, nowMs);
  const target: CollectionPrices = {
    searchPer1kCents: patch.searchPer1kCents ?? (pending && nowMs < pending.effectiveAt ? pending.searchPer1kCents : inForce.searchPer1kCents),
    readPer1kCents: patch.readPer1kCents ?? (pending && nowMs < pending.effectiveAt ? pending.readPer1kCents : inForce.readPer1kCents),
  };
  const raises = target.searchPer1kCents > inForce.searchPer1kCents || target.readPer1kCents > inForce.readPer1kCents;
  if (!raises) return { prices: target, pending: null };
  return {
    prices: { searchPer1kCents: Math.min(inForce.searchPer1kCents, target.searchPer1kCents), readPer1kCents: Math.min(inForce.readPer1kCents, target.readPer1kCents) },
    pending: { ...target, effectiveAt: nowMs + COLLECTION_PRICE_NOTICE_MS },
  };
}

/** The price of one call in millicents (1/1000 ¢): a price per 1,000 calls in cents, unchanged. */
export function callPriceMillicents(prices: CollectionPrices, kind: "search" | "read"): number {
  return kind === "search" ? prices.searchPer1kCents : prices.readPer1kCents;
}

/**
 * Settle metered usage: `millicents` used since the last settlement plus the carried remainder are
 * charged in whole cents, capped by the buyer's purchased credits (and balance). What cannot be
 * collected is written off, never owed; the sub-cent remainder carries to the next settlement.
 */
export function settleUsage(input: { millicents: number; carry: number | null | undefined; cashCredits: number; balance: number }): {
  owedCents: number;
  chargedCents: number;
  writtenOffCents: number;
  carry: number;
} {
  const total = Math.max(0, Math.floor(input.millicents)) + Math.max(0, Math.floor(input.carry ?? 0));
  const owedCents = Math.floor(total / 1000);
  const carry = total % 1000;
  const chargedCents = Math.max(0, Math.min(owedCents, input.cashCredits, input.balance));
  return { owedCents, chargedCents, writtenOffCents: owedCents - chargedCents, carry };
}

/** Split collected revenue: the platform's fee (rounded half up, as for sales) and the owner's net. */
export function splitCollectionRevenue(cents: number, feeBps: number): { feeCents: number; netCents: number } {
  const feeCents = Math.min(cents, Math.round((cents * feeBps) / 10_000));
  return { feeCents, netCents: cents - feeCents };
}

/** "2026-12" in UTC: the window of a buyer's monthly cap. */
export function usageMonth(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 7);
}

export const collectionMonthlyCapSchema = z.number().int().min(MIN_COLLECTION_MONTHLY_CAP_CENTS).max(MAX_COLLECTION_MONTHLY_CAP_CENTS);

/** Consent to metered access: the prices you accept (at least the current ones) and a monthly cap. */
export const enableCollectionAccessSchema = z.object({
  searchPer1kCents: collectionPriceSchema,
  readPer1kCents: collectionPriceSchema,
  monthlyCapCents: collectionMonthlyCapSchema.optional(),
});
export type EnableCollectionAccessInput = z.infer<typeof enableCollectionAccessSchema>;

export interface CollectionAccess {
  collectionId: string;
  /** prices you accepted, per 1,000 calls in cents */
  accepted: CollectionPrices;
  monthlyCapCents: number;
  /** UTC month of `spentCents` */
  month: string;
  /** settled this month, in cents */
  spentCents: number;
  /** used and not settled yet (settled every few minutes), in millicents */
  unsettledMillicents: number;
  searches: number;
  reads: number;
  createdAt: string;
  updatedAt: string;
}

/* ------------------------------ Owner payouts (pure) ------------------------------ */

/** A first payout above this is held for a manual review (`npm run collection-payouts -w web -- approve <id>`). */
export const COLLECTION_PAYOUT_REVIEW_ABOVE_CENTS = 50_000; // $500

export interface PayableEarning {
  id: string;
  uid: string;
  netCents: number;
  status: "pending" | "available" | "paid" | "reversed";
  payoutId: string | null;
}

/**
 * Group the earnings that can be paid out by owner: available, not already in a payout, and
 * adding up to at least `minCents` per owner. Owners in `frozen` are left out.
 */
export function planPayouts(earnings: PayableEarning[], minCents: number, frozen: ReadonlySet<string> = new Set()): Array<{ uid: string; earningIds: string[]; cents: number }> {
  const byUid = new Map<string, { uid: string; earningIds: string[]; cents: number }>();
  for (const e of earnings) {
    if (e.status !== "available" || e.payoutId || e.netCents <= 0 || frozen.has(e.uid)) continue;
    const g = byUid.get(e.uid) ?? { uid: e.uid, earningIds: [], cents: 0 };
    g.earningIds.push(e.id);
    g.cents += e.netCents;
    byUid.set(e.uid, g);
  }
  return [...byUid.values()].filter((g) => g.cents >= minCents).sort((a, b) => b.cents - a.cents || a.uid.localeCompare(b.uid));
}

/** An owner's first payout over COLLECTION_PAYOUT_REVIEW_ABOVE_CENTS waits for a person to look at it. */
export function payoutNeedsReview(cents: number, paidBeforeCents: number): boolean {
  return paidBeforeCents <= 0 && cents > COLLECTION_PAYOUT_REVIEW_ABOVE_CENTS;
}

export type CollectionPayoutStatus = "review" | "pending" | "paid" | "cancelled";

export interface CollectionPayout {
  id: string;
  cents: number;
  status: CollectionPayoutStatus;
  earnings: number;
  /** why it is waiting (not set up, frozen, balance), when it is */
  lastError: string | null;
  transferId: string | null;
  createdAt: string;
  paidAt: string | null;
}

export interface CollectionEarningsSummary {
  pendingCents: number;
  availableCents: number;
  paidCents: number;
  minPayoutCents: number;
  holdDays: number;
  payouts: CollectionPayout[];
}
