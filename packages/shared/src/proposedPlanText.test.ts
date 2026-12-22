import { expect, it, describe } from "vite-plus/test";
import {
  proposedPlanTitle,
  stripDisplayedPlanMarkdown,
  proposedPlanOutline,
  splitProposedPlanSections,
} from "./proposedPlanText.ts";

describe("proposedPlanTitle", () => {
  it("reads the first markdown heading as the plan title", () => {
    expect(proposedPlanTitle("# Integrate RPC\n\nBody")).toBe("Integrate RPC");
  });

  it("returns null when the plan has no heading", () => {
    expect(proposedPlanTitle("- step 1")).toBeNull();
  });
});
describe("stripDisplayedPlanMarkdown", () => {
  it("drops the leading title heading from displayed plan markdown", () => {
    expect(stripDisplayedPlanMarkdown("# Integrate RPC\n\n## Summary\n\n- step 1\n")).toBe(
      "- step 1",
    );
  });

  it("preserves non-summary headings after dropping the title heading", () => {
    expect(stripDisplayedPlanMarkdown("# Integrate RPC\n\n## Scope\n\n- step 1\n")).toBe(
      "## Scope\n\n- step 1",
    );
  });
});
describe("splitProposedPlanSections", () => {
  it("ignores fenced headings and headings deeper than level three", () => {
    const markdown =
      "# Plan\n```md\n## Example\n````\n~~~~\n# Another example\n~~~~\n#### Detail\n## Work\nDo it";
    const sections = splitProposedPlanSections(markdown);
    expect(sections.map((section) => section.title)).toEqual(["Plan", "Work"]);
    expect(sections.map((section) => section.markdown).join("\n")).toBe(markdown);
  });
  it("gives duplicate headings stable distinct ids", () => {
    expect(proposedPlanOutline("## Work\nA\n## Work\nB")).toEqual([
      { id: "work-1", level: 2, title: "Work" },
      { id: "work-2", level: 2, title: "Work" },
    ]);
  });
  it("keeps a heading-free plan in one section", () => {
    expect(splitProposedPlanSections("Do this\nthen that")).toEqual([
      { id: "plan-1", title: "Plan", level: 0, markdown: "Do this\nthen that" },
    ]);
  });
});
it("keeps list and blockquote fences out of top-level plan sections", () => {
  const markdown =
    "# Plan\n\n- ```md\n  # Sample\n  ```\n\n> ```md\n> ## Quoted\n> ```\n\n## Work\nDo it";
  const sections = splitProposedPlanSections(markdown);
  expect(sections.map((section) => section.title)).toEqual(["Plan", "Work"]);
  expect(sections.map((section) => section.markdown).join("\n")).toBe(markdown);
});
it("does not split on headings in an unfenced list or blockquote", () => {
  expect(
    splitProposedPlanSections("# Plan\n- item\n  ## Nested\n\n> ## Quoted\n\n## Work").map(
      (section) => section.title,
    ),
  ).toEqual(["Plan", "Work"]);
});
it("ends a list fence before the immediately following top-level Work heading", () => {
  expect(
    splitProposedPlanSections("- ```md\n  # Sample\n  ```\n## Work").map(
      (section) => section.title,
    ),
  ).toEqual(["Plan", "Work"]);
});

it("takes the plan title from headings outside code", () => {
  for (const [open, inner, close] of [
    ["```bash", "~~~", "```"],
    ["~~~bash", "```", "~~~"],
    ["````bash", "```", "````"],
    ["```html", "<!--", "```"],
    ["```md", "```\u00a0", "``` \t"],
    ["```md\u2028", "example", "```"],
  ]) {
    const code = `${open}\n# Back up database\n${inner}\n# Still code\n${close}\n`;
    expect(proposedPlanTitle(`${code}\n## Real Plan Title\n`)).toBe("Real Plan Title");
  }
  expect(proposedPlanTitle("```bash\n# Back up database\n")).toBeNull();
  expect(proposedPlanTitle("\t# Back up database\n\n## Real Plan Title")).toBe("Real Plan Title");
});

it("strips the displayed plan title and summary after leading blank lines", () => {
  const markdown = "\r\n# My Plan\r\n\r\n## Summary\r\n\r\nBody text";
  expect(proposedPlanTitle(markdown)).toBe("My Plan");
  expect(stripDisplayedPlanMarkdown(markdown)).toBe("Body text");
  expect(stripDisplayedPlanMarkdown("\n# Plan\n\nSummary\n---\n\nBody")).toBe("Body");
  expect(proposedPlanTitle("# [web][&amp;] Fix\n\nBody")).toBe("[web][&] Fix");
  const bracketedRef = "# [web][&amp;] Fix\n\n[&amp;]: https://example.com";
  expect(proposedPlanTitle(bracketedRef)).toBe("[web][&amp;] Fix");
  expect(stripDisplayedPlanMarkdown(bracketedRef)).toBe("[&amp;]: https://example.com");
});

it("decodes Markdown escapes and character references in the title", () => {
  expect(proposedPlanTitle("# Fix \\*.ts &amp; `a\\*b` in **R&amp;D**")).toBe(
    "Fix *.ts & `a\\*b` in **R&D**",
  );
  expect(proposedPlanTitle("# &#32;")).toBeNull();
});

it("strips every complete HTML comment on a leading line before the title", () => {
  for (const [plan, displayed] of [
    ["<!-- a --> <!-- b -->\n# Title\nBody", "Body"],
    ["<!-- a\nb --><!-- c -->\n# Title\nBody", "Body"],
    ["<!-- a --> <!-- b --> note\n# Title\nBody", "<!-- a --> <!-- b --> note\n\nBody"],
    ["<!-- a --> <!-- b\n# Title\nBody\nA-->B", "<!-- a --> <!-- b\n\nBody\nA-->B"],
  ] as const) {
    expect(stripDisplayedPlanMarkdown(plan)).toBe(displayed);
  }
});
