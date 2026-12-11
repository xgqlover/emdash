import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { describe, expect, it } from 'vitest';
import { connectStdioAcp } from './acp-stdio';

// [XG-CUSTOM 2026-11-26] 真 NDJSON 协议夹具：SDK 的 AgentSideConnection 目前不分派
// `session/fork`，所以这一条用裸 JSON-RPC 对端，专门验 `connectStdioAcp` 的适配。
describe('connectStdioAcp', () => {
  it('forwards forkSession to session/fork and returns the new session id', async () => {
    const toAgent = new PassThrough();
    const toClient = new PassThrough();
    const seen: unknown[] = [];

    createInterface({ input: toAgent }).on('line', (line) => {
      const msg = JSON.parse(line) as { id: number; method: string; params: unknown };
      let result: unknown = {};
      if (msg.method === 'initialize') {
        result = {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {} } },
        };
      } else if (msg.method === 'session/fork') {
        seen.push(msg.params);
        result = { sessionId: 'session-forked' };
      }
      toClient.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n');
    });

    const api = connectStdioAcp({ stdin: toAgent, stdout: toClient }, () => ({
      sessionUpdate: async () => {},
      requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
    }) as never);

    await api.initialize({ protocolVersion: 1, clientCapabilities: {} });
    expect(api.forkSession).toBeTypeOf('function');
    await expect(api.forkSession!({ sessionId: 'session-1', cwd: '/work' })).resolves.toEqual({
      sessionId: 'session-forked',
    });
    expect(seen).toEqual([{ sessionId: 'session-1', cwd: '/work' }]);
  });
});

// [XG-CUSTOM 2026-11-26] 2.12 app API 回归：请求/通知/handler 必须都走对
describe('connectStdioAcp (SDK 2.x app API)', () => {
  it('dispatches session/update + request_permission and maps session/new/prompt', async () => {
    const toAgent = new PassThrough();
    const toClient = new PassThrough();
    const updates: unknown[] = [];
    let permissionAnswered = false;

    const write = (obj: unknown) => toClient.write(JSON.stringify(obj) + '\n');

    createInterface({ input: toAgent }).on('line', (line) => {
      const msg = JSON.parse(line) as { id?: number; method?: string; params: unknown };
      if (!msg.method && msg.id === 99) {
        permissionAnswered = true;
        return;
      }
      if (msg.method === 'initialize') {
        write({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
      } else if (msg.method === 'session/new') {
        write({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's-1' } });
      } else if (msg.method === 'session/prompt') {
        write({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: 's-1',
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'hi' },
            },
          },
        });
        write({
          jsonrpc: '2.0',
          id: 99,
          method: 'session/request_permission',
          params: {
            sessionId: 's-1',
            toolCall: { toolCallId: 't-1' },
            options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
          },
        });
        write({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
      } else {
        write({ jsonrpc: '2.0', id: msg.id, result: {} });
      }
    });

    const api = connectStdioAcp({ stdin: toAgent, stdout: toClient }, () => ({
      sessionUpdate: (params: unknown) => {
        updates.push(params);
      },
      requestPermission: async () => ({
        outcome: { outcome: 'selected' as const, optionId: 'allow' },
      }),
    }) as never);

    await api.initialize({ protocolVersion: 1, clientCapabilities: {} });
    await expect(api.newSession({ cwd: '/work', mcpServers: [] })).resolves.toEqual({
      sessionId: 's-1',
    });
    await expect(
      api.prompt({ sessionId: 's-1', prompt: [{ type: 'text', text: 'hi' }] } as never)
    ).resolves.toEqual({ stopReason: 'end_turn' });
    expect(updates).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 50));
    expect(permissionAnswered).toBe(true);
  });
});

// [XG-CUSTOM 2026-11-26] 2.12 全方法回归：mode/config/load/close/cancel/fs
describe('connectStdioAcp (SDK 2.x all AcpAgentApi methods)', () => {
  it('maps every legacy method to the correct v1 method and dispatches fs', async () => {
    const toAgent = new PassThrough();
    const toClient = new PassThrough();
    const methods: string[] = [];
    let fsRead = false;
    const write = (obj: unknown) => toClient.write(JSON.stringify(obj) + '\n');

    createInterface({ input: toAgent }).on('line', (line) => {
      const msg = JSON.parse(line) as { id?: number; method?: string; params: unknown };
      if (!msg.method) {
        if (msg.id === 77) fsRead = true;
        return;
      }
      methods.push(msg.method);
      if (msg.method === 'initialize') {
        write({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
      } else if (msg.method === 'session/new') {
        write({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's-1' } });
      } else if (msg.method === 'session/load') {
        write({
          jsonrpc: '2.0',
          id: 77,
          method: 'fs/read_text_file',
          params: { sessionId: 's-1', path: '/work/a.txt' },
        });
        write({ jsonrpc: '2.0', id: msg.id, result: {} });
      } else if (msg.method === 'session/set_config_option') {
        write({ jsonrpc: '2.0', id: msg.id, result: { configOptions: [] } });
      } else if (msg.method === 'session/set_mode') {
        write({ jsonrpc: '2.0', id: msg.id, result: { modes: { currentModeId: 'R2' } } });
      } else if (msg.method === 'session/close') {
        write({ jsonrpc: '2.0', id: msg.id, result: {} });
      } else if (msg.method === 'session/cancel') {
        // notification: no response
      } else {
        write({ jsonrpc: '2.0', id: msg.id, result: {} });
      }
    });

    const api = connectStdioAcp({ stdin: toAgent, stdout: toClient }, () => ({
      sessionUpdate: async () => {},
      requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      readTextFile: async () => {
        fsRead = true;
        return { content: 'ok' };
      },
    }) as never);

    await api.initialize({ protocolVersion: 1, clientCapabilities: {} });
    await api.newSession({ cwd: '/work', mcpServers: [] });
    await api.loadSession!({ sessionId: 's-1', cwd: '/work', mcpServers: [] });
    await api.setSessionConfigOption!({
      sessionId: 's-1',
      configId: 'route',
      value: 'R2',
    } as never);
    await api.setSessionMode!({ sessionId: 's-1', modeId: 'R2' } as never);
    await api.cancel({ sessionId: 's-1' } as never);
    await api.closeSession!({ sessionId: 's-1' } as never);
    await new Promise((r) => setTimeout(r, 50));

    expect(methods).toEqual(
      expect.arrayContaining([
        'initialize',
        'session/new',
        'session/load',
        'session/set_config_option',
        'session/set_mode',
        'session/cancel',
        'session/close',
      ])
    );
    expect(fsRead).toBe(true);
  });
});

// [XG-CUSTOM 2026-11-26] terminal/* 的 client handler 也必须从 2.x app API 转发回来
describe('connectStdioAcp (SDK 2.x terminal handlers)', () => {
  it('dispatches terminal/create, output, wait, kill, release', async () => {
    const toAgent = new PassThrough();
    const toClient = new PassThrough();
    const calls: string[] = [];
    const write = (obj: unknown) => toClient.write(JSON.stringify(obj) + '\n');

    createInterface({ input: toAgent }).on('line', (line) => {
      const msg = JSON.parse(line) as { id?: number; method?: string; params: unknown };
      if (msg.method === 'initialize') {
        write({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
        return;
      }
      if (msg.method === 'session/new') {
        write({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's-1' } });
        // Ask the client to create a terminal, then use each terminal method.
        write({ jsonrpc: '2.0', id: 81, method: 'terminal/create', params: { sessionId: 's-1', command: 'echo' } });
        return;
      }
      if (msg.id === 81) {
        write({ jsonrpc: '2.0', id: 82, method: 'terminal/output', params: { sessionId: 's-1', terminalId: 't-1' } });
      } else if (msg.id === 82) {
        calls.push('output');
        write({ jsonrpc: '2.0', id: 83, method: 'terminal/wait_for_exit', params: { sessionId: 's-1', terminalId: 't-1' } });
      } else if (msg.id === 83) {
        calls.push('wait');
        write({ jsonrpc: '2.0', id: 84, method: 'terminal/kill', params: { sessionId: 's-1', terminalId: 't-1' } });
      } else if (msg.id === 84) {
        calls.push('kill');
        write({ jsonrpc: '2.0', id: 85, method: 'terminal/release', params: { sessionId: 's-1', terminalId: 't-1' } });
      } else if (msg.id === 85) {
        calls.push('release');
      }
    });

    const api = connectStdioAcp({ stdin: toAgent, stdout: toClient }, () => ({
      sessionUpdate: async () => {},
      requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      createTerminal: async () => {
        calls.push('create');
        return { terminalId: 't-1' };
      },
      terminalOutput: async () => ({ output: '', truncated: false }),
      waitForTerminalExit: async () => ({ exitCode: 0 }),
      killTerminal: async () => ({}),
      releaseTerminal: async () => ({}),
    }) as never);

    await api.initialize({ protocolVersion: 1, clientCapabilities: {} });
    await api.newSession({ cwd: '/work', mcpServers: [] });
    await new Promise((r) => setTimeout(r, 80));
    expect(calls).toEqual(['create', 'output', 'wait', 'kill', 'release']);
  });
});

// [XG-CUSTOM 2026-11-26] P2：session/list 也要能从 2.x app API 转发
describe('connectStdioAcp (session/list)', () => {
  it('lists provider sessions through the app API', async () => {
    const toAgent = new PassThrough();
    const toClient = new PassThrough();
    createInterface({ input: toAgent }).on('line', (line) => {
      const msg = JSON.parse(line) as { id?: number; method?: string };
      if (msg.method === 'initialize') {
        toClient.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
      } else if (msg.method === 'session/list') {
        toClient.write(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: { sessions: [{ sessionId: 's-1', cwd: '/work', title: 't' }] },
        }) + '\n');
      }
    });
    const api = connectStdioAcp({ stdin: toAgent, stdout: toClient }, () => ({
      sessionUpdate: async () => {},
      requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
    }) as never);
    await api.initialize({ protocolVersion: 1, clientCapabilities: {} });
    await expect(api.listSessions!({})).resolves.toMatchObject({
      sessions: [{ sessionId: 's-1', cwd: '/work', title: 't' }],
    });
  });
});
