import { useGT } from "gt-react";

import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import { commitNumberFieldOnEnter } from "./commitNumberFieldOnEnter";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

export function SidekickLimitSettings() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { environment } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixedSteps = useScopedSettingsMixed(["sidekickMaxSteps"]);
  const mixedCost = useScopedSettingsMixed(["sidekickMaxCostUsd"]);
  const mixedDepth = useScopedSettingsMixed(["sidekickMaxDepth"]);
  const mixedRunning = useScopedSettingsMixed(["sidekickMaxRunning"]);
  if (!environment) return null;

  const limits = [
    {
      key: "sidekickMaxSteps",
      mixed: mixedSteps,
      label: gt`Tool call limit per sidekick task`,
      reset: gt`Turn off the tool call limit`,
      step: 10,
    },
    {
      key: "sidekickMaxCostUsd",
      mixed: mixedCost,
      label: gt`Spend limit per sidekick in US dollars`,
      reset: gt`Turn off the spend limit`,
      step: 1,
    },
    {
      key: "sidekickMaxDepth",
      mixed: mixedDepth,
      label: gt`Maximum sidekick depth`,
      reset: gt`Turn off the depth limit`,
      step: 1,
    },
    {
      key: "sidekickMaxRunning",
      mixed: mixedRunning,
      label: gt`Maximum delegated tasks running at once per thread`,
      reset: gt`Turn off the running limit`,
      step: 1,
    },
  ] as const;

  return (
    <SettingsSection title={gt`Sidekick limits`}>
      <SettingsRow
        serverScoped
        settingKeys={[
          "sidekickMaxSteps",
          "sidekickMaxCostUsd",
          "sidekickMaxDepth",
          "sidekickMaxRunning",
        ]}
        mixed={mixedSteps || mixedCost || mixedDepth || mixedRunning}
        {...searchableSetting("sidekick-limits")}
        description={gt`A sidekick task that reaches a tool call or spend limit is stopped, and the thread that delegated it is told why. Depth and running limits refuse new delegations. 0 means no limit. Spend is an estimate and is unknown for some providers.`}
      >
        <div className="max-w-2xl space-y-2 pb-3.5">
          {limits.map((limit) => (
            <div key={limit.key} className="flex items-center gap-2 text-sm">
              <span className="min-w-0 flex-1">{limit.label}</span>
              {!limit.mixed && settings[limit.key] > 0 ? (
                <SettingResetButton
                  ariaLabel={limit.reset}
                  onClick={() => updateSettings({ [limit.key]: 0 })}
                />
              ) : null}
              <NumberField
                value={limit.mixed ? null : settings[limit.key]}
                min={0}
                step={limit.step}
                size="sm"
                className="w-28"
                onValueCommitted={(value) => {
                  if (value === null) return;
                  updateSettings({
                    [limit.key]: limit.key === "sidekickMaxCostUsd" ? value : Math.round(value),
                  });
                }}
              >
                <NumberFieldGroup>
                  <NumberFieldInput aria-label={limit.label} onKeyDown={commitNumberFieldOnEnter} />
                </NumberFieldGroup>
              </NumberField>
            </div>
          ))}
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
