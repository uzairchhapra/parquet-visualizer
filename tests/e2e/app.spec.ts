import { test, expect, type Page } from "@playwright/test";
import { PACKAGE_VERSION } from "@duckdb/duckdb-wasm";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "url";
import path from "path";

const FIXTURE_DIR = fileURLToPath(new URL("../fixtures/", import.meta.url));
const FIXTURE = path.join(FIXTURE_DIR, "weather.parquet");
const REPLACEMENT_FIXTURE = path.join(FIXTURE_DIR, "replacement.parquet");
const require = createRequire(import.meta.url);

test.beforeEach(async ({ context }) => {
  // Run the real DuckDB worker and WASM from the locked npm package.
  await context.route(
    `https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@${PACKAGE_VERSION}/dist/duckdb-*`,
    (route) => {
      const filename = path.posix.basename(new URL(route.request().url()).pathname);
      return route.fulfill({
        path: require.resolve(`@duckdb/duckdb-wasm/dist/${filename}`),
        headers: { "access-control-allow-origin": "*" },
      });
    }
  );
  await context.route("https://fonts.googleapis.com/**", (route) =>
    route.fulfill({ contentType: "text/css", body: "" })
  );
});

// Helper: wait for DuckDB to be ready, then upload the fixture file.
// DuckDB init is complete when the file input is no longer disabled.
async function loadFile(page: Page, fixturePath = FIXTURE) {
  const input = page.locator('input[type="file"][accept=".parquet"]');
  // Wait for the input to become enabled (DuckDB initialized)
  await expect(input).toBeEnabled({ timeout: 30_000 });
  await input.setInputFiles(fixturePath);
  // Wait for the tab bar to appear (file loaded successfully)
  await expect(page.getByRole("tab", { name: "Preview" })).toBeVisible({
    timeout: 30_000,
  });
  // Wait for at least one data row to render in the grid
  await expect(page.locator(".MuiDataGrid-row").first()).toBeVisible({
    timeout: 20_000,
  });
}

async function resetFile(page: Page) {
  await page.locator(".MuiChip-deleteIcon").click();
  await expect(page.getByText(/drop your .parquet file here/i)).toBeVisible();
}

// ─────────────────────────────────────────────
// 1. Landing page
// ─────────────────────────────────────────────
test.describe("landing page", () => {
  test("shows app name and dropzone", async ({ page }) => {
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: /parquet visualizer/i }).first()
    ).toBeVisible();
    await expect(
      page.getByText(/drop your .parquet file here/i)
    ).toBeVisible();
  });

  test("shows privacy badges", async ({ page }) => {
    await page.goto("/");
    // Use exact: true to avoid matching partial text in other elements
    await expect(page.getByText("Never uploaded", { exact: true })).toBeVisible();
    await expect(page.getByText("No server", { exact: true })).toBeVisible();
    await expect(page.getByText("No tracking", { exact: true })).toBeVisible();
    await expect(page.getByText("Runs in-browser", { exact: true })).toBeVisible();
  });

  test("has no console errors on load", async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await page.goto("/");
    // Wait for DuckDB to fully initialize
    const input = page.locator('input[type="file"][accept=".parquet"]');
    await expect(input).toBeEnabled({ timeout: 30_000 });
    expect(errors).toHaveLength(0);
  });
});

// ─────────────────────────────────────────────
// 2. File loading
// ─────────────────────────────────────────────
test.describe("file loading", () => {
  test("loads weather.parquet and shows all tabs", async ({ page }) => {
    await page.goto("/");
    await loadFile(page);
    await expect(page.getByRole("tab", { name: "Schema" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Profile" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Query" })).toBeVisible();
  });

  test("shows file name chip in app bar", async ({ page }) => {
    await page.goto("/");
    await loadFile(page);
    await expect(page.getByText(/weather\.parquet/)).toBeVisible();
  });

  test("reset button returns to landing page", async ({ page }) => {
    await page.goto("/");
    await loadFile(page);
    await resetFile(page);
  });

  test("shows the replacement file's data after resetting without a refresh", async ({ page }) => {
    await page.goto("/");
    await loadFile(page);
    await expect(page.getByRole("columnheader", { name: "MinTemp" })).toBeVisible();

    await resetFile(page);
    await loadFile(page, REPLACEMENT_FIXTURE);

    await expect(page.getByText(/replacement\.parquet/)).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "reload_marker" })).toBeVisible();
    await expect(page.getByRole("gridcell", { name: "second upload" })).toBeVisible();
  });

  test("releases the previous file buffer after loading a replacement", async ({ page }) => {
    await page.goto("/");
    await loadFile(page);
    await resetFile(page);
    await loadFile(page, REPLACEMENT_FIXTURE);

    await page.getByRole("tab", { name: "Query" }).click();
    await page.locator("textarea").first().fill(
      "SELECT * FROM read_parquet('/data_1.parquet') LIMIT 1;"
    );
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(page.getByText(/no files found.*\/data_1\.parquet/i)).toBeVisible();
  });

  test("loads a valid file after rejecting an invalid replacement", async ({ page }) => {
    await page.goto("/");
    await loadFile(page);
    await resetFile(page);

    const input = page.locator('input[type="file"][accept=".parquet"]');
    await expect(input).toBeEnabled();
    await input.setInputFiles({
      name: "invalid.parquet",
      mimeType: "application/octet-stream",
      buffer: Buffer.from("This is not a Parquet file."),
    });
    await expect(page.getByRole("alert")).toContainText(/parquet/i);

    await loadFile(page, REPLACEMENT_FIXTURE);
    await expect(page.getByRole("gridcell", { name: "second upload" })).toBeVisible();

    await page.getByRole("tab", { name: "Query" }).click();
    await page.locator("textarea").first().fill(
      "SELECT * FROM read_parquet('/data_2.parquet') LIMIT 1;"
    );
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(page.getByText(/no files found.*\/data_2\.parquet/i)).toBeVisible();
  });
});

// ─────────────────────────────────────────────
// 3. Preview tab
// ─────────────────────────────────────────────
test.describe("preview tab", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await loadFile(page);
  });

  test("shows weather column headers", async ({ page }) => {
    await expect(
      page.getByRole("columnheader", { name: "MinTemp" })
    ).toBeVisible();
    await expect(
      page.getByRole("columnheader", { name: "MaxTemp" })
    ).toBeVisible();
  });

  test("shows multiple rows of data", async ({ page }) => {
    const rows = page.locator(".MuiDataGrid-row");
    expect(await rows.count()).toBeGreaterThan(5);
  });

  test("shows row and column count summary", async ({ page }) => {
    // PreviewTab renders "{N} of {total} rows · {cols} of {total} cols"
    await expect(page.getByText(/\d+ of \d+ rows/i)).toBeVisible();
  });

  test("toggles a preview column", async ({ page }) => {
    const column = page.getByRole("columnheader", { name: "MinTemp" });
    const filter = page.getByRole("button", { name: "MinTemp", exact: true });

    await expect(column).toBeVisible();
    await filter.click();
    await expect(column).toHaveCount(0);
    await filter.click();
    await expect(column).toBeVisible();
  });
});

// ─────────────────────────────────────────────
// 4. Schema tab
// ─────────────────────────────────────────────
test.describe("schema tab", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await loadFile(page);
    await page.getByRole("tab", { name: "Schema" }).click();
  });

  test("lists weather columns", async ({ page }) => {
    await expect(page.getByText("MinTemp")).toBeVisible();
    await expect(page.getByText("MaxTemp")).toBeVisible();
    await expect(page.getByText("Rainfall")).toBeVisible();
  });

  test("shows data types", async ({ page }) => {
    // DuckDB maps float columns to DOUBLE
    await expect(page.getByText(/double|float|decimal/i).first()).toBeVisible();
  });
});

// ─────────────────────────────────────────────
// 5. Profile tab
// ─────────────────────────────────────────────
test("profiles the columns in the Parquet file", async ({ page }) => {
  await page.goto("/");
  await loadFile(page);
  await page.getByRole("tab", { name: "Profile" }).click();

  await expect(page.getByText(/total rows: [\d,]+/i)).toBeVisible();
  await expect(page.getByText("MinTemp", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("cell", { name: "Min", exact: true }).first()
  ).toBeVisible();
});

// ─────────────────────────────────────────────
// 6. Query tab
// ─────────────────────────────────────────────
test.describe("query tab", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await loadFile(page);
    await page.getByRole("tab", { name: "Query" }).click();
  });

  test("runs COUNT(*) and shows result", async ({ page }) => {
    const editor = page.locator("textarea").first();
    await editor.fill("SELECT COUNT(*) AS total FROM data;");
    await page.getByRole("button", { name: /run/i }).click();
    await expect(page.getByText(/1 row returned/i)).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      page.getByRole("columnheader", { name: "total" })
    ).toBeVisible();
  });

  test("runs group-by query and shows results", async ({ page }) => {
    const editor = page.locator("textarea").first();
    await editor.fill(
      'SELECT "RainToday", COUNT(*) AS cnt FROM data GROUP BY "RainToday" ORDER BY cnt DESC;'
    );
    await page.getByRole("button", { name: /run/i }).click();
    await expect(page.getByText(/rows? returned/i)).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      page.getByRole("columnheader", { name: "RainToday" })
    ).toBeVisible();
  });

  test("shows error message for invalid SQL", async ({ page }) => {
    const editor = page.locator("textarea").first();
    await editor.fill("SELECT not_a_column FROM data;");
    await page.getByRole("button", { name: /run/i }).click();
    // QueryTab renders errors in a red Paper — use .first() since query history also matches
    await expect(
      page.locator(".MuiPaper-root").filter({ hasText: /not_a_column/i }).first()
    ).toBeVisible({ timeout: 15_000 });
  });

  test("Ctrl+Enter runs query", async ({ page }) => {
    const editor = page.locator("textarea").first();
    await editor.fill("SELECT 42 AS answer;");
    await editor.press("Control+Enter");
    await expect(page.getByText(/1 row returned/i)).toBeVisible({
      timeout: 15_000,
    });
  });

  test("exports the query result as CSV", async ({ page }) => {
    await page.locator("textarea").first().fill("SELECT 42 AS answer;");
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(
      page.getByRole("gridcell", { name: "42", exact: true })
    ).toBeVisible();

    await page.getByRole("button", { name: "Export", exact: true }).click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("menuitem", { name: "Export as CSV" }).click(),
    ]);

    expect(download.suggestedFilename()).toBe("query-result.csv");
    expect(await readFile(await download.path(), "utf8")).toBe("answer\r\n42");
  });
});

test.describe("compression support", () => {
  const codecs = ["brotli", "gzip", "lz4", "snappy", "uncompressed", "zstd"];

  for (const codec of codecs) {
    test(`loads weather_${codec}.parquet`, async ({ page }) => {
      await page.goto("/");
      await loadFile(page, path.join(FIXTURE_DIR, `weather_${codec}.parquet`));
      await expect(page.getByText(/\d+ of \d+ rows/i)).toBeVisible();
      await expect(
        page.getByRole("columnheader", { name: "MinTemp" })
      ).toBeVisible();
    });
  }
});
