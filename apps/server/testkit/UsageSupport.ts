import * as CursorAccountReader from "@t3tools/provider-cursor/server/CursorAccountReader";
import * as CursorUsageAccounts from "@t3tools/provider-cursor/server/CursorUsageAccounts";
import { MuseUsageHome } from "@t3tools/provider-muse/server";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as Layer from "effect/Layer";

import * as AntigravityUsage from "../src/provider/Drivers/AntigravityUsage.ts";
import * as CodexUsageHistory from "../src/usage/CodexUsageHistory.ts";
import * as UsageService from "../src/usage/UsageService.ts";

/** The real usage service and provider readers. It reads nothing until a test asks for usage. */
export const layerUsage = UsageService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      AntigravityUsage.layer,
      MuseUsageHome.layer,
      CodexUsageHistory.layer,
      CursorUsageAccounts.layer.pipe(Layer.provide(CursorAccountReader.layer)),
    ).pipe(Layer.provide(TestProviderHost.layer())),
  ),
);
