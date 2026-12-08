import { describe, expect, it } from "vitest";
import { appendReference, externalSlug, isExternalSlug, normalizeExternalUrl } from "../src/external";
import { isValidSlug, normalizeSlug, slugify } from "../src/slug";
import { extractLinks } from "../src/links";

describe("normalizeExternalUrl", () => {
  it("drops the fragment, tracking parameters and the default port; sorts the query", () => {
    expect(normalizeExternalUrl("HTTPS://Example.COM:443/a/b?utm_source=x&b=2&a=1&fbclid=z#top")).toBe("https://example.com/a/b?a=1&b=2");
  });
  it("keeps meaningful parameters such as ref", () => {
    expect(normalizeExternalUrl("https://github.com/o/r/blob/x.md?ref=main")).toBe("https://github.com/o/r/blob/x.md?ref=main");
  });
  it("refuses non-http schemes, credentials and junk", () => {
    expect(normalizeExternalUrl("ftp://example.com/x")).toBeNull();
    expect(normalizeExternalUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeExternalUrl("https://user:pw@example.com/")).toBeNull();
    expect(normalizeExternalUrl("not a url")).toBeNull();
  });
  it("gives the bare host a path", () => {
    expect(normalizeExternalUrl("https://example.com")).toBe("https://example.com/");
  });
});

describe("externalSlug", () => {
  const url = normalizeExternalUrl("https://www.martinfowler.com/articles/microservices.html")!;
  it("is readable, prefixed and hashed", () => {
    expect(externalSlug(url)).toMatch(/^ext_martinfowler.com_articles_microservices.html_[0-9a-f]{10}$/);
  });
  it("is deterministic and differs per URL", () => {
    expect(externalSlug(url)).toBe(externalSlug(url));
    expect(externalSlug(url)).not.toBe(externalSlug(normalizeExternalUrl("https://martinfowler.com/articles/microservices.html")!));
  });
  it("survives slug normalization, wiki links and the length limit", () => {
    const long = normalizeExternalUrl(`https://example.com/${"segment/".repeat(60)}README.md`)!;
    for (const u of [url, long, normalizeExternalUrl("https://example.com/")!, normalizeExternalUrl("https://例え.jp/パス")!]) {
      const slug = externalSlug(u);
      expect(isValidSlug(slug)).toBe(true);
      expect(slugify(slug)).toBe(slug);
      expect(normalizeSlug(slug)).toBe(slug);
      expect(isExternalSlug(slug)).toBe(true);
      expect(slug.length).toBeLessThanOrEqual(95);
      expect(extractLinks(`see [[${slug}|Title]]`)).toEqual([slug]);
    }
  });
  it("is not produced by ordinary titles", () => {
    expect(isExternalSlug(slugify("Ext tools"))).toBe(false);
    expect(isExternalSlug("ext_tools")).toBe(false);
  });
});

describe("appendReference", () => {
  const slug = "ext_example.com_a_0123456789";
  it("creates the section at the end", () => {
    expect(appendReference("Intro text.\n", slug, "Example", null)).toBe(`Intro text.\n\n## References\n\n- [[${slug}|Example]]\n`);
  });
  it("starts a page without markdown", () => {
    expect(appendReference(null, slug, "Example")).toBe(`## References\n\n- [[${slug}|Example]]\n`);
  });
  it("appends to an existing section before the next heading, with the note", () => {
    const md = "# T\n\n## References\n\n- [[other|Other]]\n\n## See also\n\nmore\n";
    expect(appendReference(md, slug, "Ex|am]ple", "  the original   paper ")).toBe(
      `# T\n\n## References\n\n- [[other|Other]]\n- [[${slug}|Ex am ple]] — the original paper\n\n## See also\n\nmore\n`,
    );
  });
  it("fills an empty section", () => {
    expect(appendReference("## References\n", slug, "E")).toBe(`## References\n\n- [[${slug}|E]]\n`);
  });
  it("does nothing when the page already links to the stub", () => {
    expect(appendReference(`see [[${slug}]]`, slug, "E")).toBeNull();
    expect(appendReference(`see [x](/page/${slug})`, slug, "E")).toBeNull();
    expect(appendReference(`see [[${slug}0]]`, slug, "E")).not.toBeNull();
  });
});
