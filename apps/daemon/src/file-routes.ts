import type { DurableControlPlane } from "@requena-bots/control-plane";
import { contentDispositionName } from "./inbox-routes.js";
import { json, param, route, type Route } from "./routing.js";

/**
 * The files that bots created for the owner. `isGovernedPath` covers the whole group, so every route
 * needs governed access. A download carries `nosniff`, a sandboxing CSP, and
 * `Content-Disposition: attachment`, so a browser never renders it as a page of the daemon.
 */
export function createFileRoutes(controlPlane: DurableControlPlane): readonly Route[] {
  return [
    route("GET", "/api/files", (context) =>
      json({ files: controlPlane.listGeneratedFiles(context.query.get("sessionId") ?? undefined) })
    ),
    route("GET", "/api/files/:id", (context) => {
      const { record, bytes } = controlPlane.getGeneratedFile(param(context, "id"));
      return {
        kind: "file",
        mimeType: record.mimeType,
        filename: contentDispositionName(record.filename),
        bytes
      };
    }),
    route("DELETE", "/api/files/:id", (context) => {
      const id = param(context, "id");
      controlPlane.deleteGeneratedFile(id);
      return json({ deleted: true, id });
    })
  ];
}
