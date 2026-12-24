import { stripDisplayedPlanMarkdown } from "@t3tools/shared/proposedPlanText";
import {
  buildCollapsedProposedPlanPreviewMarkdown,
  buildPlanFeedbackPrompt,
  buildProposedPlanMarkdownFilename,
  collectReferencedPlanImages,
  insertPlanImageReferences,
  normalizePlanMarkdownForExport,
  planCommentQuote,
  planSectionsWithDefinitions,
  pruneMissingImageReferences,
} from "./proposedPlan";
import { describe, expect, it } from "vite-plus/test";

import { resolvePlanFollowUpSubmission } from "./proposedPlan";

describe("resolvePlanFollowUpSubmission", () => {
  it.each(["", "Consider this "])(
    "keeps context-bearing feedback in plan mode with prose %j",
    (prose) => {
      const draftText = `${prose}[PR #42](t3-context://v1/review-comment/pr-42)`;
      expect(
        resolvePlanFollowUpSubmission({
          draftText,
          planMarkdown: "# Plan",
          planModeAvailable: true,
        }),
      ).toEqual({
        text: draftText,
        interactionMode: "plan",
        implementsPlan: false,
      });
    },
  );
  it("switches to default mode when implementing the ready plan without extra text", () => {
    expect(
      resolvePlanFollowUpSubmission({
        draftText: "   ",
        planMarkdown: "## Ship it\n\n- step 1\n",
        planModeAvailable: true,
      }),
    ).toEqual({
      text: "PLEASE IMPLEMENT THIS PLAN:\n## Ship it\n\n- step 1",
      interactionMode: "default",
      implementsPlan: true,
    });
  });
  it("refines in build mode without completing the plan when plan mode is unavailable", () => {
    expect(
      resolvePlanFollowUpSubmission({
        draftText: "Refine step 2 first",
        planMarkdown: "## Ship it\n\n- step 1\n",
        planModeAvailable: false,
      }),
    ).toEqual({
      text: "Refine step 2 first",
      interactionMode: "default",
      implementsPlan: false,
    });
  });
});

describe("plan feedback", () => {
  it("includes section context, comments, and only an explicitly edited plan", () => {
    const comments = [
      {
        id: "c",
        sectionId: "work-1",
        sectionTitle: "Work",
        quote: "Use the old approach",
        text: "Use the new approach",
        imageIds: [],
      },
    ];
    const prompt = buildPlanFeedbackPrompt({ comments });
    expect(prompt).toContain("## Work\n> Use the old approach\n\nUse the new approach");
    expect(prompt).not.toContain("## Edited plan");
    expect(buildPlanFeedbackPrompt({ comments, editedMarkdown: "# Revised" })).toContain(
      "## Edited plan\n\n# Revised",
    );
  });
  it("collects image ids once and prunes unavailable images without touching paths or other context", () => {
    const markdown =
      "![one](t3-context://v1/image/image_a) ![two](t3-context://v1/image/image_b) ![again](t3-context://v1/image/image_a) ![local](/tmp/screen.png) [file](t3-context://v1/file/file_a)";
    expect(collectReferencedPlanImages(markdown)).toEqual(["image_a", "image_b"]);
    const pruned = pruneMissingImageReferences(markdown, new Set(["image_a"]));
    expect(pruned).not.toContain("image_b");
    expect(pruned).toContain("![local](/tmp/screen.png)");
    expect(pruned).toContain("[file](t3-context://v1/file/file_a)");
  });
});

it("inserts images at a captured cursor or replaces its selection", () => {
  expect(insertPlanImageReferences("before after", "![screen](image)", { start: 7, end: 7 })).toBe(
    "before \n\n![screen](image)\n\nafter",
  );
  expect(insertPlanImageReferences("before replace after", "image", { start: 7, end: 14 })).toBe(
    "before \n\nimage\n\n after",
  );
  expect(insertPlanImageReferences("comment", "image")).toBe("comment\n\nimage\n\n");
});

it("exports internal image references as portable text placeholders", () => {
  expect(
    normalizePlanMarkdownForExport(
      "# Plan\n![screen.png](t3-context://v1/image/image_a)\n![local](/tmp/image.png)\n",
    ),
  ).toBe("# Plan\n[image: screen.png]\n![local](/tmp/image.png)\n");
});
it("removes image references before shortening comment quotes", () => {
  const quote =
    "a".repeat(220) + " ![screenshot](t3-context://v1/image/image_" + "b".repeat(100) + ") end";
  expect(planCommentQuote(quote)).not.toContain("t3-context");
  expect(
    buildPlanFeedbackPrompt({
      comments: [
        {
          id: "c",
          sectionId: "s",
          sectionTitle: "Section",
          text: "Change this",
          imageIds: [],
          quote,
        },
      ],
    }),
  ).not.toContain("![");
});
it("keeps each section and its reference definitions together", () => {
  const sections = planSectionsWithDefinitions(
    '# Plan\nSee [design][ref].\n## Work\nSee [design][ref].\n\n[ref]: https://example.com "Design"',
  );
  expect(sections.map((section) => section.title)).toEqual(["Plan", "Work"]);
  for (const section of sections)
    expect(section.markdown).toContain('[ref]: https://example.com "Design"');
});

describe("buildCollapsedProposedPlanPreviewMarkdown", () => {
  it.each(["node smoke-check.mjs"])(
    "keeps an exact-fit preview with %s in the code example",
    (example) => {
      const body = Array.from({ length: 7 }, (_, index) => `Step ${index + 1}`).join("\n");
      const plan = ["```sh", example, "```", "", "# Release plan", "", body].join("\n");
      const displayed = stripDisplayedPlanMarkdown(plan);
      expect(buildCollapsedProposedPlanPreviewMarkdown(plan, { maxLines: 10 })).toBe(displayed);
      expect(
        buildCollapsedProposedPlanPreviewMarkdown(`${plan}\nAnother step`, { maxLines: 10 }),
      ).toBe(`${displayed}\n\n...`);
    },
  );

  it.each([
    {
      name: "closes an indented code block it cuts through",
      plan: ["- Step", "  ```ts", "  const a = 1;", "  const b = 2;", "  ```", "", "Done."],
      maxLines: 3,
      preview: ["- Step", "  ```ts", "  const a = 1;", "  ```"],
    },
    {
      name: "closes a code block opened on a list marker line at the item's indent",
      plan: ["10. ```sh", "    npm i", "    npm test", "    ```", "11. Next"],
      maxLines: 2,
      preview: ["10. ```sh", "    npm i", "    ```"],
    },
    {
      name: "adds no fence after a closed code block opened on a list marker line",
      plan: ["- ```sh", "  npm i", "  ```", "- Next", "- More"],
      maxLines: 4,
      preview: ["- ```sh", "  npm i", "  ```", "- Next"],
    },
    {
      name: "adds no fence after an unclosed code block that ended with its list item",
      plan: ["- ~~~sh", "  npm i", "- Next", "", "Step 1", "Step 2"],
      maxLines: 4,
      preview: ["- ~~~sh", "  npm i", "- Next", "", "Step 1"],
    },
  ])("$name, so the ellipsis stays outside it", ({ plan, maxLines, preview }) => {
    expect(buildCollapsedProposedPlanPreviewMarkdown(plan.join("\n"), { maxLines })).toBe(
      [...preview, "", "..."].join("\n"),
    );
  });

  it("falls back to the title as authored, since the preview renders Markdown", () => {
    expect(buildCollapsedProposedPlanPreviewMarkdown("# Fix \\*.ts\n")).toBe("Fix \\*.ts");
  });
});

describe("buildProposedPlanMarkdownFilename", () => {
  it.each([
    ["# Café Résumé Plan\n", "cafe-resume-plan.md"],
    ["# 修复登录问题\n", "修复登录问题.md"],
    ["# Исправить вход\n", "исправить-вход.md"],
    ["# Σχέδιο για τον Κόσμος\n", "σχέδιο-για-τον-κόσμος.md"],
  ])("keeps the readable title of %j", (markdown, filename) => {
    expect(buildProposedPlanMarkdownFilename(markdown)).toBe(filename);
  });

  it.each([
    ["# CON\n", "con-plan.md"],
    ["# LPT1\n", "lpt1-plan.md"],
    ["# COM³\n", "com³-plan.md"],
    ["# Console\n", "console.md"],
  ])("avoids Windows device names for %j", (markdown, filename) => {
    expect(buildProposedPlanMarkdownFilename(markdown)).toBe(filename);
  });

  it("keeps long English titles whole", () => {
    const title =
      "Improve login security and account recovery with accessible screens and clear validation messages for everyone";
    expect(buildProposedPlanMarkdownFilename(`# ${title}\n`)).toBe(
      `${title.toLowerCase().replaceAll(" ", "-")}.md`,
    );
  });

  it("caps long titles by UTF-8 bytes without splitting a character", () => {
    const filename = buildProposedPlanMarkdownFilename(`# ${"a".repeat(237)}𠮷b\n`);
    expect(filename).toBe(`${"a".repeat(237)}.md`);
  });
});
