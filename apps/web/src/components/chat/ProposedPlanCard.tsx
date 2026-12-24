import { useEnvironmentScope } from "../../state/session";
import { proposedPlanTitle, stripDisplayedPlanMarkdown } from "@t3tools/shared/proposedPlanText";
import { useGT, useMessages } from "gt-react";
import { memo, useState, type ComponentProps } from "react";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { AssistantCitationSource } from "./AssistantCitationSource";
import { findRevealRef } from "./markdownFindContext";
import { buildCollapsedProposedPlanPreviewMarkdown } from "../../proposedPlan";
import { useRightPanelStore } from "../../rightPanelStore";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { textDirection } from "~/textDirection";
import { Badge } from "../ui/badge";
import { cn } from "~/lib/utils";

export const ProposedPlanCard = memo(function ProposedPlanCard({
  planMarkdown,
  planId,
  itemId,
  environmentId,
  threadRef,
  cwd,
  onImplement,
  busy = false,
  findActive = false,
  citationSource,
}: {
  onImplement?: (() => void) | undefined;
  planMarkdown: string;
  planId: string;
  itemId?: string | undefined;
  environmentId: EnvironmentId;
  threadRef?: ScopedThreadRef | undefined;
  cwd: string | undefined;
  busy?: boolean;
  findActive?: boolean;
  citationSource?: Omit<ComponentProps<typeof AssistantCitationSource>, "children">;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [expanded, setExpanded] = useState(false);
  const expandKey =
    citationSource?.request?.citation.messageId === citationSource?.messageId
      ? (citationSource?.request?.key ?? null)
      : null;
  // A row remounted after its jump landed must not reopen a plan the user collapsed.
  const [lastExpandKey, setLastExpandKey] = useState<string | null>(() =>
    citationSource?.request?.activationRef.current.scrolled ? expandKey : null,
  );
  if (expandKey !== lastExpandKey) {
    setLastExpandKey(expandKey);
    if (expandKey !== null) setExpanded(true);
  }
  const revealRef = findRevealRef(() => setExpanded(true));
  const isCollapsed = !expanded;
  const showPreview = isCollapsed && !findActive;
  const title = proposedPlanTitle(planMarkdown) ?? gt`Proposed plan`;
  const displayedPlanMarkdown = stripDisplayedPlanMarkdown(planMarkdown);
  return (
    <div className="rounded-xl border border-border/80 bg-card/70 p-4">
      <div className="flex items-center gap-2">
        <Badge variant="secondary">{gt({ context: "badge, noun" })`Plan`}</Badge>
        <h3
          data-thread-find-text="true"
          className="truncate text-sm font-medium"
          dir={textDirection(title)}
        >
          {title}
        </h3>
      </div>
      <div
        ref={revealRef}
        data-thread-find-text="true"
        data-thread-find-fold={isCollapsed ? "" : undefined}
        className={cn("mt-3", isCollapsed && "max-h-36 overflow-hidden")}
      >
        {showPreview ? (
          <ChatMarkdown
            text={buildCollapsedProposedPlanPreviewMarkdown(
              planMarkdown,
              { maxLines: 4 },
              messages,
            )}
            cwd={cwd}
            environmentId={environmentId}
            threadRef={threadRef}
            isStreaming={false}
            headingLevelOffset={3}
          />
        ) : citationSource ? (
          <AssistantCitationSource {...citationSource}>
            <ChatMarkdown
              text={displayedPlanMarkdown}
              cwd={cwd}
              environmentId={environmentId}
              threadRef={threadRef}
              isStreaming={false}
              headingLevelOffset={3}
            />
          </AssistantCitationSource>
        ) : (
          <ChatMarkdown
            text={displayedPlanMarkdown}
            cwd={cwd}
            environmentId={environmentId}
            threadRef={threadRef}
            isStreaming={false}
            headingLevelOffset={3}
          />
        )}
      </div>
      <div className="mt-3 flex gap-2">
        {canOperate && onImplement ? (
          <Button size="sm" disabled={busy} onClick={onImplement}>
            {gt`Implement`}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          disabled={!threadRef}
          onClick={() => {
            if (threadRef) useRightPanelStore.getState().openPlan(threadRef, planId, itemId);
          }}
        >
          {gt`Open plan`}
        </Button>
      </div>
    </div>
  );
});
