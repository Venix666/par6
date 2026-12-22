import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import { foldLatinLowercase } from "@t3tools/shared/path";
import {
  displayedPlanMarkdown,
  proposedPlanReferenceDefinitions,
  planCodeFenceOpenAfterLine,
  proposedPlanTitle,
  proposedPlanTitleMarkdown,
  splitProposedPlanSections,
} from "@t3tools/shared/proposedPlanText";
import {
  collectComposerContextReferences,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "./i18n/messages";

export interface PlanComment {
  id: string;
  sectionId: string;
  sectionTitle: string;
  text: string;
  imageIds: string[];
  quote?: string;
}

export function buildPlanFeedbackPrompt(input: {
  comments: ReadonlyArray<PlanComment>;
  editedMarkdown?: string;
}) {
  const comments = input.comments.map(
    (comment) =>
      `## ${comment.sectionTitle}\n${comment.quote ? `> ${planCommentQuote(comment.quote).replace(/\n/g, "\n> ")}\n\n` : ""}${comment.text.trim()}`,
  );
  return [
    "Please revise the plan using this feedback:",
    ...comments,
    ...(input.editedMarkdown === undefined ? [] : [`## Edited plan\n\n${input.editedMarkdown}`]),
  ].join("\n\n");
}

export function collectReferencedPlanImages(markdown: string) {
  return [
    ...new Set(
      collectComposerContextReferences(markdown)
        .filter((reference) => reference.kind === "image")
        .map((reference) => reference.contextId),
    ),
  ];
}

export function pruneMissingImageReferences(markdown: string, availableIds: ReadonlySet<string>) {
  return replaceComposerContextReferences(markdown, (reference) =>
    reference.kind === "image" && !availableIds.has(reference.contextId) ? "" : reference.source,
  );
}

export function buildCollapsedProposedPlanPreviewMarkdown(
  planMarkdown: string,
  options?: {
    maxLines?: number;
  },
  resolve: MessageResolver = mSource,
): string {
  const maxLines = options?.maxLines ?? 8;
  const { markdown, separatorLine } = displayedPlanMarkdown(planMarkdown);
  const lines = markdown.split(/\r?\n/);
  const previewLines: string[] = [];
  let visibleLineCount = 0;
  let hasMoreContent = false;

  for (const [index, line] of lines.entries()) {
    const isVisibleLine = index !== separatorLine && line.trim().length > 0;
    if (isVisibleLine && visibleLineCount >= maxLines) {
      hasMoreContent = true;
      break;
    }
    previewLines.push(line);
    if (isVisibleLine) {
      visibleLineCount += 1;
    }
  }

  while (previewLines.length > 0 && previewLines.at(-1)?.trim().length === 0) {
    previewLines.pop();
  }

  if (previewLines.length === 0) {
    return proposedPlanTitleMarkdown(planMarkdown) ?? resolve(msg("Plan preview unavailable."));
  }

  if (hasMoreContent) {
    if (previewLines.some((line) => line.includes("```") || line.includes("~~~"))) {
      const closingFence = planCodeFenceOpenAfterLine(markdown, previewLines.length - 1);
      if (closingFence !== null) previewLines.push(closingFence);
    }
    previewLines.push("", "...");
  }

  return previewLines.join("\n");
}

// Leaves room for ".md" and a browser's " (1)" within a 255-byte file name limit.
const MAX_PLAN_FILE_SEGMENT_BYTES = 240;

function truncateUtf8(input: string, maxBytes: number): string {
  let bytes = 0;
  let end = 0;
  for (const char of input) {
    const codePoint = char.codePointAt(0) ?? 0;
    bytes += codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;
    if (bytes > maxBytes) break;
    end += char.length;
  }
  return input.slice(0, end);
}

function sanitizePlanFileSegment(input: string): string {
  const slug = foldLatinLowercase(input)
    .replace(/[`'".,!?()[\]{}\p{Cf}\p{Me}\p{Variation_Selector}]+/gu, "")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
    .replace(/^-+/, "");
  const sanitized = truncateUtf8(slug, MAX_PLAN_FILE_SEGMENT_BYTES).replace(/-+$/, "");
  // Windows reserves device names even when followed by .md.
  if (/^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³])$/.test(sanitized)) return `${sanitized}-plan`;
  return sanitized.length > 0 ? sanitized : "plan";
}

export const PLAN_IMPLEMENTATION_PROMPT_PREFIX = "PLEASE IMPLEMENT THIS PLAN:\n";

export function buildPlanImplementationPrompt(planMarkdown: string): string {
  return `${PLAN_IMPLEMENTATION_PROMPT_PREFIX}${planMarkdown.trim()}`;
}

/** An empty draft implements the plan in build mode; typed text refines it, in plan mode when available. */
export function resolvePlanFollowUpSubmission(input: {
  draftText: string;
  planMarkdown: string;
  planModeAvailable: boolean;
}): {
  text: string;
  interactionMode: "default" | "plan";
  implementsPlan: boolean;
} {
  const trimmedDraftText = input.draftText.trim();
  if (trimmedDraftText.length > 0) {
    return {
      text: trimmedDraftText,
      interactionMode: input.planModeAvailable ? "plan" : "default",
      implementsPlan: false,
    };
  }

  return {
    text: buildPlanImplementationPrompt(input.planMarkdown),
    interactionMode: "default",
    implementsPlan: true,
  };
}

export function buildPlanImplementationThreadTitle(
  planMarkdown: string,
  resolve: MessageResolver = mSource,
): string {
  const title = proposedPlanTitle(planMarkdown);
  if (!title) {
    return resolve(msg("Implement plan"));
  }
  return resolve(msg`Implement ${{ title }}`);
}

export function buildProposedPlanMarkdownFilename(planMarkdown: string): string {
  const title = proposedPlanTitle(planMarkdown);
  return `${sanitizePlanFileSegment(title ?? "plan")}.md`;
}

export function normalizePlanMarkdownForExport(planMarkdown: string): string {
  return `${replaceComposerContextReferences(planMarkdown, (reference) => (reference.kind === "image" ? `[image: ${reference.label}]` : reference.source)).trimEnd()}\n`;
}

export function downloadPlanAsTextFile(filename: string, contents: string): void {
  const blob = new Blob([contents], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}

export function insertPlanImageReferences(
  text: string,
  references: string,
  selection?: { start: number; end: number },
) {
  const start = Math.max(0, Math.min(text.length, selection?.start ?? text.length));
  const end = Math.max(start, Math.min(text.length, selection?.end ?? start));
  return `${text.slice(0, start)}\n\n${references}\n\n${text.slice(end)}`;
}

export function planCommentQuote(markdown: string) {
  // A placeholder rather than nothing, so an image inside a code span doesn't leave an empty `` behind.
  return replaceComposerContextReferences(markdown, () => "[image]")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "[image]")
    .slice(0, 240);
}

export function planSectionsWithDefinitions(markdown: string) {
  const definitions = proposedPlanReferenceDefinitions(markdown);
  return splitProposedPlanSections(markdown).map((section) => ({
    ...section,
    markdown: definitions ? `${section.markdown}\n\n${definitions}` : section.markdown,
  }));
}

export function proposedPlanItemId(projection: ThreadStructure | null, planId: string) {
  return projection?.turnItems.find(
    (item) => item.type === "proposed_plan" && item.planId === planId,
  )?.id;
}
