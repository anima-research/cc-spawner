import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { PortalClient } from '@animalabs/portal-client';
import { isAllowed, PortalRoleFetcher, type AuthConfig, type Invoker } from '../src/auth.js';
import {
  buildAnswerCommand,
  buildPeekCommand,
  buildPressCommand,
  buildSpawnCommand,
  buildStopCommand,
  effortError,
  inferEngine,
  isBareFamilyAlias,
  modelSlug,
  parseCommand,
  resolveModel,
} from '../src/commands.js';
import {
  dialogSig,
  formatQuestionPost,
  parseAnswerSpec,
  parseDialogPane,
  parsePermissionPane,
  type PendingQ,
} from '../src/question.js';
import { Reaper } from '../src/reaper.js';
import type { BotEntry, Registry } from '../src/registry.js';
import type { SpawnerConfig } from '../src/config.js';

function makeEntry(overrides: Partial<BotEntry> = {}): BotEntry {
  return {
    suffix: 'scout',
    personaName: 'Claude-Code-fable-5-1-scout',
    personaId: 'persona-scout',
    credsPath: '/tmp/scout.creds.json',
    tmuxSession: 'cc-fable-5-1-scout',
    channelId: 'chan-1',
    guildId: 'guild-1',
    engine: 'claude',
    model: 'claude-fable-5-1',
    spawnedBy: { userId: 'u1', username: 'alice' },
    spawnedAt: '2026-09-01T00:00:00.000Z',
    lastActivity: '2026-09-01T00:00:00.000Z',
    status: 'alive',
    seedFile: '/tmp/seed.txt',
    ...overrides,
  };
}

// ── question.ts ──

describe('question.ts: parsePermissionPane & parseDialogPane', () => {
  it('parses a standard Bash permission prompt with boxed command and warning', () => {
    const pane = [
      'Earlier assistant output...',
      '──────────────────────────────',
      'Bash command',
      '  │ rm -rf /tmp/build',
      '  │ echo done',
      'Warning: destructive delete',
      'Do you want to proceed?',
      '❯ 1. Yes',
      "  2. Yes, and don't ask again for rm commands",
      '  3. No',
      'Esc to cancel · Tab to amend',
    ].join('\n');

    const res = parseDialogPane(pane);
    assert.equal(res.kind, 'question');
    assert.equal(res.q.kind, 'permission');
    assert.equal(res.q.title, 'Bash command');
    assert.equal(res.q.detail, 'rm -rf /tmp/build\necho done\nWarning: destructive delete');
    assert.equal(res.q.question, 'Do you want to proceed?');
    assert.equal(res.q.multiSelect, false);
    assert.deepEqual(res.q.options, [
      { label: 'Yes' },
      { label: "Yes, and don't ask again for rm commands" },
      { label: 'No' },
    ]);
  });

  it('prefers the bottom-most active permission prompt when scrollback has an earlier question', () => {
    const lines = [
      '  Do you want to continue?',
      '1. Old list item from assistant output',
      '──────────────────────────────',
      'Edit file',
      '  │ src/index.ts',
      'Do you want to make this edit to src/index.ts?',
      '❯ 1. Yes',
      '  2. No',
      'Esc to cancel · Tab to amend',
    ];

    const res = parsePermissionPane(lines);
    assert.equal(res.kind, 'question');
    assert.equal(res.q.title, 'Edit file');
    assert.equal(res.q.detail, 'src/index.ts');
    assert.equal(res.q.question, 'Do you want to make this edit to src/index.ts?');
    assert.deepEqual(res.q.options, [{ label: 'Yes' }, { label: 'No' }]);
  });

  it('returns none when permission footer or options are missing or separated', () => {
    assert.deepEqual(
      parsePermissionPane(['Do you want to proceed?', '❯ 1. Yes', '  2. No']),
      { kind: 'none' },
    );
    assert.deepEqual(
      parsePermissionPane(['Do you want to proceed?', 'Esc to cancel']),
      { kind: 'none' },
    );
    assert.deepEqual(
      parsePermissionPane([
        'Do you want to proceed?',
        '──────────────────────────────',
        '1. Unrelated item',
        'Esc to cancel',
      ]),
      { kind: 'none' },
    );
  });

  it('parses a single-select AskUserQuestion with Type something and CRLF endings', () => {
    const pane = [
      '☐ Framework',
      'Which framework should we target?',
      '❯ 1. React',
      '     Component UI library',
      '  2. Svelte',
      '  3. Type something.',
      '  4. Chat about this',
    ].join('\r\n');

    const res = parseDialogPane(pane);
    assert.equal(res.kind, 'question');
    assert.equal(res.q.kind, undefined);
    assert.equal(res.q.question, 'Which framework should we target?');
    assert.equal(res.q.multiSelect, false);
    assert.deepEqual(res.q.options, [{ label: 'React' }, { label: 'Svelte' }]);
    assert.equal(res.q.textOptionIndex, 3);
  });

  it('parses a multi-select multi-part dialog including completed ✔ tabs', () => {
    const pane = [
      '←  ✔ Scope  ☐ Features  ☐ Deploy  ✔ Submit  →',
      'Select features to enable:',
      '❯ 1. [✔] Auth',
      '  2. [ ] Billing',
      '  3. [x] Metrics',
      '  4. Type something.',
      '  5. Chat about this',
    ].join('\n');

    const res = parseDialogPane(pane);
    assert.equal(res.kind, 'question');
    assert.equal(res.q.multiSelect, true);
    assert.deepEqual(res.parts, ['Scope', 'Features', 'Deploy']);
    assert.deepEqual(res.q.options, [
      { label: 'Auth' },
      { label: 'Billing' },
      { label: 'Metrics' },
    ]);
    assert.equal(res.q.textOptionIndex, 4);
  });

  it('excludes scrollback above a top separator when no tab bar is present', () => {
    const pane = [
      'Previous build log:',
      '1. Old numbered warning from earlier turn',
      '──────────────────────────────',
      'Pick a target environment:',
      '❯ 1. Staging',
      '  2. Production',
      '──────────────────────────────',
      '  3. Chat about this',
    ].join('\n');

    const res = parseDialogPane(pane);
    assert.equal(res.kind, 'question');
    assert.equal(res.q.question, 'Pick a target environment:');
    assert.deepEqual(res.q.options, [{ label: 'Staging' }, { label: 'Production' }]);
  });

  it('detects review screens and ignores stale review text in scrollback above a new dialog', () => {
    const reviewPane = [
      '←  ☒ Scope  ☒ Size  ✔ Submit  →',
      'Review your answers',
      'Ready to submit your answers?',
      '❯ 1. Submit answers',
      '  2. Cancel',
      '  3. Chat about this',
    ].join('\n');
    assert.deepEqual(parseDialogPane(reviewPane), { kind: 'review' });

    const minimalReview = 'Ready to submit your answers?\n1. Submit answers';
    assert.deepEqual(parseDialogPane(minimalReview), { kind: 'review' });

    const newDialogAfterOldReview = [
      'Ready to submit your answers?',
      'Submitted!',
      '──────────────────────────────',
      '☐ Next',
      'What next?',
      '❯ 1. Ship',
      '  2. Hold',
      '  3. Chat about this',
    ].join('\n');
    const res = parseDialogPane(newDialogAfterOldReview);
    assert.equal(res.kind, 'question');
    assert.equal(res.q.question, 'What next?');
    assert.deepEqual(res.q.options, [{ label: 'Ship' }, { label: 'Hold' }]);
  });

  it('returns none for ordinary terminal output', () => {
    assert.deepEqual(parseDialogPane('user@host:~$ ls\nREADME.md\nsrc\n'), { kind: 'none' });
  });
});

describe('question.ts: parseAnswerSpec, dialogSig, formatQuestionPost', () => {
  const singleQ: PendingQ = {
    question: 'Pick one',
    multiSelect: false,
    options: [{ label: 'Alpha' }, { label: 'Beta' }],
    textOptionIndex: 3,
  };
  const multiQ: PendingQ = {
    question: 'Pick many',
    multiSelect: true,
    options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }],
  };
  const permQ: PendingQ = {
    kind: 'permission',
    title: 'Bash command',
    detail: 'rm -rf /tmp/x',
    question: 'Do you want to proceed?',
    multiSelect: false,
    options: [
      { label: 'Yes' },
      { label: "Yes, and don't ask again for rm" },
      { label: 'No' },
    ],
  };

  it('handles digits, deduping, range checks, and multi-select rules', () => {
    assert.deepEqual(parseAnswerSpec('2', singleQ), { kind: 'digits', nums: [2] });
    assert.equal(parseAnswerSpec('0', singleQ).kind, 'error');
    assert.equal(parseAnswerSpec('3', singleQ).kind, 'error');
    assert.equal(parseAnswerSpec('1, 2', singleQ).kind, 'error');
    assert.deepEqual(parseAnswerSpec('1, 3, 1', multiQ), { kind: 'digits', nums: [1, 3] });
  });

  it('handles esc, text:, bare text, and permission prompt restrictions', () => {
    assert.deepEqual(parseAnswerSpec('ESC', singleQ), { kind: 'esc' });
    assert.deepEqual(parseAnswerSpec('cancel', permQ), { kind: 'esc' });
    assert.deepEqual(parseAnswerSpec('text: custom value', singleQ), { kind: 'text', text: 'custom value' });
    assert.equal(parseAnswerSpec('text:   ', singleQ).kind, 'error');
    assert.deepEqual(parseAnswerSpec('something else', singleQ), { kind: 'text', text: 'something else' });
    // Permission prompts reject free text (both explicit text: and bare text)
    assert.equal(parseAnswerSpec('text: sure', permQ).kind, 'error');
    assert.equal(parseAnswerSpec('maybe later', permQ).kind, 'error');
  });

  it('resolves yes/no synonyms unambiguously on 3-option permission prompts', () => {
    for (const word of ['yes', 'y', 'ok', 'allow', 'approve', 'proceed']) {
      assert.deepEqual(parseAnswerSpec(word, permQ), { kind: 'digits', nums: [1] }, `word=${word}`);
    }
    for (const word of ['no', 'n', 'deny', 'reject']) {
      assert.deepEqual(parseAnswerSpec(word, permQ), { kind: 'digits', nums: [3] }, `word=${word}`);
    }
  });

  it('computes distinct signatures and formats posts within Discord budget', () => {
    assert.notEqual(dialogSig(singleQ), dialogSig(permQ));
    const entry = makeEntry();
    const post = formatQuestionPost(entry, {
      sig: dialogSig(permQ),
      postedAt: '2026-09-01T00:00:00.000Z',
      questions: [permQ],
    });
    assert.ok(post.includes('Bash command'));
    assert.ok(post.includes('rm -rf /tmp/x'));
    assert.ok(post.length <= 1900);
  });
});

// ── commands.ts ──

describe('commands.ts: slash & mention command parsing', () => {
  it('strips leading @mentions and raw Discord mentions', () => {
    assert.deepEqual(parseCommand('@cc-spawner list'), { kind: 'list' });
    assert.deepEqual(parseCommand('@other @cc-spawner rescan'), { kind: 'rescan' });
    assert.deepEqual(parseCommand('<@!123456789> <@987654321> stop scout'), {
      kind: 'stop',
      target: 'scout',
    });
    assert.deepEqual(parseCommand('@cc-spawner'), { kind: 'help' });
  });

  it('parses spawn with normalized aliases, case-insensitive option keys, and codex inference', () => {
    assert.deepEqual(parseCommand('@cc-spawner spawn Fable-5.1 Name=scout Effort=HIGH'), {
      kind: 'spawn',
      model: 'claude-fable-5-1',
      friendly: 'scout',
      engine: 'claude',
      effort: 'high',
    });
    assert.deepEqual(parseCommand('spawn opus55 effort=ultracode'), {
      kind: 'spawn',
      model: 'claude-opus-5-5',
      friendly: undefined,
      engine: 'claude',
      effort: 'ultracode',
    });
    assert.deepEqual(parseCommand('spawn gpt-5.6-luna name=luna effort=ultra'), {
      kind: 'spawn',
      model: 'gpt-5.6-luna',
      friendly: 'luna',
      engine: 'codex',
      effort: 'ultra',
    });
    assert.equal(inferEngine('o3-mini'), 'codex');
    assert.equal(inferEngine('claude-sonnet-5'), 'claude');
    assert.equal(resolveModel('fable51'), 'claude-fable-5-1');
  });

  it('rejects retired bare family aliases, bad names, bad engines, and unknown options', () => {
    for (const bare of ['fable', 'opus', 'sonnet', 'haiku', 'opus[1m]']) {
      assert.equal(isBareFamilyAlias(bare), true);
      const cmd = parseCommand(`spawn ${bare}`);
      assert.equal(cmd.kind, 'help');
      assert.match(cmd.error ?? '', /retired/);
    }
    const badName = parseCommand('spawn fable-5-1 name=bad_name!');
    assert.equal(badName.kind, 'help');
    assert.match(badName.error ?? '', /bad name/);

    const badOpt = parseCommand('spawn fable-5-1 foo=bar');
    assert.equal(badOpt.kind, 'help');
    assert.match(badOpt.error ?? '', /unknown option/);

    const badEngine = buildSpawnCommand('fable-5-1', undefined, 'gemini');
    assert.equal(badEngine.kind, 'help');
    assert.match(badEngine.error ?? '', /not supported/);
  });

  it('enforces effort compatibility for hyphenated AND dotted Claude model versions', () => {
    // No effort at all on 3.x, Haiku 4.5, Sonnet 4.0/4.5 (both hyphenated and dotted)
    assert.ok(effortError('high', 'claude', 'claude-3-5-sonnet-20241022'));
    assert.ok(effortError('high', 'claude', 'claude-3.5-sonnet'));
    assert.ok(effortError('low', 'claude', 'claude-haiku-4-5'));
    assert.ok(effortError('medium', 'claude', 'claude-sonnet-4-5'));
    assert.ok(effortError('medium', 'claude', 'claude-sonnet-4.5'));
    // Sonnet 4.6 takes high, not xhigh/ultracode
    assert.equal(effortError('high', 'claude', 'claude-sonnet-4-6'), undefined);
    assert.equal(effortError('high', 'claude', 'claude-sonnet-4.6'), undefined);
    assert.ok(effortError('xhigh', 'claude', 'claude-sonnet-4-6'));
    // Opus 4.5 refuses max; Opus 4.6 allows max but refuses xhigh/ultracode; Opus 4.7 allows all
    assert.ok(effortError('max', 'claude', 'claude-opus-4-5'));
    assert.ok(effortError('max', 'claude', 'claude-opus-4.5'));
    assert.equal(effortError('max', 'claude', 'claude-opus-4-6'), undefined);
    assert.equal(effortError('max', 'claude', 'claude-opus-4.6'), undefined);
    assert.ok(effortError('xhigh', 'claude', 'claude-opus-4-6'));
    assert.ok(effortError('ultracode', 'claude', 'claude-opus-4.6'));
    assert.equal(effortError('ultracode', 'claude', 'claude-opus-4-7'), undefined);
    // Cross-engine checks + default override + case normalization in buildSpawnCommand
    assert.ok(effortError('ultracode', 'codex', 'gpt-6-astra'));
    assert.ok(effortError('ultra', 'claude', 'claude-fable-5-1'));
    assert.equal(effortError('default', 'claude', 'claude-haiku-4-5'), undefined);
    assert.deepEqual(buildSpawnCommand('fable-5-1', 'scout', 'CLAUDE', 'MAX'), {
      kind: 'spawn',
      model: 'claude-fable-5-1',
      friendly: 'scout',
      engine: 'claude',
      effort: 'max',
    });
  });

  it('computes clean modelSlug values including AWS Bedrock revision suffixes', () => {
    assert.equal(modelSlug('claude-fable-5-1'), 'fable-5-1');
    assert.equal(modelSlug('global.anthropic.claude-sonnet-4-5'), 'sonnet-4-5');
    assert.equal(modelSlug('us.anthropic.claude-sonnet-4-5-20250929-v1:0'), 'sonnet-4-5');
    assert.equal(modelSlug('anthropic:claude-opus-4-8'), 'opus-4-8');
    assert.equal(modelSlug('openrouter/anthropic/claude-opus-4-6'), 'opus-4-6');
  });

  it('parses stop/kill, peek, answer, press, and rejects whitespace-only targets', () => {
    assert.deepEqual(parseCommand('kill scout'), { kind: 'stop', target: 'scout' });
    assert.equal(buildStopCommand('   ').kind, 'help');

    assert.deepEqual(parseCommand('peek scout 50'), { kind: 'peek', target: 'scout', lines: 50 });
    assert.deepEqual(buildPeekCommand('scout', '   '), { kind: 'peek', target: 'scout' });
    assert.equal(buildPeekCommand('scout', 0).kind, 'help');
    assert.equal(buildPeekCommand('scout', 401).kind, 'help');
    assert.equal(buildPeekCommand('   ', 10).kind, 'help');

    assert.deepEqual(parseCommand('@cc-spawner answer scout text: hello world'), {
      kind: 'answer',
      target: 'scout',
      spec: 'text: hello world',
    });
    assert.equal(buildAnswerCommand('   ', '1').kind, 'help');
    assert.equal(buildAnswerCommand('scout', '   ').kind, 'help');

    assert.deepEqual(parseCommand('keys scout 1 enter'), {
      kind: 'press',
      target: 'scout',
      keys: ['1', 'enter'],
    });
    assert.equal(buildPressCommand('scout', Array(21).fill('1').join(' ')).kind, 'help');
    assert.equal(buildPressCommand('   ', '1').kind, 'help');
  });
});

// ── reaper.ts ──

describe('reaper.ts: reconcile, idle reaping, died sessions, and orphan handling', () => {
  function createHarness(initialEntries: BotEntry[], inactivityMs = 60 * 60_000) {
    const entries = initialEntries.map((e) => ({ ...e }));
    const updates: Array<{ suffix: string; patch: Partial<BotEntry> }> = [];
    const sent: Array<{ channelId: string; threadId?: string; content: string }> = [];
    const unsubscribed: string[] = [];
    const killed: string[] = [];

    const registry = {
      alive: () => entries.filter((e) => e.status === 'alive'),
      update: (entry: BotEntry, patch: Partial<BotEntry>) => {
        Object.assign(entry, patch);
        updates.push({ suffix: entry.suffix, patch });
      },
    } as unknown as Registry;

    const client = {
      sendMessage: async (msg: { channelId: string; threadId?: string; content: string }) => {
        sent.push(msg);
      },
      unsubscribe: async (channelId: string) => {
        unsubscribed.push(channelId);
      },
    } as unknown as PortalClient;

    const config = { inactivityMs } as SpawnerConfig;
    return { entries, updates, sent, unsubscribed, killed, registry, client, config };
  }

  it('reconcile marks dead sessions died silently and leaves unknown cc-* orphans alone', async () => {
    const aliveBot = makeEntry({ suffix: 'live', tmuxSession: 'cc-fable-live' });
    const deadBot = makeEntry({
      suffix: 'dead',
      tmuxSession: 'cc-fable-dead',
      pendingQuestion: { sig: 'x', postedAt: '2026-09-01T00:00:00Z', questions: [] },
    });
    const h = createHarness([aliveBot, deadBot]);
    const sessions = new Set(['cc-fable-live', 'cc-orphan-9999', 'other-session']);

    const reaper = new Reaper(h.registry, h.client, h.config, {
      hasSession: async (name) => sessions.has(name),
      killSession: async (name) => {
        h.killed.push(name);
      },
      listSessions: async () => [...sessions],
    });

    await reaper.reconcile();

    assert.equal(h.entries[0].status, 'alive');
    assert.equal(h.entries[1].status, 'reaped');
    assert.equal(h.entries[1].endReason, 'died');
    assert.equal(h.entries[1].pendingQuestion, undefined);
    assert.deepEqual(h.killed, []);
    assert.deepEqual(h.sent, []);
    assert.deepEqual(h.unsubscribed, []);
  });

  it('sweep reaps idle bots, keeps active bots, and releases channel only when last bot exits', async () => {
    const now = Date.parse('2026-09-01T05:00:00.000Z');
    const idleA = makeEntry({
      suffix: 'idle-a',
      personaName: 'Claude-Code-fable-5-1-idle-a',
      tmuxSession: 'cc-idle-a',
      channelId: 'chan-shared',
      lastActivity: '2026-09-01T01:00:00.000Z', // 4h idle
    });
    const activeB = makeEntry({
      suffix: 'active-b',
      personaName: 'Claude-Code-fable-5-1-active-b',
      tmuxSession: 'cc-active-b',
      channelId: 'chan-shared',
      lastActivity: '2026-09-01T04:45:00.000Z', // 15m idle
    });
    const idleSolo = makeEntry({
      suffix: 'solo',
      personaName: 'Claude-Code-fable-5-1-solo',
      tmuxSession: 'cc-solo',
      channelId: 'chan-solo',
      lastActivity: '2026-09-01T02:00:00.000Z', // 3h idle
    });

    const h = createHarness([idleA, activeB, idleSolo], 60 * 60_000);
    const reaper = new Reaper(h.registry, h.client, h.config, {
      hasSession: async () => true,
      killSession: async (name) => {
        h.killed.push(name);
      },
      lastActivityMs: (e) => Date.parse(e.lastActivity),
      now: () => now,
    });

    await reaper.sweep();

    assert.equal(h.entries[0].status, 'reaped');
    assert.equal(h.entries[0].endReason, 'reaped-idle');
    assert.equal(h.entries[1].status, 'alive');
    assert.equal(h.entries[2].status, 'reaped');
    assert.equal(h.entries[2].endReason, 'reaped-idle');
    assert.deepEqual(h.killed, ['cc-idle-a', 'cc-solo']);
    // chan-shared still has active-b, so only chan-solo is unsubscribed
    assert.deepEqual(h.unsubscribed, ['chan-solo']);
    assert.equal(h.sent.length, 2);
    assert.match(h.sent[0].content, /Reaping Claude-Code-fable-5-1-idle-a/);
  });

  it('sweep releases channel subscription and clears pendingQuestion when a bot dies on its own', async () => {
    const deadSolo = makeEntry({
      suffix: 'crashed',
      personaName: 'Claude-Code-fable-5-1-crashed',
      tmuxSession: 'cc-crashed',
      channelId: 'chan-dead',
      pendingQuestion: { sig: 'q', postedAt: '2026-09-01T00:00:00Z', questions: [] },
    });
    const h = createHarness([deadSolo]);
    const reaper = new Reaper(h.registry, h.client, h.config, {
      hasSession: async () => false,
      killSession: async (name) => {
        h.killed.push(name);
      },
    });

    await reaper.sweep();

    assert.equal(h.entries[0].status, 'reaped');
    assert.equal(h.entries[0].endReason, 'died');
    assert.equal(h.entries[0].pendingQuestion, undefined);
    assert.deepEqual(h.killed, []);
    assert.equal(h.sent.length, 1);
    assert.match(h.sent[0].content, /exited on its own/);
    assert.deepEqual(h.unsubscribed, ['chan-dead']);
  });
});

// ── auth.ts ──

describe('auth.ts: isAllowed & PortalRoleFetcher', () => {
  const baseCfg: AuthConfig = {
    allowedGuilds: ['g1'],
    allowedUsers: ['u-admin'],
    allowedRoles: { g1: ['r-ops'], '*': ['r-global'] },
    allowedResidents: ['res-1'],
    allowManageGuild: true,
  };

  it('fails closed on missing guild, unallowlisted guild, and empty invoker id', () => {
    const user: Invoker = { id: 'u-admin', name: 'admin' };
    assert.equal(isAllowed(user, null, baseCfg).ok, false);
    assert.equal(isAllowed(user, 'g-other', baseCfg).ok, false);
    assert.equal(isAllowed({ id: '', name: 'ghost' }, 'g1', { ...baseCfg, allowedUsers: [''] }).ok, false);
  });

  it('authorizes users via allowedUsers, ManageGuild, per-guild role, or wildcard role', () => {
    assert.equal(isAllowed({ id: 'u-admin', name: 'a' }, 'g1', baseCfg).ok, true);
    assert.equal(isAllowed({ id: 'u2', name: 'b', hasManageGuild: true }, 'g1', baseCfg).ok, true);
    assert.equal(
      isAllowed({ id: 'u2', name: 'b', hasManageGuild: true }, 'g1', { ...baseCfg, allowManageGuild: false }).ok,
      false,
    );
    assert.equal(isAllowed({ id: 'u3', name: 'c', roles: ['r-ops'] }, 'g1', baseCfg).ok, true);
    assert.equal(isAllowed({ id: 'u3', name: 'c', roles: ['r-global'] }, 'g1', baseCfg).ok, true);
    assert.equal(isAllowed({ id: 'u3', name: 'c', roles: undefined }, 'g1', baseCfg).ok, false);
    assert.equal(isAllowed({ id: 'u3', name: 'c', roles: ['r-nope'] }, 'g1', baseCfg).ok, false);
  });

  it('enforces separate allowedResidents list for resident invokers', () => {
    assert.equal(isAllowed({ id: 'res-1', name: 'bot', kind: 'resident' }, 'g1', baseCfg).ok, true);
    // Even if a resident id happens to be in allowedUsers or holds ManageGuild, resident path only checks allowedResidents
    assert.equal(
      isAllowed({ id: 'u-admin', name: 'bot', kind: 'resident', hasManageGuild: true, roles: ['r-ops'] }, 'g1', baseCfg)
        .ok,
      false,
    );
  });

  it('caches fetched roles defensively and fails closed on partial roster or RPC errors', async () => {
    let calls = 0;
    const client = {
      call: async (_method: string, params: { guildId: string; query: string }) => {
        calls++;
        if (params.query === 'partial') return { membersAvailable: false, members: [] };
        if (params.query === 'boom') throw new Error('rpc down');
        return {
          membersAvailable: true,
          members: [{ userId: 'u1', roles: ['r-ops'] }],
        };
      },
    } as unknown as PortalClient;

    const fetcher = new PortalRoleFetcher(client);
    const r1 = await fetcher.fetch('g1', 'u1', 'alice');
    assert.deepEqual(r1, ['r-ops']);
    assert.equal(calls, 1);

    // Mutating returned array must not corrupt cache
    r1!.push('r-injected');
    const r2 = await fetcher.fetch('g1', 'u1', 'alice');
    assert.deepEqual(r2, ['r-ops']);
    assert.equal(calls, 1);

    assert.equal(await fetcher.fetch('g1', 'u2', 'partial'), undefined);
    assert.equal(await fetcher.fetch('g1', 'u3', 'boom'), undefined);
  });
});
