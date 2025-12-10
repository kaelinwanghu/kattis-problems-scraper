import * as fs from "node:fs";
import * as path from "node:path";
import * as cheerio from "cheerio";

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

const BASE_URL = "https://open.kattis.com";
const INDEX_URL = `${BASE_URL}/problems`;

const OUTPUT_DIR = path.join(__dirname, "..", "processed");
const OUTPUT_FILE = path.join(OUTPUT_DIR, "problems-index.json");

const FIRST_PAGE = 1;
const LAST_PAGE = 58;

function ensureDirExists(dir: string) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function normalizeInlineText(str: string): string {
  return str.replace(/\s+/g, " ").trim();
}

/**
 * Parse a single page of the Kattis problems table.
 * Returns an array of ProblemListEntry.
 */
function parseProblemsFromPage(html: string): ProblemListEntry[] {
  const $ = cheerio.load(html);

  const section = $('section[data-cy="problems-table"]').first();
  if (!section.length) {
    console.warn("Warning: could not find problems-table section on page.");
    return [];
  }

  const rows = section.find("table tbody tr");
  const problems: ProblemListEntry[] = [];

  rows.each((_, row) => {
    const $row = $(row);
    const tds = $row.find("td");
    if (tds.length === 0) return;

    // --- Name / slug / URL from first <td> (index 0) ---
    const nameTd = tds.eq(0);
    const nameLink = nameTd.find("a").first();
    const href = nameLink.attr("href") || "";
    const title = normalizeInlineText(nameLink.text());

    if (!href.startsWith("/problems/")) {
      return;
    }

    const parts = href.split("/").filter(Boolean);
    const slug = parts[1] || "";

    if (!slug) return;

    const url = `${BASE_URL}/problems/${slug}`;

    // --- Fastest from 2nd <td> (index 1) ---
    const fastestRaw = tds.eq(1).text();
    const fastest = fastestRaw ? normalizeInlineText(fastestRaw) : undefined;

    // --- Shortest from 3rd <td> (index 2) ---
    const shortestRaw = tds.eq(2).text();
    const shortest = shortestRaw ? normalizeInlineText(shortestRaw) : undefined;

    // --- Authors from 4th <td> (index 3) ---
    const authorsRaw = tds.eq(3).text();
    const authors = authorsRaw ? normalizeInlineText(authorsRaw) : undefined;

    // --- Full Solves from 5th <td> (index 4) ---
    const fullSolvesRaw = tds.eq(4).text();
    const fullSolves = fullSolvesRaw ? normalizeInlineText(fullSolvesRaw) : undefined;

    // --- Ratio from 6th <td> (index 5) ---
    const ratioRaw = tds.eq(5).text();
    const ratio = ratioRaw ? normalizeInlineText(ratioRaw) : undefined;

    // --- Difficulty from 7th <td> (index 6) ---
    let difficultyValue: string | undefined;
    let difficultyLabel: string | undefined;

    const difficultyTd = tds.eq(6);
    if (difficultyTd && difficultyTd.length) {
      const diffSpan = difficultyTd.find(".difficulty_number").first();
      const diffValRaw = diffSpan.text();
      if (diffValRaw) {
        difficultyValue = normalizeInlineText(diffValRaw);
      }

      const cloned = difficultyTd.clone();
      cloned.find(".difficulty_number").remove();
      const labelRaw = cloned.text();
      if (labelRaw) {
        difficultyLabel = normalizeInlineText(labelRaw);
      }
    }

    // --- Languages from 8th <td> (index 7) ---
    const languagesTd = tds.eq(7);
    const languages: ProblemLanguage[] = [];
    if (languagesTd && languagesTd.length) {
      languagesTd.find("a.bubble").each((_, a) => {
        const $a = $(a);
        const code = normalizeInlineText($a.text());
        const nameAttr = $a.attr("title");
        if (code) {
          languages.push({
            code,
            name: nameAttr ? normalizeInlineText(nameAttr) : undefined,
          });
        }
      });
    }

    problems.push({
      slug,
      url,
      title,
      fastest,
      shortest,
      authors,
      fullSolves,
      ratio,
      difficultyValue,
      difficultyLabel,
      languages,
    });
  });

  return problems;
}

/**
 * Fetch a page (1-based) and return its HTML.
 */
async function fetchPage(page: number): Promise<string> {
  const url = `${INDEX_URL}?page=${page}`;
  console.log(`Fetching page ${page}: ${url}`);
  
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.5',
      'Accept-Encoding': 'gzip, deflate, br',
      'Connection': 'keep-alive',
      'Upgrade-Insecure-Requests': '1',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
      'Cache-Control': 'max-age=0'
    }
  });
  
  if (!res.ok) {
    throw new Error(`Failed to fetch page ${page}: ${res.status} ${res.statusText}`);
  }
  return await res.text();
}

async function main() {
  ensureDirExists(OUTPUT_DIR);

  const allProblems: ProblemListEntry[] = [];

  for (let page = FIRST_PAGE; page <= LAST_PAGE; page++) {
    try {
      const html = await fetchPage(page);
      const problems = parseProblemsFromPage(html);
      console.log(`  Page ${page}: parsed ${problems.length} problems`);
      allProblems.push(...problems);

      await new Promise((resolve) => setTimeout(resolve, 1000));
    } catch (err) {
      console.error(`Error on page ${page}:`, err);
      // Continue on error to get as many pages as possible
    }
  }

  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(allProblems, null, 2), "utf8");
  console.log(`\nWrote ${allProblems.length} problems to ${OUTPUT_FILE}`);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});