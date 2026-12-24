import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { Switch } from "../ui/switch";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

export function SidekickDelegationSettings() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { environment } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixedBriefs = useScopedSettingsMixed(["sidekickGoalBriefs"]);
  const mixedRequest = useScopedSettingsMixed(["sidekickShareRequest"]);
  const mixedReuse = useScopedSettingsMixed(["sidekickReuse"]);
  const mixedAssumptions = useScopedSettingsMixed(["sidekickFlagAssumptions"]);
  if (!environment) return null;

  const options = [
    {
      key: "sidekickGoalBriefs",
      mixed: mixedBriefs,
      label: gt`Early, goal-based briefs`,
      description: gt`The lead delegates sooner, describes the goal instead of writing the code, and sends fixes back.`,
      reset: gt`Reset goal-based briefs to default`,
    },
    {
      key: "sidekickShareRequest",
      mixed: mixedRequest,
      label: gt`Share your request with the sidekick`,
      description: gt`Adds your latest message, word for word, to the brief. This sends it to the sidekick's provider.`,
      reset: gt`Reset request sharing to default`,
    },
    {
      key: "sidekickReuse",
      mixed: mixedReuse,
      label: gt`Reuse the sidekick`,
      description: gt`Related work continues the same sidekick task, so it does not explore again.`,
      reset: gt`Reset sidekick reuse to default`,
    },
    {
      key: "sidekickFlagAssumptions",
      mixed: mixedAssumptions,
      label: gt`Flag decisions and unchecked work`,
      description: gt`Sidekick reports list the decisions it made and what it could not verify.`,
      reset: gt`Reset report flags to default`,
    },
  ] as const;

  return (
    <SettingsSection title={gt`Sidekick delegation`}>
      <SettingsRow
        serverScoped
        settingKeys={[
          "sidekickGoalBriefs",
          "sidekickShareRequest",
          "sidekickReuse",
          "sidekickFlagAssumptions",
        ]}
        mixed={mixedBriefs || mixedRequest || mixedReuse || mixedAssumptions}
        {...searchableSetting("sidekick-delegation")}
        description={gt`How a thread with a sidekick hands work to it. Changes apply from the next turn.`}
      >
        <div className="max-w-2xl space-y-3 pb-3.5">
          {options.map((option) => (
            <div key={option.key} className="flex items-center gap-2 text-sm">
              <span className="min-w-0 flex-1">
                {option.label}
                <span className="block text-xs text-muted-foreground">{option.description}</span>
              </span>
              {!option.mixed && settings[option.key] !== DEFAULT_SERVER_SETTINGS[option.key] ? (
                <SettingResetButton
                  ariaLabel={option.reset}
                  onClick={() =>
                    updateSettings({ [option.key]: DEFAULT_SERVER_SETTINGS[option.key] })
                  }
                />
              ) : null}
              <Switch
                aria-label={option.label}
                mixed={option.mixed}
                checked={option.mixed ? false : settings[option.key]}
                onCheckedChange={(enabled) => updateSettings({ [option.key]: enabled })}
              />
            </div>
          ))}
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
