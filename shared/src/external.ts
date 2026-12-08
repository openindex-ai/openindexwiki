import { z } from "zod";
import { slugify } from "./slug";

/**
 * External references: one system-owned stub page per outside URL. The source is fetched and its
 * text indexed (BM25 terms + embedding) but never stored or shown; the stub keeps the link, the
 * title, the publisher's own description and some metadata. Pages cite a stub with [[ext_…]].
 */

/** Top-level json.type of a stub page. Deliberately not in PAGE_TYPES: people never set it themselves. */
export const EXTERNAL_PAGE_TYPE = "external";
export const EXTERNAL_SLUG_PREFIX = "ext_";
/** Length of the hash that ends every stub slug. */
const HASH_LEN = 10;
/** Readable part of a stub slug (host + path words). */
const READABLE_MAX = 80;

export type ExternalStatus = "ok" | "blocked" | "dead";

/** What a page response says about the source of an external stub. */
export interface ExternalSource {
  url: string;
  status: ExternalStatus;
  /** last time the source was checked (fetched or revalidated) */
  checkedAt: string | null;
}

/** Query parameters that only track a visit; they never change the resource. */
const TRACKING_PARAM = /^(utm_[a-z_]+|fbclid|gclid|gclsrc|dclid|msclkid|mc_cid|mc_eid|igshid|yclid|_ga|_gl|ref_src|ref_url|si|spm|_hsenc|_hsmi|mkt_tok|oly_anon_id|oly_enc_id|vero_id|wickedid)$/i;

/**
 * The URL a stub is keyed on: http(s) only, no credentials, no fragment, no tracking parameters,
 * the remaining parameters sorted. The host is lowercased and the default port dropped by URL
 * itself. Null when the input is not such a URL.
 */
export function normalizeExternalUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || !url.hostname) return null;
  url.hash = "";
  const params = [...url.searchParams.entries()].filter(([k]) => !TRACKING_PARAM.test(k));
  params.sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0));
  url.search = "";
  for (const [k, v] of params) url.searchParams.append(k, v);
  const out = url.toString();
  return out.length <= 2048 ? out : null;
}

/** 32-bit FNV-1a with a seed, as 8 hex digits. Pure, so the slug is the same in every runtime. */
function fnv1a(text: string, seed: number): string {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

function urlHash(normalizedUrl: string): string {
  return (fnv1a(normalizedUrl, 0x811c9dc5) + fnv1a(normalizedUrl, 0x050c5d1f)).slice(0, HASH_LEN);
}

/** `ext_<host + path words>_<hash>`: deterministic from the normalized URL, so no lookup table is needed. */
export function externalSlug(normalizedUrl: string): string {
  const url = new URL(normalizedUrl);
  const host = url.hostname.replace(/^www\./, "");
  const words = `${host} ${decodeSafe(url.pathname).replace(/[/_]+/g, " ")}`;
  let readable = slugify(words).replace(/[.\-]+$/g, "");
  if (readable.length > READABLE_MAX) readable = readable.slice(0, READABLE_MAX).replace(/[_.\-()]+$/g, "");
  return `${EXTERNAL_SLUG_PREFIX}${readable || "link"}_${urlHash(normalizedUrl)}`;
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

const EXTERNAL_SLUG_RE = new RegExp(`^${EXTERNAL_SLUG_PREFIX}[a-z0-9_\\-.()]*_[0-9a-f]{${HASH_LEN}}$`);

/** Slugs of this shape are reserved for external stubs: an ordinary page title cannot produce one. */
export function isExternalSlug(slug: string): boolean {
  return EXTERNAL_SLUG_RE.test(slug);
}

/** A wiki-link label cannot contain `]`, `|` or a line break. */
function linkLabel(title: string): string {
  return title.replace(/[\]\[|\r\n]+/g, " ").replace(/\s+/g, " ").trim() || "Source";
}

const REFERENCES_HEADING = /^##[ \t]+references[ \t]*#*[ \t]*$/im;

/**
 * Add `- [[slug|Title]] — note` to the page's `## References` section (created at the end when
 * missing). Returns null when the page already links to the stub.
 */
export function appendReference(markdown: string | null, slug: string, title: string, note?: string | null): string | null {
  const md = markdown ?? "";
  const linked = new RegExp(`\\[\\[\\s*${escapeRe(slug)}\\s*(\\||\\]\\])|/page/${escapeRe(slug)}(?![a-z0-9_\\-.])`, "i");
  if (linked.test(md)) return null;
  const cleanNote = note?.replace(/\s+/g, " ").trim();
  const line = `- [[${slug}|${linkLabel(title)}]]${cleanNote ? ` — ${cleanNote}` : ""}`;
  const heading = REFERENCES_HEADING.exec(md);
  if (!heading) {
    const base = md.replace(/\s+$/, "");
    return `${base}${base ? "\n\n" : ""}## References\n\n${line}\n`;
  }
  // End of the section: the next heading of level 1 or 2, or the end of the document.
  const start = heading.index + heading[0].length;
  const rest = md.slice(start);
  const next = /^#{1,2}[ \t]+\S/m.exec(rest);
  const end = next ? start + next.index : md.length;
  const sectionHasItems = md.slice(start, end).trim().length > 0;
  const before = md.slice(0, end).replace(/\s+$/, "");
  const after = md.slice(end);
  return `${before}${sectionHasItems ? "\n" : "\n\n"}${line}\n${after ? `\n${after}` : ""}`;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const urlField = z.string().trim().min(1).max(2048);

export const addReferenceSchema = z.object({
  url: urlField,
  /** shown after the link in the page's References section */
  note: z.string().trim().max(300).optional(),
  /** required when the citing page is private: the stub, and so the URL, is public */
  publish: z.boolean().optional(),
});
export type AddReferenceInput = z.infer<typeof addReferenceSchema>;

export const externalUrlSchema = z.object({ url: urlField });

/** One reference as the API returns it. */
export interface ExternalReference {
  slug: string;
  /** the stub page on the wiki */
  pageUrl: string;
  title: string;
  /** the outside URL */
  url: string;
  status: ExternalStatus;
  summary: string;
  checkedAt: string | null;
}
