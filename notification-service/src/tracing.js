const { NodeSDK } = require("@opentelemetry/sdk-node");
const {
  OTLPTraceExporter,
} = require("@opentelemetry/exporter-trace-otlp-http");
const {
  OTLPMetricExporter,
} = require("@opentelemetry/exporter-metrics-otlp-http");
const { PeriodicExportingMetricReader } = require("@opentelemetry/sdk-metrics");
const {
  getNodeAutoInstrumentations,
} = require("@opentelemetry/auto-instrumentations-node");

const serviceName =
  process.env.OTEL_SERVICE_NAME ||
  process.env.NOTIFICATION_SERVICE_OTEL_SERVICE_NAME ||
  "notification-service";
const otlpEndpoint =
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT || "http://localhost:4318";
const normalizedEndpoint = otlpEndpoint.replace(/\/$/, "");
const IGNORED_PATHS = new Set(["/metrics", "/health"]);

const resourceAttributes = [
  `service.name=${serviceName}`,
  "service.namespace=taskflow",
  `deployment.environment=${process.env.NODE_ENV || "development"}`,
];
const existingResourceAttributes = process.env.OTEL_RESOURCE_ATTRIBUTES;
process.env.OTEL_RESOURCE_ATTRIBUTES = existingResourceAttributes
  ? `${existingResourceAttributes},${resourceAttributes.join(",")}`
  : resourceAttributes.join(",");

const sdk = new NodeSDK({
  serviceName,
  traceExporter: new OTLPTraceExporter({
    url: `${normalizedEndpoint}/v1/traces`,
  }),
  metricReader: new PeriodicExportingMetricReader({
    exporter: new OTLPMetricExporter({
      url: `${normalizedEndpoint}/v1/metrics`,
    }),
    exportIntervalMillis: 10000,
  }),
  instrumentations: [
    getNodeAutoInstrumentations({
      "@opentelemetry/instrumentation-http": {
        enabled: true,
        ignoreIncomingRequestHook: (req) =>
          IGNORED_PATHS.has((req.url || "").split("?")[0]),
      },
      "@opentelemetry/instrumentation-express": { enabled: true },
      "@opentelemetry/instrumentation-pg": { enabled: true },
    }),
  ],
});

Promise.resolve(sdk.start()).catch((error) => {
  console.error("OpenTelemetry initialization failed", error);
});

let isShuttingDown = false;
const shutdown = async (signal) => {
  if (isShuttingDown) return;
  isShuttingDown = true;

  try {
    await sdk.shutdown();
  } catch (error) {
    console.error("OpenTelemetry shutdown failed", error);
  } finally {
    if (signal) process.exit(0);
  }
};

process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("beforeExit", () => void shutdown());