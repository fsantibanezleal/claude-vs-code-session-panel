/**
 * Every typedef of the front end (src/web/js/api-types.js and project-types.js, the types of the JSON the server sends)
 * has its schema in `@agent-sessions/contracts`. The two lists are read from the files, so a typedef added later without
 * a schema fails here; the mapping below is the coverage list (typedef name to the exported schema).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import * as contracts from "../src/index.ts";
import { ROOT } from "./harness.ts";

/** The names of the `@typedef`s of a JSDoc file: the identifier after the (possibly multi-line, nested) `{...}` type. */
export function typedefNames(text: string): string[] {
  const names: string[] = [];
  let from = 0;
  for (;;) {
    const at = text.indexOf("@typedef", from);
    if (at < 0) break;
    let i = at + "@typedef".length;
    while (/\s|\*/.test(text[i] ?? "")) i++;
    if (text[i] === "{") {
      let depth = 0;
      for (; i < text.length; i++) {
        if (text[i] === "{") depth++;
        else if (text[i] === "}" && --depth === 0) {
          i++;
          break;
        }
      }
    }
    const m = /^[\s*]*([A-Za-z][A-Za-z0-9]*)/.exec(text.slice(i));
    if (m?.[1]) names.push(m[1]);
    from = i;
  }
  return names;
}

/** typedef name -> the schema that stands for it. Same name unless the schemas use the suite's English naming. */
const SAME = [
  "SessionState",
  "Asset",
  "PrRef",
  "Conflict",
  "SessionRow",
  "RepoClash",
  "SessionsPayload",
  "ActionResult",
  "AttachmentResult",
  "GitRepoState",
  "PrStateLabel",
  "GitPr",
  "PendingDetail",
  "PendingQuestion",
  "PendingRequest",
  "PendingNone",
  "PendingItem",
  "PendingPayload",
  "SessionTurn",
  "SessionDetail",
  "AutoAcceptEvent",
  "AutoAcceptOpen",
  "AutoAcceptStatus",
  "TokenCount",
  "DaySession",
  "DayActivity",
  "SearchResult",
  "SearchPayload",
  "VsWindowState",
  "EnginePanel",
  "TaskState",
  "CacheState",
  "TopSession",
  "MainModelCost",
  "MonthAnalysis",
  "PanelPending",
  "PermissionPrompt",
  "PanelState",
  "LiveNotice",
  "PanelFailure",
  "NewSessionReply",
  "ToVscodeReply",
  "ToPanelReply",
  "PanelReply",
  "MotorReply",
  "LanAddress",
  "LanDevice",
  "LanStatus",
  "LanPairing",
  "Failure",
  "Story",
  "SessionInfo",
  "HiloEscriba",
  "Hilo",
  "ThreadPr",
  "ThreadOverview",
  "Chat",
  "Reserva",
  "Instrucciones",
  "Project",
  "ClashSession",
  "HistoryStatus",
  "ProjectsPayload",
  "SueltosStatus",
  "CostoHilo",
  "CostoProyecto",
  "CostosPayload",
  "AlertsPayload",
  "TextoReply",
  "Sugerencia",
  "Asignacion",
  "AsignacionesPayload",
  "SeedReply",
  "FinishJob",
  "FinishReply",
  "HistoryItem",
  "DiffReply",
] as const;
const RENAMED: Record<string, string> = {
  GitInfo: "GitInfo",
  VsState: "VsState",
  VsActionReply: "VsActionReply",
  Choque: "Choque",
  CrearProyectoReply: "CreateProjectReply",
  CrearHiloReply: "CreateThreadReply",
  GuardarHiloReply: "SaveThreadReply",
  MoverHiloReply: "MoveThreadReply",
  SacarHiloReply: "ArchiveThreadReply",
  LiberarReply: "ReleaseReply",
  EtiquetasReply: "TagsReply",
  HistoriaReply: "LinkStoryReply",
  HistoriaLoteReply: "LinkStoriesReply",
  HistoriaQuitarReply: "UnlinkStoryReply",
  HistoriaRefrescarReply: "RefreshStoriesReply",
  EstadoHiloReply: "ThreadStateReply",
  AjustesReply: "SettingsReply",
  InstruccionesReply: "SaveInstructionsReply",
  ProponerReply: "ProposeInstructionsReply",
  HerenciaReply: "InheritReply",
  AsignarReply: "AssignReply",
  DesasignarReply: "UnassignReply",
  EscribaAhoraReply: "ForceThreadReply",
  HistorialReply: "HistorialReply",
  RestaurarReply: "RestoreReply",
};
/** Typedefs that are not a served payload: an editor-only composition and the by-URL index of the POST replies. */
const NOT_SERVED: Record<string, string> = {
  HiloConTexto: "Hilo plus the markdown the editor fetches from /api/flujos/texto: composed in the page, never served",
  PostReplies: "the reply of each POST by URL: it is the `response` of the matching entry of the route table (ROUTES)",
};

export const COVERAGE: Record<string, string> = {
  ...Object.fromEntries(SAME.map((n) => [n, n])),
  ...RENAMED,
};

describe("every front-end typedef has its schema", () => {
  const files = ["api-types.js", "project-types.js"].map((f) =>
    typedefNames(fs.readFileSync(path.join(ROOT, "src", "web", "js", f), "utf8")),
  );
  const all = files.flat();

  it("reads the typedef names of both files", () => {
    assert.ok(files[0] && files[0].length > 40, "api-types.js");
    assert.ok(files[1] && files[1].length > 40, "project-types.js");
    assert.ok(all.length > 100, `about 100 typedefs expected, found ${all.length}`);
  });

  it("maps each typedef to an exported schema (or says why it is not a served payload)", () => {
    const unmapped = all.filter((n) => !(n in COVERAGE) && !(n in NOT_SERVED));
    assert.deepEqual(unmapped, [], `typedefs without a schema: ${unmapped.join(", ")}`);
    for (const n of all) {
      if (n in NOT_SERVED) continue;
      const exported = (contracts as Record<string, unknown>)[COVERAGE[n] as string];
      assert.ok(
        exported && typeof (exported as { safeParse?: unknown }).safeParse === "function",
        `${n} -> ${COVERAGE[n]}`,
      );
    }
  });

  it("the mapping lists only typedefs that exist (no stale entry)", () => {
    const stale = Object.keys(COVERAGE).filter((n) => !all.includes(n));
    assert.deepEqual(stale, [], `mapped typedefs the files no longer have: ${stale.join(", ")}`);
  });
});
