import * as S from "@requena-bots/shared";

type JsonRequest = (path: string, method?: string, data?: unknown) => Promise<unknown>;

export function governed(json: JsonRequest, segment: (id: string) => string) {
  function item(collection: string, id: string) {
    return collection + "/" + segment(S.IdSchema.parse(id));
  }
  async function list<T>(path: string, key: string, schema: { parse: (raw: unknown) => T }) {
    const data = await json(path);
    if (!data || typeof data !== "object") throw new Error("Faltan datos de tu Mac.");
    return schema.parse(Reflect.get(data, key));
  }
  async function remove(path: string) {
    const result = await json(path, "DELETE");
    if (!result || typeof result !== "object" || !("deleted" in result) || result.deleted !== true)
      throw new Error("No sé si se ha borrado.");
  }
  const zone = (id: string) => item("sandboxes", id);
  const server = (id: string) => item("mcp/servers", id);
  const secret = (id: string) => item("vault/secrets", id);
  const hook = (id: string) => item("hooks", id);
  const skill = (id: string) => item("skills", id);
  const routine = (id: string) => item("routines", id);
  const trigger = (id: string, triggerId: string) => item(routine(id) + "/triggers", triggerId);
  const page = (id: string) => item("pages", id);
  const block = (id: string, blockId: string) => item(page(id) + "/blocks", blockId);
  const proactivity = (id: string) => item("bots", id) + "/proactivity";
  const filter = (botId?: string) => (botId ? "?botId=" + encodeURIComponent(S.IdSchema.parse(botId)) : "");
  return {
    sandboxes: async () => S.SandboxListResponseSchema.parse(await json("sandboxes")),
    wake: async (id: string) => S.SandboxZoneSummarySchema.parse(await json(zone(id) + "/wake", "POST")),
    hibernate: async (id: string) =>
      S.SandboxZoneSummarySchema.parse(await json(zone(id) + "/hibernate", "POST")),
    updatePolicy: async (id: string, input: S.UpdateSandboxPolicyRequest) =>
      S.SandboxZoneSummarySchema.parse(
        await json(zone(id) + "/policy", "PUT", S.UpdateSandboxPolicyRequestSchema.parse(input))
      ),
    mcpServers: () => list("mcp/servers", "servers", S.McpServerRecordSchema.array()),
    createServer: async (input: S.CreateMcpServerRequest) =>
      S.McpServerRecordSchema.parse(
        await json("mcp/servers", "POST", S.CreateMcpServerRequestSchema.parse(input))
      ),
    patchServer: async (id: string, input: S.PatchMcpServerRequest) =>
      S.McpServerRecordSchema.parse(
        await json(server(id), "PATCH", S.PatchMcpServerRequestSchema.parse(input))
      ),
    deleteServer: (id: string) => remove(server(id)),
    invokeTool: async (id: string, input: S.InvokeMcpToolRequest) =>
      S.McpInvocationOutcomeSchema.parse(
        await json(server(id) + "/invoke", "POST", S.InvokeMcpToolRequestSchema.parse(input))
      ),
    vaultSecrets: () => list("vault/secrets", "secrets", S.VaultSecretMetadataSchema.array()),
    createSecret: async (input: S.CreateVaultSecretRequest) =>
      S.VaultSecretMetadataSchema.parse(
        await json("vault/secrets", "POST", S.CreateVaultSecretRequestSchema.parse(input))
      ),
    rotateSecret: async (id: string, input: S.RotateVaultSecretRequest) =>
      S.VaultSecretMetadataSchema.parse(
        await json(secret(id) + "/rotate", "POST", S.RotateVaultSecretRequestSchema.parse(input))
      ),
    deleteSecret: (id: string) => remove(secret(id)),
    hooks: () => list("hooks", "hooks", S.InferenceHookRecordSchema.array()),
    createHook: async (input: S.CreateInferenceHookRequest) =>
      S.InferenceHookWithSecretSchema.parse(
        await json("hooks", "POST", S.CreateInferenceHookRequestSchema.parse(input))
      ),
    patchHook: async (id: string, input: S.PatchInferenceHookRequest) =>
      S.InferenceHookRecordSchema.parse(
        await json(hook(id), "PATCH", S.PatchInferenceHookRequestSchema.parse(input))
      ),
    deleteHook: (id: string) => remove(hook(id)),
    rotateHook: async (id: string) =>
      S.InferenceHookWithSecretSchema.parse(await json(hook(id) + "/rotate-secret", "POST")),
    probeHook: async (id: string) =>
      S.InferenceHookRecordSchema.parse(await json(hook(id) + "/probe", "POST")),
    skillTemplates: () => list("skills/templates", "templates", S.DailySkillTemplateViewSchema.array()),
    installSkillTemplate: async (id: string) =>
      S.SkillRecordSchema.parse(await json(item("skills/templates", id) + "/install", "POST")),
    skills: () => list("skills", "skills", S.SkillRecordSchema.array()),
    createSkill: async (input: S.CreateSkillRequest) =>
      S.SkillRecordSchema.parse(await json("skills", "POST", S.CreateSkillRequestSchema.parse(input))),
    patchSkill: async (id: string, input: S.PatchSkillRequest) =>
      S.SkillRecordSchema.parse(await json(skill(id), "PATCH", S.PatchSkillRequestSchema.parse(input))),
    deleteSkill: (id: string) => remove(skill(id)),
    publishSkill: async (id: string) => S.SkillRecordSchema.parse(await json(skill(id) + "/publish", "POST")),
    unpublishSkill: async (id: string) =>
      S.SkillRecordSchema.parse(await json(skill(id) + "/unpublish", "POST")),
    syncSkill: async (id: string, targetBotId: string) =>
      S.SkillRecordSchema.parse(
        await json(skill(id) + "/sync", "POST", S.SyncSkillRequestSchema.parse({ targetBotId }))
      ),
    routines: (botId?: string) => list("routines" + filter(botId), "routines", S.RoutineRecordSchema.array()),
    createRoutine: async (input: S.CreateRoutineRequest) =>
      S.RoutineRecordSchema.parse(await json("routines", "POST", S.CreateRoutineRequestSchema.parse(input))),
    patchRoutine: async (id: string, input: S.PatchRoutineRequest) =>
      S.RoutineRecordSchema.parse(await json(routine(id), "PATCH", S.PatchRoutineRequestSchema.parse(input))),
    compileRoutineCode: async (id: string, input: S.CompileRoutineCodeRequest) =>
      S.RoutineCodeDraftSchema.parse(
        await json(routine(id) + "/compile-code", "POST", S.CompileRoutineCodeRequestSchema.parse(input))
      ),
    deleteRoutine: (id: string) => remove(routine(id)),
    addTrigger: async (id: string, input: S.CreateRoutineTriggerRequest) =>
      S.RoutineTriggerWithSecretSchema.parse(
        await json(routine(id) + "/triggers", "POST", S.CreateRoutineTriggerRequestSchema.parse(input))
      ),
    deleteTrigger: (id: string, triggerId: string) => remove(trigger(id, triggerId)),
    rotateTrigger: async (id: string, triggerId: string) =>
      S.RoutineTriggerWithSecretSchema.parse(await json(trigger(id, triggerId) + "/rotate-secret", "POST")),
    runs: (id: string) => list(routine(id) + "/runs", "runs", S.RoutineRunRecordSchema.array()),
    testRoutine: async (id: string) =>
      S.RoutineRunRecordSchema.parse(await json(routine(id) + "/test", "POST")),
    tickRoutines: async () => S.RoutineTickResultSchema.parse(await json("routines/tick", "POST")),
    setProactivity: async (id: string, enabled: boolean) =>
      S.ProactivityStateSchema.parse(
        await json(proactivity(id), "POST", S.SetProactivityRequestSchema.parse({ enabled }))
      ),
    rejectProactivity: async (id: string) =>
      S.ProactivityStateSchema.parse(
        await json(proactivity(id) + "/reject", "POST", S.RejectProactivityRequestSchema.parse({}))
      ),
    tickProactivity: async (input: S.ProactivityTickRequest) =>
      S.ProactivityTickResultSchema.parse(
        await json("proactivity/tick", "POST", S.ProactivityTickRequestSchema.parse(input))
      ),
    expenses: async (month?: string) =>
      S.ExpenseViewSchema.parse(await json("expenses" + (month ? "?month=" + encodeURIComponent(month) : ""))),
    expenseItems: (month: string) => list("expenses/items?month=" + encodeURIComponent(month), "items", S.ExpenseRecordSchema.array()),
    addExpense: async (input: S.AddExpenseRequest) =>
      S.ExpenseRecordSchema.parse(await json("expenses/items", "POST", S.AddExpenseRequestSchema.parse(input))),
    patchExpense: async (id: string, input: S.PatchExpense) =>
      S.ExpenseRecordSchema.parse(await json(item("expenses/items", id), "PATCH", S.PatchExpenseSchema.parse(input))),
    deleteExpense: (id: string) => remove(item("expenses/items", id)),
    setExpenseGoals: async (input: S.ExpenseGoalsInput) =>
      S.ExpenseGoalsSchema.parse(await json("expenses/goals", "PUT", S.ExpenseGoalsInputSchema.parse(input))),
    restoreExpenseBoard: async () => S.ExpenseBoardSchema.parse(await json("expenses/board/restore", "POST")),
    settleExpensePair: async (input: S.SettleExpensePairRequest) =>
      S.ExpenseRecordSchema.parse(await json("expenses/pairs", "POST", S.SettleExpensePairRequestSchema.parse(input))),
    importExpenses: async (text: string) =>
      S.ExpenseImportResultSchema.parse(await json("expenses/import", "POST", S.ImportExpensesRequestSchema.parse({ text }))),
    pages: (botId?: string) => list("pages" + filter(botId), "pages", S.PageRecordSchema.array()),
    page: async (id: string) => S.PageRecordSchema.parse(await json(page(id))),
    createPage: async (input: S.CreatePageRequest) =>
      S.PageRecordSchema.parse(await json("pages", "POST", S.CreatePageRequestSchema.parse(input))),
    patchPage: async (id: string, input: S.PatchPageRequest) =>
      S.PageRecordSchema.parse(await json(page(id), "PATCH", S.PatchPageRequestSchema.parse(input))),
    deletePage: (id: string) => remove(page(id)),
    togglePageChecklist: async (id: string, input: S.ToggleChecklistItemRequest) =>
      S.PageRecordSchema.parse(await json(page(id) + "/checklist", "POST", S.ToggleChecklistItemRequestSchema.parse(input))),
    refreshPage: async (id: string) => S.PageRecordSchema.parse(await json(page(id) + "/refresh", "POST")),
    commentBlock: async (id: string, blockId: string, input: S.CommentOnPageBlockRequest) =>
      S.PageRecordSchema.parse(
        await json(block(id, blockId) + "/comment", "POST", S.CommentOnPageBlockRequestSchema.parse(input))
      ),
    triggerBlock: async (id: string, blockId: string, input: S.TriggerPageActionRequest = {}) =>
      S.PageActionResultSchema.parse(
        await json(block(id, blockId) + "/trigger", "POST", S.TriggerPageActionRequestSchema.parse(input))
      )
  };
}

export function connections(json: JsonRequest, segment: (id: string) => string) {
  const endpoint = (id: string) => "provider-endpoints/" + segment(S.IdSchema.parse(id));
  return {
    endpoints: async () => {
      const result = await json("provider-endpoints");
      if (!result || typeof result !== "object" || !("endpoints" in result))
        throw new Error("Faltan los modelos guardados.");
      return S.ProviderEndpointRecordSchema.array().parse(result.endpoints);
    },
    createEndpoint: async (input: S.CreateProviderEndpointRequest) =>
      S.ProviderEndpointRecordSchema.parse(
        await json("provider-endpoints", "POST", S.CreateProviderEndpointRequestSchema.parse(input))
      ),
    patchEndpoint: async (id: string, patch: S.PatchProviderEndpointRequest) =>
      S.ProviderEndpointRecordSchema.parse(
        await json(endpoint(id), "PATCH", S.PatchProviderEndpointRequestSchema.parse(patch))
      ),
    deleteEndpoint: async (id: string) => {
      const result = await json(endpoint(id), "DELETE");
      if (!result || typeof result !== "object" || !("deleted" in result) || result.deleted !== true)
        throw new Error("No sé si se ha borrado.");
    },
    testEndpoint: async (id: string) =>
      S.ProviderEndpointTestResultSchema.parse(await json(endpoint(id) + "/test", "POST")),
    catalog: async () => {
      const result = await json("integrations/catalog");
      if (
        !result ||
        typeof result !== "object" ||
        !("integrations" in result) ||
        !Array.isArray(result.integrations) ||
        !("allowStdioMcpServers" in result)
      )
        throw new Error("Falta la lista de apps.");
      const entries: S.IntegrationCatalogView[] = [];
      for (const raw of result.integrations as unknown[]) {
        if (!raw || typeof raw !== "object" || !("id" in raw) || !("installedServerIds" in raw))
          throw new Error("Una app de la lista no se entiende.");
        const template = S.INTEGRATION_CATALOG.find((item) => item.id === raw.id);
        if (template)
          entries.push({
            ...template,
            installedServerIds: S.McpServerIdSchema.array().parse(raw.installedServerIds)
          });
      }
      return { entries, stdio: result.allowStdioMcpServers === true };
    },
    install: async (input: S.InstallIntegrationRequest) =>
      S.InstallIntegrationResultSchema.parse(
        await json("integrations/install", "POST", S.InstallIntegrationRequestSchema.parse(input))
      ),
    discover: async (id: string, apply = false) =>
      S.McpDiscoveryResultSchema.parse(
        await json("mcp/servers/" + segment(S.McpServerIdSchema.parse(id)) + "/discover", "POST", { apply })
      )
  };
}
