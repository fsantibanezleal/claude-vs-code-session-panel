/**
 * Jarvis: the mode of the "Jefe" that runs the panel, a panel session that stays alive between messages
 * (projects/jarvis.mjs; upstream feat/jefe 168db17). Off by default (config jarvis.enabled, which needs cliSessions).
 *   GET  /api/jarvis        { session_id, vivo, estado, model, effort }
 *   POST /api/jarvis        { texto } -> { session_id, nueva }   (creates it when it does not exist)
 *   POST /api/jarvis/nuevo  new conversation (archives the previous one)
 * Off: 404 { ok: false, reason: "jarvis_desactivado" } (or "cli_desactivado" without the panel sessions).
 */
import { CLI_SESSIONS, JARVIS } from "../../config.mjs";
import { errorField, errorMessage } from "../../errors.mjs";
import { manager as realManager } from "../../panel-cli/manager.mjs";
import { jarvisStatus, resetJarvis, talk } from "../../projects/jarvis.mjs";

/** @typedef {import("../http.mjs").Router} Router */
/** @typedef {import("../http.mjs").Ctx} Ctx */

/**
 * @param {Router} router
 * @param {{ manager?: import("../../panel-cli/manager.mjs").PanelManager }} [deps] the tests inject a manager over the fake CLI
 */
export function register(router, { manager = realManager } = {}) {
  /**
   * @param {Ctx} c
   * @param {() => object} fn
   */
  const withJarvis = (c, fn) => {
    if (!JARVIS.on) {
      c.json(404, { ok: false, reason: "jarvis_desactivado" });
      return;
    }
    if (!CLI_SESSIONS.on) {
      c.json(404, { ok: false, reason: "cli_desactivado" });
      return;
    }
    try {
      c.json(200, fn());
    } catch (e) {
      c.json(Number(errorField(e, "status") ?? 400), {
        ok: false,
        reason: errorField(e, "reason") ?? "error",
        error: errorMessage(e),
      });
    }
  };
  router.get("/api/jarvis", (c) => withJarvis(c, () => ({ ok: true, ...jarvisStatus(manager) })));
  router.post("/api/jarvis", (c) => withJarvis(c, () => talk(manager, c.body.texto)), { limit: 128 * 1024 });
  router.post("/api/jarvis/nuevo", (c) => withJarvis(c, () => resetJarvis(manager)));
}
