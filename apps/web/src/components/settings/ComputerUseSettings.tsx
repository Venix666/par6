import { DEFAULT_COMPUTER_USE_EMERGENCY_STOP_SHORTCUT } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";

import { useComputerUseState } from "~/state/computerUse";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { DraftInput } from "../ui/draft-input";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useScopedSettingsWriteAllowed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

export function ComputerUseSettings() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { scope, environment: selected, connectedEnvironments } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const canConfigure = useScopedSettingsWriteAllowed();
  const enableMixed = useScopedSettingsMixed(["enableComputerUse"]);
  const shortcutMixed = useScopedSettingsMixed(["computerUseEmergencyStopShortcut"]);
  const projectScope = scope.kind === "project" || scope.kind === "checkout";
  const targetEnvironment =
    selected !== null && selected.connection.phase === "connected" && selected.serverConfig !== null
      ? selected
      : (connectedEnvironments[0] ?? null);
  const { state: computerUseState } = useComputerUseState(targetEnvironment?.environmentId ?? null);

  const controlsDisabled = projectScope || !canConfigure || connectedEnvironments.length === 0;
  const masterOff = !enableMixed && !settings.enableComputerUse;
  const shortcutValue = shortcutMixed ? "" : settings.computerUseEmergencyStopShortcut;
  const shortcutDirty =
    shortcutMixed ||
    settings.computerUseEmergencyStopShortcut !== DEFAULT_COMPUTER_USE_EMERGENCY_STOP_SHORTCUT;

  return (
    <SettingsSection id="computer-use-settings" title={gt`Computer use`}>
      {computerUseState?.supported === false ? (
        <div className="px-3 pt-3 sm:px-4">
          <Alert variant="warning" size="compact">
            <AlertTitle>
              <T>Computer use is not available on this host</T>
            </AlertTitle>
            <AlertDescription>
              {computerUseState.unsupportedReason ??
                gt`This environment does not support host computer control.`}
            </AlertDescription>
          </Alert>
        </div>
      ) : null}
      {computerUseState?.build !== undefined ? (
        <p className="px-3 pt-3 text-xs text-muted-foreground sm:px-4">
          <T>
            Computer use build: <Var>{computerUseState.build}</Var>
          </T>
        </p>
      ) : null}
      <SettingsRow
        {...searchableSetting("computer-use")}
        serverScoped
        settingKeys={["enableComputerUse"]}
        description={gt`Allow agents to see the screen and control mouse, keyboard, and apps. Control also requires turning it on per thread, and agents must ask for your approval before first control and each new app.`}
        control={
          <ScopedSwitch
            settingKeys={["enableComputerUse"]}
            checked={settings.enableComputerUse}
            disabled={controlsDisabled}
            aria-label={gt`Computer use`}
            onCheckedChange={(checked) => updateSettings({ enableComputerUse: Boolean(checked) })}
          />
        }
      />
      <SettingsRow
        {...searchableSetting("computer-use-sidekick")}
        serverScoped
        settingKeys={["allowSidekickComputerUse"]}
        description={gt`Allow delegated child threads and sidekicks to use computer control. They remain denied unless explicitly enabled here.`}
        control={
          <ScopedSwitch
            settingKeys={["allowSidekickComputerUse"]}
            checked={settings.allowSidekickComputerUse}
            disabled={controlsDisabled || masterOff}
            aria-label={gt`Allow sidekicks to use computer control`}
            onCheckedChange={(checked) =>
              updateSettings({ allowSidekickComputerUse: Boolean(checked) })
            }
          />
        }
      />
      <SettingsRow
        {...searchableSetting("computer-use-emergency-stop")}
        serverScoped
        settingKeys={["computerUseEmergencyStopShortcut"]}
        description={
          <T>
            Global shortcut to immediately stop agent computer control. Default:{" "}
            <Var>{DEFAULT_COMPUTER_USE_EMERGENCY_STOP_SHORTCUT}</Var>.
          </T>
        }
        resetAction={
          !controlsDisabled && shortcutDirty ? (
            <SettingResetButton
              ariaLabel={gt`Reset emergency stop shortcut to default`}
              onClick={() =>
                updateSettings({
                  computerUseEmergencyStopShortcut: DEFAULT_COMPUTER_USE_EMERGENCY_STOP_SHORTCUT,
                })
              }
            />
          ) : null
        }
        control={
          <div className="w-full sm:w-56">
            <DraftInput
              aria-label={gt`Emergency stop shortcut`}
              font="mono"
              size="sm"
              autoCapitalize="none"
              spellCheck={false}
              disabled={controlsDisabled}
              placeholder={
                shortcutMixed
                  ? gt({ context: "values differ across targets" })`Mixed`
                  : DEFAULT_COMPUTER_USE_EMERGENCY_STOP_SHORTCUT
              }
              value={shortcutValue}
              onCommit={(next) => {
                const trimmed = next.trim();
                updateSettings({
                  computerUseEmergencyStopShortcut:
                    trimmed.length > 0 ? trimmed : DEFAULT_COMPUTER_USE_EMERGENCY_STOP_SHORTCUT,
                });
              }}
            />
          </div>
        }
      />
    </SettingsSection>
  );
}
