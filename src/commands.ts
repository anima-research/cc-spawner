/**
 * Command parsing/validation shared by both control surfaces.
 *
 * Text grammar (portal @-mentions, over cleanContent with leading mention
 * tokens stripped):
 *   spawn <model> [name=<friendly>] [engine=claude|codex] [effort=<level>]
 *   list
 *   stop <name>        (alias: kill)
 *   help
 *
 * The Discord slash surface skips parsing (Discord structures the options) and
 * uses buildSpawnCommand/buildStopCommand for the same validation.
 */
export type Command =
  | { kind: 'spawn'; model: string; friendly?: string; engine: Engine; effort?: string }
  | { kind: 'list' }
  | { kind: 'stop'; target: string }
  | { kind: 'peek'; target: string; lines?: number }
  | { kind: 'answer'; target: string; spec: string }
  | { kind: 'press'; target: string; keys: string[] }
  | { kind: 'rescan' }
  | { kind: 'help'; error?: string };

// Model ids may be aliases (opus), dotted ids (claude-opus-4.5), or provider
// paths (bedrock ids with : and /). Always single-quoted into the shell later.
const MODEL_RE = /^[A-Za-z0-9._:@/-]+$/;

export type Engine = 'claude' | 'codex';
export const ENGINES: readonly Engine[] = ['claude', 'codex'];
/** Codex model suggestions (gpt-6-astra needs codex CLI ≥ 0.153; the rest from
 *  ~/.codex/models_cache.json, 2026-09-04). */
export const CODEX_MODEL_CHOICES = ['gpt-6-astra', 'gpt-5.6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.5', 'gpt-5.3-codex-spark'];
const CODEX_MODEL_RE = /^(gpt-|o\d|codex)/i;

/** Engine implied by the model name when none is given explicitly. */
export function inferEngine(model: string): Engine {
  return CODEX_MODEL_RE.test(model) ? 'codex' : 'claude';
}
const FRIENDLY_RE = /^[A-Za-z0-9-]{1,24}$/;

/**
 * Reasoning effort per engine. Neither CLI rejects a bad value at launch
 * (claude 2.1.286 warns and falls back to its default; codex 0.155.1 takes any
 * string and only fails on the first turn), so the spawner validates.
 *  - claude: `--effort` levels; `ultracode` = xhigh + standing workflow
 *    orchestration (accepted by `--effort`, though `--help` omits it).
 *  - codex: `model_reasoning_effort` values that at least one model supports
 *    (~/.codex/models_cache.json, 2026-09-30). Support varies per model —
 *    e.g. gpt-5.5 stops at xhigh — and the cache drifts, so no per-model table.
 */
export const EFFORT_LEVELS: Readonly<Record<Engine, readonly string[]>> = {
  claude: ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode'],
  codex: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
};
/** `effort=default` passes no flag and drops an effort inherited on revival. */
export const EFFORT_DEFAULT = 'default';
/** Union for the slash surface's static choices (validated per engine here). */
export const EFFORT_CHOICES = [EFFORT_DEFAULT, ...new Set([...EFFORT_LEVELS.claude, ...EFFORT_LEVELS.codex])];

// Claude models the CLI (2.1.286) silently clamps or drops effort on, so the
// hand would run at a level other than the one shown in `list`. Refuse up front.
// No xhigh capability (which ultracode also needs): 3.x, Opus 4.0/4.1/4.5/4.6,
// Sonnet 4.x, Haiku 4.5 — the CLI runs xhigh at high and ignores ultracode.
const NO_ULTRACODE_RE = /claude-3(?!\d)|haiku-[34]|sonnet-4|opus-4(?:[-.][0156])?(?:-\d{8})?(?![-.]?\d)/i;
// No max capability: Opus 4.0/4.1/4.5 (the CLI runs max at high). Opus 4.6+
// and the 5.x models take max; the no-effort models below are refused earlier.
const NO_MAX_RE = /opus-4(?:[-.][015])?(?:-\d{8})?(?![-.]?\d)/i;
// No effort parameter at all — the CLI drops any --effort: 3.x, Sonnet 4.0/4.5
// (dated snapshots included; Sonnet 4.6 takes effort), Haiku 3.x/4.5.
const NO_EFFORT_RE = /claude-3(?!\d)|haiku-[34]|sonnet-4(?:[-.][05])?(?:-\d{8})?(?![-.]?\d)/i;

/** Validate an effort for an engine + (resolved) model. Returns an error
 *  string in the `help` style, or undefined when it is fine. */
export function effortError(effort: string, engine: Engine, model: string): string | undefined {
  if (effort === EFFORT_DEFAULT) return undefined;
  const levels = EFFORT_LEVELS[engine];
  const valid = `${levels.map((l) => `\`${l}\``).join(', ')}, or \`${EFFORT_DEFAULT}\``;
  if (effort === 'ultracode' && engine === 'codex') {
    return `effort \`ultracode\` is Claude Code only — codex takes ${valid}`;
  }
  if (!levels.includes(effort)) return `effort \`${effort}\` not supported for ${engine} — ${valid}`;
  if (engine !== 'claude') return undefined;
  if (NO_EFFORT_RE.test(model)) return `\`${model}\` has no effort setting — drop \`effort=\``;
  if (effort === 'ultracode' && NO_ULTRACODE_RE.test(model)) {
    return `effort \`ultracode\` is not available on \`${model}\` — pick a 5.x model (or Opus 4.7/4.8), or a plain level`;
  }
  if ((effort === 'xhigh' && NO_ULTRACODE_RE.test(model)) || (effort === 'max' && NO_MAX_RE.test(model))) {
    return `effort \`${effort}\` is not available on \`${model}\` — the CLI would silently run it at \`high\`; pick \`high\` or a newer model`;
  }
  return undefined;
}

export const USAGE = [
  'Usage:',
  '`spawn <model> [name=<friendly>] [engine=claude|codex] [effort=<level>]` — spawn a bot here (model required, explicit: fable-5-1, fable-5, opus-5-5, opus-5, sonnet-5-5, sonnet-5, haiku-4-5, … or a full id; gpt-* models run on codex; effort: low, medium, high, xhigh, max, plus `ultracode` on claude / `ultra` on codex — kept across revivals, `effort=default` clears it)',
  '`list` — show running bots',
  '`stop <name>` — stop a bot (by friendly name, suffix, or persona name; identity is kept)',
  '`peek <name> [lines]` — DM yourself the bot\'s terminal tail (default 20 lines; slash surface only)',
  '`answer <name> <choice>` — answer a bot\'s pending question or permission prompt (`2`, `1,3`, `yes`/`no`, `text: …`, or `esc`)',
  '`press <name> <keys…>` — raw keystrokes into a bot\'s terminal to unstick it (`press scout 1 enter`; keys: digits, `enter`, `esc`, `tab`, `up`/`down`, `ctrl-c`, or literal text)',
  '`rescan` — re-check all running bots for an unanswered question dialog and (re)post it here',
].join('\n');

/** Validate + build an answer command (shared by text and slash surfaces). */
export function buildAnswerCommand(target: string | undefined, spec: string | undefined): Command {
  const t = target?.trim();
  if (!t) return { kind: 'help', error: 'answer needs a target — `answer <name> <choice>`' };
  if (!spec || !spec.trim()) {
    return { kind: 'help', error: 'answer needs a choice — a number (`2`), `1,3`, `text: …`, or `esc`' };
  }
  return { kind: 'answer', target: t, spec: spec.trim() };
}

/**
 * Short, name-safe token for a model id, for use in persona names:
 *   fable → fable · claude-fable-5 → fable-5 · claude-opus-4-8 → opus-4-8
 *   global.anthropic.claude-sonnet-4-5 → sonnet-4-5
 * Kept short because the relay slugs personaIds to 32 chars before adding its
 * own -6hex uniqueness suffix.
 */
export function modelSlug(model: string): string {
  let s = model.toLowerCase();
  s = s.replace(/(?:-v\d+)?:\d+$/, ''); // bedrock revision suffix (…-v1:0)
  s = s.split('/').pop() ?? s; // provider paths
  s = s.split(':').pop() ?? s; // provider:model prefixes
  s = s.replace(/^.*\banthropic\./, ''); // us.anthropic. / global.anthropic.
  s = s.replace(/^claude-?/, '');
  s = s.replace(/-\d{8}$/, ''); // dated snapshot suffix (…-20250805)
  s = s.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s.slice(0, 12).replace(/-+$/, '') || 'model';
}

const PRESS_MAX_KEYS = 20;

export function buildPressCommand(target: string | undefined, keys: string | undefined): Command {
  const t = target?.trim();
  if (!t) return { kind: 'help', error: 'press needs a target — `press <name> <keys…>`' };
  const list = (keys ?? '').trim().split(/\s+/).filter(Boolean);
  if (list.length === 0) return { kind: 'help', error: 'press needs keys — e.g. `press scout 1 enter` or `press scout esc`' };
  if (list.length > PRESS_MAX_KEYS) return { kind: 'help', error: `at most ${PRESS_MAX_KEYS} keys per press` };
  return { kind: 'press', target: t, keys: list };
}

/**
 * Explicit model names → ids passed to `claude --model`. Bare family aliases
 * (`fable`, `opus`, `sonnet`, `haiku`) are deliberately NOT accepted: the CLI
 * silently re-points them on upgrade (`fable` became claude-fable-5-1 in
 * 2.1.25x), and the model token is part of the persona name — a name must
 * keep meaning one model. Full ids (`claude-…`) pass through untouched.
 */
export const MODEL_ALIASES: Readonly<Record<string, string>> = {
  'fable-5-1': 'claude-fable-5-1',
  'fable-5': 'claude-fable-5',
  'opus-5-5': 'claude-opus-5-5',
  'opus-5': 'claude-opus-5',
  'opus-4-8': 'claude-opus-4-8',
  'opus-4-7': 'claude-opus-4-7',
  'opus-4-6': 'claude-opus-4-6',
  'sonnet-5-5': 'claude-sonnet-5-5',
  'sonnet-5': 'claude-sonnet-5',
  'sonnet-4-6': 'claude-sonnet-4-6',
  'haiku-4-5': 'claude-haiku-4-5',
};
/** Suggestion order for autocomplete/docs. */
export const MODEL_CHOICES = Object.keys(MODEL_ALIASES);

const BARE_FAMILY_RE = /^(fable|opus|sonnet|haiku|best|opusplan)(\[1m\])?$/i;
const FAMILIES = ['fable', 'opus', 'sonnet', 'haiku'];

/** `fable5.1` / `Fable-5.1` / `fable51` → `fable-5-1`; `opus55` / `sonnet5.5` → `opus-5-5` / `sonnet-5-5`. */
function normalizeAlias(model: string): string {
  const m = model.toLowerCase().match(/^([a-z]+)[-.]?(\d)(?:[-.]?(\d))?$/);
  if (m && FAMILIES.includes(m[1])) return `${m[1]}-${m[2]}${m[3] ? `-${m[3]}` : ''}`;
  return model.toLowerCase();
}

export function resolveModel(model: string): string {
  return MODEL_ALIASES[normalizeAlias(model)] ?? model;
}

/** Bare family alias? (retired — see MODEL_ALIASES) */
export function isBareFamilyAlias(model: string): boolean {
  return BARE_FAMILY_RE.test(model);
}

/** Validate + build a spawn command (shared by text and slash surfaces). */
export function buildSpawnCommand(model: string | undefined, friendly?: string, engine?: string, effort?: string): Command {
  if (friendly !== undefined && !FRIENDLY_RE.test(friendly)) {
    return { kind: 'help', error: `bad name \`${friendly}\` — use 1-24 chars of [A-Za-z0-9-]` };
  }
  if (!model) return { kind: 'help', error: 'model is required — e.g. `spawn fable-5-1`, `spawn opus-5-5`, `spawn sonnet-5-5 name=scout`, or `spawn gpt-5.6-luna` (codex)' };
  const normEngine = engine?.toLowerCase();
  const normEffort = effort?.toLowerCase();
  if (normEngine !== undefined && !ENGINES.includes(normEngine as Engine)) {
    return { kind: 'help', error: `engine \`${engine}\` not supported — ${ENGINES.map((e) => `\`${e}\``).join(' or ')}` };
  }
  const eng: Engine = (normEngine as Engine | undefined) ?? inferEngine(model);
  if (eng !== 'codex' && isBareFamilyAlias(model)) {
    return {
      kind: 'help',
      error: `bare \`${model}\` is retired — say which version: ${MODEL_CHOICES.map((c) => `\`${c}\``).join(', ')}, or a full id like \`claude-fable-5-1\``,
    };
  }
  if (!MODEL_RE.test(model)) return { kind: 'help', error: `bad model \`${model}\`` };
  const checkEffort = (resolved: string): Command | undefined => {
    const error = normEffort === undefined ? undefined : effortError(normEffort, eng, resolved);
    return error ? { kind: 'help', error } : undefined;
  };
  if (eng === 'codex') return checkEffort(model) ?? { kind: 'spawn', model, friendly, engine: 'codex', effort: normEffort };
  const resolved = resolveModel(model);
  return checkEffort(resolved) ?? { kind: 'spawn', model: resolved, friendly, engine: 'claude', effort: normEffort };
}

export function buildStopCommand(target: string | undefined): Command {
  const t = target?.trim();
  if (!t) return { kind: 'help', error: 'stop needs a target — `stop <name>`' };
  return { kind: 'stop', target: t };
}

export const PEEK_DEFAULT_LINES = 20;
export const PEEK_MAX_LINES = 400;

export function buildPeekCommand(target: string | undefined, lines?: number | string): Command {
  const t = target?.trim();
  if (!t) return { kind: 'help', error: 'peek needs a target — `peek <name>`' };
  if (lines === undefined || (typeof lines === 'string' && !lines.trim())) return { kind: 'peek', target: t };
  const n = typeof lines === 'number' ? lines : Number(lines);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > PEEK_MAX_LINES) {
    return { kind: 'help', error: `lines must be a whole number from 1 to ${PEEK_MAX_LINES}` };
  }
  return { kind: 'peek', target: t, lines: n };
}

/** Strip leading mention tokens (@cc-spawner … or raw <@123>) and normalize whitespace. */
function stripMentions(cleanContent: string): string {
  const tokens = cleanContent.trim().split(/\s+/);
  let i = 0;
  while (i < tokens.length && /^(?:@|<@!?\d+>)/.test(tokens[i])) i++;
  return tokens.slice(i).join(' ');
}

export function parseCommand(cleanContent: string): Command {
  const body = stripMentions(cleanContent);
  const tokens = body.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { kind: 'help' };
  const verb = tokens[0].toLowerCase();

  switch (verb) {
    case 'spawn': {
      let model: string | undefined;
      let friendly: string | undefined;
      let engine: string | undefined;
      let effort: string | undefined;
      for (const tok of tokens.slice(1)) {
        const kv = tok.match(/^([a-z]+)=(.*)$/i);
        if (kv) {
          const key = kv[1].toLowerCase();
          const value = kv[2];
          if (key === 'name') {
            friendly = value;
          } else if (key === 'engine') {
            engine = value.toLowerCase();
          } else if (key === 'effort') {
            effort = value.toLowerCase();
          } else if (key === 'model') {
            model = value;
          } else {
            return { kind: 'help', error: `unknown option \`${key}=\`` };
          }
        } else if (!model) {
          model = tok;
        } else {
          return { kind: 'help', error: `unexpected token \`${tok}\`` };
        }
      }
      return buildSpawnCommand(model, friendly, engine, effort);
    }
    case 'list':
      return { kind: 'list' };
    case 'stop':
    case 'kill': // legacy alias
      return buildStopCommand(tokens[1]);
    case 'peek':
      return buildPeekCommand(tokens[1], tokens[2]);
    case 'answer': {
      // The spec is free text (may contain spaces, `text: …`) — take the raw
      // remainder after the target token, not the whitespace-normalized tokens.
      const afterVerb = body.slice(body.toLowerCase().indexOf('answer') + 'answer'.length).trim();
      const target = afterVerb.split(/\s+/)[0];
      const spec = afterVerb.slice(target?.length ?? 0).trim();
      return buildAnswerCommand(target || undefined, spec || undefined);
    }
    case 'press':
    case 'keys':
      return buildPressCommand(tokens[1], tokens.slice(2).join(' '));
    case 'rescan':
    case 'scan':
      return { kind: 'rescan' };
    case 'help':
      return { kind: 'help' };
    default:
      return { kind: 'help', error: `unknown command \`${verb}\`` };
  }
}
