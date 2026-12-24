import { type ModelSelection, type ProviderInstanceId } from "@t3tools/contracts";
import { ArrowDownIcon, ArrowUpIcon, XIcon } from "lucide-react";
import { T, useGT } from "gt-react";

import { providerInstanceEntriesFor } from "../../providerInstances";
import { sidekickOptionGroups, sidekickOptionKey, resolveSidekickPairing } from "../../sidekick";
import { useEnvironmentProviders } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

/** Never matches a real model, so every model is offered as a chain entry. */
const NO_LEAD = { instanceId: "" as ProviderInstanceId, model: "" };
const MAX_CHAIN_LENGTH = 6;

export function SidekickChainSettings() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { environment, target } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["sidekickChain"]);
  const providersByEnvironment = useEnvironmentProviders();
  const providers =
    (environment ? providersByEnvironment.get(environment.environmentId) : undefined) ??
    EMPTY_SERVER_PROVIDERS;
  if (!environment) return null;

  const entries = providerInstanceEntriesFor(providers, settings, target?.projectId ?? null);
  const chain = mixed ? [] : settings.sidekickChain;
  const options = sidekickOptionGroups({ entries, lead: NO_LEAD }).flatMap((group) =>
    group.options.map((option) => ({ ...option, provider: group.entry.displayName })),
  );
  const inChain = new Set(chain.map(sidekickOptionKey));
  const addable = options.filter((option) => !inChain.has(sidekickOptionKey(option)));
  const save = (next: ReadonlyArray<ModelSelection>) => updateSettings({ sidekickChain: next });
  const move = (index: number, by: -1 | 1) => {
    const next = [...chain];
    const [entry] = next.splice(index, 1);
    if (entry === undefined) return;
    next.splice(index + by, 0, entry);
    save(next);
  };

  return (
    <SettingsSection title={gt`Sidekick chain`}>
      <SettingsRow
        serverScoped
        settingKeys={["sidekickChain"]}
        mixed={mixed}
        {...searchableSetting("sidekick-chain")}
        description={gt`Models a sidekick passes work down to, most capable first. A task that runs on a thread's sidekick gets the next model here as its own sidekick, so chains continue without setting each delegated thread by hand. The chain ends at its last model. A sidekick that hits a usage limit continues on the next model here, then on the fallback model.`}
        resetAction={
          chain.length > 0 || mixed ? (
            <SettingResetButton ariaLabel={gt`Clear the sidekick chain`} onClick={() => save([])} />
          ) : null
        }
        control={
          chain.length < MAX_CHAIN_LENGTH && addable.length > 0 ? (
            <Select
              value={null}
              onValueChange={(value) => {
                const option = addable.find((candidate) => sidekickOptionKey(candidate) === value);
                if (option)
                  save([...chain, { instanceId: option.instanceId, model: option.model }]);
              }}
            >
              <SelectTrigger size="sm" className="w-full sm:w-56" aria-label={gt`Add a model`}>
                <SelectValue>{() => gt`Add a model`}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {addable.map((option) => (
                  <SelectItem
                    key={sidekickOptionKey(option)}
                    hideIndicator
                    value={sidekickOptionKey(option)}
                  >
                    {`${option.name} · ${option.provider}`}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null
        }
      >
        {chain.length > 0 ? (
          <ol className="mt-3 max-w-2xl space-y-1.5 pb-3.5">
            {chain.map((selection, index) => {
              const pairing = resolveSidekickPairing({
                selection,
                lead: index === 0 ? NO_LEAD : (chain[index - 1] ?? NO_LEAD),
                entries,
              });
              return (
                <li
                  key={sidekickOptionKey(selection)}
                  className="flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm"
                >
                  <span className="w-5 text-muted-foreground tabular-nums">{index + 1}</span>
                  <span className="min-w-0 flex-1 truncate">
                    {pairing?.label ?? selection.model}
                  </span>
                  {pairing?.problem ? (
                    <span className="truncate text-xs text-destructive">{pairing.problem}</span>
                  ) : null}
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={index === 0}
                    aria-label={gt`Move up`}
                    onClick={() => move(index, -1)}
                  >
                    <ArrowUpIcon />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={index === chain.length - 1}
                    aria-label={gt`Move down`}
                    onClick={() => move(index, 1)}
                  >
                    <ArrowDownIcon />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={gt`Remove from the chain`}
                    onClick={() => save(chain.filter((_, other) => other !== index))}
                  >
                    <XIcon />
                  </Button>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="pb-3.5 text-xs text-muted-foreground">
            <T>Empty: sidekicks do the work themselves and don't delegate further.</T>
          </p>
        )}
      </SettingsRow>
    </SettingsSection>
  );
}
