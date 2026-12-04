/**
 * The public configuration (`GET /api/config`, also embedded in the page HTML as `{{PANEL_CONFIG}}`) and the
 * diagnostics report (`GET /api/diagnostico`). Both come from src/config.mjs (`publicConfig`, `describeConfig`).
 * The multi-provider fields are additive and optional ("added in the suite"): a current server never sends them.
 */
import { z } from "zod";

/** The limits the editor enforces (characters): the card, a thread, the instructions file. */
export const ProjectLimits = z.object({
  ficha: z.number(),
  hilo: z.number(),
  instrucciones: z.number(),
});
export type ProjectLimits = z.infer<typeof ProjectLimits>;

/** `GET /api/config` (src/config.mjs publicConfig). */
export const PublicConfig = z.object({
  perfil: z.string().describe('profile name, "default" for the normal one'),
  vscode_label: z.string(),
  flujos_dir: z.string(),
  limits: ProjectLimits,
  brief_migracion: z.string(),
  extractor: z.string(),
  historial: z.boolean(),
  escriba: z.boolean(),
  teclado: z.boolean(),
  links_via_server: z.boolean(),
  ado: z.boolean(),
  tags: z.object({
    types: z.array(z.string()),
    groups: z.array(z.string()),
    groupsLabel: z.string(),
  }),
  locale: z.string(),
  sesiones_cli: z.boolean().describe("panel-owned sessions (cliSessions) are on"),
  roots: z.array(z.string()).describe("configured workspace roots; empty means automatic"),
  jefe: z.boolean(),
  jarvis: z.boolean(),
  voz: z.boolean(),
  voz_permisos: z.boolean(),
  providers: z.array(z.string()).optional().describe("added in the suite: the provider ids this server can observe"),
});
export type PublicConfig = z.infer<typeof PublicConfig>;

/** `GET /api/diagnostico` (src/config.mjs describeConfig plus the effective workspace roots). */
export const Diagnostics = z.object({
  version: z.string(),
  node: z.string(),
  elevated: z.boolean(),
  config_file: z.string(),
  config_file_found: z.boolean(),
  profile: z.string(),
  port: z.number(),
  claude_home: z.string(),
  workspace_roots: z.array(z.string()),
  data_dir: z.string(),
  database: z.string(),
  projects_dir: z.string(),
  scribe: z.union([z.literal(false), z.string()]).describe("false when off, else the model name"),
  scribe_cli: z.string(),
  scribe_cli_found: z.boolean(),
  keyboard: z.boolean(),
  azure_devops: z.string().nullable(),
  github: z.boolean(),
  vscode: z.string(),
  locale: z.string(),
  cli_sessions: z.union([z.literal(false), z.object({ idle_minutes: z.number(), tested_cli: z.string() })]),
  escalation_shell_commands: z.boolean(),
  jefe: z.boolean(),
  jarvis: z.boolean(),
  voice: z.union([z.literal(false), z.object({ approvals: z.boolean() })]),
  workspace_roots_effective: z.array(z.string()),
  workspace_roots_mode: z.enum(["configuradas", "automaticas"]),
});
export type Diagnostics = z.infer<typeof Diagnostics>;
