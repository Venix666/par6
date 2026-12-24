import { describe, expect, it } from "vite-plus/test";

import { ProviderInstanceId } from "./providerInstance.ts";
import { nextSidekickInChain } from "./sidekick.ts";

const selection = (instanceId: string, model: string) => ({
  instanceId: ProviderInstanceId.make(instanceId),
  model,
});

describe("nextSidekickInChain", () => {
  const opus = selection("claude", "opus");
  const sonnet = selection("claude", "sonnet");
  const haiku = selection("claude", "haiku");
  const chain = [opus, sonnet, haiku];

  it("hands a sidekick the next model in the chain", () => {
    expect(nextSidekickInChain(chain, opus)).toEqual(sonnet);
    expect(nextSidekickInChain(chain, sonnet)).toEqual(haiku);
  });

  it("ends the chain at its last model", () => {
    expect(nextSidekickInChain(chain, haiku)).toBeNull();
  });

  it("gives no sidekick to a model outside the chain or with an empty chain", () => {
    expect(nextSidekickInChain(chain, selection("codex", "gpt"))).toBeNull();
    expect(nextSidekickInChain([], sonnet)).toBeNull();
  });

  it("skips a repeat of the same model", () => {
    expect(nextSidekickInChain([sonnet, sonnet, haiku], sonnet)).toEqual(haiku);
  });

  it("never cycles when the chain repeats an earlier model", () => {
    const looped = [opus, sonnet, opus, haiku];
    expect(nextSidekickInChain(looped, opus)).toEqual(sonnet);
    expect(nextSidekickInChain(looped, sonnet)).toEqual(haiku);
    expect(nextSidekickInChain(looped, haiku)).toBeNull();
  });
});
