declare namespace Cloudflare {
  interface Env {
    NANOVERSION?: Fetcher
    NANOVERSION_URL?: string
    OBJECTS: Fetcher
    SELF?: Fetcher
    SITE: Fetcher
    VAULT?: { secrets(): Promise<import('./Filled.ts').Secrets> }
  }
}
