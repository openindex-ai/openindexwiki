import { readFileSync } from "node:fs";
import type { Command } from "commander";
import {
  NEW_COLLECTION_COST,
  formatCents,
  formatPer1k,
  DEFAULT_COLLECTION_MONTHLY_CAP_CENTS,
  type Collection,
  type CollectionAccess,
  type CollectionBuildResult,
  type CollectionSearchResponse,
  type CollectionSpec,
  type UpdateCollectionInput,
} from "@openindex/wiki-shared";
import { getClient, requireAuth } from "../context";
import { UsageError, fail, print, table, truncate } from "../output";
import { readStdin } from "../content";

async function readSpec(opts: { spec?: string; specFile?: string; root?: string; depth?: string; pages?: string }): Promise<CollectionSpec | undefined> {
  if (opts.spec === "-") return JSON.parse(await readStdin()) as CollectionSpec;
  if (opts.spec) return JSON.parse(opts.spec) as CollectionSpec;
  if (opts.specFile) return JSON.parse(readFileSync(opts.specFile, "utf8")) as CollectionSpec;
  if (opts.root || opts.pages) {
    return {
      ...(opts.root ? { root: opts.root } : {}),
      ...(opts.depth !== undefined ? { depth: Number(opts.depth) } : {}),
      ...(opts.pages ? { pages: opts.pages.split(",").map((s) => s.trim()).filter(Boolean) } : {}),
    };
  }
  return undefined;
}

function describe(c: Collection): string {
  const lines = [
    `${c.id}  ${c.title}${c.listed ? "  (listed)" : ""}`,
    c.description ? c.description : "",
    `owner ${c.ownerName} · ${c.pageCount} pages · search ${formatPer1k(c.prices.searchPer1kCents)} · read ${formatPer1k(c.prices.readPer1kCents)}`,
    c.pendingPrices
      ? `prices change ${c.pendingPrices.effectiveAt.slice(0, 10)}: search ${formatPer1k(c.pendingPrices.searchPer1kCents)} · read ${formatPer1k(c.pendingPrices.readPer1kCents)}`
      : "",
    `build: ${c.build.state}${c.build.pending ? `, ${c.build.pending} pages pending` : ""}${c.build.builtAt ? `, built ${c.build.builtAt.slice(0, 16).replace("T", " ")}` : ""}${c.build.truncated ? " (truncated)" : ""}`,
    "",
    table(
      c.sections.map((s) => [s.scope, s.title ?? "", String(s.pageCount)]),
      ["scope", "title", "pages"],
    ),
  ];
  if (c.build.skipped.length) lines.push("", `skipped (${c.build.skipped.length}):`, ...c.build.skipped.slice(0, 20).map((s) => `  ${s.slug}: ${s.reason}`));
  return lines.filter((l, i) => l !== "" || i > 1).join("\n");
}

function describeAccess(a: CollectionAccess | null): string {
  if (!a) return "You have not accepted this collection's prices: collection pay <id>";
  return `you pay: search ${formatPer1k(a.accepted.searchPer1kCents)} · read ${formatPer1k(a.accepted.readPer1kCents)} · cap ${formatCents(a.monthlyCapCents)}/month · ${a.month}: ${formatCents(a.spentCents)} settled + ${(a.unsettledMillicents / 1000).toFixed(3)}¢ pending · ${a.searches} searches, ${a.reads} reads`;
}

function built(r: CollectionBuildResult): string {
  return `${describe(r.collection)}\n\n${r.indexed} indexed, ${r.removed} removed${r.pending ? `, ${r.pending} still pending (finishing in the background)` : ""}`;
}

export function registerCollectionCommands(program: Command): void {
  const collection = program.command("collection").alias("collections").description("Collections: your private pages bundled under a name, searched by scope (id/section/page)");

  collection
    .command("list")
    .description("Your collections, or every listed one")
    .option("--listed", "collections their owners publish")
    .action(async (opts: { listed?: boolean }) => {
      try {
        const r = opts.listed ? await getClient().listCollections({ scope: "listed" }) : await requireAuth().listCollections({ scope: "mine" });
        print(r, () =>
          r.collections.length === 0
            ? "No collections."
            : table(
                r.collections.map((c) => [c.id, truncate(c.title, 40), String(c.pageCount), formatPer1k(c.prices.searchPer1kCents), formatPer1k(c.prices.readPer1kCents), c.build.state]),
                ["id", "title", "pages", "search", "read", "build"],
              ),
        );
      } catch (err) {
        fail(err);
      }
    });

  collection
    .command("get <id>")
    .description("A collection's description, prices and sections (with their scope paths)")
    .option("--toc", "also list the page titles and their scope paths")
    .action(async (id: string, opts: { toc?: boolean }) => {
      try {
        const client = getClient();
        const { collection: c } = await client.getCollection(id);
        const toc = opts.toc ? await client.collectionTree(id) : null;
        const mine = c.role === "owner";
        const access = mine || !client.hasToken ? null : (await client.getCollectionAccess(id).catch(() => ({ access: null }))).access;
        print({ collection: c, ...(mine ? {} : { access }), ...(toc ? { toc } : {}) }, () =>
          [describe(c), mine ? "" : `\n${describeAccess(access)}`, toc ? `\n\n${table(toc.pages.map((p) => [p.scope, truncate(p.title, 50)]), ["page", "title"])}` : ""].join(""),
        );
      } catch (err) {
        fail(err);
      }
    });

  const specOptions = (cmd: Command) =>
    cmd
      .option("--root <slug>", "a page whose links (followed --depth hops) make up the collection")
      .option("--depth <n>", "link hops from the root (0-5; default 1)")
      .option("--pages <slugs>", "comma-separated pages to include")
      .option("--spec <json>", "the full definition as JSON, with nested sections (use - to read stdin)")
      .option("--spec-file <path>", "read the definition from a JSON file");

  specOptions(
    collection
      .command("create <id> <title>")
      .description(`Bundle your private pages into a collection (costs ${formatCents(NEW_COLLECTION_COST)}); id: 3-40 lowercase letters, digits, underscores`)
      .option("--description <text>", "what it holds")
      .option("--listed", "show it in the public listing")
      .option("--toc-public", "let anyone see section names and page titles (never content)"),
  ).action(async (id: string, title: string, opts: { description?: string; listed?: boolean; tocPublic?: boolean; spec?: string; specFile?: string; root?: string; depth?: string; pages?: string }) => {
    try {
      const spec = await readSpec(opts);
      if (!spec) throw new UsageError("Give the pages: --root <slug> [--depth n], --pages a,b,c, --spec <json> or --spec-file <path>");
      const r = await requireAuth().createCollection({ id, title, description: opts.description, spec, listed: opts.listed, tocPublic: opts.tocPublic });
      print(r, () => built(r));
    } catch (err) {
      fail(err);
    }
  });

  specOptions(
    collection
      .command("edit <id>")
      .description("Change a collection you own (a new definition rebuilds it)")
      .option("--title <text>")
      .option("--description <text>")
      .option("--listed <bool>", "true | false")
      .option("--toc-public <bool>", "true | false")
      .option("--search-price <cents>", "cents per 1,000 searches (500 = $5 / 1k)")
      .option("--read-price <cents>", "cents per 1,000 page reads"),
  ).action(
    async (
      id: string,
      opts: { title?: string; description?: string; listed?: string; tocPublic?: string; searchPrice?: string; readPrice?: string; spec?: string; specFile?: string; root?: string; depth?: string; pages?: string },
    ) => {
      try {
        const bool = (v?: string) => (v === undefined ? undefined : v === "true" || v === "yes" || v === "1");
        const patch: UpdateCollectionInput = {
          title: opts.title,
          description: opts.description,
          listed: bool(opts.listed),
          tocPublic: bool(opts.tocPublic),
          spec: await readSpec(opts),
          prices:
            opts.searchPrice || opts.readPrice
              ? { searchPer1kCents: opts.searchPrice ? Number(opts.searchPrice) : undefined, readPer1kCents: opts.readPrice ? Number(opts.readPrice) : undefined }
              : undefined,
        };
        const r = await requireAuth().updateCollection(id, patch);
        print(r, () => ("indexed" in r ? built(r) : describe(r.collection)));
      } catch (err) {
        fail(err);
      }
    },
  );

  collection
    .command("build <id>")
    .description("Re-resolve the pages and re-index what changed (automatic after edits; use it after adding linked pages)")
    .action(async (id: string) => {
      try {
        const r = await requireAuth().buildCollection(id);
        print(r, () => built(r));
      } catch (err) {
        fail(err);
      }
    });

  collection
    .command("read <id> <slug>")
    .description("Read a full page through the collection that holds it")
    .option("-f, --format <fmt>", "json | md", "md")
    .action(async (id: string, slug: string, opts: { format: string }) => {
      try {
        const r = await requireAuth().readCollectionPage(id, slug);
        print(r, () => (opts.format === "json" ? JSON.stringify(r.page.json, null, 2) : `# ${r.page.title}\n(${r.scope}${r.chargedMillicents ? `, ${(r.chargedMillicents / 1000).toFixed(3)}¢` : ""})\n\n${r.page.markdown ?? JSON.stringify(r.page.json, null, 2)}`));
      } catch (err) {
        fail(err);
      }
    });

  collection
    .command("pay <id>")
    .description("Accept a collection's prices and a monthly cap, to search and read it (metered, paid from purchased credits)")
    .option("--cap <cents>", `monthly spending cap on this collection, in cents (default ${DEFAULT_COLLECTION_MONTHLY_CAP_CENTS})`)
    .option("-y, --yes", "accept the prices shown without asking")
    .action(async (id: string, opts: { cap?: string; yes?: boolean }) => {
      try {
        const client = requireAuth();
        const { collection: c } = await client.getCollection(id);
        const cap = opts.cap !== undefined ? Number(opts.cap) : undefined;
        const summary = `${c.id}: search ${formatPer1k(c.prices.searchPer1kCents)}, read ${formatPer1k(c.prices.readPer1kCents)}, cap ${formatCents(cap ?? DEFAULT_COLLECTION_MONTHLY_CAP_CENTS)}/month, from purchased credits; the owner receives 80%.`;
        if (!opts.yes) {
          if (!(process.stdin.isTTY && process.stdout.isTTY)) throw new UsageError(`${summary} Pass --yes to accept.`);
          const rl = await import("node:readline/promises");
          const i = rl.createInterface({ input: process.stdin, output: process.stderr });
          const answer = await i.question(`${summary}\nAccept? [y/N] `);
          i.close();
          if (!/^y(es)?$/i.test(answer.trim())) {
            print({ ok: false, cancelled: true }, () => "Cancelled.");
            return;
          }
        }
        const { access } = await client.acceptCollectionPrices(c.id, { searchPer1kCents: c.prices.searchPer1kCents, readPer1kCents: c.prices.readPer1kCents, monthlyCapCents: cap });
        print({ access }, () => describeAccess(access));
      } catch (err) {
        fail(err);
      }
    });

  collection
    .command("stop <id>")
    .description("Stop paying for a collection (usage so far is still settled)")
    .action(async (id: string) => {
      try {
        await requireAuth().revokeCollectionAccess(id);
        print({ ok: true, id }, () => `You no longer pay for ${id}; searching it needs collection pay again.`);
      } catch (err) {
        fail(err);
      }
    });

  collection
    .command("usage")
    .description("The collections you pay for: prices, caps and this month's usage")
    .action(async () => {
      try {
        const { access } = await requireAuth().myCollectionAccess();
        print({ access }, () =>
          access.length === 0
            ? "You pay for no collections."
            : table(
                access.map((a) => [a.collectionId, formatPer1k(a.accepted.searchPer1kCents), formatPer1k(a.accepted.readPer1kCents), formatCents(a.monthlyCapCents), formatCents(a.spentCents), String(a.searches), String(a.reads)]),
                ["collection", "search", "read", "cap", "this month", "searches", "reads"],
              ),
        );
      } catch (err) {
        fail(err);
      }
    });

  collection
    .command("delete <id>")
    .description("Delete a collection you own and its index (the pages stay)")
    .option("-y, --yes", "skip confirmation")
    .action(async (id: string, opts: { yes?: boolean }) => {
      try {
        if (!opts.yes && process.stdin.isTTY && process.stdout.isTTY) {
          const rl = await import("node:readline/promises");
          const i = rl.createInterface({ input: process.stdin, output: process.stderr });
          const answer = await i.question(`Delete the collection ${id}? [y/N] `);
          i.close();
          if (!/^y(es)?$/i.test(answer.trim())) {
            print({ ok: false, cancelled: true }, () => "Cancelled.");
            return;
          }
        }
        await requireAuth().deleteCollection(id);
        print({ ok: true, id }, () => `Deleted the collection ${id}`);
      } catch (err) {
        fail(err);
      }
    });
}

export function printCollectionSearch(r: CollectionSearchResponse): string {
  return r.results.length === 0
    ? `No results for "${r.query}" in ${r.scope}.`
    : table(
        r.results.map((x, i) => [String(i + 1), x.scope, truncate(x.title, 40), x.signals.bm25Rank ? `kw#${x.signals.bm25Rank}` : "", x.signals.semanticRank ? `sem#${x.signals.semanticRank}` : ""]),
        ["#", "scope", "title", "keyword", "semantic"],
      ) +
        `\n(${r.results.length} ${r.results.length === 1 ? "result" : "results"} in ${r.scope}, ${r.took} ms${r.chargedMillicents ? `, ${(r.chargedMillicents / 1000).toFixed(3)}¢` : ""}; read one with: collection read ${r.collection} <slug>)`;
}
