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
	[key: string]: unknown;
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
	body?: string;
	throw?: boolean;
};

export type PlaudRequestResult = {status: number; json?: unknown; text?: string};
export type PlaudRequestFn = (request: PlaudRequest) => Promise<PlaudRequestResult>;

export interface PlaudApiClient {
	listFiles(): Promise<PlaudFileSummary[]>;
	getFileDetail(fileId: string): Promise<PlaudFileDetail>;
}

export interface CreatePlaudApiClientOptions {
	apiDomain: string;
	token: string;
	request: PlaudRequestFn;
	refreshUrl?: string;
	saveToken?: (token: string) => Promise<void>;
}

export const PLAUD_DEVELOPER_API_DOMAIN = 'https://platform.plaud.ai/developer/api';
export const PLAUD_TOKEN_REFRESH_URL = `${PLAUD_DEVELOPER_API_DOMAIN}/oauth/third-party/access-token/refresh`;

const OFFICIAL_FILES_PAGE_SIZE = 100;
const MAX_OFFICIAL_FILES_PAGES = 1000;
const TOKEN_REFRESH_WINDOW_MS = 60 * 1000;

interface PlaudStoredToken {
	accessToken: string;
	refreshToken?: string;
	expiresAt?: number;
}

function normalizeDomain(domain: string): string {
	return domain.trim().replace(/\/+$/, '');
}

function stripBearerPrefix(token: string): string {
	return token.trim().replace(/^bearer\s+/i, '');
}

function readString(value: unknown): string {
	return typeof value === 'string' ? value.trim() : '';
}

function readPositiveTimestampMs(value: unknown): number | undefined {
	if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
		return undefined;
	}

	return Math.floor(value);
}

function readExpiresAt(value: Record<string, unknown>): number | undefined {
	const expiresAt = readPositiveTimestampMs(value.expires_at);
	if (expiresAt !== undefined) {
		return expiresAt;
	}

	if (typeof value.expires_in === 'number' && Number.isFinite(value.expires_in) && value.expires_in > 0) {
		return Date.now() + Math.floor(value.expires_in * 1000);
	}

	return undefined;
}

function parseStoredToken(token: string): PlaudStoredToken {
	const trimmed = token.trim();
	if (!trimmed) {
		throw new PlaudApiError('auth', 'Plaud access token is missing.');
	}

	try {
		const parsed = JSON.parse(trimmed) as unknown;
		if (isRecord(parsed)) {
			const accessToken = stripBearerPrefix(readString(parsed.access_token));
			if (accessToken) {
				const refreshToken = readString(parsed.refresh_token);
				return {
					accessToken,
					refreshToken: refreshToken || undefined,
					expiresAt: readExpiresAt(parsed)
				};
			}
		}
	} catch {
		// Plain access tokens are still supported.
	}

	const accessToken = stripBearerPrefix(trimmed);
	if (!accessToken) {
		throw new PlaudApiError('auth', 'Plaud access token is missing.');
	}

	return {accessToken};
}

function serializeStoredToken(token: PlaudStoredToken): string {
	const serialized: Record<string, unknown> = {
		access_token: token.accessToken,
		token_type: 'Bearer'
	};

	if (token.refreshToken) {
		serialized.refresh_token = token.refreshToken;
	}
	if (token.expiresAt) {
		serialized.expires_at = token.expiresAt;
	}

	return JSON.stringify(serialized, null, 2);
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

function readResponseJson(response: PlaudRequestResult): unknown {
	if (response.json !== undefined) {
		return response.json;
	}

	if (typeof response.text === 'string' && response.text.trim().length > 0) {
		try {
			return JSON.parse(response.text) as unknown;
		} catch {
			return response.text;
		}
	}

	return undefined;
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

	return readResponseJson(response);
}

function extractListPayload(json: unknown): PlaudFileSummary[] {
	if (Array.isArray(json)) {
		return json.map(normalizeFileSummary);
	}

	if (!isRecord(json)) {
		throw new PlaudApiError('invalid_response', 'Plaud file list payload is malformed.');
	}

	const envelope = json as PlaudEnvelope<PlaudFileSummary[]>;
	assertSuccessStatusIfPresent(envelope);

	if (Array.isArray(envelope.payload)) {
		return envelope.payload.map(normalizeFileSummary);
	}

	if (Array.isArray(envelope.data_file_list)) {
		return envelope.data_file_list.map(normalizeFileSummary);
	}

	if (Array.isArray(envelope.data)) {
		return envelope.data.map(normalizeFileSummary);
	}

	throw new PlaudApiError('invalid_response', 'Plaud file list payload must be an array.');
}

function parseTimestampMs(value: unknown): number {
	if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
		return Math.floor(value);
	}

	if (typeof value === 'string' && value.trim().length > 0) {
		const parsed = Date.parse(value);
		return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
	}

	return 0;
}

function firstNonEmptyString(values: unknown[]): string {
	for (const value of values) {
		const next = readString(value);
		if (next) {
			return next;
		}
	}

	return '';
}

function normalizeFileSummary(raw: unknown): PlaudFileSummary {
	if (!isRecord(raw)) {
		throw new PlaudApiError('invalid_response', 'Plaud file list item is malformed.');
	}

	const summary: Record<string, unknown> = {...raw};
	const id = firstNonEmptyString([summary.id, summary.file_id]);
	if (!id) {
		throw new PlaudApiError('invalid_response', 'Plaud file list item is missing an id.');
	}

	summary.id = id;
	summary.file_id = firstNonEmptyString([summary.file_id, summary.id]) || id;

	const startTime = parseTimestampMs(summary.start_time)
		|| parseTimestampMs(summary.start_at)
		|| parseTimestampMs(summary.created_at);
	if (startTime > 0) {
		summary.start_time = startTime;
	}

	if (!('is_trash' in summary)) {
		summary.is_trash = false;
	}

	return summary as PlaudFileSummary;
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

	if (typeof detail.file_name !== 'string' && typeof detail.name === 'string') {
		detail.file_name = detail.name;
	}

	const startTime = parseTimestampMs(detail.start_time)
		|| parseTimestampMs(detail.start_at)
		|| parseTimestampMs(detail.created_at);
	if (startTime > 0) {
		detail.start_time = startTime;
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

function listHasMorePages(json: unknown, page: number, pageSize: number, resultCount: number): boolean {
	if (resultCount <= 0 || resultCount < pageSize) {
		return false;
	}

	if (!isRecord(json)) {
		return resultCount === pageSize;
	}

	const totalPages = typeof json.total_pages === 'number'
		? json.total_pages
		: typeof json.pages === 'number'
			? json.pages
			: 0;
	if (Number.isFinite(totalPages) && totalPages > 0) {
		return page < totalPages;
	}

	const total = typeof json.total === 'number'
		? json.total
		: typeof json.count === 'number'
			? json.count
			: 0;
	if (Number.isFinite(total) && total > 0) {
		return page * pageSize < total;
	}

	return resultCount === pageSize;
}

async function refreshStoredToken(
	request: PlaudRequestFn,
	refreshUrl: string,
	token: PlaudStoredToken,
	saveToken?: (token: string) => Promise<void>
): Promise<string | null> {
	if (!token.refreshToken) {
		return null;
	}

	let response: PlaudRequestResult;
	try {
		response = await request({
			url: refreshUrl,
			method: 'POST',
			headers: {
				'Content-Type': 'application/x-www-form-urlencoded',
				Accept: 'application/json'
			},
			body: new URLSearchParams({refresh_token: token.refreshToken}).toString(),
			throw: false
		});
	} catch (error) {
		throw new PlaudApiError('network', 'Plaud token refresh failed due to network/transport error.', {cause: error});
	}

	if (response.status >= 400) {
		throw new PlaudApiError('auth', `Plaud token refresh failed with HTTP ${response.status}.`, {
			status: response.status
		});
	}

	const json = readResponseJson(response);
	if (!isRecord(json)) {
		throw new PlaudApiError('invalid_response', 'Plaud token refresh payload is malformed.');
	}

	const accessToken = stripBearerPrefix(readString(json.access_token));
	if (!accessToken) {
		throw new PlaudApiError('invalid_response', 'Plaud token refresh payload is missing access_token.');
	}

	token.accessToken = accessToken;
	token.refreshToken = readString(json.refresh_token) || token.refreshToken;
	token.expiresAt = readExpiresAt(json);

	if (saveToken) {
		await saveToken(serializeStoredToken(token));
	}

	return token.accessToken;
}

export function createPlaudApiClient(options: CreatePlaudApiClientOptions): PlaudApiClient {
	const request = options.request;
	const apiDomain = normalizeDomain(options.apiDomain);
	const refreshUrl = options.refreshUrl ? normalizeDomain(options.refreshUrl) : PLAUD_TOKEN_REFRESH_URL;
	const token = parseStoredToken(options.token);

	async function getAccessToken(): Promise<string> {
		if (token.expiresAt && Date.now() > token.expiresAt - TOKEN_REFRESH_WINDOW_MS) {
			const refreshed = await refreshStoredToken(request, refreshUrl, token, options.saveToken);
			if (!refreshed) {
				throw new PlaudApiError('auth', 'Plaud access token is expired and no refresh token is configured.');
			}
		}

		return token.accessToken;
	}

	async function requestJsonWithAuth(requestParam: Omit<PlaudRequest, 'headers'> & {headers?: Record<string, string>}): Promise<unknown> {
		const execute = async (accessToken: string) => requestJson(request, {
			...requestParam,
			headers: {
				Authorization: `Bearer ${accessToken}`,
				Accept: 'application/json',
				...requestParam.headers
			},
			throw: false
		});

		try {
			return await execute(await getAccessToken());
		} catch (error) {
			if (error instanceof PlaudApiError && error.category === 'auth' && token.refreshToken) {
				const refreshed = await refreshStoredToken(request, refreshUrl, token, options.saveToken);
				if (refreshed) {
					return execute(refreshed);
				}
			}

			throw error;
		}
	}

	return {
		async listFiles(): Promise<PlaudFileSummary[]> {
			const files: PlaudFileSummary[] = [];

			for (let page = 1; page <= MAX_OFFICIAL_FILES_PAGES; page += 1) {
				const json = await requestJsonWithAuth({
					url: `${apiDomain}/open/third-party/files/?page=${page}&page_size=${OFFICIAL_FILES_PAGE_SIZE}`,
					method: 'GET'
				});
				const pageFiles = extractListPayload(json);
				files.push(...pageFiles);

				if (!listHasMorePages(json, page, OFFICIAL_FILES_PAGE_SIZE, pageFiles.length)) {
					break;
				}
			}

			return files;
		},

		async getFileDetail(fileId: string): Promise<PlaudFileDetail> {
			const json = await requestJsonWithAuth({
				url: `${apiDomain}/open/third-party/files/${encodeURIComponent(fileId)}`,
				method: 'GET'
			});

			return extractDetailPayload(json);
		}
	};
}
