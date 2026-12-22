/**
 * Where the permissions chip shows, whether the mode block overflows, and which control answers
 * the composer.mode shortcut. The model picker's footer always holds Permissions, so the chip
 * only shows while the mode differs from the default. The rule: composer.mode has one target.
 */
export function resolveComposerControlsOwnership(input: {
  /** Permissions hide while the mode is the default, or while the new-thread strip names it. */
  readonly matchesDefault: boolean;
  readonly planModeUiEnabled: boolean;
  readonly collapsed: boolean;
  /** How many trailing blocks the width measurement moved into the overflow menu. */
  readonly measuredHiddenBlockCount: number;
  /** Per-thread computer use toggle when enabled for the environment. */
  readonly hasComputerUse?: boolean;
  /** Par3's sidekick control, the last block, so it overflows first. */
  readonly hasSidekick?: boolean;
}) {
  const accessDisplay = input.matchesDefault
    ? ("hidden" as const)
    : input.collapsed
      ? ("icon" as const)
      : ("label" as const);
  const showModeBlock = accessDisplay !== "hidden" || input.planModeUiEnabled;
  const blockIds = [
    ...(showModeBlock ? ["mode" as const] : []),
    ...(input.hasComputerUse ? ["computer-use" as const] : []),
    ...(input.hasSidekick ? ["sidekick" as const] : []),
  ];
  const hiddenBlockIds = blockIds.slice(
    blockIds.length - Math.min(input.measuredHiddenBlockCount, blockIds.length),
  );
  const modeHidden = hiddenBlockIds.includes("mode");
  // An overflowed chip needs a home for Permissions only when the Plan toggle is not there to fill
  // the overflow menu; otherwise Permissions stay in the model picker.
  const overflowShowsPermissions =
    modeHidden && accessDisplay !== "hidden" && !input.planModeUiEnabled;
  return {
    accessDisplay,
    showModeBlock,
    hiddenBlockCount: hiddenBlockIds.length,
    hiddenBlockIds,
    modeHidden,
    computerUseHidden: hiddenBlockIds.includes("computer-use"),
    sidekickHidden: hiddenBlockIds.includes("sidekick"),
    overflowShowsPermissions,
    /** Without a visible chip or an overflow menu holding it, the model picker answers composer.mode. */
    pickerOwnsModeShortcut: !overflowShowsPermissions && (accessDisplay === "hidden" || modeHidden),
  };
}
