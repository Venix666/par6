import {
  QUIET_SIDEKICK_RETRY_PROMPT,
  resolveQuietSidekick,
  type ThreadSubagentOverviewRow,
} from "@t3tools/client-runtime/state/thread-subagents";
import { AuthOrchestrationOperateScope, type EnvironmentId, MessageId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { uuidv4 } from "../../lib/uuid";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

/** Warns that a running sidekick has gone silent, with Retry. Stop stays on the row. */
export function QuietSidekickNotice(props: {
  readonly environmentId: EnvironmentId;
  readonly row: ThreadSubagentOverviewRow;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const startTurn = useAtomCommand(threadEnvironment.startTurn);
  const quiet = resolveQuietSidekick(props.row);
  if (quiet === null) return null;
  const time = DateTime.toDateUtc(quiet.since).toLocaleTimeString(locale, {
    hour: "2-digit",
    minute: "2-digit",
  });
  const retry = async () => {
    const result = await startTurn({
      environmentId: props.environmentId,
      input: {
        threadId: quiet.target.id,
        runtimeMode: quiet.target.runtimeMode,
        interactionMode: quiet.target.interactionMode,
        dispatchMode: "restart",
        message: {
          messageId: MessageId.make(uuidv4()),
          role: "user",
          text: QUIET_SIDEKICK_RETRY_PROMPT,
          attachments: [],
        },
      },
    });
    if (result._tag === "Failure") Dialog.alert(gt`Could not retry agent`);
  };
  return (
    <View className="flex-row items-center gap-3">
      <Text textRole="label" className="shrink text-foreground-muted">
        {gt`No activity since ${{ time }}`}
      </Text>
      {canOperate ? (
        <Pressable accessibilityRole="button" hitSlop={8} onPress={() => void retry()}>
          <Text textRole="label" className="font-t3-medium text-foreground">
            {gt`Retry`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
