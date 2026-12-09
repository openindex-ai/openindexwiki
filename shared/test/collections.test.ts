import { describe, expect, it } from "vitest";
import {
  COLLECTION_PRICE_NOTICE_MS,
  callPriceMillicents,
  payoutNeedsReview,
  planPayouts,
  canonicalPagePath,
  effectiveCollectionPrices,
  resolveCollectionFeeBps,
  schedulePriceChange,
  settleUsage,
  splitCollectionRevenue,
  usageMonth,
  collectionIdProblem,
  collectionSpecSchema,
  createCollectionSchema,
  parseScope,
  resolveScope,
  resolveTree,
  scopeKeys,
  type TreeNode,
} from "../src/collections";

const priv = (links: string[] = []): TreeNode => ({ links, eligible: true, traversable: true });
const pub = (links: string[] = []): TreeNode => ({ links, eligible: false, traversable: true, reason: "public page" });
const foreign = (links: string[] = []): TreeNode => ({ links, eligible: false, traversable: false, reason: "not yours" });

function lookupOf(graph: Record<string, TreeNode | null>) {
  return (slug: string) => (slug in graph ? graph[slug] : undefined);
}

describe("collection ids", () => {
  it("accepts slugs and refuses reserved or malformed ids", () => {
    expect(collectionIdProblem("us_law")).toBeNull();
    expect(collectionIdProblem("ab")).not.toBeNull();
    expect(collectionIdProblem("_law")).not.toBeNull();
    expect(collectionIdProblem("us__law")).not.toBeNull();
    expect(collectionIdProblem("openindex_docs")).toMatch(/reserved/);
    expect(collectionIdProblem("api")).toMatch(/reserved/);
  });
  it("normalizes in the create schema", () => {
    const v = createCollectionSchema.parse({ id: "US Law", title: "US law", spec: { root: "United_States_Law" } });
    expect(v.id).toBe("us_law");
    expect(v.spec.root).toBe("united_states_law");
  });
});

describe("spec", () => {
  it("needs something to start from", () => {
    expect(() => collectionSpecSchema.parse({})).toThrow();
    expect(() => collectionSpecSchema.parse({ sections: [{ name: "a" }] })).toThrow();
  });
  it("refuses duplicate sibling names but allows the same name at another level", () => {
    expect(() => collectionSpecSchema.parse({ sections: [{ name: "a", pages: ["x"] }, { name: "a", pages: ["y"] }] })).toThrow(/Duplicate/);
    expect(() => collectionSpecSchema.parse({ sections: [{ name: "a", pages: ["x"], sections: [{ name: "a", pages: ["y"] }] }] })).not.toThrow();
  });
  it("caps depth", () => {
    expect(() => collectionSpecSchema.parse({ root: "x", depth: 6 })).toThrow();
  });
});

describe("scope paths", () => {
  it("parses ids and segments", () => {
    expect(parseScope("us_law/constitution/first_amendment")).toEqual({ id: "us_law", segments: ["constitution", "first_amendment"] });
    expect(parseScope("/US_Law/")).toEqual({ id: "us_law", segments: [] });
    expect(parseScope("")).toBeNull();
    expect(parseScope("x/y")).toBeNull();
  });
  it("resolves sections first, then a trailing page slug", () => {
    const sections = ["constitution", "constitution/amendments", "civil"];
    expect(resolveScope([], sections)).toEqual({ section: "", slug: null });
    expect(resolveScope(["constitution", "amendments"], sections)).toEqual({ section: "constitution/amendments", slug: null });
    expect(resolveScope(["constitution", "first_amendment"], sections)).toEqual({ section: "constitution", slug: "first_amendment" });
    expect(resolveScope(["torts"], sections)).toEqual({ section: "", slug: "torts" });
    expect(resolveScope(["nope", "x"], sections)).toBeNull();
  });
  it("expands scope keys to every ancestor", () => {
    expect(scopeKeys(["", "a/b/c", "d"])).toEqual(["a", "a/b", "a/b/c", "d"]);
  });
  it("picks the most specific section for the canonical path", () => {
    expect(canonicalPagePath("us_law", ["civil", "civil/torts", ""], "negligence")).toBe("us_law/civil/torts/negligence");
    expect(canonicalPagePath("us_law", ["", "constitution"], "first_amendment")).toBe("us_law/constitution/first_amendment");
    expect(canonicalPagePath("us_law", [""], "index")).toBe("us_law/index");
  });
});

describe("resolveTree", () => {
  const graph = {
    root: priv(["a", "b", "pub_hub", "theirs", "ghost"]),
    a: priv(["a1", "root"]),
    a1: priv(["a2"]),
    a2: priv([]),
    b: priv([]),
    pub_hub: pub(["c"]),
    c: priv([]),
    theirs: foreign(["d"]),
    d: priv([]),
    ghost: null,
    x: priv(["y"]),
    y: priv([]),
  };

  it("follows links up to depth, through owned public pages but not foreign ones", () => {
    const t = resolveTree({ root: "root", depth: 2 }, lookupOf(graph));
    expect(t.missing).toEqual([]);
    expect(Array.from(t.pages.keys()).sort()).toEqual(["a", "a1", "b", "c", "root"]);
    expect(t.skipped).toEqual(expect.arrayContaining([{ slug: "pub_hub", reason: "public page" }, { slug: "theirs", reason: "not yours" }]));
    expect(t.wanted).toEqual(["ghost"]);
  });

  it("handles cycles and assigns pages to every section they are in", () => {
    const t = resolveTree({ root: "root", depth: 1, sections: [{ name: "alpha", root: "a", depth: 3 }, { name: "listed", pages: ["x", "a"] }] }, lookupOf(graph));
    expect(t.pages.get("a")?.sort()).toEqual(["", "alpha", "listed"]);
    expect(t.pages.get("a2")).toEqual(["alpha"]);
    expect(t.pages.get("y")).toBeUndefined(); // listed pages default to depth 0
    expect(t.sections.map((s) => [s.path, s.pageCount])).toEqual([
      ["", 7],
      ["alpha", 6], // a, a1, a2, then back through root to b and (via the owned public hub) c
      ["listed", 2],
    ]);
  });

  it("counts sub-section pages in their parent", () => {
    const t = resolveTree({ sections: [{ name: "p", pages: ["b"], sections: [{ name: "q", pages: ["x"] }] }] }, lookupOf(graph));
    expect(t.sections.find((s) => s.path === "p")?.pageCount).toBe(2);
    expect(t.sections.find((s) => s.path === "p/q")?.pageCount).toBe(1);
  });

  it("reports unloaded slugs as missing", () => {
    const t = resolveTree({ root: "root", depth: 2 }, (s) => (s === "root" ? graph.root : undefined));
    expect(t.missing.sort()).toEqual(["a", "b", "ghost", "pub_hub", "theirs"]);
  });

  it("truncates at the page cap", () => {
    const t = resolveTree({ root: "root", depth: 3 }, lookupOf(graph), 3);
    expect(t.pages.size).toBe(3);
    expect(t.truncated).toBe(true);
  });
});


describe("metered access", () => {
  const now = Date.UTC(2026, 11, 8);
  const base = { searchPer1kCents: 500, readPer1kCents: 200 };

  it("prices a call in millicents", () => {
    expect(callPriceMillicents(base, "search")).toBe(500); // 0.5 cent
    expect(callPriceMillicents(base, "read")).toBe(200);
  });

  it("applies decreases at once and delays increases", () => {
    expect(schedulePriceChange(base, null, { searchPer1kCents: 300 }, now)).toEqual({ prices: { searchPer1kCents: 300, readPer1kCents: 200 }, pending: null });
    const up = schedulePriceChange(base, null, { searchPer1kCents: 900 }, now);
    expect(up.prices).toEqual(base);
    expect(up.pending).toEqual({ searchPer1kCents: 900, readPer1kCents: 200, effectiveAt: now + COLLECTION_PRICE_NOTICE_MS });
    expect(effectiveCollectionPrices(up.prices, up.pending, now)).toEqual(base);
    expect(effectiveCollectionPrices(up.prices, up.pending, now + COLLECTION_PRICE_NOTICE_MS)).toEqual({ searchPer1kCents: 900, readPer1kCents: 200 });
  });

  it("lowers one price now while the other rise waits", () => {
    const r = schedulePriceChange(base, null, { searchPer1kCents: 900, readPer1kCents: 100 }, now);
    expect(r.prices).toEqual({ searchPer1kCents: 500, readPer1kCents: 100 });
    expect(r.pending?.searchPer1kCents).toBe(900);
  });

  it("cancels a pending increase when the owner goes back down", () => {
    const up = schedulePriceChange(base, null, { searchPer1kCents: 900 }, now);
    expect(schedulePriceChange(up.prices, up.pending, { searchPer1kCents: 500 }, now + 1000)).toEqual({ prices: base, pending: null });
  });

  it("settles whole cents with a carry, capped by purchased credits", () => {
    expect(settleUsage({ millicents: 2500, carry: 700, cashCredits: 100, balance: 100 })).toEqual({ owedCents: 3, chargedCents: 3, writtenOffCents: 0, carry: 200 });
    expect(settleUsage({ millicents: 999, carry: 0, cashCredits: 100, balance: 100 })).toEqual({ owedCents: 0, chargedCents: 0, writtenOffCents: 0, carry: 999 });
    expect(settleUsage({ millicents: 10_000, carry: 0, cashCredits: 4, balance: 50 })).toEqual({ owedCents: 10, chargedCents: 4, writtenOffCents: 6, carry: 0 });
  });

  it("splits revenue 80/20 by default", () => {
    expect(resolveCollectionFeeBps(undefined)).toBe(2000);
    expect(resolveCollectionFeeBps(1000)).toBe(1000);
    expect(resolveCollectionFeeBps(9000)).toBe(2000);
    expect(splitCollectionRevenue(100, 2000)).toEqual({ feeCents: 20, netCents: 80 });
    expect(splitCollectionRevenue(3, 2000)).toEqual({ feeCents: 1, netCents: 2 });
    expect(splitCollectionRevenue(0, 2000)).toEqual({ feeCents: 0, netCents: 0 });
  });

  it("windows caps by UTC month", () => {
    expect(usageMonth(now)).toBe("2026-12");
  });
});

describe("owner payouts", () => {
  const e = (id: string, uid: string, netCents: number, status: "pending" | "available" | "paid" | "reversed" = "available", payoutId: string | null = null) => ({ id, uid, netCents, status, payoutId });

  it("groups available earnings per owner above the minimum", () => {
    const plan = planPayouts([e("1", "a", 600), e("2", "a", 500), e("3", "b", 900), e("4", "c", 2000, "pending"), e("5", "a", 999, "available", "cpo_x"), e("6", "d", 5000, "reversed")], 1000);
    expect(plan).toEqual([{ uid: "a", earningIds: ["1", "2"], cents: 1100 }]);
  });

  it("leaves frozen owners out", () => {
    expect(planPayouts([e("1", "a", 5000)], 1000, new Set(["a"]))).toEqual([]);
  });

  it("reviews only a large first payout", () => {
    expect(payoutNeedsReview(50_001, 0)).toBe(true);
    expect(payoutNeedsReview(50_000, 0)).toBe(false);
    expect(payoutNeedsReview(90_000, 1)).toBe(false);
  });
});
