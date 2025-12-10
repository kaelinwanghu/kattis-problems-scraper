import * as fs from "node:fs";
import * as path from "node:path";
import * as cheerio from "cheerio";
import type { Element } from "domhandler";

interface ProblemLanguage {
  code: string;
  name?: string;
}

interface ProblemListEntry {
  slug: string;
  url: string;
  title: string;
  fastest?: string;
  shortest?: string;
  authors?: string;
  fullSolves?: string;
  ratio?: string;
  difficultyValue?: string;
  difficultyLabel?: string;
  languages: ProblemLanguage[];
}

interface SampleIO {
  input: string;
  output: string;
}

interface Metadata {
  cpuTimeLimit?: string;
  memoryLimit?: string;
  difficultyValue?: string;
  difficultyLabel?: string;
  authors?: string[];
  source?: string;
  licenseUrl?: string;

  // Extra stuff from the problems index:
  fastest?: string;
  shortest?: string;
  fullSolves?: string;
  ratio?: string;
  languages?: ProblemLanguage[];
}

interface Section {
  text: string;
  html: string;
}

interface ProblemJson {
  URL: string;
  ProblemTitle: string;
  ProblemSlug: string;
  ProblemDescription: string;
  ProblemDescriptionHtml: string;
  InputSection: Section;
  OutputSection: Section;
  SampleIO: SampleIO[];
  MetaData: Metadata;
}

const BASE_URL = "https://open.kattis.com";

function ensureDirExists(dir: string) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * Normalize inline text:
 * - collapse all whitespace to single spaces
 * - trim
 */
function normalizeInlineText(str: string): string {
  return str.replace(/\s+/g, " ").trim();
}

/**
 * Normalize math-ish text for LLMs:
 * - remove LaTeX thin spaces (\,)
 * - convert common LaTeX operators to ASCII
 * - strip outer $...$ inline math delimiters
 * - collapse whitespace
 */
function normalizeMathText(str: string): string {
  let s = str;

  // Common operators
  s = s.replace(/\\leq/g, "<=");
  s = s.replace(/\\geq/g, ">=");
  s = s.replace(/\\neq/g, "!=");
  s = s.replace(/\\times/g, "*");
  s = s.replace(/\\cdot/g, "*");

  // Strip outer inline math markers: $...$
  // Non-greedy match to avoid spanning multiple formulas.
  s = s.replace(/\$(.+?)\$/g, "$1");

  // Normalize whitespace
  s = s.replace(/\s+/g, " ").trim();

  return s;
}

function normalizeHtml(html: string): string {
  return html.replace(/\n\s*/g, "");
}

/**
 * Build a (html, text) pair from a subset of children of .problembody
 * - excludes sample tables
 * - text is math-normalized for LLM consumption
 */
function buildSectionFromElements(
  $: cheerio.CheerioAPI,
  elements: Element[]
): Section {
  const filtered = elements.filter((el) => !$(el).is("table.sample"));

  const html = normalizeHtml(
    filtered
      .map((el) => $.html(el))
      .join("\n")
      .trim()
  );
  const rawText = filtered
    .map((el) => $(el).text())
    .join(" ");

  const text = normalizeMathText(rawText);

  return { html, text };
}

/**
 * Fetch a problem page HTML with browser-like headers.
 */
async function fetchProblemHtml(url: string): Promise<string> {
  console.log(`  Fetching: ${url}`);

  const res = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0",
      Accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.5",
      "Accept-Encoding": "gzip, deflate, br",
      Connection: "keep-alive",
      "Upgrade-Insecure-Requests": "1",
      "Sec-Fetch-Dest": "document",
      "Sec-Fetch-Mode": "navigate",
      "Sec-Fetch-Site": "none",
      "Cache-Control": "max-age=0",
    },
  });

  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: ${res.status} ${res.statusText}`);
  }

  return await res.text();
}

/**
 * Parse a problem HTML into our ProblemJson format, optionally
 * using supplemental info from the index entry.
 */
function parseProblemFromHtml(
  html: string,
  fallbackSlug: string,
  indexEntry?: ProblemListEntry
): ProblemJson {
  const $ = cheerio.load(html);

  // --- slug / route name ---
  const slugAttr = $("#editor-container").attr("data-problem-name");
  const slug =
    (slugAttr ? String(slugAttr).trim() : "") ||
    (indexEntry?.slug ?? fallbackSlug);

  const baseUrl = indexEntry?.url ?? `${BASE_URL}/problems/${slug}`;

  // --- title ---
  const title =
    $("h1.book-page-heading").first().text().trim() ||
    indexEntry?.title ||
    slug;

  // --- problem body ---
  const problemBody = $("div.problembody").first();
  if (!problemBody.length) {
    throw new Error("Could not find .problembody in HTML.");
  }

  // Work with direct children of .problembody to split description/input/output
  const children = problemBody.children().toArray();

  const inputIdx = children.findIndex(
    (el) =>
      $(el).is("h2") &&
      $(el).text().trim().toLowerCase() === "input"
  );

  const outputIdx = children.findIndex(
    (el) =>
      $(el).is("h2") &&
      $(el).text().trim().toLowerCase() === "output"
  );

  // Description: everything before <h2>Input</h2>
  const descElems =
    inputIdx >= 0 ? children.slice(0, inputIdx) : children;
  const descriptionSection = buildSectionFromElements($, descElems);

  // Input: between <h2>Input</h2> and <h2>Output</h2>
  let inputSection: Section = { html: "", text: "" };
  if (inputIdx >= 0) {
    const inputElems = children.slice(
      inputIdx + 1,
      outputIdx >= 0 ? outputIdx : children.length
    );
    inputSection = buildSectionFromElements($, inputElems);
  }

  // Output: after <h2>Output</h2> (excluding sample tables)
  let outputSection: Section = { html: "", text: "" };
  if (outputIdx >= 0) {
    const outputElems = children.slice(outputIdx + 1);
    outputSection = buildSectionFromElements($, outputElems);
  }

  // We still keep a full HTML version of description+input+output without sample tables
  const descClone = problemBody.clone();
  descClone.find("table.sample").remove();
  const descriptionHtml = normalizeHtml((descClone.html() || "").trim());
  const descriptionText = normalizeMathText(descClone.text());

  // --- sample I/O parsing ---
  const samples: SampleIO[] = [];

  problemBody.find("table.sample").each((_, table) => {
    const tableNode = $(table);
    const pres = tableNode.find("pre");
    if (pres.length >= 2) {
      const input = $(pres[0])
        .text()
        .replace(/^\s+|\s+$/g, "");
      const output = $(pres[1])
        .text()
        .replace(/^\s+|\s+$/g, "");
      samples.push({ input, output });
    }
  });

  // --- metadata parsing from the problem page ---
  const metadata: Metadata = {};

  // CPU Time limit
  const cpuTimeLimitRaw = $(".metadata-cpu-card .text-lg")
    .first()
    .text();
  if (cpuTimeLimitRaw) {
    metadata.cpuTimeLimit = normalizeInlineText(cpuTimeLimitRaw);
  }

  // Memory limit
  const memoryLimitRaw = $(".metadata-memmory-card .text-lg")
    .first()
    .text();
  if (memoryLimitRaw) {
    metadata.memoryLimit = normalizeInlineText(memoryLimitRaw);
  }

  // Difficulty (page)
  const difficultyValueRaw = $(".metadata-difficulty-card .difficulty_number")
    .first()
    .text();
  const difficultyLabelRaw = $(".metadata-difficulty-card span.text-lg")
    .first()
    .text();

  if (difficultyValueRaw) {
    metadata.difficultyValue = normalizeInlineText(difficultyValueRaw);
  }
  if (difficultyLabelRaw) {
    metadata.difficultyLabel = normalizeInlineText(difficultyLabelRaw);
  }

  // Authors (page)
  const authorLinks = $('.metadata-license-card a[href^="/problem-authors"]');
  const authors: string[] = [];
  authorLinks.each((_, el) => {
    const name = normalizeInlineText($(el).text());
    if (name) authors.push(name);
  });
  if (authors.length > 0) {
    metadata.authors = authors;
  }

  // Source
  const sourceRaw = $('.metadata-license-card a[href^="/problem-sources"]')
    .first()
    .text();
  if (sourceRaw) {
    metadata.source = normalizeInlineText(sourceRaw);
  }

  // License URL
  const licenseUrl =
    $('.metadata-license-card a[rel="license"]')
      .first()
      .attr("href") || "";
  if (licenseUrl) {
    metadata.licenseUrl = licenseUrl;
  }

  // --- merge in metadata from the index entry, if present ---
  if (indexEntry) {
    // Difficulty: prefer page, but fall back to index
    if (!metadata.difficultyValue && indexEntry.difficultyValue) {
      metadata.difficultyValue = indexEntry.difficultyValue;
    }
    if (!metadata.difficultyLabel && indexEntry.difficultyLabel) {
      metadata.difficultyLabel = indexEntry.difficultyLabel;
    }

    // Extra stats
    if (indexEntry.fastest) {
      metadata.fastest = indexEntry.fastest;
    }
    if (indexEntry.shortest) {
      metadata.shortest = indexEntry.shortest;
    }
    if (indexEntry.fullSolves) {
      metadata.fullSolves = indexEntry.fullSolves;
    }
    if (indexEntry.ratio) {
      metadata.ratio = indexEntry.ratio;
    }
    if (indexEntry.languages && indexEntry.languages.length > 0) {
      metadata.languages = indexEntry.languages;
    }

    // If we somehow didn't get authors from the page, use index string
    if ((!metadata.authors || metadata.authors.length === 0) && indexEntry.authors) {
      const splitAuthors = indexEntry.authors
        .split(/[;,]/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (splitAuthors.length > 0) {
        metadata.authors = splitAuthors;
      }
    }
  }

  const result: ProblemJson = {
    URL: baseUrl,
    ProblemTitle: title,
    ProblemSlug: slug,
    ProblemDescription: descriptionText,
    ProblemDescriptionHtml: descriptionHtml,
    InputSection: inputSection,
    OutputSection: outputSection,
    SampleIO: samples,
    MetaData: metadata,
  };

  return result;
}

async function main() {
  const rawDir = path.join(__dirname, "..", "raw");
  const processedDir = path.join(__dirname, "..", "processed");
  ensureDirExists(rawDir);
  ensureDirExists(processedDir);

  const indexPath = path.join(processedDir, "problems-index.json");
  if (!fs.existsSync(indexPath)) {
    console.error(`Could not find problems index at ${indexPath}`);
    process.exit(1);
  }

  const indexJson = fs.readFileSync(indexPath, "utf8");
  const problems: ProblemListEntry[] = JSON.parse(indexJson);

  console.log(`Loaded ${problems.length} problems from index.`);

  for (let i = 0; i < problems.length; i++) {
    const entry = problems[i];
    const slug = entry.slug;
    const jsonOutPath = path.join(processedDir, `${slug}.json`);

    console.log(`\n[${i + 1}/${problems.length}] Processing "${slug}"`);

    try {
      // 1. Get HTML either from disk or network
      const htmlPath = path.join(rawDir, `${slug}.html`);
      let html: string;

      if (fs.existsSync(htmlPath)) {
        html = fs.readFileSync(htmlPath, "utf8");
      } else {
        html = await fetchProblemHtml(entry.url);
        fs.writeFileSync(htmlPath, html, "utf8");
      }

      // 2. Parse
      const problemJson = parseProblemFromHtml(html, slug, entry);

      // 3. Write JSON
      fs.writeFileSync(jsonOutPath, JSON.stringify(problemJson, null, 2), "utf8");
      console.log(`  Wrote ${jsonOutPath}`);

      // 4. Be nice to the server
      await new Promise((resolve) => setTimeout(resolve, 1000));
    } catch (err) {
      console.error(`  Error processing ${slug}:`, err);
      // continue to next problem
    }
  }

  console.log("\nDone processing all problems.");
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
