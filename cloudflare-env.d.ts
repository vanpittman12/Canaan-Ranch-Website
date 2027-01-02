interface CloudflareEnv {
  ENGAGEMENTS: {
    prepare(query: string): {
      bind(...values: unknown[]): this;
      all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
      first<T = Record<string, unknown>>(): Promise<T | null>;
      run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
    };
    batch(statements: unknown[]): Promise<unknown>;
  };
  UPLOADS: {
    put(
      key: string,
      value: ArrayBuffer | ArrayBufferView,
      options?: { httpMetadata?: { contentType?: string } },
    ): Promise<unknown>;
    get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  };
  ASSETS?: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
  WORKER_SELF_REFERENCE?: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
  STORAGE_ADAPTER?: string;
  ADMIN_PASSWORD?: string;
  ADMIN_SESSION_SECRET?: string;
  CANAAN_WITNESS_NAME?: string;
  CANAAN_WITNESS_EMAIL?: string;
  CANAAN_BUYER_WITNESS_EMAIL?: string;
  DOCUSIGN_ENABLED?: string;
  DOCUSIGN_INTEGRATION_KEY?: string;
  DOCUSIGN_SECRET_KEY?: string;
  DOCUSIGN_USER_ID?: string;
  DOCUSIGN_ACCOUNT_ID?: string;
  DOCUSIGN_ACCOUNT_BASE_URI?: string;
  DOCUSIGN_AUTH_SERVER?: string;
  DOCUSIGN_PRIVATE_KEY?: string;
  DOCUSIGN_PRIVATE_KEY_PATH?: string;
  DOCUSIGN_WEBHOOK_SECRET?: string;
  DOCUSIGN_WEBHOOK_URL?: string;
  DOCUSIGN_RETURN_URL?: string;
  APP_URL?: string;
  GMAIL_CLIENT_ID?: string;
  GMAIL_CLIENT_SECRET?: string;
  GMAIL_REFRESH_TOKEN?: string;
  GMAIL_USER?: string;
  NOTIFY_NEW_ENGAGEMENT_TO?: string;
  QBO_SETUP_ENABLED?: string;
  AGENT_PORTAL_ENABLED?: string;
  FWC_MATCH_ENABLED?: string;
  FIRMS_ENABLED?: string;
  ADMIN_OVERSIGHT_ENABLED?: string;
  RECIPIENT_RECORDS_ENABLED?: string;
  FWC_SYNC_TOKEN?: string;
  QBO_ENVIRONMENT?: string;
  QBO_CLIENT_ID?: string;
  QBO_CLIENT_SECRET?: string;
  QBO_REDIRECT_URI?: string;
  QBO_TOKEN_ENCRYPTION_KEY?: string;
  AGENT_DEV_SHOW_LINK?: string;
}
