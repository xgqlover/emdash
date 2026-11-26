// [XG 2026-11-26] 桌面 task API：给"任意机器/任意 agent"一个建 task 的对外入口。
//
// 为什么需要：task 创建是桌面主进程的本地事务（tasks + conversations + workspaces + worktree），
// 桌面自己的 wire 只服务 renderer，workspace-server 的 16 个域里没有 tasks。
// 现在所有机器（Win/手机/别的 agent）都只是"窗口"，真源在 Linux 这一份 ⇒ 在这里开一个
// 带 token 的 HTTP 口，复用 TaskService.createTask。
//
// 默认只绑 127.0.0.1；要局域网访问显式设 XG_TASK_API_HOST=0.0.0.0。
// token：XG_TASK_API_TOKEN，或 ~/.emdash/task-api.token（缺失时生成 0600）。
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { ProjectAttachmentManager } from '@core/features/projects/api/node/project-attachment-manager';
import type { TaskLifecycleStatus } from '@core/primitives/tasks/api';
import type { TaskService } from '@core/features/tasks/api/node/task-service';
import type { AppDb } from '@core/services/app-db/node/db';
import { tasks } from '@core/services/app-db/node/schema';

const execFileAsync = promisify(execFile);

export type TaskApiOptions = {
  db: AppDb;
  taskService: TaskService;
  projects: ProjectAttachmentManager;
};

type CreateBody = {
  projectId?: string;
  name?: string;
  provider?: string;
  prompt?: string;
  baseBranch?: string;
  branchName?: string;
  status?: string;
};

function token(): string {
  const env = (process.env.XG_TASK_API_TOKEN || '').trim();
  if (env) return env;
  const dir = join(homedir(), '.emdash');
  const file = join(dir, 'task-api.token');
  try {
    if (existsSync(file)) {
      const value = readFileSync(file, 'utf8').trim();
      if (value) return value;
    }
  } catch {
    // fall through to generate
  }
  const value = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '');
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, value + '\n', { mode: 0o600 });
    chmodSync(file, 0o600);
  } catch {
    // token still works for this process; file is for other processes
  }
  return value;
}

async function git(repoPath: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', repoPath, ...args], {
    timeout: 15_000,
    maxBuffer: 1024 * 1024,
  });
  return String(stdout || '').trim();
}

async function defaultBranch(repoPath: string): Promise<string> {
  for (const args of [
    ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'],
    ['branch', '--show-current'],
  ]) {
    try {
      const out = (await git(repoPath, args)).replace(/^origin\//, '');
      if (out) return out;
    } catch {
      // try next
    }
  }
  for (const candidate of ['main', 'master']) {
    try {
      await git(repoPath, ['rev-parse', '--verify', candidate]);
      return candidate;
    } catch {
      // try next
    }
  }
  throw new Error('cannot determine base branch');
}

function branchSlug(name: string): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return ascii || 'task';
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

async function readBody(req: IncomingMessage): Promise<CreateBody> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error('body too large');
    chunks.push(Buffer.from(chunk));
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as CreateBody;
}

export function startTaskApiServer(options: TaskApiOptions): { close(): void } | null {
  const bearer = token();
  const port = Number(process.env.XG_TASK_API_PORT || 7824);
  const host = (process.env.XG_TASK_API_HOST || '127.0.0.1').trim();

  const server = createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/health') {
        return send(res, 200, { ok: true, service: 'emdash-task-api' });
      }
      const given = String(req.headers['x-emdash-task-token'] || '');
      if (!given || given !== bearer) return send(res, 401, { ok: false, error: 'unauthorized' });

      if (req.method === 'GET' && req.url?.startsWith('/v1/tasks')) {
        const url = new URL(req.url, 'http://localhost');
        const projectId = url.searchParams.get('projectId') || '';
        const rows = await options.db
          .select({
            id: tasks.id,
            projectId: tasks.projectId,
            name: tasks.name,
            status: tasks.status,
            workspaceId: tasks.workspaceId,
            createdAt: tasks.createdAt,
            updatedAt: tasks.updatedAt,
          })
          .from(tasks)
          .where(and(isNull(tasks.deletedAt), projectId ? eq(tasks.projectId, projectId) : undefined))
          .orderBy(desc(tasks.createdAt))
          .limit(200);
        return send(res, 200, { ok: true, tasks: rows });
      }

      if (req.method === 'POST' && req.url === '/v1/tasks') {
        const body = await readBody(req);
        const projectId = String(body.projectId || '').trim();
        const name = String(body.name || '').trim();
        if (!projectId || !name) {
          return send(res, 400, { ok: false, error: 'projectId and name are required' });
        }
        const attached = options.projects.requireAttached(projectId);
        if (!attached.success) {
          return send(res, 409, {
            ok: false,
            error: 'project unavailable',
            detail: attached.error,
          });
        }
        const project = attached.data;
        if (project.project.type !== 'local') {
          return send(res, 400, {
            ok: false,
            error: 'remote project not supported by task API yet',
          });
        }
        const repoPath = project.repoPath;
        const baseBranch = String(body.baseBranch || '').trim() || (await defaultBranch(repoPath));
        const branchName =
          String(body.branchName || '').trim() ||
          `xg/${branchSlug(name)}-${randomUUID().slice(0, 6)}`;
        const provider = String(body.provider || '').trim();
        const prompt = String(body.prompt || '').trim();
        const status = String(body.status || 'in_progress');

        const result = await options.taskService.createTask({
          id: randomUUID(),
          projectId,
          taskConfig: {
            version: '1',
            name,
            initialStatus: status as TaskLifecycleStatus,
            ...(provider
              ? {
                  initialConversation: {
                    id: randomUUID(),
                    provider,
                    type: 'acp' as const,
                    title: name,
                    autoApprove: true,
                    ...(prompt ? { initialQueue: [{ text: prompt }] } : {}),
                  },
                }
              : {}),
          },
          workspaceConfig: {
            version: '2',
            git: {
              kind: 'create-branch',
              branchName,
              fromBranch: { type: 'local', branch: baseBranch },
            },
            workspace: { kind: 'new-worktree' },
          },
        });
        if (!result.success) {
          return send(res, 422, { ok: false, error: 'create failed', detail: result.error });
        }
        return send(res, 200, {
          ok: true,
          task: result.data.task,
          conversation: result.data.initialConversation ?? null,
          warning: result.data.warning ?? null,
        });
      }

      return send(res, 404, { ok: false, error: 'not found' });
    } catch (error) {
      return send(res, 500, {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  server.unref();
  server.listen(port, host, () => {
    // eslint-disable-next-line no-console
    console.log(`[task-api] listening on http://${host}:${port} (token: ~/.emdash/task-api.token)`);
  });
  server.on('error', (error) => {
    // eslint-disable-next-line no-console
    console.error('[task-api] server error', error);
  });
  return { close: () => server.close() };
}
