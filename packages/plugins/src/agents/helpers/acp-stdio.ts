import { Readable, Writable } from 'node:stream';
import { client, methods, ndJsonStream } from '@agentclientprotocol/sdk';
import type { ClientConnection } from '@agentclientprotocol/sdk';
import type {
  AcpAgentApi,
  AcpClientFactory,
  AcpClientHandlers,
  AcpProcessIo,
  AcpSpawnContext,
  AcpSpawnResult,
  IAcpBehavior,
} from '@emdash/core/services/agent-plugins/api/plugins';

type NativeAcpSpawnResult = Omit<AcpSpawnResult, 'command'> & {
  command?: string;
};

/**
 * [XG-CUSTOM 2026-11-26] SDK 2.x 迁移：
 * 旧 `ClientSideConnection` 在 2.12 已删除，改成 app API：
 * `client().onRequest/onNotification(...).connect(stream)`。
 *
 * `AcpAgentApi` 保持不变（SessionManager 不用改），这里只是把它的方法
 * 转成 `connection.agent.request/notify(...)`。
 */
export function connectStdioAcp(io: AcpProcessIo, toClient: AcpClientFactory): AcpAgentApi {
  const stream = ndJsonStream(
    Writable.toWeb(io.stdin) as WritableStream<Uint8Array>,
    Readable.toWeb(io.stdout) as unknown as ReadableStream<Uint8Array>
  );

  let connection: ClientConnection | null = null;
  const conn = (): ClientConnection => {
    if (!connection) throw new Error('ACP client connection is not ready');
    return connection;
  };

  const agentApi: AcpAgentApi = {
    initialize: (params) => conn().agent.request(methods.agent.initialize, params),
    newSession: (params) => conn().agent.request(methods.agent.session.new, params),
    loadSession: (params) => conn().agent.request(methods.agent.session.load, params),
    resumeSession: (params) => conn().agent.request(methods.agent.session.resume, params),
    forkSession: (params) =>
      conn().agent.request('session/fork' as never, params as never) as Promise<
        import('@agentclientprotocol/sdk/unstable').ForkSessionResponse
      >,
    listSessions: (params) =>
      conn().agent.request(methods.agent.session.list, params),
    prompt: (params) => conn().agent.request(methods.agent.session.prompt, params),
    cancel: (params) => conn().agent.notify(methods.agent.session.cancel, params),
    setSessionConfigOption: (params) =>
      conn().agent.request(methods.agent.session.setConfigOption, params),
    setSessionMode: (params) => conn().agent.request(methods.agent.session.setMode, params),
    closeSession: (params) => conn().agent.request(methods.agent.session.close, params),
  };

  const handlers: AcpClientHandlers = toClient(agentApi);
  const app = client({ name: 'emdash' });

  if (handlers.sessionUpdate) {
    app.onNotification(methods.client.session.update, ({ params }) => {
      void handlers.sessionUpdate?.(params);
    });
  }
  if (handlers.requestPermission) {
    app.onRequest(methods.client.session.requestPermission, ({ params }) =>
      handlers.requestPermission!(params)
    );
  }
  // [XG 2026-12-10] ACP 原生 elicitation：把 elicitation/create 注册到 client app。
  if (handlers.elicitationCreate) {
    app.onRequest(methods.client.elicitation.create, ({ params }) =>
      handlers.elicitationCreate!(params)
    );
  }
  if (handlers.readTextFile) {
    app.onRequest(methods.client.fs.readTextFile, ({ params }) => handlers.readTextFile!(params));
  }
  if (handlers.writeTextFile) {
    app.onRequest(methods.client.fs.writeTextFile, ({ params }) => handlers.writeTextFile!(params));
  }
  if (handlers.createTerminal) {
    app.onRequest(methods.client.terminal.create, ({ params }) => handlers.createTerminal!(params));
  }
  if (handlers.terminalOutput) {
    app.onRequest(methods.client.terminal.output, ({ params }) =>
      handlers.terminalOutput!(params)
    );
  }
  if (handlers.waitForTerminalExit) {
    app.onRequest(methods.client.terminal.waitForExit, ({ params }) =>
      handlers.waitForTerminalExit!(params)
    );
  }
  if (handlers.killTerminal) {
    app.onRequest(methods.client.terminal.kill, ({ params }) => handlers.killTerminal!(params));
  }
  if (handlers.releaseTerminal) {
    app.onRequest(methods.client.terminal.release, ({ params }) =>
      handlers.releaseTerminal!(params)
    );
  }

  connection = app.connect(stream);
  return agentApi;
}

export function createNativeAcpBehavior(
  buildSpawn: (ctx: AcpSpawnContext) => NativeAcpSpawnResult
): IAcpBehavior {
  return {
    buildSpawn: (ctx) => {
      const spawn = buildSpawn(ctx);
      return {
        command: spawn.command ?? ctx.cli,
        args: spawn.args,
        env: spawn.env,
      };
    },
    connect: connectStdioAcp,
  };
}
