// «Incógnito»: a new chat that enters no project or the scribe and whose local trace is deleted once it closes
// (src/sessions/incognito.mjs). The mark is «[incognito]» at the start of the first message.
import { icon } from "./icons.js";
import { openVs } from "./open.js";
import { newWithText } from "./panel-cli.js";
import { $, CLI_ON, toast } from "./ui.js";

/** The incognito form: its controls by name. @typedef {HTMLFormElement & { prompt: HTMLTextAreaElement }} IncognitoForm */

export const MARK = "[incognito]";
/** @param {unknown} text */
const withMark = (text) => `${MARK} ${String(text ?? "").trim()}`;

function dialog() {
  let d = /** @type {HTMLDialogElement | null} */ (document.getElementById("dlg-incognito"));
  if (!d) {
    document.body.insertAdjacentHTML(
      "beforeend",
      `<dialog id="dlg-incognito" class="nueva">
      <div class="dh"><h2>${icon("incognito")}Chat incógnito</h2><span class="spacer"></span><button class="btn ghost icon" data-dclose aria-label="Cerrar">${icon("x")}</button></div>
      <form class="nueva-form" id="incognito-form" autocomplete="off">
        <label>Primer mensaje <textarea class="input" name="prompt" rows="5" required placeholder="Lo que quieras preguntar"></textarea></label>
        <p class="muted small">No entra a ningún proyecto, ni a «sueltos», ni al escribano. Al cerrarlo (o con «Terminar») se borran su transcripción, su historial de prompts y lo que el panel guardó de él. Lo que no se borra: lo que viajó a la API, como en cualquier chat, y los archivos que el chat cree o edite.</p>
        <div class="nueva-acc"><span class="spacer"></span><button class="btn" type="button" data-dclose>Cancelar</button>
          ${CLI_ON ? `<button class="btn" type="button" data-inc="cli">${icon("terminal")}Con el CLI del panel</button>` : ""}
          <button class="btn primary" type="submit">${icon("send")}Abrir en VS Code</button></div>
      </form></dialog>`,
    );
    const dlg = /** @type {HTMLDialogElement} */ ($("#dlg-incognito"));
    d = dlg;
    for (const b of dlg.querySelectorAll("[data-dclose]")) b.addEventListener("click", () => dlg.close());
    const form = /** @type {IncognitoForm} */ ($("#incognito-form"));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const t = form.prompt.value.trim();
      if (!t) return;
      openVs(
        `vscode://anthropic.claude-code/open?prompt=${encodeURIComponent(withMark(t))}`,
        "Chat incógnito abierto",
        {
          send: true,
        },
      );
      form.prompt.value = "";
      dlg.close();
    });
    dlg.querySelector("[data-inc=cli]")?.addEventListener("click", () => {
      const t = form.prompt.value.trim();
      if (!t) {
        toast("Escribe el primer mensaje", "alert");
        return;
      }
      form.prompt.value = "";
      dlg.close();
      newWithText({ prompt: withMark(t) });
    });
  }
  d.showModal();
  /** @type {HTMLTextAreaElement} */ ($("[name=prompt]", d)).focus();
}

/** Wires the «Incógnito» button of the top bar. */
export function initIncognito() {
  const b = document.getElementById("btn-incognito");
  if (b) b.addEventListener("click", dialog);
}
