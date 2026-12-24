import { T, useGT } from "gt-react";
import { MonitorIcon } from "lucide-react";
import { memo } from "react";

import { MenuCheckboxItem } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl, ComposerControlIcon } from "./ComposerControl";

export interface ComputerUseControlProps {
  readonly enabled: boolean;
  readonly onToggle: () => void;
}

export function ComputerUseMenuItem(props: ComputerUseControlProps) {
  return (
    <MenuCheckboxItem checked={props.enabled} onCheckedChange={() => props.onToggle()}>
      <MonitorIcon aria-hidden="true" className="size-4 shrink-0" />
      <T>Computer use</T>
    </MenuCheckboxItem>
  );
}

export const ComposerComputerUseControl = memo(function ComposerComputerUseControl(
  props: ComputerUseControlProps & {
    readonly size?: "sm" | "xs";
    readonly hidden?: boolean;
  },
) {
  const gt = useGT();
  const size = props.size ?? "sm";
  const tooltip = props.enabled
    ? gt`Computer use is on for this thread. Click to turn off.`
    : gt`Computer use is off for this thread. Click to turn on.`;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ComposerControl
            size={size}
            className="shrink-0 whitespace-nowrap"
            aria-pressed={props.enabled}
            aria-label={gt`Computer use`}
            aria-description={tooltip}
            disabled={props.hidden}
            onClick={props.onToggle}
          />
        }
      >
        <ComposerControlIcon
          icon={MonitorIcon}
          size={size}
          className={props.enabled ? "text-primary" : undefined}
        />
        <span data-composer-control-label className="max-w-40 truncate">
          {gt`Computer use`}
        </span>
      </TooltipTrigger>
      <TooltipPopup side="top">{tooltip}</TooltipPopup>
    </Tooltip>
  );
});
