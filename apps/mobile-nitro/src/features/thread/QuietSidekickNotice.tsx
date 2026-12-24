import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  QUIET_SIDEKICK_RETRY_PROMPT,
  resolveQuietSidekick,
  type ThreadSubagentOverviewRow,
} from "@t3tools/client-runtime/state/thread-subagents";
import { AuthOrchestrationOperateScope, type EnvironmentId, MessageId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { threadEnvironment } from "../../state/threads.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { showAlert } from "../../ui/uikit.ts";

/** apps/mobile's QuietSidekickNotice. */
export function QuietSidekickNotice(props: {
  readonly environmentId: EnvironmentId;
  readonly row: ThreadSubagentOverviewRow;
}) {
  const m = useMessages();
  const theme = useTheme();
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const quiet = resolveQuietSidekick(props.row);
  if (quiet === null) return null;
  const time = DateTime.toDateUtc(quiet.since).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  const retry = async () => {
    const result = await runAtomCommand(appAtomRegistry, threadEnvironment.startTurn, {
      environmentId: props.environmentId,
      input: {
        threadId: quiet.target.id,
        runtimeMode: quiet.target.runtimeMode,
        interactionMode: quiet.target.interactionMode,
        dispatchMode: "restart",
        message: {
          messageId: MessageId.make(randomUUID()),
          role: "user",
          text: QUIET_SIDEKICK_RETRY_PROMPT,
          attachments: [],
        },
      },
    });
    if (result._tag === "Failure") void showAlert(mNow(msg("Could not retry agent")), "");
  };
  return (
    <View layout={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
      <Text fontSize={13} color={theme.muted}>
        {m(msg`No activity since ${{ time }}`)}
      </Text>
      {canOperate ? (
        <Pressable onPress={() => void retry()}>
          <Text fontSize={13} fontWeight="medium" color={theme.foreground}>
            {m(msg("Retry"))}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
