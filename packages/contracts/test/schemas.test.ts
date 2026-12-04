/**
 * Schema tests that need no server: the provider data and interface types (valid and invalid samples), the JSON Schema
 * export of every route, the event-stream parser, and RECORDED samples for the answers the isolated fixture cannot
 * produce (they need a live VS Code, a real `claude` process, a paired phone or a model). A recorded sample is either
 * the output of the real server function (called in-process, marked FUNCTION) or a hand-built object copied from the
 * server code that builds it (marked BUILT, with the file named); both are validated exactly like a served answer.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ApprovalPolicy,
  AutoAcceptEvent,
  allResponseSchemas,
  CAPABILITIES,
  CapabilityMap,
  Decision,
  Detection,
  EnginePanel,
  Failure,
  FinishJob,
  JarvisTalkReply,
  JefeLaunchReply,
  LanPairing,
  LanStatus,
  LiveNotice,
  OpenSpec,
  PanelPending,
  PanelState,
  PendingNone,
  PendingRequest,
  type ProviderAdapter,
  ProviderId,
  parseLiveMessage,
  ROUTES,
  ROW_STATE_OF,
  rowStateOf,
  SessionEvent,
  SessionPage,
  SessionRow,
  SessionSummary,
  SnapshotReply,
  toJsonSchema,
  Usage,
  VsState,
  WatchedEvent,
} from "../src/index.ts";
import { assertShape } from "./harness.ts";

const SID = ["11111111", "2222", "3333", "4444", "555555555555"].join("-");
const NOW = "2026-12-02T10:00:00.000Z";

describe("provider data schemas", () => {
  it("accepts the five provider ids and refuses another", () => {
    for (const id of ["claude", "codex", "gemini", "copilot", "acp"]) assert.equal(ProviderId.parse(id), id);
    assert.equal(ProviderId.safeParse("openai").success, false);
  });

  it("a capability map has every capability, each with a mode", () => {
    const all = Object.fromEntries(CAPABILITIES.map((c) => [c, "files"]));
    assert.equal(CapabilityMap.safeParse(all).success, true);
    const { observe: _drop, ...partial } = all;
    assert.equal(CapabilityMap.safeParse(partial).success, false, "a missing capability is refused");
    assert.equal(CapabilityMap.safeParse({ ...all, send: "maybe" }).success, false, "an unknown mode is refused");
    assert.equal(CAPABILITIES.length, 11);
  });

  it("a session summary parses with the optional fields absent, and refuses a wrong state or owner", () => {
    const minimal = { provider: "codex", id: "abc", state: "unknown", owner: "external" };
    assertShape(SessionSummary, minimal, "minimal summary");
    const full = {
      provider: "acp",
      agent: "opencode",
      id: "abc",
      title: "T",
      cwd: "C:/work",
      startedAt: NOW,
      updatedAt: NOW,
      model: "m",
      state: "waiting",
      waitingFor: "permission",
      pid: 42,
      owner: "suite",
      usage: { inputTokens: 1, outputTokens: 2, costUsd: 0.1, costBasis: "estimated" },
      storagePath: "C:/x/y.jsonl",
      formatVersion: "1.2.3",
    };
    assertShape(SessionSummary, full, "full summary");
    assert.equal(SessionSummary.safeParse({ ...minimal, state: "paused" }).success, false);
    assert.equal(SessionSummary.safeParse({ ...minimal, owner: "me" }).success, false);
    assert.equal(SessionSummary.safeParse({ ...minimal, id: "" }).success, false);
    assert.equal(SessionSummary.safeParse({ ...minimal, waitingFor: "nothing" }).success, false);
  });

  it("usage needs a cost basis and refuses negative counts", () => {
    assertShape(Usage, { costBasis: "none" }, "usage");
    assert.equal(Usage.safeParse({ inputTokens: 1 }).success, false);
    assert.equal(Usage.safeParse({ inputTokens: -1, costBasis: "reported" }).success, false);
    assert.equal(Usage.safeParse({ costBasis: "guessed" }).success, false);
  });

  const events: unknown[] = [
    { type: "message", role: "user", text: "hi", at: NOW },
    { type: "message", role: "assistant", text: "hello" },
    { type: "reasoning", text: "thinking" },
    { type: "toolStart", toolId: "t1", tool: "Bash", input: { command: "ls" } },
    { type: "toolEnd", toolId: "t1", ok: true, output: "a b" },
    {
      type: "approvalRequest",
      requestId: "r1",
      tool: "Bash",
      input: { command: "rm -rf x" },
      options: [
        { id: "o1", label: "Allow once", kind: "allow_once" },
        { id: "o2", label: "Deny", kind: "deny" },
      ],
    },
    { type: "approvalResolved", requestId: "r1", decision: "allow" },
    { type: "turnStart" },
    { type: "turnEnd", usage: { outputTokens: 5, costBasis: "none" } },
    { type: "state", state: "waiting", waitingFor: "question" },
    { type: "usage", usage: { inputTokens: 3, costBasis: "reported", costUsd: 0.01 } },
    { type: "error", message: "a file did not parse", code: "parse", fatal: false },
  ];

  it("every session event type parses, and the union is closed", () => {
    for (const e of events) assertShape(SessionEvent, e, `event ${(e as { type: string }).type}`);
    assert.equal(
      new Set(events.map((e) => (e as { type: string }).type)).size,
      11,
      "spec section 4 lists 11 event types",
    );
    assert.equal(SessionEvent.safeParse({ type: "toolUse", toolId: "t" }).success, false);
    assert.equal(SessionEvent.safeParse({ type: "message", role: "system", text: "x" }).success, false);
    assert.equal(
      SessionEvent.safeParse({ type: "approvalRequest", requestId: "", tool: "x", options: [] }).success,
      false,
    );
    assert.equal(
      SessionEvent.safeParse({ type: "approvalResolved", requestId: "r", decision: "maybe" }).success,
      false,
    );
  });

  it("a watched event carries its session id", () => {
    assertShape(WatchedEvent, { type: "turnStart", sessionId: "s1" }, "watched");
    assert.equal(WatchedEvent.safeParse({ type: "turnStart" }).success, false);
  });

  it("a decision is allow with a scope, or deny with an optional message", () => {
    assertShape(Decision, { behavior: "allow", scope: "once" }, "allow once");
    assertShape(
      Decision,
      { behavior: "allow", scope: "persist", updatedInput: { command: "ls -la" } },
      "allow persist",
    );
    assertShape(Decision, { behavior: "deny", message: "not now" }, "deny");
    assertShape(Decision, { behavior: "deny" }, "deny without message");
    assert.equal(Decision.safeParse({ behavior: "allow" }).success, false, "allow needs a scope");
    assert.equal(Decision.safeParse({ behavior: "allow", scope: "forever" }).success, false);
    assert.equal(Decision.safeParse({ behavior: "ask" }).success, false);
    assert.deepEqual(ApprovalPolicy.options, ["ask", "acceptEdits", "plan", "bypass"]);
  });

  it("a session page, detection and open spec parse with their rules", () => {
    const summary = { provider: "claude", id: "abc", state: "idle", owner: "external" };
    assertShape(SessionPage, { session: summary, events, hasMore: false }, "page");
    assertShape(SessionPage, { session: summary, events: [], cursor: "c1", hasMore: true }, "page with cursor");
    assert.equal(
      SessionPage.safeParse({ session: summary, events: [{ type: "nope" }], hasMore: false }).success,
      false,
    );
    assertShape(
      Detection,
      { installed: true, version: "2.1.287", tested: ["2.1.287"], executable: "C:/bin/claude.exe" },
      "detect",
    );
    assertShape(Detection, { installed: false, tested: [] }, "detect missing tool");
    assert.equal(Detection.safeParse({ installed: true }).success, false, "tested is required");
    assertShape(OpenSpec, { cwd: "C:/work", prompt: "go", approval: "ask", resume: "abc" }, "open spec");
    assert.equal(OpenSpec.safeParse({ cwd: "" }).success, false);
  });

  it("maps the neutral state to the row state the API serves today", () => {
    assert.deepEqual(ROW_STATE_OF, {
      working: "trabajando",
      waiting: "necesita_input",
      idle: "esperando",
      closed: "cerrada",
      unknown: "esperando",
    });
    assert.equal(rowStateOf("waiting"), "necesita_input");
    const states = new Set(["necesita_input", "esperando", "trabajando", "en_pausa", "vacia", "cerrada"]);
    for (const v of Object.values(ROW_STATE_OF)) assert.ok(states.has(v));
  });

  it("a fake adapter satisfies the ProviderAdapter interface (checked by tsc)", async () => {
    const adapter = {
      id: "claude",
      detect: async () => ({ installed: true, tested: ["2.1.287"] }),
      capabilities: () => Object.fromEntries(CAPABILITIES.map((c) => [c, "files"])) as never,
      async *listSessions() {
        yield { provider: "claude", id: "abc", state: "idle", owner: "external" } as const;
      },
      readSession: async () => ({
        session: { provider: "claude", id: "abc", state: "idle", owner: "external" },
        events: [],
        hasMore: false,
      }),
      async *watch() {
        yield { type: "turnStart", sessionId: "abc" } as const;
      },
    } satisfies ProviderAdapter;
    const listed = [];
    for await (const s of adapter.listSessions()) listed.push(s);
    assert.equal(listed.length, 1);
    assertShape(Detection, await adapter.detect(), "detect");
    assertShape(SessionSummary, listed[0], "listed");
  });
});

describe("the event stream", () => {
  it("parses an SSE message and skips comment lines", () => {
    assert.deepEqual(parseLiveMessage('data: {"seq":3,"tipo":"texto","texto":"hola"}\n\n'), {
      seq: 3,
      tipo: "texto",
      texto: "hola",
    });
    assert.equal(parseLiveMessage(": ping\n\n"), null);
    assert.equal(parseLiveMessage(": ok\n\n"), null);
    assert.throws(() => parseLiveMessage('data: {"seq":1,"tipo":"desconocido","texto":null}'));
  });

  it("every tipo the manager emits is declared", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync(new URL("../../../src/panel-cli/manager.mjs", import.meta.url), "utf8");
    const emitted = new Set([...src.matchAll(/tipo: "([a-z_]+)"/g)].map((m) => m[1]));
    const declared = new Set([
      "inicio",
      "texto",
      "herramienta",
      "fin_turno",
      "permiso",
      "permiso_resuelto",
      "usuario",
      "aviso",
      "error",
      "proceso",
      "cerrada",
    ]);
    assert.deepEqual([...emitted].sort(), [...declared].sort());
    for (const t of declared) assertShape(LiveNotice, { seq: 1, tipo: t, texto: null }, `notice ${t}`);
  });
});

describe("JSON Schema export", () => {
  it("converts the response schema of every route", () => {
    const all = allResponseSchemas();
    assert.equal(Object.keys(all).length, ROUTES.length);
    for (const r of ROUTES) {
      const js = toJsonSchema(r.id);
      assert.equal(typeof js, "object", r.id);
      assert.ok(js.$schema || js.type || js.anyOf || js.oneOf || js.const || js.enum, `${r.id}: an empty schema`);
    }
  });

  it("converts the body and the query of every route that has them", () => {
    for (const r of ROUTES) {
      if (r.body) assert.equal(typeof toJsonSchema(r.id, "body"), "object", `${r.id} body`);
      if (r.query) {
        const q = toJsonSchema(r.id, "query") as { properties?: Record<string, unknown> };
        assert.ok(q.properties, `${r.id} query`);
      }
    }
  });

  it("describes a known route precisely and refuses an unknown id or part", () => {
    const js = toJsonSchema("config.public") as {
      type: string;
      required: string[];
      properties: Record<string, { type?: string }>;
    };
    assert.equal(js.type, "object");
    assert.ok(js.required.includes("perfil"));
    assert.equal(js.properties.sesiones_cli?.type, "boolean");
    assert.ok(!js.required.includes("providers"), "the additive suite field is optional");
    assert.throws(() => toJsonSchema("no.such.route"), /unknown route id/);
    assert.throws(() => toJsonSchema("config.public", "body"), /no body schema/);
  });
});

describe("recorded samples for the answers the fixture cannot produce", () => {
  /** FUNCTION: the real server functions, called in-process on an isolated environment. */
  it("FUNCTION: the pending-request classifier output for each kind of request", async () => {
    process.env.PANEL_CONFIG ??= "C:/nonexistent/panel-contracts.json";
    // A computed specifier: the server module is JavaScript with JSDoc types, outside this package's type check.
    const serverModule = "../../../src/sessions/pending.mjs";
    const { classifyRequest } = (await import(serverModule)) as {
      classifyRequest: (c: object, at?: string | null) => unknown;
    };
    const calls = [
      { id: "t1", name: "Bash", input: { command: "ls", description: "List" } },
      { id: "t2", name: "Edit", input: { file_path: "C:/a/b.txt", old_string: "a", new_string: "b" } },
      { id: "t3", name: "Write", input: { file_path: "C:/a/c.txt", content: "x" } },
      { id: "t4", name: "ExitPlanMode", input: { plan: "1. do" } },
      { id: "t5", name: "WebFetch", input: { url: "https://example.com" } },
      {
        id: "t6",
        name: "AskUserQuestion",
        input: { questions: [{ question: "Which?", header: "H", options: [{ label: "A", description: "a" }] }] },
      },
    ];
    const kinds = new Set<string>();
    for (const c of calls) {
      const r = classifyRequest(c, NOW) as { kind: string };
      assertShape(PendingRequest, r, `classifyRequest ${c.name}`);
      kinds.add(r.kind);
      // The panel session adds its fields (engine.mjs panelPending).
      assertShape(
        PanelPending,
        { ...(r as object), motor: "panel", request_id: "req-1", recordable: true, en_cola: 1 },
        `panel ${c.name}`,
      );
    }
    assert.deepEqual([...kinds].sort(), ["choice", "command", "edit", "plan", "tool"]);
    assertShape(PanelPending, { pending: false, motor: "panel" }, "panel nothing pending");
    assertShape(PendingNone, { pending: false }, "nothing pending");
  });

  /** BUILT: src/panel-cli/manager.mjs (state), engine.mjs (EnginePanel), escalation.mjs (TaskState). */
  it("BUILT: a panel session state and its row marks", () => {
    const task = {
      cmd: "npm test",
      estado: "trabajando",
      detalle: "intento 1 de 3",
      intento: 1,
      max_intentos: 3,
      nivel: { model: "sonnet", effort: "medium" },
      verificando: false,
      historial: [{ intento: 1, model: "sonnet", effort: "medium", ok: false, codigo: 1, ms: 1200, at: NOW }],
      ultima: { ok: false, codigo: "timeout", salida: "failed" },
    };
    const panel = {
      vivo: true,
      estado: "permiso",
      model: "sonnet",
      modo: "default",
      effort: null,
      costo: 0.12,
      pendientes: 1,
      ultimo_error: null,
      tarea: task,
    };
    assertShape(EnginePanel, panel, "engine panel");
    const state = {
      session_id: SID,
      cwd: "C:/work",
      model: null,
      modo: "default",
      effort: "medium",
      vivo: true,
      pid: 123,
      estado: "permiso",
      costo: 0.12,
      pendientes: [
        {
          request_id: "r1",
          herramienta: "Bash",
          input: { command: "ls" },
          descripcion: "List",
          sugerencias: [{ type: "addRules" }],
          decision: false,
          at: NOW,
        },
      ],
      reglas: ["Bash(ls:*)"],
      ultimo_error: null,
    };
    assertShape(PanelState, state, "panel state");
  });

  it("BUILT: a session row of a panel-owned session carries panel, dos_duenos and the suite fields", () => {
    const row = {
      session_id: SID,
      short_id: "11111111",
      state: "necesita_input",
      title: "t",
      auto_title: null,
      pinned: false,
      custom_title: null,
      archived: false,
      unseen: false,
      finished_at: null,
      note: null,
      note_kind: null,
      auto_accept: false,
      edited_files: [],
      assets: [],
      work_items: [],
      prs: [],
      context_pct: null,
      context_tokens: null,
      todos: [{ text: "a", status: "pending" }, { text: null }],
      last_action: { label: null, at: null },
      conflicts: [],
      workspace: null,
      cwd: null,
      repos: [],
      git_branch: null,
      first_prompt: null,
      last_prompt: null,
      last_response: null,
      needs_input_detail: null,
      asks_question: false,
      open_url: "vscode://x",
      turn_started_at: null,
      last_turn_secs: null,
      last_activity: null,
      started_at: null,
      entrypoint: null,
      model: null,
      transcript_mb: null,
      transcript_path: null,
      hooks_active: false,
      incognito: false,
      motor: "panel",
      dos_duenos: true,
      panel: {
        vivo: false,
        estado: "dormida",
        model: null,
        modo: "default",
        effort: null,
        costo: 0,
        pendientes: 0,
        ultimo_error: null,
        tarea: null,
      },
      provider: "claude",
      capabilities: Object.fromEntries(CAPABILITIES.map((c) => [c, "both"])),
    };
    assertShape(SessionRow, row, "panel row");
  });

  /** BUILT: src/server/lan.mjs (lanState with a device, createPairing success). */
  it("BUILT: the phone access state with a paired device, and a pairing", () => {
    assertShape(
      LanStatus,
      {
        ok: true,
        enabled: true,
        puerto: 7820,
        escuchando: ["192.168.1.20"],
        direccion: "192.168.1.20",
        direcciones: [{ nombre: "Wi-Fi", address: "192.168.1.20", virtual: false }],
        error: null,
        dispositivos: [
          { id: "ab12", nombre: "iPhone", creado: NOW, visto: NOW, vence: NOW, ip: "192.168.1.55", vencido: false },
        ],
      },
      "lan on",
    );
    assertShape(
      LanPairing,
      { ok: true, url: "http://192.168.1.20:7820/emparejar?c=abc", qr: "<svg/>", vence: NOW },
      "pairing",
    );
    assertShape(LanPairing, { ok: false, reason: "sin_direccion" }, "pairing refused");
  });

  /** BUILT: src/server/routes/jefe.mjs and jarvis.mjs success answers (they launch `claude -p`). */
  it("BUILT: the Jefe launch and Jarvis answers that start a session", () => {
    const opcion = { accion: "retomar", motivo: "x", proyecto: "p" };
    assertShape(JefeLaunchReply, { ok: true, session_id: SID, opcion, cwd: "C:/work" }, "launch");
    assertShape(JefeLaunchReply, { ok: true, session_id: SID, opcion, enviado: true, dir: "x" }, "send to chat");
    assertShape(
      JefeLaunchReply,
      { ok: false, reason: "cwd", error: "La carpeta no existe", paso: "crear_hilo" },
      "launch failure",
    );
    assertShape(JarvisTalkReply, { ok: true, session_id: SID, nueva: true }, "jarvis created");
    assertShape(JarvisTalkReply, { ok: true, session_id: SID, nueva: false, en_cola: true }, "jarvis queued");
  });

  /** BUILT: src/projects/finish.mjs finish job in each mode. */
  it("BUILT: a finish job in progress and finished", () => {
    const job = {
      ok: true,
      sid: SID,
      modo: "hilo",
      project: "p",
      hilo: "uno",
      hiloFile: "uno.md",
      transcript: "C:/t.jsonl",
      live: true,
      cerrar: true,
      paso: "ficha",
      detalle: null,
      inicio: NOW,
      fin: null,
      error: null,
    };
    assertShape(FinishJob, job, "finish running");
    assertShape(
      FinishJob,
      {
        ...job,
        ya: true,
        panel: false,
        paso: "listo",
        fin: NOW,
        ficha_result: { ok: true, result: "ok" },
        aprendizajes_result: null,
        cerrar_result: { ok: false, reason: "keyboard_disabled" },
        archivada: true,
      },
      "finish done",
    );
    assertShape(
      FinishJob,
      {
        ...job,
        modo: "incognito",
        paso: "borrar",
        borrar_result: { ok: true, sid: SID, borrados: ["a"], failed: [] },
      },
      "finish incognito",
    );
  });

  /** BUILT: src/automation/auto-accept.mjs (record, recordPanelAutoAccept) and the UI worker replies. */
  it("BUILT: auto-accept events, the UI worker snapshot and a VS Code script failure", () => {
    assertShape(
      AutoAcceptEvent,
      {
        at: NOW,
        session_id: SID,
        status: "approved",
        reason: "panel_cli",
        attempt: 1,
        tool: "Bash",
        request_id: "r",
        window: null,
        button: null,
      },
      "panel event",
    );
    assertShape(
      AutoAcceptEvent,
      { at: NOW, session_id: SID, status: "failed", reason: "no_button", attempt: 2, detail: "x", via: "uia" },
      "worker event with an extra field",
    );
    assertShape(
      SnapshotReply,
      { ok: true, windows: [{ title: "w", tabs: [] }], id: 4, ms: 80, op: "snapshot" },
      "snapshot",
    );
    assertShape(
      VsState,
      { ok: false, reason: "script_error", detail: "x", sesiones: { vivas: 0, trabajando: [] } },
      "vscode failure",
    );
  });

  it("a failure envelope needs ok false and a reason", () => {
    assertShape(Failure, { ok: false, reason: "x" }, "failure");
    assert.equal(Failure.safeParse({ ok: true, reason: "x" }).success, false);
    assert.equal(Failure.safeParse({ ok: false }).success, false);
  });
});
