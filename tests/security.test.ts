import { describe, expect, test } from "bun:test";

import { readdirSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";

import {
  LIMITS,
  normalizeBearerAuthorization,
  normalizeIdempotencyKey,
  parseJsonObject,
  validateAllowedHost,
  validateSameOrigin,
} from "../server/security/http.ts";
import { resolvePublicFile } from "../server/security/publication.ts";
import { SALES_FILES, SALES_OPEN, UNDER_CONSTRUCTION_PAGE, isSalesPath, isUnderConstruction } from "../server/launch.ts";
import { CHECKOUT_OPEN, findPolicy, validateCheckoutBody } from "../server/forge.ts";
import { validateContactPayload } from "../server/intake.ts";
import { validateMessage } from "../server/hud.ts";
import { findFormerDomainWebRefs } from "../tools/qc/canonical-domain.ts";
import { computeAssetVersion, stampAssetRefs, stampedFiles } from "../tools/assets/version.ts";
import { ForgeError, describeForgeError } from "../src/js/forge/errors.js";
import {
  isPubliclyVisibleProduct,
  primaryProductHref,
  safePublicHref,
} from "../src/lib/products/catalog.ts";
import type { WebsiteProductManifestV1 } from "../src/lib/products/types.ts";

const root = "/tmp/bds_website";

describe("publication manifest", () => {
  test("allows declared pages and assets", () => {
    expect(resolvePublicFile(root, "/").relativePath).toBe("index.html");
    expect(resolvePublicFile(root, "/about.html").relativePath).toBe("about.html");
    expect(resolvePublicFile(root, "/src/js/site.js").relativePath).toBe("src/js/site.js");
    expect(resolvePublicFile(root, "/.well-known/security.txt").relativePath).toBe(
      ".well-known/security.txt"
    );
  });

  test("cache policy follows the resolved file, not the request path (KI-BDS-20261002-003)", () => {
    const cache = (path: string) => resolvePublicFile(root, path).cacheControl;
    // Every route that serves an HTML page is no-store, whatever its alias.
    for (const path of ["/", "/index.html", "/media", "/media/", "/media.html", "/white-papers", "/white-papers/"]) {
      expect(cache(path), path).toBe("no-store");
    }
    expect(cache("/.well-known/security.txt")).toBe("no-store");
    // Non-HTML policies are unchanged.
    expect(cache("/src/assets/media/bds/bds-seal-500.webp")).toBe("public, max-age=86400");
    expect(cache("/src/js/site.js")).toBe("public, max-age=300");
    expect(cache("/robots.txt")).toBe("public, max-age=300");
    expect(cache("/sitemap.xml")).toBe("public, max-age=300");
  });

  test("rejects private repo files and undeclared white papers", () => {
    expect(() => resolvePublicFile(root, "/server/forge.ts")).toThrow();
    expect(() => resolvePublicFile(root, "/docs/page-content-v1.md")).toThrow();
    expect(() => resolvePublicFile(root, "/white-papers/private.docx")).toThrow();
    expect(() => resolvePublicFile(root, "/src/js/../server/forge.ts")).toThrow();
  });

  test("serves versioned script and style URLs as immutable (KI-BDS-20261102-001)", () => {
    const v = "/v/0123456789ab";
    const js = resolvePublicFile(root, `${v}/src/js/site.js`);
    expect(js.relativePath).toBe("src/js/site.js");
    expect(js.cacheControl).toBe("public, max-age=31536000, immutable");
    const css = resolvePublicFile(root, `${v}/src/styles/tokens.css`);
    expect(css.relativePath).toBe("src/styles/tokens.css");
    expect(css.cacheControl).toBe("public, max-age=31536000, immutable");
    // Only scripts and style sheets are versioned; nothing else is reachable under /v/.
    expect(() => resolvePublicFile(root, `${v}/src/assets/media/bds/bds-seal-500.webp`)).toThrow();
    expect(() => resolvePublicFile(root, `${v}/server/forge.ts`)).toThrow();
    expect(() => resolvePublicFile(root, `${v}/index.html`)).toThrow();
    expect(() => resolvePublicFile(root, "/v/zzzzzzzzzzzz/src/js/site.js")).toThrow();
    expect(() => resolvePublicFile(root, "/v/0123/src/js/site.js")).toThrow();
    expect(() => resolvePublicFile(root, `${v}/src/js/../../server/forge.ts`)).toThrow();
    expect(() => resolvePublicFile(root, `${v}/src/js/%2e%2e/%2e%2e/server/forge.ts`)).toThrow();
  });

  test("publishes the Media Center at exactly three aliases (BDS-WEB-PR-v0.1 CP2)", () => {
    for (const path of ["/media", "/media/", "/media.html"]) {
      expect(resolvePublicFile(root, path).relativePath).toBe("media.html");
    }
    expect(() => resolvePublicFile(root, "/media/releases")).toThrow();
    expect(() => resolvePublicFile(root, "/media/../server/forge.ts")).toThrow();
    expect(() => resolvePublicFile(root, "/media/private.html")).toThrow();
    expect(() => resolvePublicFile(root, "/src/assets/../docs/plans/x.md")).toThrow();
  });
});

describe("Media Center navigation (BDS-WEB-PR-v0.1 CP2)", () => {
  const repo = join(import.meta.dir, "..");
  const pages = readdirSync(repo, { recursive: true })
    .map(String)
    .filter((path) => path.endsWith(".html") && !/^(node_modules|out|dist|docs)\//.test(path));

  test("every page with a Contact nav link also links Media directly before it", () => {
    let checked = 0;
    for (const page of pages) {
      const html = readFileSync(join(repo, page), "utf8");
      const contact = html.match(/<a href="[^"]*contact\.html" class="site-header__nav-link[^"]*">Contact<\/a>/);
      if (!contact || page.startsWith("account/")) continue;
      checked += 1;
      const before = html.slice(0, contact.index).trimEnd();
      expect(before.endsWith(">Media</a>"), page).toBe(true);
    }
    expect(checked).toBeGreaterThan(20);
  });

  test("the Media Center keeps its canonical and the business email", () => {
    const html = readFileSync(join(repo, "media.html"), "utf8");
    expect(html).toContain('<link rel="canonical" href="https://bds-digitalsolutions.com/media">');
    expect(html).toContain("mailto:Charles@bds-digitalsolutions.com");
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
  });
});

describe("request contracts", () => {
  test("rejects prototype keys in JSON bodies", () => {
    expect(() => parseJsonObject(Buffer.from('{"__proto__":{"polluted":true}}'))).toThrow();
  });

  test("validates bearer authorization syntax and size", () => {
    expect(normalizeBearerAuthorization("Bearer abc.def_123-456")).toBe(
      "Bearer abc.def_123-456"
    );
    expect(() => normalizeBearerAuthorization("Basic abc")).toThrow();
    expect(() => normalizeBearerAuthorization(`Bearer ${"a".repeat(LIMITS.authorizationHeaderBytes)}`)).toThrow();
  });

  test("enforces idempotency key mode", () => {
    expect(normalizeIdempotencyKey("checkout-user-plan-123", "required")).toBe(
      "checkout-user-plan-123"
    );
    expect(normalizeIdempotencyKey(undefined, "optional")).toBeUndefined();
    expect(() => normalizeIdempotencyKey(undefined, "required")).toThrow();
    expect(() => normalizeIdempotencyKey("present-key", "forbidden")).toThrow();
  });
});

describe("forge BFF allowlist", () => {
  test("billing-portal is an allowlisted, origin-locked customer POST", () => {
    const policy = findPolicy("POST", "/v1/billing-portal");
    expect(policy?.auth).toBe("customer");
    expect(policy?.originRequired).toBe(true);
  });

  test("admin and raw Stripe paths are never reachable through the website", () => {
    expect(findPolicy("GET", "/v1/admin/customers")).toBeUndefined();
    expect(findPolicy("POST", "/v1/admin/licenses")).toBeUndefined();
    expect(findPolicy("POST", "/v1/billing_portal/sessions")).toBeUndefined();
  });

  test("billing-portal locks return_url to the site account page", () => {
    const policy = findPolicy("POST", "/v1/billing-portal");
    expect(() =>
      policy?.validateBody?.({ return_url: "https://evil.example/account.html" })
    ).toThrow();
    expect(() => policy?.validateBody?.({ return_url: "https://x.com/elsewhere" })).toThrow();
    expect(
      policy?.validateBody?.({
        return_url: "https://bds-digitalsolutions.com/account.html",
      })
    ).toEqual({ return_url: "https://bds-digitalsolutions.com/account.html" });
  });

  test("billing-portal accepts only the exact deployed Render account return", () => {
    const policy = findPolicy("POST", "/v1/billing-portal");
    const returnUrl = "https://bds-website.onrender.com/account.html";
    expect(policy?.validateBody?.({ return_url: returnUrl })).toEqual({ return_url: returnUrl });
    for (const invalid of [
      "https://other-bds.onrender.com/account.html",
      "https://bds-website.onrender.com.evil.example/account.html",
      "http://bds-website.onrender.com/account.html",
      "https://bds-website.onrender.com:8443/account.html",
      "https://bds-website.onrender.com/elsewhere",
      "https://bds-website.onrender.com/account.html#fragment",
      "https://user@bds-website.onrender.com/account.html",
      "//bds-website.onrender.com/account.html",
    ]) {
      expect(() => policy?.validateBody?.({ return_url: invalid })).toThrow();
    }
    // The billing exception does not expand the separate checkout redirect policy.
    expect(() => validateCheckoutBody({
      plan_key: "authorforge.pro",
      success_url: "https://bds-website.onrender.com/checkout/success.html",
      cancel_url: "https://bds-website.onrender.com/checkout/cancel.html",
    })).toThrow();
  });

  test("free customers receive a clear no-billing-account message", () => {
    const descriptor = describeForgeError(new ForgeError({
      status: 409,
      code: "NO_BILLING_ACCOUNT",
      message: "No billing account yet. Subscribe before managing billing.",
    }));
    expect(descriptor.message).toBe("There's no billing account to manage yet.");
    expect(descriptor.redirect).toBeUndefined();
    expect(descriptor.signOut).toBeUndefined();
  });
});

describe("canonical website domain (BDS-WEB-PR-v0.1 CP1)", () => {
  // Built at runtime so the canonical-domain QC scan does not flag this file.
  const FORMER = ["boswelldigitalsolutions", "com"].join(".");
  const CANONICAL = "bds-digitalsolutions.com";

  function request(headers: Record<string, string>): IncomingMessage {
    return { headers } as unknown as IncomingMessage;
  }

  function withoutEnv(names: string[], run: () => void): void {
    const saved = names.map((name) => [name, process.env[name]] as const);
    for (const name of names) delete process.env[name];
    try {
      run();
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  }

  test("checkout accepts success/cancel URLs on the canonical domain only", () => {
    const policy = { validateBody: validateCheckoutBody };
    const body = (host: string) => ({
      plan_key: "authorforge.pro",
      success_url: `https://${host}/checkout/success.html`,
      cancel_url: `https://${host}/checkout/cancel.html`,
    });
    expect(policy?.validateBody?.(body(CANONICAL))).toEqual(body(CANONICAL));
    expect(policy?.validateBody?.(body(`www.${CANONICAL}`))).toEqual(body(`www.${CANONICAL}`));
    expect(policy?.validateBody?.({ ...body(CANONICAL), success_url: "/checkout/success.html" })).toEqual({
      ...body(CANONICAL),
      success_url: "/checkout/success.html",
    });
    expect(() => policy?.validateBody?.(body(FORMER))).toThrow();
    expect(() => policy?.validateBody?.(body(`www.${FORMER}`))).toThrow();
    expect(() => policy?.validateBody?.(body(`${CANONICAL}.evil.example`))).toThrow();
    expect(() =>
      policy?.validateBody?.({ ...body(CANONICAL), success_url: `https://${CANONICAL}/account.html` })
    ).toThrow();
  });

  test("checkout is paused at the BFF until AuthorForge is released", () => {
    expect(CHECKOUT_OPEN).toBe(false);
    const policy = findPolicy("POST", "/v1/checkout");
    const body = {
      plan_key: "authorforge_pro",
      success_url: `https://${CANONICAL}/checkout/success.html`,
      cancel_url: `https://${CANONICAL}/checkout/cancel.html`,
    };
    expect(() => policy?.validateBody?.(body)).toThrow("Purchases are not open yet.");
    // The billing portal stays available for any existing customer.
    expect(
      findPolicy("POST", "/v1/billing-portal")?.validateBody?.({
        return_url: `https://${CANONICAL}/account.html`,
      })
    ).toEqual({ return_url: `https://${CANONICAL}/account.html` });
  });

  test("billing-portal rejects the former website domain", () => {
    const policy = findPolicy("POST", "/v1/billing-portal");
    expect(() => policy?.validateBody?.({ return_url: `https://${FORMER}/account.html` })).toThrow();
  });

  test("default host allowlist serves the canonical domain and refuses the former one", () => {
    withoutEnv(["BDS_ALLOWED_HOSTS"], () => {
      expect(() => validateAllowedHost(request({ host: CANONICAL }))).not.toThrow();
      expect(() => validateAllowedHost(request({ host: `www.${CANONICAL}` }))).not.toThrow();
      expect(() => validateAllowedHost(request({ host: FORMER }))).toThrow();
      expect(() => validateAllowedHost(request({ host: `www.${FORMER}` }))).toThrow();
    });
  });

  test("origin fallback accepts the canonical domain and refuses the former one", () => {
    withoutEnv(["BDS_ALLOWED_ORIGINS"], () => {
      const from = (origin: string) => request({ host: "internal.example:10000", origin });
      expect(() => validateSameOrigin(from(`https://${CANONICAL}`))).not.toThrow();
      expect(() => validateSameOrigin(from(`https://${FORMER}`))).toThrow();
      expect(() => validateSameOrigin(from(`http://${CANONICAL}`))).toThrow();
    });
  });

  test("domain scan flags former web hosts but exempts email addresses", () => {
    expect(findFormerDomainWebRefs(`<link rel="canonical" href="https://${FORMER}/">`)).toHaveLength(1);
    expect(findFormerDomainWebRefs(`"www.${FORMER}",`)).toHaveLength(1);
    expect(findFormerDomainWebRefs(`mailto:charlesboswell@${FORMER}`)).toHaveLength(0);
    expect(findFormerDomainWebRefs(`email contact@${FORMER}.`)).toHaveLength(0);
    expect(findFormerDomainWebRefs(`https://${CANONICAL}/media`)).toHaveLength(0);
  });
});

describe("website product manifest", () => {
  const baseProduct: WebsiteProductManifestV1 = {
    schema: "WebsiteProductManifest.v1",
    slug: "authorforge",
    name: "AuthorForge",
    status: "live",
    visibility: "public",
    version: "1.0.0",
    summary: "Local-first authoring operating system.",
    source: {
      provider: "github",
      repoOwner: "Boswecw",
      repoName: "Author-Forge",
      commitSha: "abc123",
    },
    links: {
      launchUrl: "https://authorforge.onrender.com",
    },
    access: {
      requiresLogin: false,
      requiresEntitlement: false,
      publicListing: true,
    },
    timestamps: {
      goLiveAt: "2026-06-15T09:30:00-04:00",
      goLiveTimezone: "America/New_York",
      updatedAt: "2026-06-15T09:20:00-04:00",
    },
  };

  test("filters public listings by goLiveAt and access flags", () => {
    expect(
      isPubliclyVisibleProduct(baseProduct, new Date("2026-06-15T13:29:59.000Z"))
    ).toBe(false);
    expect(
      isPubliclyVisibleProduct(baseProduct, new Date("2026-06-15T13:30:00.000Z"))
    ).toBe(true);
    expect(
      isPubliclyVisibleProduct(
        { ...baseProduct, access: { ...baseProduct.access, publicListing: false } },
        new Date("2026-06-15T13:30:00.000Z")
      )
    ).toBe(false);
  });

  test("uses safe product links and falls back when launch URLs are invalid", () => {
    expect(safePublicHref("javascript:alert(1)")).toBeUndefined();
    expect(safePublicHref("//evil.example/path")).toBeUndefined();
    expect(safePublicHref("/authorforge.html")).toBe("/authorforge.html");
    expect(primaryProductHref({ ...baseProduct, links: { launchUrl: "not a url" } })).toBe(
      "/products.html"
    );
  });
});

describe("intake contact payload", () => {
  const valid = {
    name: "Ada Lovelace",
    email: "ada@example.com",
    reason: "General support",
    message: "Hello from the HUD.",
    source_page: "hud",
  };

  test("accepts the hud source page", () => {
    const payload = validateContactPayload({ ...valid });
    expect(payload.source_page).toBe("hud");
    expect(payload.email).toBe("ada@example.com");
  });

  test("still accepts the contact page source", () => {
    expect(validateContactPayload({ ...valid, source_page: "contact.html" }).source_page).toBe(
      "contact.html"
    );
  });

  test("rejects unlisted source pages and unknown reasons", () => {
    expect(() => validateContactPayload({ ...valid, source_page: "evil.html" })).toThrow();
    expect(() => validateContactPayload({ ...valid, reason: "Arbitrary" })).toThrow();
  });

  test("rejects unknown fields", () => {
    expect(() => validateContactPayload({ ...valid, role: "admin" })).toThrow();
  });

  test("accepts a media inquiry from the Media Center (BDS-WEB-PR-v0.1 CP3)", () => {
    const payload = validateContactPayload({
      ...valid,
      reason: "Media / press inquiry",
      source_page: "media.html",
      message: "Outlet: Example Times\nDeadline: Friday\n\nInterview request.",
    });
    expect(payload.reason).toBe("Media / press inquiry");
    expect(payload.source_page).toBe("media.html");
  });

  test("structured media fields cannot travel as their own keys", () => {
    for (const key of ["outlet", "topic", "format", "deadline"]) {
      expect(() =>
        validateContactPayload({ ...valid, reason: "Media / press inquiry", source_page: "media.html", [key]: "x" })
      ).toThrow();
    }
    expect(() => validateContactPayload({ ...valid, reason: "Press", source_page: "media.html" })).toThrow();
  });
});

describe("press assets (BDS-WEB-PR-v0.1 CP3)", () => {
  const repo = join(import.meta.dir, "..");
  // Every file under src/assets/media is published. Adding one is a deliberate,
  // reviewed change to this list.
  const APPROVED = [
    "authorforge/authorforge-artwork-1024.webp",
    "bds/bds-seal-500.webp",
    "bds/bds-seal-thumb-320.webp",
    "bds/bds-wordmark-navy-2400.png",
    "bds/bds-wordmark-navy.svg",
    "bds/bds-wordmark-white-2400.png",
    "bds/bds-wordmark-white.svg",
    "founder/charles-boswell-portrait-2189x2468.webp",
    "founder/charles-boswell-portrait-thumb-320.webp",
  ];

  test("the media asset tree holds only approved files", () => {
    const present = readdirSync(join(repo, "src/assets/media"), { recursive: true })
      .map(String)
      .filter((path) => !statSync(join(repo, "src/assets/media", path)).isDirectory())
      .sort();
    expect(present).toEqual(APPROVED);
  });

  test("approved assets are served and traversal out of the tree is refused", () => {
    for (const asset of APPROVED) {
      expect(resolvePublicFile(root, `/src/assets/media/${asset}`).relativePath).toBe(`src/assets/media/${asset}`);
    }
    expect(() => resolvePublicFile(root, "/src/assets/media/../../docs/plans/x.md")).toThrow();
    expect(() => resolvePublicFile(root, "/src/assets/media/")).toThrow();
  });

  test("every Media Center download and image points at an existing approved file", () => {
    const html = readFileSync(join(repo, "media.html"), "utf8");
    const downloads = [...html.matchAll(/href="\/src\/assets\/media\/([^"]+)" download/g)].map((m) => m[1]);
    expect(downloads.sort()).toEqual(APPROVED.filter((path) => !path.includes("-thumb-")));
    for (const [, src] of html.matchAll(/<img src="\/(src\/assets\/[^"]+)"/g)) {
      expect(statSync(join(repo, src)).isFile(), src).toBe(true);
    }
  });

  test("the media form posts the media reason and source through the intake lane", () => {
    const html = readFileSync(join(repo, "media.html"), "utf8");
    expect(html).toContain('<input type="hidden" name="reason" value="Media / press inquiry">');
    expect(html).toContain('<input type="hidden" name="source_page" value="media.html">');
    expect(html).toMatch(/<script type="module" src="\/v\/[0-9a-f]{12}\/src\/js\/contact-form\.js"><\/script>/);
  });
});

describe("versioned asset stamps (KI-BDS-20261102-001)", () => {
  const repo = join(import.meta.dir, "..");
  test("every page and the /apps renderer carry the current asset version", () => {
    const version = computeAssetVersion(repo);
    for (const file of stampedFiles(repo)) {
      const text = readFileSync(file, "utf8");
      expect(stampAssetRefs(text, version) === text, file).toBe(true);
      // No unversioned script or style reference survives.
      expect(text, file).not.toMatch(/(?:href|src)="(?:\.\.\/|\/)?src\/(?:js|styles)\//);
    }
  });

  test("stamping rewrites every reference form to the absolute versioned form", () => {
    const v = "abcdefabcdef";
    expect(stampAssetRefs('<link href="src/styles/a.css">', v)).toBe('<link href="/v/abcdefabcdef/src/styles/a.css">');
    expect(stampAssetRefs('<link href="../src/styles/a.css">', v)).toBe('<link href="/v/abcdefabcdef/src/styles/a.css">');
    expect(stampAssetRefs('<script src="/src/js/a.js">', v)).toBe('<script src="/v/abcdefabcdef/src/js/a.js">');
    expect(stampAssetRefs('<script src="/v/000000000000/src/js/a.js">', v)).toBe('<script src="/v/abcdefabcdef/src/js/a.js">');
    expect(stampAssetRefs('<img src="/src/assets/a.webp">', v)).toBe('<img src="/src/assets/a.webp">');
  });
});

describe("sales launch switch: under-construction page", () => {
  const repo = join(import.meta.dir, "..");
  const SALES = [
    "/store.html", "/pricing.html", "/products.html",
    "/authorforge.html", "/authorforge-founder.html", "/authorforge-cost-comparison.html",
    "/apps", "/apps/", "/apps/authorforge",
    "/login.html", "/account.html", "/account/closed.html", "/account/suspended.html",
    "/checkout/success.html", "/checkout/cancel.html",
  ];
  const OPEN = [
    "/", "/index.html", "/about.html", "/founder.html", "/services.html", "/forge.html",
    "/meet-smith.html", "/architecture.html", "/security.html", "/contact.html",
    "/media", "/media/", "/media.html", "/white-papers/", "/legal/terms.html", "/legal/refund.html",
    "/lexington.html",
    "/robots.txt", "/sitemap.xml", "/.well-known/security.txt", "/src/js/site.js",
  ];

  test("sales stay closed until the operator opens them", () => {
    expect(SALES_OPEN).toBe(false);
  });

  test("every app-sales page, the /apps catalog, and the customer pages get the placeholder", () => {
    for (const path of SALES) {
      expect(isSalesPath(repo, path), path).toBe(true);
      expect(isUnderConstruction(repo, path), path).toBe(true);
    }
  });

  test("the rest of the site stays open", () => {
    for (const path of OPEN) {
      expect(isUnderConstruction(repo, path), path).toBe(false);
    }
    expect(isUnderConstruction(repo, "/server/forge.ts")).toBe(false);
    expect(isUnderConstruction(repo, "/apps-not-a-route")).toBe(false);
  });

  test("every listed sales file exists, and the placeholder itself is not routable", () => {
    for (const file of SALES_FILES) {
      expect(statSync(join(repo, file)).isFile(), file).toBe(true);
    }
    expect(() => resolvePublicFile(root, `/${UNDER_CONSTRUCTION_PAGE}`)).toThrow();
  });

  test("the placeholder is noindex, uses absolute links, and links no sales page", () => {
    const html = readFileSync(join(repo, UNDER_CONSTRUCTION_PAGE), "utf8");
    expect(html).toContain('<meta name="robots" content="noindex">');
    // Served at nested paths such as /account/closed.html, so every link is absolute.
    for (const [, href] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      expect(href.startsWith("/") || href.startsWith("https://") || href.startsWith("#"), href).toBe(true);
      expect(isSalesPath(repo, href.split("#")[0] || "/"), href).toBe(false);
    }
  });
});

describe("hud message payload", () => {
  test("accepts a bounded message and trims it", () => {
    expect(validateMessage({ message: "  hello there  " })).toEqual({ message: "hello there" });
  });

  test("allows newlines but rejects other control characters", () => {
    expect(validateMessage({ message: "line one\nline two" }).message).toBe("line one\nline two");
    expect(() => validateMessage({ message: "badbell" })).toThrow();
  });

  test("rejects empty, oversized, non-string, and unknown fields", () => {
    expect(() => validateMessage({ message: "   " })).toThrow();
    expect(() => validateMessage({ message: "x".repeat(5001) })).toThrow();
    expect(() => validateMessage({ message: 42 })).toThrow();
    expect(() => validateMessage({ message: "ok", author: "operator" })).toThrow();
  });
});

describe("discovery: sitemap, robots, structured data (BDS-WEB-PR-v0.1 CP4)", () => {
  const repo = join(import.meta.dir, "..");
  const CANONICAL = "https://bds-digitalsolutions.com";
  const read = (path: string) => readFileSync(join(repo, path), "utf8");
  const sitemapUrls = () => [...read("sitemap.xml").matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

  test("robots.txt and sitemap.xml are published by the explicit route map", () => {
    expect(resolvePublicFile(root, "/robots.txt").relativePath).toBe("robots.txt");
    expect(resolvePublicFile(root, "/sitemap.xml").relativePath).toBe("sitemap.xml");
    expect(resolvePublicFile(root, "/sitemap.xml").contentType).toBe("application/xml; charset=utf-8");
  });

  test("the sitemap lists exactly the canonical URL of every indexable page, plus /apps once sales open", () => {
    // While SALES_OPEN is false the sales pages serve the under-construction
    // page (server/launch.ts), so they are not listed.
    const expected = readdirSync(repo, { recursive: true })
      .map(String)
      .filter((path) => path.endsWith(".html") && !/^(node_modules|out|dist|docs|doc)\//.test(path))
      .filter((path) => SALES_OPEN || !SALES_FILES.has(path))
      .map((path) => read(path))
      .filter((html) => !html.includes('name="robots" content="noindex"'))
      .map((html) => html.match(/<link rel="canonical" href="([^"]+)"/)?.[1])
      .filter((url): url is string => Boolean(url));
    const apps = SALES_OPEN ? [`${CANONICAL}/apps`] : [];
    expect(sitemapUrls().sort()).toEqual([...expected, ...apps].sort());
  });

  test("every sitemap URL uses the canonical host and no customer surface is listed", () => {
    for (const url of sitemapUrls()) {
      expect(url.startsWith(`${CANONICAL}/`), url).toBe(true);
      expect(url).not.toMatch(/\/(login|account|checkout)/);
    }
  });

  test("robots.txt keeps the customer exclusions and points at the sitemap", () => {
    const robots = read("robots.txt");
    for (const path of ["/login.html", "/account.html", "/account/", "/checkout/"]) {
      expect(robots).toContain(`Disallow: ${path}`);
    }
    expect(robots).toContain(`Sitemap: ${CANONICAL}/sitemap.xml`);
  });

  test("Media Center JSON-LD parses and carries only stable public facts", () => {
    const html = read("media.html");
    const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    expect(blocks).toHaveLength(1);
    const data = JSON.parse(blocks[0][1]);
    expect(Object.keys(data).sort()).toEqual(
      ["@context", "@id", "@type", "address", "alternateName", "email", "founder", "logo", "name", "url"].sort()
    );
    expect(Object.keys(data.founder).sort()).toEqual(["@id", "@type", "jobTitle", "name", "url"]);
    for (const url of [data.url, data.logo, data.founder.url, data["@id"], data.founder["@id"]]) {
      expect(url.startsWith(`${CANONICAL}/`), url).toBe(true);
    }
    expect(statSync(join(repo, new URL(data.logo).pathname)).isFile()).toBe(true);
  });
});
