export type PlaudApiErrorCategory = 'auth' | 'rate_limit' | 'server' | 'network' | 'invalid_response';

export class PlaudApiError extends Error {
	category: PlaudApiErrorCategory;
	status?: number;
	cause?: unknown;

	constructor(category: PlaudApiErrorCategory, message: string, options?: {status?: number; cause?: unknown}) {
		super(message);
		this.name = 'PlaudApiError';
		this.category = category;
		this.status = options?.status;
		this.cause = options?.cause;
	}
}

export interface PlaudFileSummary {
	id: string;
	file_id?: string;
	is_trash?: boolean;
	start_time?: number;
}

export interface PlaudFileDetail {
	id: string;
	file_id?: string;
	[key: string]: unknown;
}

type PlaudEnvelope<T> = {
	status?: unknown;
	msg?: unknown;
	payload?: T;
	data?: unknown;
	data_file_list?: unknown;
};

export type PlaudRequest = {
	url: string;
	method?: string;
	headers?: Record<string, string>;
	throw?: boolean;
};

export type PlaudRequestResult = {status: number; json: unknown};
export type PlaudRequestFn = (request: PlaudRequest) => Promise<PlaudRequestResult>;

export interface PlaudApiClient {
	listFiles(): Promise<PlaudFileSummary[]>;
	getFileDetail(fileId: string): Promise<PlaudFileDetail>;
}

export interface CreatePlaudApiClientOptions {
	apiDomain: string;
	token: string;
	request: PlaudRequestFn;
	// Called once the working regional host has been resolved (either the
	// configured one or a fallback). Lets the caller persist it so subsequent
	// sessions skip region probing. Invoked only when the host actually differs
	// from the configured one is not required — callers can no-op on same value.
	onHostResolved?: (resolvedDomain: string) => void;
}

// Plaud serves user-scoped endpoints from region-specific hosts; the account's
// region is baked into the JWT, and calling the wrong host returns an envelope
// with `msg: "user region mismatch"`. There is no global host, so the client
// probes the known regional hosts and sticks to the one that accepts the token.
export const PLAUD_REGION_HOSTS = [
	'https://api-euc1.plaud.ai',
	'https://api-use1.plaud.ai',
	'https://api-apse1.plaud.ai'
];

function normalizeDomain(domain: string): string {
	return domain.trim().replace(/\/+$/, '');
}

function normalizeToken(token: string): string {
	const trimmed = token.trim();
	return trimmed.replace(/^bearer\s+/i, '');
}

// The reverse-engineered `/file/simple/web` endpoint now requires explicit
// listing parameters; omitting them yields a non-success envelope that surfaces
// as `invalid_response`. Values mirror the Plaud web app request.
function buildListFilesQuery(): string {
	const params = new URLSearchParams({
		skip: '0',
		limit: '99999',
		is_trash: '0',
		sort_by: 'edit_time',
		is_desc: 'true'
	});
	return params.toString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

function isSuccessStatus(status: unknown): boolean {
	if (typeof status === 'number') {
		return status === 0 || status === 200;
	}

	if (typeof status === 'string') {
		const normalized = status.trim().toLowerCase();
		return normalized === '0' || normalized === '200' || normalized === 'ok' || normalized === 'success';
	}

	return false;
}

function toErrorMessage(msg: unknown, fallback: string): string {
	return typeof msg === 'string' && msg.trim().length > 0 ? msg : fallback;
}

function extractStatus(error: unknown): number | undefined {
	if (typeof error !== 'object' || error === null) {
		return undefined;
	}

	const maybeStatus = (error as {status?: unknown}).status;
	return typeof maybeStatus === 'number' ? maybeStatus : undefined;
}

function mapStatusCategory(status: number): PlaudApiErrorCategory {
	if (status === 401 || status === 403) {
		return 'auth';
	}
	if (status === 429) {
		return 'rate_limit';
	}
	if (status >= 500) {
		return 'server';
	}
	return 'network';
}

function isRegionMismatch(json: unknown): boolean {
	if (!isRecord(json)) {
		return false;
	}

	const msg = typeof json.msg === 'string' ? json.msg.toLowerCase() : '';
	return msg.includes('region mismatch') || msg.includes('region_mismatch');
}

function assertSuccessStatusIfPresent(envelope: PlaudEnvelope<unknown>): void {
	if (!('status' in envelope)) {
		return;
	}

	if (!isSuccessStatus(envelope.status)) {
		throw new PlaudApiError('invalid_response', toErrorMessage(envelope.msg, 'Plaud API returned non-success status.'));
	}
}

async function requestJson(
	request: PlaudRequestFn,
	requestParam: PlaudRequest
): Promise<unknown> {
	let response: PlaudRequestResult;

	try {
		response = await request(requestParam);
	} catch (error) {
		const status = extractStatus(error);
		if (status !== undefined) {
			throw new PlaudApiError(mapStatusCategory(status), `Plaud request failed with HTTP ${status}.`, {status, cause: error});
		}

		throw new PlaudApiError('network', 'Plaud request failed due to network/transport error.', {cause: error});
	}

	if (response.status >= 400) {
		throw new PlaudApiError(mapStatusCategory(response.status), `Plaud request failed with HTTP ${response.status}.`, {
			status: response.status
		});
	}

	return response.json;
}

function extractListPayload(json: unknown): PlaudFileSummary[] {
	if (Array.isArray(json)) {
		return json as PlaudFileSummary[];
	}

	if (!isRecord(json)) {
		throw new PlaudApiError('invalid_response', 'Plaud file list payload is malformed.');
	}

	const envelope = json as PlaudEnvelope<PlaudFileSummary[]>;
	assertSuccessStatusIfPresent(envelope);

	if (Array.isArray(envelope.payload)) {
		return envelope.payload;
	}

	if (Array.isArray(envelope.data_file_list)) {
		return envelope.data_file_list as PlaudFileSummary[];
	}

	if (Array.isArray(envelope.data)) {
		return envelope.data as PlaudFileSummary[];
	}

	throw new PlaudApiError('invalid_response', 'Plaud file list payload must be an array.');
}

function normalizeFileDetail(raw: unknown): PlaudFileDetail {
	if (!isRecord(raw)) {
		throw new PlaudApiError('invalid_response', 'Plaud file detail payload is malformed.');
	}

	const detail: Record<string, unknown> = {...raw};
	const id = typeof detail.id === 'string' ? detail.id.trim() : '';
	const fileId = typeof detail.file_id === 'string' ? detail.file_id.trim() : '';

	if (!id && fileId) {
		detail.id = fileId;
	}
	if (!fileId && typeof detail.id === 'string' && detail.id.trim()) {
		detail.file_id = detail.id.trim();
	}

	if (typeof detail.id !== 'string' || detail.id.trim().length === 0) {
		throw new PlaudApiError('invalid_response', 'Plaud file detail payload is malformed.');
	}

	return detail as PlaudFileDetail;
}

function extractDetailPayload(json: unknown): PlaudFileDetail {
	if (!isRecord(json)) {
		throw new PlaudApiError('invalid_response', 'Plaud file detail payload is malformed.');
	}

	const envelope = json as PlaudEnvelope<PlaudFileDetail>;
	assertSuccessStatusIfPresent(envelope);

	if (isRecord(envelope.payload)) {
		return normalizeFileDetail(envelope.payload);
	}

	if (isRecord(envelope.data)) {
		return normalizeFileDetail(envelope.data);
	}

	return normalizeFileDetail(json);
}

function buildCandidateHosts(configuredDomain: string): string[] {
	const hosts: string[] = [];
	const seen = new Set<string>();
	for (const host of [configuredDomain, ...PLAUD_REGION_HOSTS]) {
		const normalized = normalizeDomain(host);
		if (normalized && !seen.has(normalized)) {
			seen.add(normalized);
			hosts.push(normalized);
		}
	}
	return hosts;
}

export function createPlaudApiClient(options: CreatePlaudApiClientOptions): PlaudApiClient {
	const request = options.request;
	const configuredDomain = normalizeDomain(options.apiDomain);
	const token = normalizeToken(options.token);
	const candidateHosts = buildCandidateHosts(configuredDomain);
	const authHeaders = {Authorization: `Bearer ${token}`};

	// The account's region is fixed by its JWT; once a host accepts the token we
	// reuse it for every later call instead of re-probing.
	let resolvedHost: string | null = null;

	async function fetchFromHost(host: string, path: string): Promise<unknown> {
		return requestJson(request, {url: `${host}${path}`, method: 'GET', headers: authHeaders, throw: false});
	}

	// Resolves the working regional host on the first call, then serves all
	// subsequent calls directly from it. On the initial probe, a "user region
	// mismatch" envelope (or any transport error against a wrong host) rotates to
	// the next candidate; only if none accept the token do we surface an error.
	async function fetchWithRegion(path: string): Promise<unknown> {
		if (resolvedHost) {
			return fetchFromHost(resolvedHost, path);
		}

		let lastError: unknown = null;
		for (const host of candidateHosts) {
			let json: unknown;
			try {
				json = await fetchFromHost(host, path);
			} catch (error) {
				lastError = error;
				continue;
			}

			if (isRegionMismatch(json)) {
				lastError = new PlaudApiError('auth', 'Plaud reported a user region mismatch for this host.');
				continue;
			}

			resolvedHost = host;
			if (host !== configuredDomain) {
				options.onHostResolved?.(host);
			}
			return json;
		}

		if (lastError instanceof PlaudApiError) {
			throw lastError;
		}
		throw new PlaudApiError('auth', 'No Plaud regional host accepted this token. Verify the token and your account region.', {
			cause: lastError
		});
	}

	return {
		async listFiles(): Promise<PlaudFileSummary[]> {
			const json = await fetchWithRegion(`/file/simple/web?${buildListFilesQuery()}`);
			return extractListPayload(json);
		},

		async getFileDetail(fileId: string): Promise<PlaudFileDetail> {
			const json = await fetchWithRegion(`/file/detail/${encodeURIComponent(fileId)}`);
			return extractDetailPayload(json);
		}
	};
}
