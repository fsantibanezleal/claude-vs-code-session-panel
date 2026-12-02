// Jarvis's voice on the PC (upstream feat/jefe 61ce1ed, 0e4d190): you talk to it, it answers aloud, and you answer "sí", "no"
// or "la segunda" when it asks for a permission or asks a question. It uses the browser's dictation and voice (Chrome or
// Edge); that needs a secure context, which on the PC is http://127.0.0.1. On the phone over the home network (plain
// http) the browser does not allow it, and this module is not even loaded there (the phone page never imports it).
//
//   Push to talk: the microphone button or Alt+J. Escape cuts the voice.
//   Hands-free: listens all the time and attends what starts with "Jarvis...". It has its OWN switch, off by default, and
//   while it is on the bubble and the button show that the microphone is open.
//   Answering permissions and questions by voice has ANOTHER switch on the server (voice.approvals): without it Jarvis only
//   says the permission is on the screen. The answer carries the id of the request it was asked about.
// PRIVACY: the browser's dictation sends the audio to its vendor's service (Google in Chrome, Microsoft in Edge).
import { CFG } from "./config.js";
import { icon } from "./icons.js";
import { TOKEN } from "./permissions.js";
import { $, CLI_ON, esc, toast } from "./ui.js";
import {
  asksByVoice,
  chatOfReply,
  forSpeech,
  listeningIndicator,
  spokenQuestion,
  VOICE_PREFIX,
  voiceAnswer,
  voiceFeatures,
  wakeWord,
} from "./voice.js";

/** @typedef {import("./voice.js").Pending} Pending */
/** @typedef {{ transcript: string }} Alternative */
/** @typedef {{ isFinal: boolean, 0: Alternative }} RecoResult */
/** @typedef {{ resultIndex: number, results: ArrayLike<RecoResult> }} RecoEvent */
/**
 * The browser's speech recognizer, as far as this module uses it.
 * @typedef {object} Recognizer
 * @property {string} lang
 * @property {boolean} interimResults
 * @property {boolean} continuous
 * @property {number} maxAlternatives
 * @property {((e: RecoEvent) => void) | null} onresult
 * @property {((e: { error: string }) => void) | null} onerror
 * @property {(() => void) | null} onend
 * @property {() => void} start
 * @property {() => void} abort
 */
/** @typedef {"idle" | "listening" | "thinking" | "speaking" | "deciding"} Phase */

/** The text the page and the user guide give for the privacy of the dictation. */
export const VOICE_PRIVACY =
  "El dictado lo hace el navegador: el audio va al servicio de Google (Chrome) o de Microsoft (Edge). Necesita internet.";

const g = /** @type {{ SpeechRecognition?: new () => Recognizer, webkitSpeechRecognition?: new () => Recognizer }} */ (
  /** @type {unknown} */ (globalThis)
);
const Reco = g.SpeechRecognition || g.webkitSpeechRecognition;
const FEATURES = voiceFeatures(CFG, {
  speech: !!Reco && !!globalThis.speechSynthesis,
  secure: !!globalThis.isSecureContext,
});
/** The dictation and the spoken replies can run (switched on in the config, with Jarvis, in a browser that can). */
export const VOICE_OK = FEATURES.dictation;
/** Permissions and questions may be answered by voice (voice.approvals on the server). */
const APPROVALS = FEATURES.approvals;

/**
 * @param {string} k
 * @param {boolean} def
 */
const pref = (k, def) => {
  try {
    const v = localStorage.getItem(`voz:${k}`);
    return v === null ? def : v === "1";
  } catch {
    return def;
  }
};
/**
 * @param {string} k
 * @param {boolean} v
 */
const savePref = (k, v) => {
  try {
    localStorage.setItem(`voz:${k}`, v ? "1" : "0");
  } catch {
    /* no storage */
  }
};
export const readAloud = () => pref("leer", true);
export const handsFree = () => pref("manos", false);
export const speed = () => {
  try {
    const n = Number(localStorage.getItem("voz:velocidad"));
    return n >= 0.5 && n <= 3 ? n : 1.1;
  } catch {
    return 1.1;
  }
};
/** @param {number} n */
export const setSpeed = (n) => {
  try {
    localStorage.setItem("voz:velocidad", String(n));
  } catch {
    /* no storage */
  }
};

/**
 * @param {string} url
 * @param {Record<string, unknown>} [body]
 * @returns {Promise<{ ok?: boolean, reason?: string, session_id?: string, nueva?: boolean }>}
 */
const post = async (url, body = {}) => {
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-monitor-token": TOKEN },
      body: JSON.stringify(body),
    });
    return await r.json().catch(() => ({ ok: false, reason: `http_${r.status}` }));
  } catch {
    return { ok: false, reason: "red" };
  }
};

/** @type {{ load: () => Promise<void>, openChat: (id: string) => Promise<boolean> }} */
let deps = { load: async () => {}, openChat: async () => false };
/**
 * @type {{ phase: Phase, sid: string | null, es: EventSource | null, byVoice: boolean, last: string,
 *   pending: Pending | null, reco: Recognizer | null, command: boolean, chat: string | null, text: string }}
 */
const st = {
  phase: "idle",
  sid: null,
  es: null,
  byVoice: false,
  last: "",
  pending: null,
  reco: null,
  command: false,
  chat: null,
  text: "",
};

// ---------- status bubble (bottom right) ----------
/** @type {Record<string, [string, string]>} */
const PHASE = {
  listening: ["mic", "Te escucho…"],
  thinking: ["sparkles", "Jarvis está pensando…"],
  speaking: ["volume", "Jarvis"],
  deciding: ["hand", "Jarvis espera tu respuesta"],
};
/** @param {string} [text] */
function paint(text = st.text) {
  st.text = text;
  let b = $("#voice");
  if (!b) {
    document.body.insertAdjacentHTML(
      "beforeend",
      `<div id="voice" class="voice" role="status" aria-live="polite"></div>`,
    );
    b = $("#voice");
    b.addEventListener("click", (e) => {
      const a = /** @type {HTMLElement} */ (e.target).closest("[data-voice]")?.getAttribute("data-voice");
      if (a === "stop") stop();
      if (a === "view" && st.sid) deps.openChat(st.sid);
      if (a === "chat" && st.chat) deps.openChat(st.chat);
      if (a === "close") b.hidden = true;
      if (a === "talk") listenOnce();
    });
  }
  const ind = listeningIndicator(handsFree(), st.phase);
  $("#btn-voice")?.classList.toggle("on", handsFree());
  $("#btn-voice")?.classList.toggle("live", st.phase === "listening");
  const [ic, title] = PHASE[st.phase] ?? [
    "mic",
    handsFree() ? "Micrófono abierto · manos libres: di «Jarvis…»" : "Jarvis",
  ];
  b.className = `voice ${st.phase}${ind.listening ? " open-mic" : ""}`;
  b.innerHTML = `<div class="voice-h">${icon(ic)}<b>${esc(title)}</b><span class="spacer"></span>
      ${st.phase === "speaking" || st.phase === "listening" || st.phase === "deciding" ? `<button type="button" class="btn ghost icon" data-voice="stop" title="Parar (Escape)">${icon("pause")}</button>` : `<button type="button" class="btn ghost icon" data-voice="close" title="Ocultar">${icon("x")}</button>`}</div>
    ${text ? `<p>${esc(text)}</p>` : ""}
    <div class="voice-acc">${st.chat ? `<button type="button" class="btn primary" data-voice="chat">${icon("external")}Abrir chat</button>` : ""}
      ${st.sid ? `<button type="button" class="btn ghost" data-voice="view">Ver conversación</button>` : ""}
      ${st.phase === "idle" ? `<button type="button" class="btn ghost" data-voice="talk">${icon("mic")}Hablar</button>` : ""}</div>`;
  b.hidden = !ind.visible && !text;
}
/**
 * @param {Phase} f
 * @param {string} [text]
 */
const phase = (f, text) => {
  st.phase = f;
  paint(text);
};

// ---------- listening ----------
/** @param {{ continuous: boolean }} o */
function listen({ continuous }) {
  if (st.reco || !Reco) return;
  const r = new Reco();
  r.lang = "es-CL";
  r.interimResults = true;
  r.continuous = continuous;
  r.maxAlternatives = 1;
  r.onresult = (e) => {
    let partial = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i];
      if (!res) continue;
      const t = res[0].transcript.trim();
      if (res.isFinal) heard(t, continuous);
      else partial += `${t} `;
    }
    if (partial && (st.phase === "listening" || st.phase === "deciding" || (continuous && st.command)))
      paint(`«${partial.trim()}»`);
  };
  r.onerror = (e) => {
    if (e.error === "not-allowed" || e.error === "service-not-allowed") {
      savePref("manos", false);
      toast("El navegador no dejó usar el micrófono: permítelo en el candado de la barra de direcciones", "alert");
    } else if (e.error === "network") toast("El dictado del navegador necesita internet", "alert");
  };
  r.onend = () => {
    st.reco = null;
    if (st.phase === "listening") phase("idle", "");
    if (handsFree() && st.phase !== "speaking")
      setTimeout(() => {
        if (!st.reco && handsFree() && st.phase !== "speaking") listen({ continuous: true });
      }, 400);
  };
  st.reco = r;
  try {
    r.start();
  } catch {
    st.reco = null;
  }
}
const quiet = () => {
  try {
    st.reco?.abort();
  } catch {
    /* already stopped */
  }
  st.reco = null;
};

/** Push to talk (button or Alt+J). When Jarvis is speaking it cuts it and listens. */
export function listenOnce() {
  if (!VOICE_OK) {
    toast("Este navegador no tiene dictado por voz (usa Chrome o Edge en http://127.0.0.1)", "alert");
    return;
  }
  speechSynthesis.cancel();
  quiet();
  if (st.phase !== "deciding") phase("listening", "");
  else paint("");
  listen({ continuous: false });
}

/**
 * @param {string} said
 * @param {boolean} continuous
 */
function heard(said, continuous) {
  let t = said;
  if (!t) return;
  if (continuous && st.phase !== "deciding") {
    // Hands-free: only what starts with "Jarvis" (or what follows a lone "Jarvis").
    const command = st.command ? t : wakeWord(t);
    st.command = false;
    if (command === null) return;
    if (command.length < 2) {
      st.command = true;
      phase("listening", "¿Sí?");
      setTimeout(() => {
        if (st.command) {
          st.command = false;
          if (st.phase === "listening") phase("idle", "");
        }
      }, 8000);
      return;
    }
    t = command;
  } else if (st.phase !== "deciding") t = wakeWord(t) || t;
  answerOrAsk(t);
}

/** @param {string} t */
async function answerOrAsk(t) {
  if (st.pending) {
    const pending = st.pending;
    const a = voiceAnswer(t, pending, APPROVALS);
    if (!a) {
      speak(
        pending.kind === "choice"
          ? "No te entendí. Di el número de la opción o respóndela en la pantalla."
          : "No te entendí. Di sí o no.",
        () => askIfDeciding(),
      );
      return;
    }
    const sid = st.sid;
    st.pending = null;
    // The answer is bound to the request that was asked (expect): the server refuses another one with "changed".
    const res = await post(`/api/sesiones/${sid}/responder`, a.body);
    if (!res.ok) {
      speak(
        res.reason === "changed"
          ? "La pregunta cambió; míralo en la pantalla."
          : "No pude responder; míralo en la pantalla.",
      );
      return;
    }
    st.byVoice = true;
    phase(
      "thinking",
      a.decision === "rechazar" ? "Rechazado." : a.decision === "aprobar" ? "Aprobado." : `Elegiste: ${a.decision}`,
    );
    return;
  }
  quiet();
  phase("thinking", `«${t}»`);
  st.chat = null;
  const r = await post("/api/jarvis", { texto: `${VOICE_PREFIX}\n${t}` });
  if (!r.ok || !r.session_id) {
    speak(`No pude hablar con Jarvis: ${r.reason ?? "error"}.`);
    return;
  }
  st.byVoice = true;
  st.last = "";
  follow(r.session_id);
  if (r.nueva) deps.load();
}
const askIfDeciding = () => {
  if (st.pending) {
    st.phase = "deciding";
    paint();
    listen({ continuous: false });
  }
};

// ---------- follow Jarvis through its live channel ----------
/** @param {string} sid */
function follow(sid) {
  if (st.sid === sid && st.es) return;
  st.es?.close();
  st.sid = sid;
  const es = new EventSource(`/api/sesiones/${sid}/vivo`);
  st.es = es;
  es.onmessage = async (m) => {
    /** @type {{ tipo?: string, texto?: string | null, ok?: boolean, codigo?: number }} */
    let e;
    try {
      e = JSON.parse(m.data);
    } catch {
      return;
    }
    if (e.tipo === "usuario") st.last = "";
    else if (e.tipo === "texto" && e.texto) st.last = e.texto;
    else if (e.tipo === "permiso" && st.byVoice) {
      /** @type {(Pending & { pending?: boolean }) | null} */
      let p = null;
      try {
        p = await (await fetch(`/api/sesiones/${sid}/pendiente`, { cache: "no-store" })).json();
      } catch {
        /* no detail */
      }
      if (!p || p.pending === false) return;
      if (!asksByVoice(p, APPROVALS)) {
        // Answering by voice is a switch of its own and it is off (or the prompt has no id to bind an answer to).
        speak("Jarvis necesita tu permiso; respóndelo en la pantalla.");
        return;
      }
      st.pending = p;
      st.phase = "deciding";
      speak(spokenQuestion(p), () => askIfDeciding(), "deciding");
    } else if (e.tipo === "permiso_resuelto") {
      if (st.pending && st.phase === "deciding") {
        st.pending = null;
        speechSynthesis.cancel();
        quiet();
        phase("thinking", "Respondido en la pantalla.");
      }
    } else if (e.tipo === "fin_turno" && st.byVoice) {
      st.byVoice = false;
      st.pending = null;
      st.chat = chatOfReply(st.last);
      const said = `${forSpeech(st.last || (e.ok ? "Listo." : "Jarvis tuvo un problema; míralo en la conversación."))}${st.chat ? " Te dejé el botón para abrir el chat." : ""}`;
      if (readAloud()) speak(said);
      else phase("idle", said);
    } else if ((e.tipo === "error" || e.tipo === "cerrada") && st.byVoice && e.codigo) {
      st.byVoice = false;
      speak("Jarvis se cerró con un error; míralo en la conversación.");
    }
  };
  es.onerror = () => {
    es.close();
    if (st.es === es) st.es = null;
  };
}

// ---------- speaking ----------
/** @type {SpeechSynthesisVoice | null} */
let voice = null;
function pickVoice() {
  const vs = speechSynthesis.getVoices().filter((v) => /^es\b/i.test(v.lang));
  /** @param {SpeechSynthesisVoice} v */
  const score = (v) =>
    (/natural|online|neural/i.test(v.name) ? 4 : 0) +
    (/es[-_]CL/i.test(v.lang) ? 3 : /es[-_](MX|US|419|AR|CO)/i.test(v.lang) ? 2 : 1);
  return vs.sort((a, b) => score(b) - score(a))[0] ?? null;
}
/**
 * @param {string} text
 * @param {(() => void) | null} [then]
 * @param {Phase} [during]
 */
function speak(text, then, during = "speaking") {
  quiet();
  speechSynthesis.cancel();
  phase(during, text);
  const u = new SpeechSynthesisUtterance(text);
  voice ??= pickVoice();
  if (voice) {
    u.voice = voice;
    u.lang = voice.lang;
  } else u.lang = "es-CL";
  u.rate = speed();
  let done = false;
  const end = () => {
    if (done) return;
    done = true;
    if (st.phase === during && during === "speaking") st.phase = "idle";
    paint();
    if (then) then();
    else if (handsFree()) listen({ continuous: true });
  };
  u.onend = end;
  u.onerror = end;
  speechSynthesis.speak(u);
}

function stop() {
  speechSynthesis.cancel();
  quiet();
  st.command = false;
  if (st.phase === "deciding") {
    paint("Respóndela en la pantalla.");
    return;
  }
  phase("idle", "");
  if (handsFree()) listen({ continuous: true });
}

/** @param {boolean} on */
export function setHandsFree(on) {
  savePref("manos", on);
  if (on) {
    paint();
    listen({ continuous: true });
    toast("Manos libres: di «Jarvis…» y lo que quieras. El micrófono queda abierto hasta que lo apagues.", "mic");
  } else {
    quiet();
    phase("idle", "");
    toast("Manos libres apagado", "mic");
  }
}
/** @param {boolean} on */
export const setReadAloud = (on) => {
  savePref("leer", on);
  if (!on) speechSynthesis.cancel();
};

/** @param {Partial<typeof deps>} d */
export function initVoice(d) {
  deps = { ...deps, ...d };
  if (!CLI_ON || !VOICE_OK) return;
  for (const el of document.querySelectorAll("[data-voice-only]")) /** @type {HTMLElement} */ (el).hidden = false;
  const b = $("#btn-voice");
  if (b) {
    b.hidden = false;
    b.addEventListener("click", listenOnce);
    b.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      setHandsFree(!handsFree());
    });
  }
  speechSynthesis.addEventListener?.("voiceschanged", () => {
    voice = pickVoice();
  });
  document.addEventListener("keydown", (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "j" || e.key === "J")) {
      e.preventDefault();
      listenOnce();
      return;
    }
    if (e.key === "Escape" && (st.phase === "speaking" || st.phase === "listening")) {
      e.preventDefault();
      stop();
    }
  });
  if (handsFree()) {
    paint();
    listen({ continuous: true });
  }
}
