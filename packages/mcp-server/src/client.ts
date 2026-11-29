export interface CollaSpace {
  id: string;
  key: string;
  name: string;
  description: string | null;
  template: string;
  role?: string;
}

export interface CollaPage {
  id: string;
  spaceId: string;
  parentId: string | null;
  title: string;
  contentHtml: string;
  contentText?: string;
  version: number;
  updatedAt: string;
  visibility: string;
  sortOrder: number;
}

export interface CollaRepo {
  id: string;
  giteeFullName: string;
  responsibility: string;
  defaultBranch: string;
  localRun: string | null;
  conventions: string | null;
  forbidden: string | null;
}

export interface CollaWorkItem {
  id: string;
  kind: string;
  externalNumber: string;
  title: string;
  state: string;
  authorLogin: string | null;
  htmlUrl: string | null;
  repoFullName: string;
  updatedAt: string;
  bodyMd?: string;
  comments?: Array<{ authorLogin: string | null; bodyMd: string; sourceCreatedAt: string }>;
}

/** 只读客户端：令牌由环境变量提供，MCP 不具备任何写能力 */
export class CollaClient {
  private readonly baseUrl: string;

  constructor(
    baseUrl: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    const url = new URL(baseUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('COLLA_API_BASE_URL 必须是 http(s)');
    }
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  private async get<T>(path: string): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        headers: {
          authorization: `Bearer ${this.token}`,
          accept: 'application/json',
        },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw new Error(`连接 Colla API 失败：${(error as Error).message}`);
    }
    if (response.status === 401) throw new Error('COLLA_API_TOKEN 无效或已撤销');
    if (response.status === 404) throw new Error('资源不存在或当前令牌无权访问');
    if (!response.ok) throw new Error(`Colla API 返回 ${response.status}`);
    return (await response.json()) as T;
  }

  async listSpaces(): Promise<CollaSpace[]> {
    return this.get<CollaSpace[]>('/api/spaces');
  }

  async getSpace(spaceId: string): Promise<CollaSpace> {
    return this.get<CollaSpace>(`/api/spaces/${spaceId}`);
  }

  async listPages(spaceId: string): Promise<CollaPage[]> {
    return this.get<CollaPage[]>(`/api/spaces/${spaceId}/pages`);
  }

  async getPage(pageId: string): Promise<CollaPage> {
    return this.get<CollaPage>(`/api/pages/${pageId}/text`);
  }

  async listRepos(spaceId: string): Promise<CollaRepo[]> {
    return this.get<CollaRepo[]>(`/api/spaces/${spaceId}/repos`);
  }

  async repoMap(spaceId: string): Promise<string> {
    const response = await this.fetchImpl(`${this.baseUrl}/api/spaces/${spaceId}/repo-map`, {
      headers: { authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`获取仓库地图失败（${response.status}）`);
    return response.text();
  }

  async listWorkItems(
    spaceId: string,
    opts: { kind?: string; state?: string; limit?: number } = {},
  ): Promise<CollaWorkItem[]> {
    const params = new URLSearchParams();
    if (opts.kind) params.set('kind', opts.kind);
    if (opts.state) params.set('state', opts.state);
    if (opts.limit !== undefined) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return this.get<CollaWorkItem[]>(`/api/spaces/${spaceId}/work-items${qs ? `?${qs}` : ''}`);
  }

  async getWorkItem(spaceId: string, itemId: string): Promise<CollaWorkItem> {
    return this.get<CollaWorkItem>(`/api/spaces/${spaceId}/work-items/${itemId}`);
  }

  async search(
    spaceId: string,
    query: string,
  ): Promise<Array<{ pageId: string; title: string; snippet: string }>> {
    return this.get(`/api/spaces/${spaceId}/search?q=${encodeURIComponent(query)}`);
  }
}
