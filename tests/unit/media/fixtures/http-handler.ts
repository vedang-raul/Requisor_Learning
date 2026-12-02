// The settings an SDK client's own HTTP handler runs with. Given handler options, the SDK builds
// a NodeHttpHandler, which keeps them behind configProvider, a promise. That is the SDK's own
// field, checked on @aws-sdk/client-s3 and client-mediaconvert 3.1163.0 with
// @smithy/node-http-handler 4.14.2: an SDK change that moves it breaks this one helper.

type HandlerHolder = { readonly config: { readonly requestHandler: unknown } };

/** The connection, socket and request timeouts, among others, that the client's handler uses. */
export async function handlerSettings(client: HandlerHolder): Promise<Readonly<Record<string, unknown>>> {
  const handler = client.config.requestHandler as { readonly configProvider?: unknown };
  const settings: unknown = await handler.configProvider;
  if (typeof settings !== "object" || settings === null) throw new Error("the client's requestHandler keeps no settings");
  return settings as Readonly<Record<string, unknown>>;
}
