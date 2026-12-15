export function assertFundSourceCoherence(payloads: Array<{fundSourceVersion?: unknown}>): {fundSourceVersion?: string};
export function overviewPublicationState(months: string[], overviews: Array<{fundSourceVersion?: string; supabaseSyncedAt?: string}>, manifests: string[][]): 'current' | 'different' | 'behind' | 'unknown';
