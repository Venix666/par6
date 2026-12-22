import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HostProcess from "@t3tools/shared/HostProcess";

import type { ManagedPolicyDocument } from "@t3tools/contracts";

import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import { getTelemetryIdentity } from "./Identify.ts";
import * as AnalyticsService from "./AnalyticsService.ts";
import * as TelemetryConsent from "./TelemetryConsent.ts";

interface RecordedBatchRequest {
  readonly path: string;
  readonly body: {
    readonly batch?: ReadonlyArray<{
      readonly event?: string;
      readonly properties?: {
        readonly index?: number;
        readonly clientType?: string;
        readonly serverOs?: string;
        readonly serverArch?: string;
        readonly serverAppVersion?: string;
        readonly serverMode?: string;
        readonly t3CodeVersion?: string;
        readonly wsl?: string;
        readonly serverWslDistro?: string;
      };
    }>;
  } | null;
}

interface RecordedBatchBody {
  readonly batch: ReadonlyArray<{
    readonly event?: string;
    readonly properties?: {
      readonly index?: number;
      readonly clientType?: string;
      readonly serverOs?: string;
      readonly serverArch?: string;
      readonly serverAppVersion?: string;
      readonly serverMode?: string;
      readonly t3CodeVersion?: string;
      readonly wsl?: string;
      readonly serverWslDistro?: string;
    };
  }>;
}

const SentBatch = Schema.fromJsonString(
  Schema.Struct({
    batch: Schema.Array(
      Schema.Struct({
        uuid: Schema.String,
        event: Schema.String,
        distinct_id: Schema.String,
        properties: Schema.Struct({
          telemetryChannel: Schema.String,
          installId: Schema.optionalKey(Schema.String),
          serverOs: Schema.optionalKey(Schema.String),
          ownerSource: Schema.optionalKey(Schema.String),
          observedBy: Schema.optionalKey(Schema.String),
        }),
      }),
    ),
  }),
);
const decodeSentBatch = Schema.decodeEffect(SentBatch);
type SentEvent = (typeof SentBatch.Type)["batch"][number];
type Respond = (
  request: HttpClientRequest.HttpClientRequest,
) => Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>;

const respondWithStatus =
  (status: number): Respond =>
  (request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status })));

const recordTwentyEvents = Effect.gen(function* () {
  const analytics = yield* AnalyticsService.AnalyticsService;
  for (let index = 0; index < 20; index += 1) {
    yield* analytics.record("test.retry", { index });
  }
});

const analyticsLayerWith = (
  client: HttpClient.HttpClient,
  policy?: ManagedPolicyDocument,
  telemetryEnv: { readonly T3CODE_TELEMETRY_ENABLED?: boolean } = {
    T3CODE_TELEMETRY_ENABLED: true,
  },
  telemetryEnabledSetting = false,
) => {
  const layerSettings = ServerSettings.ServerSettingsService.layerTest({
    telemetryEnabled: telemetryEnabledSetting,
  });
  const layerPolicy = ManagedPolicy.layerTest(policy);
  const layerConfig = ConfigProvider.layer(
    ConfigProvider.fromUnknown({
      ...telemetryEnv,
      T3CODE_TELEMETRY_KEY: "phc_test_key",
      T3CODE_TELEMETRY_HOST: "http://localhost",
    }),
  );
  const layerConsent = TelemetryConsent.layer.pipe(
    Layer.provide(layerSettings),
    Layer.provide(layerPolicy),
    Layer.provide(layerConfig),
  );
  return AnalyticsService.layer.pipe(
    Layer.provideMerge(layerSettings),
    Layer.provideMerge(
      ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-telemetry-retry-" }),
    ),
    Layer.provide(layerConsent),
    Layer.provide(layerConfig),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HostProcess.Platform, "win32"),
        Layer.succeed(HostProcess.Architecture, "x64"),
        Layer.succeed(HttpClient.HttpClient, client),
        layerPolicy,
      ),
    ),
  );
};

/**
 * Runs `record` (20 events by default), then lets `minutes` of background
 * flushes run against a client that answers every send with `respond`.
 * Returns the sent batches.
 */
const sendFor = (
  minutes: number,
  respond: Respond,
  record: Effect.Effect<
    void,
    never,
    | AnalyticsService.AnalyticsService
    | ServerSettings.ServerSettingsService
    | Effect.Services<typeof getTelemetryIdentity>
  > = recordTwentyEvents,
  policy?: ManagedPolicyDocument,
  telemetryEnv?: Parameters<typeof analyticsLayerWith>[2],
  telemetryEnabledSetting = false,
) =>
  Effect.gen(function* () {
    const batches: Array<ReadonlyArray<SentEvent>> = [];
    const client = HttpClient.make((request) =>
      Effect.gen(function* () {
        if (request.body._tag === "Uint8Array") {
          const body = yield* decodeSentBatch(new TextDecoder().decode(request.body.body)).pipe(
            Effect.orDie,
          );
          batches.push(body.batch);
        }
        return yield* respond(request);
      }),
    );
    const runtimeLayer = analyticsLayerWith(client, policy, telemetryEnv, telemetryEnabledSetting);

    yield* Effect.gen(function* () {
      yield* record;
      for (let second = 0; second < minutes * 60; second += 1) {
        yield* TestClock.adjust("1 second");
      }
    }).pipe(Effect.provide(runtimeLayer));
    return batches;
  });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("AnalyticsService test", (it) => {
  it.effect.each([true, false])("refreshes the cached desktop telemetry setting %s", (cached) =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = {
        T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING: "1",
        T3CODE_TELEMETRY_ENABLED: String(cached),
      };
      const batches = yield* sendFor(
        0,
        respondWithStatus(204),
        Effect.gen(function* () {
          const analytics = yield* AnalyticsService.AnalyticsService;
          yield* analytics.record("test.before-discovery");
          yield* analytics.flush;
          env.T3CODE_TELEMETRY_ENABLED = "false";
          delete env.T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING;
          yield* analytics.record("test.opted-out");
          yield* analytics.flush;
          delete env.T3CODE_TELEMETRY_ENABLED;
          yield* analytics.record("test.allowed");
          yield* analytics.flush;
        }),
        undefined,
        { T3CODE_TELEMETRY_ENABLED: cached },
        true,
      ).pipe(Effect.provideService(HostProcess.Environment, env));
      assert.deepEqual(
        batches.flat().map((event) => event.event),
        ["test.allowed"],
      );
    }),
  );

  it.effect("sends nothing while DO_NOT_TRACK is set", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = { DO_NOT_TRACK: "1" };
      const batches = yield* sendFor(
        0,
        respondWithStatus(204),
        Effect.gen(function* () {
          const analytics = yield* AnalyticsService.AnalyticsService;
          yield* analytics.record("test.do-not-track");
          yield* analytics.flush;
          env.DO_NOT_TRACK = "0";
          yield* analytics.record("test.allowed");
          yield* analytics.flush;
        }),
      ).pipe(Effect.provideService(HostProcess.Environment, env));
      assert.deepEqual(
        batches.flat().map((event) => event.event),
        ["test.allowed"],
      );
    }),
  );

  it.effect("sends an anonymous event under its own id and without the install id", () =>
    Effect.gen(function* () {
      const batches = yield* sendFor(
        0,
        respondWithStatus(204),
        Effect.gen(function* () {
          const analytics = yield* AnalyticsService.AnalyticsService;
          yield* analytics.record("test.linked");
          yield* analytics.record("test.anonymous", {}, { anonymous: true });
          yield* analytics.flush;
        }),
      );
      assert.equal(batches.length, 2);
      const [linked, anonymous] = batches.map(([event]) => event);

      assert.isDefined(linked?.properties.installId);
      assert.isDefined(linked?.properties.serverOs);
      assert.equal(anonymous?.distinct_id, anonymous?.uuid);
      assert.notEqual(anonymous?.distinct_id, linked?.distinct_id);
      assert.isUndefined(anonymous?.properties.installId);
      assert.isUndefined(anonymous?.properties.serverOs);
    }),
  );

  it.effect(
    "sends nothing when a managed policy turns telemetry off, despite the environment",
    () =>
      Effect.gen(function* () {
        const policy = { schemaVersion: 1, organization: "Example Corp" } as const;
        const allowed = yield* sendFor(1, respondWithStatus(204), recordTwentyEvents, {
          ...policy,
          limits: { telemetry: true },
        });
        assert.equal(allowed.length, 1);
        const denied = yield* sendFor(1, respondWithStatus(204), recordTwentyEvents, {
          ...policy,
          limits: { telemetry: false },
        });
        assert.deepEqual(denied, []);
      }),
  );

  it.effect(
    "sends nothing by default, honors settings opt-in, env overrides, and drops buffers on opt-out",
    () =>
      Effect.gen(function* () {
        const env: NodeJS.ProcessEnv = {};
        assert.deepEqual(
          yield* sendFor(1, respondWithStatus(204), recordTwentyEvents, undefined, {}, false).pipe(
            Effect.provideService(HostProcess.Environment, env),
          ),
          [],
        );
        assert.equal(
          (yield* sendFor(1, respondWithStatus(204), recordTwentyEvents, undefined, {}, true).pipe(
            Effect.provideService(HostProcess.Environment, env),
          )).length,
          1,
        );
        assert.deepEqual(
          yield* sendFor(
            1,
            respondWithStatus(204),
            recordTwentyEvents,
            undefined,
            { T3CODE_TELEMETRY_ENABLED: false },
            true,
          ).pipe(Effect.provideService(HostProcess.Environment, env)),
          [],
        );
        assert.deepEqual(
          yield* sendFor(1, respondWithStatus(204), recordTwentyEvents, undefined, {}, true).pipe(
            Effect.provideService(HostProcess.Environment, { GITHUB_ACTIONS: "true" }),
          ),
          [],
        );

        let status = 503;
        const liveBatches = yield* sendFor(
          0,
          (request) => respondWithStatus(status)(request),
          Effect.gen(function* () {
            const analytics = yield* AnalyticsService.AnalyticsService;
            const settings = yield* ServerSettings.ServerSettingsService;
            assert.isTrue(yield* analytics.record("test.failed-batch"));
            yield* analytics.flush;
            assert.isTrue(yield* analytics.record("test.buffered"));
            yield* settings.updateSettings({ telemetryEnabled: false }).pipe(Effect.orDie);
            assert.isFalse(yield* analytics.record("test.while-off"));
            status = 204;
            yield* analytics.flush;
            yield* settings.updateSettings({ telemetryEnabled: true }).pipe(Effect.orDie);
            yield* analytics.flush;
            assert.isTrue(yield* analytics.record("test.after-reopt-in"));
            yield* analytics.flush;
          }),
          undefined,
          {},
          true,
        ).pipe(Effect.provideService(HostProcess.Environment, env));
        // Only the initial 503 attempt and the fresh post-re-opt-in event hit the endpoint;
        // the failed batch and buffered event were cleared when turned off.
        assert.deepEqual(
          liveBatches.flat().map((event) => event.event),
          ["test.failed-batch", "test.after-reopt-in"],
        );
      }),
  );
  it.effect(
    "drops buffered events and retained failed batches across an opt-out and quick opt-back-in",
    () =>
      Effect.gen(function* () {
        const env: NodeJS.ProcessEnv = {};
        const bufferedBatches = yield* sendFor(
          0,
          respondWithStatus(204),
          Effect.gen(function* () {
            const analytics = yield* AnalyticsService.AnalyticsService;
            const settings = yield* ServerSettings.ServerSettingsService;
            assert.isTrue(yield* analytics.record("test.before-opt-out"));
            yield* settings.updateSettings({ telemetryEnabled: false }).pipe(Effect.orDie);
            yield* settings.updateSettings({ telemetryEnabled: true }).pipe(Effect.orDie);
            yield* Effect.yieldNow;
            yield* analytics.flush;
            assert.isTrue(yield* analytics.record("test.after-reopt-in"));
            yield* analytics.flush;
          }),
          undefined,
          {},
          true,
        ).pipe(Effect.provideService(HostProcess.Environment, env));
        assert.deepEqual(
          bufferedBatches.flat().map((event) => event.event),
          ["test.after-reopt-in"],
        );

        let status = 503;
        const sentOn204: Array<string> = [];
        yield* sendFor(
          0,
          (request) =>
            Effect.gen(function* () {
              if (status === 204 && request.body._tag === "Uint8Array") {
                const body = yield* decodeSentBatch(
                  new TextDecoder().decode(request.body.body),
                ).pipe(Effect.orDie);
                sentOn204.push(...body.batch.map((event) => event.event));
              }
              return yield* respondWithStatus(status)(request);
            }),
          Effect.gen(function* () {
            const analytics = yield* AnalyticsService.AnalyticsService;
            const settings = yield* ServerSettings.ServerSettingsService;
            assert.isTrue(yield* analytics.record("test.failed-before-opt-out"));
            // Push retryAt well past the 10-second background tick so flushWhenDue must wake on withdrawal.
            for (let attempt = 0; attempt < 5; attempt += 1) {
              yield* analytics.flush;
            }
            status = 204;
            yield* settings.updateSettings({ telemetryEnabled: false }).pipe(Effect.orDie);
            yield* settings.updateSettings({ telemetryEnabled: true }).pipe(Effect.orDie);
            yield* Effect.yieldNow;
            yield* TestClock.adjust("10 seconds");
            assert.isTrue(yield* analytics.record("test.after-failed-reopt-in"));
            yield* analytics.flush;
          }),
          undefined,
          {},
          true,
        ).pipe(Effect.provideService(HostProcess.Environment, env));
        assert.deepEqual(sentOn204, ["test.after-failed-reopt-in"]);
      }),
  );
  it.effect(
    "records an owner after opt-in even if it was first observed while telemetry was off",
    () =>
      Effect.gen(function* () {
        const owner = { source: "connect" as const, ownerId: "b".repeat(64) };
        const batches = yield* sendFor(
          0,
          respondWithStatus(204),
          Effect.gen(function* () {
            const analytics = yield* AnalyticsService.AnalyticsService;
            const settings = yield* ServerSettings.ServerSettingsService;
            yield* analytics.recordOwners([owner], "server");
            yield* analytics.flush;

            yield* settings.updateSettings({ telemetryEnabled: true }).pipe(Effect.orDie);
            yield* Effect.yieldNow;
            yield* analytics.recordOwners([owner], "server");
            yield* analytics.recordOwners([owner], "server");
            yield* analytics.flush;
          }),
          undefined,
          {},
          false,
        ).pipe(Effect.provideService(HostProcess.Environment, {}));

        const events = batches.flat();
        assert.deepEqual(
          events.map((event) => event.event),
          ["install.owner_observed"],
        );
      }),
  );
  it.effect("shutdown stops waiting for a telemetry endpoint that never answers", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const context = yield* Layer.buildWithScope(
        analyticsLayerWith(HttpClient.make(() => Effect.never)),
        scope,
      );
      yield* recordTwentyEvents.pipe(Effect.provide(context));

      const shutdown = yield* Scope.close(scope, Exit.void).pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(shutdown);
    }),
  );

  it.effect("flush drains all buffered events across multiple batches", () =>
    Effect.gen(function* () {
      const capturedRequests: Array<RecordedBatchRequest> = [];
      const layerServerConfig = ServerConfig.ServerConfig.layerTest(process.cwd(), {
        prefix: "t3-telemetry-base-",
      });

      const layerTelemetry = AnalyticsService.layer.pipe(
        Layer.provide(
          TelemetryConsent.layer.pipe(
            Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
            Layer.provide(ManagedPolicy.layerTest()),
          ),
        ),
        Layer.provideMerge(layerServerConfig),
      );
      const layerConfig = ConfigProvider.layer(
        ConfigProvider.fromUnknown({
          T3CODE_TELEMETRY_ENABLED: true,
          T3CODE_TELEMETRY_KEY: "phc_test_key",
          T3CODE_TELEMETRY_HOST: "http://localhost",
          T3CODE_TELEMETRY_FLUSH_BATCH_SIZE: 20,
          // A name its user chose; only the family may leave the machine.
          WSL_DISTRO_NAME: "Acme-Client-Secret-Ubuntu",
        }),
      );
      const layerBatchServer = HttpServer.serve(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          if (request.method !== "POST") {
            return HttpServerResponse.empty({ status: 404 });
          }

          const payload = yield* request.json.pipe(
            Effect.map((body) => body as RecordedBatchRequest["body"]),
            Effect.orElseSucceed(() => null),
          );

          capturedRequests.push({ path: request.url, body: payload });

          return HttpServerResponse.jsonUnsafe({});
        }),
      );
      const layerRuntime = layerTelemetry.pipe(
        Layer.provide(layerConfig),
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(HostProcess.Platform, "linux"),
            Layer.succeed(HostProcess.Architecture, "arm64"),
            ManagedPolicy.layerTest(),
          ),
        ),
        Layer.provideMerge(NodeHttpServer.layerTest),
      );

      yield* Effect.gen(function* () {
        yield* Layer.launch(layerBatchServer).pipe(Effect.forkScoped);
        const { distinctId } = yield* getTelemetryIdentity;
        assert.equal(distinctId !== null, true);
        const analytics = yield* AnalyticsService.AnalyticsService;

        for (let index = 0; index < 45; index += 1) {
          yield* analytics.record("test.flush.drain", { index });
        }

        yield* analytics.flush;
      }).pipe(Effect.provide(layerRuntime));

      const batchRequests = capturedRequests.filter(
        (request): request is RecordedBatchRequest & { readonly body: RecordedBatchBody } =>
          Array.isArray(request.body?.batch),
      );
      assert.equal(batchRequests.length, 3);
      assert.equal(
        batchRequests.every(
          (request) => request.path.endsWith("/batch/") || request.path.endsWith("/batch"),
        ),
        true,
      );
      const deliveredIndexes = batchRequests.flatMap((request) =>
        request.body.batch
          .filter((event) => event.event === "test.flush.drain")
          .map((event) => event.properties?.index)
          .filter((index): index is number => typeof index === "number"),
      );

      const sorted = deliveredIndexes.toSorted((a, b) => a - b);
      assert.equal(sorted.length, 45);
      assert.deepEqual(
        sorted,
        Array.from({ length: 45 }, (_, index) => index),
      );
      assert.equal(
        batchRequests.every((request) =>
          request.body.batch.every((event) => event.properties?.clientType === "cli-web-client"),
        ),
        true,
      );
      assert.equal(
        batchRequests.every((request) =>
          request.body.batch.every(
            (event) =>
              event.properties?.serverOs === "Linux" &&
              event.properties.serverArch === "arm64" &&
              event.properties.serverAppVersion === event.properties.t3CodeVersion &&
              event.properties.serverMode === "web" &&
              event.properties.wsl === "other" &&
              event.properties.serverWslDistro === "other",
          ),
        ),
        true,
      );
      assert.equal(JSON.stringify(batchRequests).includes("Acme-Client-Secret-Ubuntu"), false);
    }),
  );

  it.effect("does not send batch requests when telemetry is disabled", () =>
    Effect.gen(function* () {
      const capturedPaths: Array<string> = [];
      const layerServerConfig = ServerConfig.ServerConfig.layerTest(process.cwd(), {
        prefix: "t3-telemetry-disabled-",
      });
      const layerTelemetry = AnalyticsService.layer.pipe(
        Layer.provide(
          TelemetryConsent.layer.pipe(
            Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
            Layer.provide(ManagedPolicy.layerTest()),
          ),
        ),
        Layer.provideMerge(layerServerConfig),
      );
      const layerConfig = ConfigProvider.layer(
        ConfigProvider.fromUnknown({
          T3CODE_TELEMETRY_ENABLED: false,
          T3CODE_TELEMETRY_KEY: "phc_test_key",
          T3CODE_TELEMETRY_HOST: "http://localhost",
        }),
      );
      const layerBatchServer = HttpServer.serve(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          capturedPaths.push(request.url);
          return HttpServerResponse.jsonUnsafe({});
        }),
      );
      const layerRuntime = layerTelemetry.pipe(
        Layer.provide(layerConfig),
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(HostProcess.Platform, "linux"),
            Layer.succeed(HostProcess.Architecture, "arm64"),
            ManagedPolicy.layerTest(),
          ),
        ),
        Layer.provideMerge(NodeHttpServer.layerTest),
      );

      yield* Effect.gen(function* () {
        yield* Layer.launch(layerBatchServer).pipe(Effect.forkScoped);
        const analytics = yield* AnalyticsService.AnalyticsService;
        yield* analytics.record("test.disabled", { index: 1 });
        yield* analytics.flush;
      }).pipe(Effect.provide(layerRuntime));

      assert.deepEqual(capturedPaths, []);
    }),
  );
});
