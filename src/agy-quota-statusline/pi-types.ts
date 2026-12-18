// providers.ts (vendored, unmodified) only needs this much of pi's ExtensionContext: the statusline passes a stub
// whose registry never has a key, so token lookup falls through to pi's auth.json exactly as it does in pi.
import "@earendil-works/pi-coding-agent";

declare module "@earendil-works/pi-coding-agent" {
	interface ExtensionContext {
		modelRegistry: { getProviderAuth(id: string): Promise<{ auth: { apiKey?: string } } | undefined> };
	}
}
