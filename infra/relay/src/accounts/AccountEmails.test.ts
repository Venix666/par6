import { describe, expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";

import * as AccountEmails from "./AccountEmails.ts";

describe("AccountEmails", () => {
  it.effect("defaults RELAY_ACCOUNT_EMAILS_ENABLED to false when unset or empty", () =>
    Effect.gen(function* () {
      const read = (env: Record<string, string>) =>
        AccountEmails.relayAccountEmailsEnabled.pipe(
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
        );
      expect(yield* read({})).toBe(false);
      expect(yield* read({ RELAY_ACCOUNT_EMAILS_ENABLED: "" })).toBe(false);
      expect(yield* read({ RELAY_ACCOUNT_EMAILS_ENABLED: "false" })).toBe(false);
      expect(yield* read({ RELAY_ACCOUNT_EMAILS_ENABLED: "true" })).toBe(true);
    }),
  );

  it("brands deletion notice emails for Par3 without t3.codes or t3.tools links", () => {
    const message = AccountEmails.deletionNotice({
      from: "noreply@mail.relay.example.com",
      to: "user@example.com",
    });
    expect(message.from.name).toBe("Par3");
    expect(message.replyTo).toBe("info@paritylabs.co.za");
    expect(message.subject).toBe("Your Par3 account has been deleted");
    for (const body of [message.text, message.html]) {
      expect(body).toContain("Par3");
      expect(body).toContain("Parity Connect");
      expect(body).toContain("Parity Labs");
      expect(body).toContain("https://par3.paritylabs.co.za");
      expect(body).not.toMatch(/t3\.codes|t3\.tools|T3 Code|T3 Connect|T3 Tools/i);
    }
  });
});
